const statusEl = document.getElementById('status');
const canvas = document.getElementById('canvas');
const overlay = document.getElementById('overlay');

const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

function setStatus(msg) {
  statusEl.textContent = msg;
}

const h264DiagEl = document.getElementById('h264diag');
let h264DiagTimer = null;
function setH264Diag(msg) {
  h264DiagEl.textContent = msg;
  h264DiagEl.style.opacity = msg ? '1' : '0';
  clearTimeout(h264DiagTimer);
  if (msg) h264DiagTimer = setTimeout(() => { h264DiagEl.style.opacity = '0'; }, 8000);
}

const wsUrl = `ws://${location.host}`;
let ws = null;

// ====== Video rendering ======
let decoding = false;
let frameW = 0;
let frameH = 0;
let currentCodec = 'mjpeg';

function fitCanvas() {
  if (!frameW || !frameH) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const ar = frameW / frameH;
  let w, h;
  if (vw / vh > ar) {
    h = vh;
    w = h * ar;
  } else {
    w = vw;
    h = w / ar;
  }
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  canvas.style.left = `${(vw - w) / 2}px`;
  canvas.style.top = `${(vh - h) / 2}px`;
}

window.addEventListener('resize', fitCanvas);

const supportsBitmap = typeof createImageBitmap !== 'undefined';
const supportsWebCodecs = typeof VideoDecoder !== 'undefined' &&
  typeof EncodedVideoChunk !== 'undefined' &&
  typeof VideoFrame !== 'undefined';

if (!supportsWebCodecs) {
  const missing = ['VideoDecoder', 'EncodedVideoChunk', 'VideoFrame']
    .filter(k => typeof window[k] === 'undefined');
  setH264Diag('H264 ✗ missing: ' + missing.join(', '));
}

let h264Decoder = null;
let h264Configured = false;
let pendingH264Frames = [];

function fallbackToMJPEG() {
  h264Configured = false;
  h264Decoder = null;
  pendingH264Frames = [];
  if (window.ws && window.ws.readyState === WebSocket.OPEN) {
    window.ws.send(JSON.stringify({ type: 'capabilities', h264: false }));
  }
}

function initH264Decoder(spsArr, ppsArr) {
  if (!supportsWebCodecs) return false;

  const sps = new Uint8Array(spsArr);
  if (sps.length < 4) { setH264Diag('H264 ✗ bad SPS'); return false; }

  const codecStr = `avc1.${sps[1].toString(16).padStart(2, '0')}${sps[2].toString(16).padStart(2, '0')}${sps[3].toString(16).padStart(2, '0')}`;

  try {
    if (h264Decoder) {
      h264Decoder.close();
      h264Decoder = null;
    }

    h264Configured = false;

    h264Decoder = new VideoDecoder({
      output: (videoFrame) => {
        const w = videoFrame.codedWidth;
        const h = videoFrame.codedHeight;
        if (w !== frameW || h !== frameH) {
          frameW = w;
          frameH = h;
          canvas.width = w;
          canvas.height = h;
          fitCanvas();
        }
        ctx.drawImage(videoFrame, 0, 0, canvas.width, canvas.height);
        videoFrame.close();
      },
      error: (e) => {
        console.error('[H264] Decoder error:', e.message);
        setH264Diag('H264 ✗ decoder: ' + e.message);
        if (h264Decoder) {
          try { h264Decoder.close(); } catch {}
          h264Decoder = null;
        }
        h264Configured = false;
        pendingH264Frames = [];
        fallbackToMJPEG();
      },
    });

    const config = {
      codec: codecStr,
      codedWidth: frameW || 800,
      codedHeight: frameH || 600,
    };

    const supportCheck = VideoDecoder.isConfigSupported(config);
    if (typeof supportCheck !== 'object' || typeof supportCheck.then !== 'function') {
      console.warn('[H264] isConfigSupported did not return a promise — falling back');
      setH264Diag('H264 ✗ isConfigSupported()');
      return false;
    }

    supportCheck.then((supported) => {
      if (!supported.supported) {
        console.warn('[H264] Config not supported:', codecStr);
        setH264Diag('H264 ✗ ' + codecStr + ' not supported');
        fallbackToMJPEG();
        return;
      }
      h264Decoder.configure(config);
      h264Configured = true;
      setH264Diag('');

      const pending = pendingH264Frames;
      pendingH264Frames = [];
      for (const data of pending) {
        decodeH264(data);
      }
    }).catch((e) => {
      console.error('[H264] Config check failed:', e.message);
      setH264Diag('H264 ✗ ' + e.message);
      fallbackToMJPEG();
    });

    return true;
  } catch (e) {
    console.error('[H264] Init error:', e.message);
    setH264Diag('H264 ✗ init: ' + e.message);
    h264Configured = false;
    return false;
  }
}

