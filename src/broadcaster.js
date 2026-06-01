const { spawn, execSync } = require('child_process');
const { EventEmitter } = require('events');
const os = require('os');

const SOI = Buffer.from([0xFF, 0xD8]);
const EOI = Buffer.from([0xFF, 0xD9]);

const platform = os.platform();

class Broadcaster extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.process = null;
    this.buf = Buffer.alloc(0);
    this.clientCount = 0;
    this._restartTimer = null;
    this._restartDelay = 1000;
    this._intentionalStop = false;
    this.codec = 'mjpeg';

    this.h264Buf = Buffer.alloc(0);
    this._pendingStart = -1;
    this._sps = null;
    this._pps = null;
    this._codecConfigSent = false;
    this._spsPpsChecked = false;

    this._framesIn = 0;
    this._framesOut = 0;
    this._statsTimer = null;
  }

  resolveCapture() {
    const c = this.config.capture;
    if (!c || c.mode === 'fullscreen') return null;

    if (platform === 'linux') {
      if (c.mode === 'window' && c.windowTitle) {
        try {
          const id = execSync(
            `xdotool search --name "${c.windowTitle}" | head -1`,
            { timeout: 2000, encoding: 'utf8' }
          ).trim();
          if (id) {
            const geo = execSync(
              `xdotool getwindowgeometry --shell ${id}`,
              { timeout: 2000, encoding: 'utf8' }
            );
            const x = parseInt(geo.match(/X=(\d+)/)?.[1], 10);
            const y = parseInt(geo.match(/Y=(\d+)/)?.[1], 10);
            const w = parseInt(geo.match(/WIDTH=(\d+)/)?.[1], 10);
            const h = parseInt(geo.match(/HEIGHT=(\d+)/)?.[1], 10);
            if (!isNaN(x) && !isNaN(y) && !isNaN(w) && !isNaN(h)) {
              console.log(`[broadcaster] Capturing window "${c.windowTitle}" at ${x},${y} ${w}x${h}`);
              return { x, y, width: w, height: h };
            }
          }
        } catch (e) {
          console.error('[broadcaster] Window detection failed:', e.message);
        }
        console.warn('[broadcaster] Window not found, falling back to fullscreen');
        return null;
      }
      if (c.mode === 'region') {
        console.log(`[broadcaster] Capturing region at ${c.x},${c.y} ${c.width}x${c.height}`);
        return { x: c.x, y: c.y, width: c.width, height: c.height };
      }
    }

    if (platform === 'win32') {
      if (c.mode === 'window' && c.windowTitle) {
        console.log(`[broadcaster] Capturing window "${c.windowTitle}"`);
        return { windowTitle: c.windowTitle };
      }
      if (c.mode === 'region') {
        console.log(`[broadcaster] Capturing region at ${c.x},${c.y} ${c.width}x${c.height}`);
        return { x: c.x, y: c.y, width: c.width, height: c.height };
      }
    }

    return null;
  }

  hasH264() {
    try {
      const out = execSync('ffmpeg -encoders', { encoding: 'utf8', timeout: 3000 });
      return out.includes('libx264');
    } catch {
      return false;
    }
  }

  buildFFmpegArgs(codec, capture) {
    const v = this.config.video;
    const display = process.env.DISPLAY || ':0.0';
    const cmd = this.config.ffmpeg.cmd;
    const useH264 = codec === 'h264';
    const lowLatency = ['-fflags', 'nobuffer', '-flags', 'low_delay', '-probesize', '32', '-analyzeduration', '0'];

    if (platform === 'linux') {
      const args = [...lowLatency, '-f', 'x11grab', '-r', String(v.fps)];
      if (capture) {
        args.push('-i', `${display}+${capture.x},${capture.y}`);
        args.push('-video_size', `${capture.width}x${capture.height}`);
      } else {
        args.push('-i', display);
      }
      args.push('-vf', `scale=${v.width}:${v.height}`);

      if (useH264) {
        args.push(
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-tune', 'zerolatency',
          '-profile:v', 'baseline',
          '-crf', '18',
          '-pix_fmt', 'yuv420p',
          '-x264-params', 'keyint=1:min-keyint=1:repeat-headers=1',
          '-f', 'h264',
          'pipe:1'
        );
      } else {
        args.push(
          '-c:v', 'mjpeg',
          '-q:v', String(v.quality),
          '-f', 'image2pipe',
          'pipe:1'
        );
      }

      return { cmd, args };
    }

    if (platform === 'win32') {
      const args = [...lowLatency, '-f', 'gdigrab', '-r', String(v.fps)];
      if (capture && capture.windowTitle) {
        args.push('-i', `title=${capture.windowTitle}`);
      } else {
        args.push('-i', 'desktop');
      }
      if (capture && capture.width != null && !capture.windowTitle) {
        args.push('-vf', `crop=${capture.width}:${capture.height}:${capture.x}:${capture.y},scale=${v.width}:${v.height}`);
      } else {
        args.push('-vf', `scale=${v.width}:${v.height}`);
      }

      if (useH264) {
        args.push(
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-tune', 'zerolatency',
          '-profile:v', 'baseline',
          '-crf', '18',
          '-pix_fmt', 'yuv420p',
          '-x264-params', 'keyint=1:min-keyint=1:repeat-headers=1',
          '-f', 'h264',
          'pipe:1'
        );
      } else {
        args.push(
          '-c:v', 'mjpeg',
          '-q:v', String(v.quality),
          '-f', 'image2pipe',
          'pipe:1'
        );
      }

      return { cmd, args };
    }

    return { cmd, args: [] };
  }

  start(desiredCodec) {
    if (this.process) return;

    this._intentionalStop = false;
    this._restartDelay = 1000;

    let codec = desiredCodec || this.config.video.codec || 'mjpeg';
    if (codec === 'auto') codec = 'mjpeg';
    if (codec === 'h264' && !this.hasH264()) {
      console.warn('[broadcaster] libx264 not available — falling back to MJPEG');
      this.codec = 'mjpeg';
    } else {
      this.codec = codec;
    }

    this.buf = Buffer.alloc(0);
    this.h264Buf = Buffer.alloc(0);
    this._pendingStart = -1;
    this._sps = null;
    this._pps = null;
    this._codecConfigSent = false;
    this._spsPpsChecked = false;
    this._framesIn = 0;
    this._framesOut = 0;
    this._statsTimer = null;

    const capture = this.resolveCapture();
    const { cmd, args } = this.buildFFmpegArgs(this.codec, capture);
    console.log(`[broadcaster] Starting (codec=${this.codec}): ${cmd} ${args.join(' ')}`);

    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.process = proc;

    proc.stderr.on('data', (d) => {
      const lines = d.toString('utf8').trimEnd();
      if (lines) {
        for (const line of lines.split('\n')) {
          console.error(`[ffmpeg] ${line}`);
        }
      }
    });

    const isH264 = this.codec === 'h264';
    proc.stdout.on('data', (chunk) => {
      if (isH264) {
        this.h264Buf = Buffer.concat([this.h264Buf, chunk]);
        this._parseH264();
      } else {
        this.buf = Buffer.concat([this.buf, chunk]);
        this._parseFrames();
      }
    });

    proc.on('error', (err) => {
      if (this.process !== proc) return;
      console.error('[broadcaster] FFmpeg spawn error:', err.message);
      this.process = null;
      this._scheduleRestart();
    });

    proc.on('exit', (code) => {
      if (this.process !== proc) return;
      console.log(`[broadcaster] FFmpeg exited (code ${code})`);
      this.process = null;
      if (!this._intentionalStop && this.clientCount > 0) {
        this._scheduleRestart();
      }
    });

    this._startStats();
  }

  updateCodec(newCodec) {
    if (newCodec === this.codec) return;
    if (newCodec === 'h264' && !this.hasH264()) {
      console.warn('[broadcaster] libx264 not available — cannot switch to H.264');
      return;
    }
    console.log(`[broadcaster] Switching codec: ${this.codec} → ${newCodec}`);
    if (this.process) {
      this._intentionalStop = true;
      this.stop();
    }
    this.start(newCodec);
  }

  _parseFrames() {
    if (this.buf.length > 2 * 1024 * 1024) {
      console.warn('[broadcaster] Buffer overflow — clearing');
      this.buf = Buffer.alloc(0);
      return;
    }

    let lastFrame = null;

    while (this.buf.length >= 4) {
      const eoiIdx = this.buf.indexOf(EOI);
      if (eoiIdx === -1) break;

      const frameEnd = eoiIdx + 2;
      const soiIdx = this.buf.lastIndexOf(SOI, eoiIdx);
      if (soiIdx === -1) break;

      const frame = this.buf.slice(soiIdx, frameEnd);
      this.buf = this.buf.slice(frameEnd);

      lastFrame = frame;
    }

    if (lastFrame) {
      this._framesIn++;
      this.emit('frame', lastFrame);
      this._framesOut++;
    }
  }

  _findNextStartCode(buf, startPos) {
    for (let i = startPos; i < buf.length - 1; i++) {
      if (buf[i] !== 0) continue;
      if (i + 2 < buf.length && buf[i + 1] === 0 && buf[i + 2] === 0x01) return i;
      if (i + 3 < buf.length && buf[i + 1] === 0 && buf[i + 2] === 0 && buf[i + 3] === 0x01) return i;
    }
    return -1;
  }

  _findNalType(buf, targetType, startPos) {
    let pos = startPos || 0;
    while (pos < buf.length - 1) {
      const scPos = this._findNextStartCode(buf, pos);
      if (scPos === -1) return -1;

      const scLen = buf[scPos + 2] === 0x01 ? 3 : 4;
      const nalHeaderIdx = scPos + scLen;
      if (nalHeaderIdx >= buf.length) return -1;

      if ((buf[nalHeaderIdx] & 0x1F) === targetType) return scPos;
      pos = scPos + scLen;
    }
    return -1;
  }

  _extractRawNal(buf, scPos) {
    const scLen = buf[scPos + 2] === 0x01 ? 3 : 4;
    const nalHeaderIdx = scPos + scLen;
    const nextSC = this._findNextStartCode(buf, nalHeaderIdx);
    const end = nextSC === -1 ? buf.length : nextSC;
    return buf.slice(nalHeaderIdx, end);
  }

  _extractSPSPPS(frameBuf) {
    let pos = 0;
    while (pos < frameBuf.length - 1) {
      const scPos = this._findNextStartCode(frameBuf, pos);
      if (scPos === -1) break;

      const scLen = frameBuf[scPos + 2] === 0x01 ? 3 : 4;
      const nalHeaderIdx = scPos + scLen;
      if (nalHeaderIdx >= frameBuf.length) break;

      const nalType = frameBuf[nalHeaderIdx] & 0x1F;
      const nextSC = this._findNextStartCode(frameBuf, nalHeaderIdx);
      const end = nextSC === -1 ? frameBuf.length : nextSC;

      if (nalType === 7) {
        this._sps = frameBuf.slice(nalHeaderIdx, end);
      } else if (nalType === 8) {
        this._pps = frameBuf.slice(nalHeaderIdx, end);
      }

      pos = scPos + scLen;
    }
  }

  _parseH264() {
    if (this.h264Buf.length === 0) return;

    if (this.h264Buf.length > 2 * 1024 * 1024) {
      console.warn('[broadcaster] H.264 buffer overflow — clearing');
      this.h264Buf = Buffer.alloc(0);
      this._pendingStart = -1;
      return;
    }

    const buf = this.h264Buf;
    let searchStart = this._pendingStart >= 0 ? this._pendingStart + (buf[this._pendingStart + 2] === 0x01 ? 3 : 4) : 0;

    while (true) {
      const spsPos = this._findNalType(buf, 7, searchStart);
      if (spsPos === -1) break;

      if (this._pendingStart >= 0) {
        const frameData = buf.slice(this._pendingStart, spsPos);
        this._framesIn++;
        this._emitH264Frame(frameData);
      }

      this._pendingStart = spsPos;
      const scLen = buf[spsPos + 2] === 0x01 ? 3 : 4;
      searchStart = spsPos + scLen;
    }

    if (this._pendingStart >= 0) {
      this.h264Buf = buf.slice(this._pendingStart);
      this._pendingStart = 0;
    }
  }

  _emitH264Frame(frameBuf) {
    if (frameBuf.length < 10) return;
    if (!this._codecConfigSent) {
      this._extractSPSPPS(frameBuf);
      if (this._sps && this._pps) {
        this._codecConfigSent = true;
        this.emit('codecConfig', { sps: this._sps, pps: this._pps });
      }
    }

    this.emit('frame:h264', frameBuf);
    this._framesOut++;
  }

  _startStats() {
    this._stopStats();
    this._statsTimer = setInterval(() => {
      if (this.clientCount > 0 || this._framesIn > 0) {
        const fps = this._framesIn > 0
          ? `in=${this._framesIn} out=${this._framesOut} drop=${this._framesIn - this._framesOut}`
          : 'idle';
        console.log(`[broadcaster] Frames: ${fps} | codec=${this.codec} clients=${this.clientCount}`);
      }
      this._framesIn = 0;
      this._framesOut = 0;
    }, 15000);
  }

  _stopStats() {
    if (this._statsTimer) {
      clearInterval(this._statsTimer);
      this._statsTimer = null;
    }
  }

  _scheduleRestart() {
    if (this._restartTimer) return;
    const delay = this._restartDelay;
    const codec = this.codec;
    console.log(`[broadcaster] Restarting in ${delay}ms (codec=${codec})...`);
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      this._restartDelay = Math.min(this._restartDelay * 2, 30000);
      this.start(codec);
    }, delay);
  }

  updateClientCount(count) {
    this.clientCount = count;
    if (count === 0 && this.process) {
      console.log('[broadcaster] No clients — stopping FFmpeg');
      this._intentionalStop = true;
      this._cancelRestart();
      this.stop();
    } else if (count > 0 && !this.process) {
      console.log('[broadcaster] Client connected — starting FFmpeg');
      this.start();
    }
  }

  _cancelRestart() {
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    this._restartDelay = 1000;
  }

  stop() {
    this._cancelRestart();
    this._stopStats();
    const proc = this.process;
    if (proc) {
      this.process = null;
      proc.kill('SIGTERM');
      setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
      }, 3000);
    }
  }

  isRunning() {
    return this.process !== null && this.process.exitCode === null;
  }
}

module.exports = { Broadcaster };
