const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const { execFileSync } = require('child_process');

const config = require('./config');
const { Broadcaster } = require('./src/broadcaster');
const { setupSignaling } = require('./src/signaling');
const { createInputHandler } = require('./src/input');

try {
  execFileSync(config.ffmpeg.cmd, ['-version'], { stdio: 'ignore' });
} catch {
  console.error(`[server] ERROR: ${config.ffmpeg.cmd} not found on PATH.`);
  process.exit(1);
}

if (config.video.codec === 'h264' || config.video.codec === 'auto') {
  try {
    const encoders = execFileSync(config.ffmpeg.cmd, ['-encoders'], { encoding: 'utf8', timeout: 3000 });
    if (!encoders.includes('libx264')) {
      if (config.video.codec === 'h264') {
        console.warn('[server] libx264 not available (VIDEO_CODEC=h264 forced). Install x264: apt install libx264-dev or ffmpeg with --enable-libx264');
      } else {
        console.log('[server] libx264 not available — will use MJPEG only');
      }
    } else {
      console.log('[server] libx264 available — H.264 encoding supported');
    }
  } catch {
    console.log('[server] Could not check encoders — will probe at stream start');
  }
}

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
server.on('connection', (socket) => socket.setNoDelay(true));

const wss = new WebSocketServer({ server, perMessageDeflate: false });

const broadcaster = new Broadcaster(config);
const { sendKey, close: closeInput } = createInputHandler(config);

setupSignaling(wss, sendKey, broadcaster);

server.listen(config.port, config.host, () => {
  console.log(`[server] http://${config.host}:${config.port}`);
});

function shutdown() {
  console.log('[server] Shutting down...');
  broadcaster.stop();
  closeInput();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