function decodeH264(data) {
  if (!h264Decoder || !h264Configured) {
    if (pendingH264Frames.length < 10) {
      pendingH264Frames.push(data);
    }
    return;
  }
  try {
    h264Decoder.decode(new EncodedVideoChunk({
      type: 'key',
      timestamp: performance.now() * 1000,
      data: data,
    }));
  } catch (e) {
    console.error('[H264] Decode error:', e.message);
  }
}

function showMJPEG(data) {
  if (supportsBitmap) {
    if (decoding) return;
    decoding = true;
    createImageBitmap(new Blob([data], { type: 'image/jpeg' })).then((bitmap) => {
      decoding = false;
      if (bitmap.width !== frameW || bitmap.height !== frameH) {
        frameW = bitmap.width;
        frameH = bitmap.height;
        canvas.width = frameW;
        canvas.height = frameH;
        fitCanvas();
      }
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
    }).catch(() => { decoding = false; });
  } else {
    const blob = new Blob([data], { type: 'image/jpeg' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      if (img.width !== frameW || img.height !== frameH) {
        frameW = img.width;
        frameH = img.height;
        canvas.width = frameW;
        canvas.height = frameH;
        fitCanvas();
      }
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }
}

// ====== WebSocket ======
function connect() {
  setStatus('Connecting...');
  ws = new WebSocket(wsUrl);
  ws.binaryType = 'arraybuffer';
  window.ws = ws;

  ws.onopen = () => {
    setStatus('Streaming');
    overlay.classList.remove('hidden');
    ws.send(JSON.stringify({ type: 'capabilities', h264: supportsWebCodecs }));
  };

  ws.onmessage = (e) => {
    if (e.data instanceof ArrayBuffer) {
      const view = new Uint8Array(e.data);
      const type = view[0];
      const payload = view.slice(1);

      if (type === 0x00 && currentCodec !== 'h264') {
        showMJPEG(payload);
      } else if (type === 0x01 && currentCodec === 'h264') {
        decodeH264(payload);
      }
    } else if (typeof e.data === 'string') {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'codec') {
          currentCodec = msg.codec;
          setStatus(`Streaming (${currentCodec.toUpperCase()})`);
          if (currentCodec !== 'h264') {
            pendingH264Frames = [];
          }
        } else if (msg.type === 'codecConfig') {
          initH264Decoder(msg.sps, msg.pps);
        }
      } catch {}
    }
  };

  ws.onclose = () => {
    setStatus('Disconnected');
    overlay.classList.add('hidden');
    ws = null;
    window.ws = null;
    setTimeout(connect, 2000);
  };

  ws.onerror = () => {
    setStatus('WebSocket error');
  };
}

setTimeout(connect, 100);

// ====== Fullscreen ======
const fsBtn = document.getElementById('fullscreen-btn');

fsBtn.addEventListener('click', () => {
  const el = document.documentElement;
  if (el.requestFullscreen) {
    el.requestFullscreen().catch(() => {});
  } else if (el.webkitRequestFullscreen) {
    el.webkitRequestFullscreen();
  }
});

document.addEventListener('fullscreenchange', () => {
  fsBtn.classList.toggle('hidden', !!document.fullscreenElement);
  fitCanvas();
});
document.addEventListener('webkitfullscreenchange', () => {
  fsBtn.classList.toggle('hidden', !!document.webkitFullscreenElement);
  fitCanvas();
});
