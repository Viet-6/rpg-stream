const os = require('os');

const platform = os.platform();

const config = {
  port: parseInt(process.env.PORT, 10) || 3000,
  host: process.env.HOST || '0.0.0.0',
  video: {
    width: parseInt(process.env.VIDEO_WIDTH, 10) || 800,
    height: parseInt(process.env.VIDEO_HEIGHT, 10) || 600,
    fps: parseInt(process.env.VIDEO_FPS, 10) || 10,
    quality: parseInt(process.env.VIDEO_QUALITY, 10) || 2,
    codec: process.env.VIDEO_CODEC || 'auto',
  },
  ffmpeg: null,
  input: null,
};

const v = config.video;

config.capture = {
  mode: process.env.CAPTURE_MODE || 'fullscreen',
  windowTitle: process.env.CAPTURE_WINDOW || '',
  x: parseInt(process.env.CAPTURE_X, 10) || 0,
  y: parseInt(process.env.CAPTURE_Y, 10) || 0,
  width: parseInt(process.env.CAPTURE_WIDTH, 10) || 800,
  height: parseInt(process.env.CAPTURE_HEIGHT, 10) || 600,
};

if (platform === 'linux') {
  config.ffmpeg = {
    cmd: 'ffmpeg',
  };
  config.input = {
    cmd: 'xdotool',
    keydownCmd: (key) => `keydown ${key}`,
    keyupCmd: (key) => `keyup ${key}`,
    keypressCmd: (key) => `key ${key}`,
    keyMap: {
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      a: 'a',
      s: 's',
      d: 'd',
      q: 'q',
      w: 'w',
      z: 'z',
      x: 'x',
      Shift: 'Shift_L',
      Enter: 'Return',
      Escape: 'Escape',
    },
  };
} else if (platform === 'win32') {
  config.ffmpeg = {
    cmd: 'ffmpeg',
  };
  config.input = {
    cmd: 'powershell',
    keydownCmd: (key) =>
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('{${key}}')`,
    keyupCmd: (key) =>
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('{${key}}')`,
    keypressCmd: (key) =>
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('{${key}}')`,
    keyMap: {
      ArrowUp: 'UP',
      ArrowDown: 'DOWN',
      ArrowLeft: 'LEFT',
      ArrowRight: 'RIGHT',
      a: 'a',
      s: 's',
      d: 'd',
      q: 'q',
      w: 'w',
      z: 'z',
      x: 'x',
      Shift: 'SHIFT',
      Enter: 'ENTER',
      Escape: 'ESC',
    },
  };
} else {
  console.error(`Unsupported platform: ${platform}`);
  process.exit(1);
}

module.exports = config;
