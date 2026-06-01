const clients = new Map();

let broadcasterRef = null;

function sendJSON(ws, obj) {
  if (ws.readyState === 1) {
    try { ws.send(JSON.stringify(obj)); } catch {}
  }
}

function broadcastBinary(typeByte, payload) {
  const dead = [];
  for (const [ws] of clients) {
    if (ws.readyState !== 1) { dead.push(ws); continue; }
    try {
      const msg = Buffer.alloc(1 + payload.length);
      msg[0] = typeByte;
      payload.copy(msg, 1);
      ws.send(msg);
    } catch { dead.push(ws); }
  }
  for (const ws of dead) clients.delete(ws);
  if (dead.length > 0) updateBroadcasterCount();
}

function updateBroadcasterCount() {
  if (broadcasterRef) broadcasterRef.updateClientCount(clients.size);
}

function broadcastCodecSwitch(codec) {
  for (const [ws] of clients) {
    sendJSON(ws, { type: 'codec', codec });
    if (codec === 'h264' && broadcasterRef && broadcasterRef._sps && broadcasterRef._pps) {
      const spsArr = Array.from(new Uint8Array(broadcasterRef._sps));
      const ppsArr = Array.from(new Uint8Array(broadcasterRef._pps));
      sendJSON(ws, { type: 'codecConfig', sps: spsArr, pps: ppsArr });
    }
  }
}

function reevaluateCodec() {
  if (!broadcasterRef || clients.size === 0) return false;
  const cfgCodec = broadcasterRef.config.video.codec || 'auto';
  let activeCodec;
  if (cfgCodec !== 'auto') {
    activeCodec = cfgCodec;
  } else {
    let allH264 = clients.size > 0;
    for (const [, info] of clients) {
      if (!info.h264) { allH264 = false; break; }
    }
    activeCodec = allH264 ? 'h264' : 'mjpeg';
  }
  if (activeCodec !== broadcasterRef.codec) {
    console.log(`[signaling] Codec change: ${broadcasterRef.codec} → ${activeCodec}`);
    broadcasterRef.updateCodec(activeCodec);
    broadcastCodecSwitch(activeCodec);
    return true;
  }
  return false;
}

function setupSignaling(wss, inputHandler, broadcaster) {
  broadcasterRef = broadcaster;

  wss.on('connection', (ws) => {
    console.log('[signaling] Client connected');
    clients.set(ws, { h264: false });
    updateBroadcasterCount();

    ws.on('message', (data) => {
      let text;
      if (Buffer.isBuffer(data)) {
        text = data.toString('utf8');
      } else if (typeof data === 'string') {
        text = data;
      } else {
        return;
      }

      let msg;
      try { msg = JSON.parse(text); } catch { return; }

      if (msg.type === 'keydown' || msg.type === 'keyup' || msg.type === 'press') {
        inputHandler(msg.type, msg.key);
      } else if (msg.type === 'capabilities') {
        const info = clients.get(ws);
        if (info) info.h264 = !!msg.h264;

        if (!broadcaster.isRunning()) {
          broadcaster.start('mjpeg');
        }
        const changed = reevaluateCodec();

        if (!changed) {
          sendJSON(ws, { type: 'codec', codec: broadcaster.codec });
          if (broadcaster.codec === 'h264' && broadcaster._sps && broadcaster._pps) {
            const spsArr = Array.from(new Uint8Array(broadcaster._sps));
            const ppsArr = Array.from(new Uint8Array(broadcaster._pps));
            sendJSON(ws, { type: 'codecConfig', sps: spsArr, pps: ppsArr });
          }
        }
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      console.log(`[signaling] Client disconnected (${clients.size} remaining)`);
      updateBroadcasterCount();
      if (clients.size === 0) {
        if (broadcaster) broadcaster.updateCodec('mjpeg');
      } else {
        reevaluateCodec();
      }
    });

    ws.on('error', () => {
      clients.delete(ws);
      updateBroadcasterCount();
      if (clients.size === 0) {
        if (broadcaster) broadcaster.updateCodec('mjpeg');
      } else {
        reevaluateCodec();
      }
    });
  });

  broadcaster.on('frame', (frame) => broadcastBinary(0x00, frame));
  broadcaster.on('frame:h264', (frame) => broadcastBinary(0x01, frame));

  broadcaster.on('codecConfig', ({ sps, pps }) => {
    console.log('[signaling] Broadcasting H.264 codec config');
    const spsArr = Array.from(new Uint8Array(sps));
    const ppsArr = Array.from(new Uint8Array(pps));
    for (const [ws] of clients) {
      sendJSON(ws, { type: 'codecConfig', sps: spsArr, pps: ppsArr });
    }
  });

  setInterval(() => {
    let swept = 0;
    for (const [ws] of clients) {
      if (ws.readyState !== 1) { clients.delete(ws); swept++; }
    }
    if (swept > 0) {
      console.log(`[signaling] Cleaned ${swept} stale client(s)`);
      updateBroadcasterCount();
      if (clients.size > 0) reevaluateCodec();
    }
    if (clients.size > 0) {
      console.log(`[signaling] Clients: ${clients.size}`);
    }
  }, 15000);
}

module.exports = { setupSignaling };
