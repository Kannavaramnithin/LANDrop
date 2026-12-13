const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const { getLanAddresses, isHostRequest, generateQrSvg } = require('./src/network');
const { generateDeviceName, detectDeviceMeta } = require('./src/names');
const { TransferManager, CHUNK_SIZE } = require('./src/transfers');

const PORT = Number(process.env.PORT) || 3000;
const TRANSFER_DIR = path.join(__dirname, '.transfers');
const MAX_CHAT_HISTORY = 100;
const MAX_CLIPBOARD_HISTORY = 10;

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 15000,
  pingTimeout: 20000,
});

const transferManager = new TransferManager(TRANSFER_DIR);

// In-memory live state
const devices = new Map(); // deviceId -> { id, socketId, name, kind, osLabel, isHost, joinedAt }
const chatHistory = [];
let sharedClipboard = {
  text: '',
  updatedBy: null,
  updatedById: null,
  updatedAt: null,
};
const clipboardHistory = [];
const lastEmitAt = new Map(); // transferId -> timestamp

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function getPublicDeviceList() {
  return Array.from(devices.values())
    .map(({ id, name, kind, osLabel, isHost, joinedAt }) => ({
      id,
      name,
      kind,
      osLabel,
      isHost,
      joinedAt,
    }))
    .sort((a, b) => a.joinedAt - b.joinedAt);
}

function broadcastDeviceList() {
  io.emit('devices:list', getPublicDeviceList());
}

function emitTransferToParticipants(transfer, eventName = 'transfer:update', force = false) {
  if (!transfer) return;
  const now = Date.now();
  const prev = lastEmitAt.get(transfer.id) || 0;
  if (!force && transfer.status === 'uploading' && now - prev < 120) {
    return;
  }
  lastEmitAt.set(transfer.id, now);

  io.to(`device:${transfer.senderId}`).emit(eventName, transfer);
  if (transfer.targetId && transfer.targetId !== transfer.senderId) {
    io.to(`device:${transfer.targetId}`).emit(eventName, transfer);
  }
}

// --- API Routes ---

app.get('/api/host-info', async (req, res) => {
  try {
    const hostHeader = req.get('host') || '';
    const hostname = (req.hostname || '').toLowerCase();
    const isLocalOrLanHost =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);

    const isCloudHosted = Boolean(process.env.RENDER) || (hostHeader && !isLocalOrLanHost);

    if (isCloudHosted) {
      const proto = req.headers['x-forwarded-proto']?.split(',')[0]?.trim() || req.protocol || 'https';
      const joinUrl = `${proto}://${hostHeader}`;
      const qrSvg = await generateQrSvg(joinUrl);
      return res.json({
        isHost: false,
        port: PORT,
        selectedIp: hostname,
        joinUrl,
        addresses: [],
        qrSvg,
        chunkSize: CHUNK_SIZE,
      });
    }

    const addresses = getLanAddresses();
    const requestedIp = typeof req.query.ip === 'string' ? req.query.ip : '';
    const matched = addresses.find((a) => a.address === requestedIp);
    const selectedIp = matched ? matched.address : addresses[0]?.address || 'localhost';
    const joinUrl = `http://${selectedIp}:${PORT}`;
    const qrSvg = await generateQrSvg(joinUrl);
    const isHost = isHostRequest(req.hostname, req.socket.remoteAddress, addresses);

    return res.json({
      isHost,
      port: PORT,
      selectedIp,
      joinUrl,
      addresses,
      qrSvg,
      chunkSize: CHUNK_SIZE,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to get host info' });
  }
});

app.post('/api/transfers/init', async (req, res) => {
  try {
    const {
      fileName,
      size,
      mimeType,
      fingerprint,
      senderId,
      targetId,
      resumeTransferId,
    } = req.body || {};

    if (!senderId || !targetId || !fileName) {
      return res.status(400).json({ error: 'Missing required transfer fields' });
    }

    const sender = devices.get(senderId);
    const target = devices.get(targetId);

    const result = await transferManager.initTransfer({
      fileName,
      size,
      mimeType,
      fingerprint,
      senderId,
      senderName: sender?.name || req.body.senderName || 'Unknown Device',
      targetId,
      targetName: target?.name || req.body.targetName || 'Unknown Device',
      resumeTransferId,
    });

    emitTransferToParticipants(result.transfer, 'transfer:update', true);
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Could not initialize transfer' });
  }
});

app.put(
  '/api/transfers/:id/chunk',
  express.raw({ type: 'application/octet-stream', limit: '4mb' }),
  async (req, res) => {
    try {
      const offset = Number(req.headers['x-offset']);
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const result = await transferManager.writeChunk(req.params.id, offset, buffer);
      const isFinal = result.transfer.status === 'ready';

      emitTransferToParticipants(result.transfer, 'transfer:update', isFinal);
      return res.json(result);
    } catch (err) {
      const status = err.statusCode || 500;
      return res.status(status).json({
        error: err.message || 'Chunk upload failed',
        expectedOffset: err.expectedOffset,
      });
    }
  }
);

app.post('/api/transfers/:id/pause', async (req, res) => {
  const summary = await transferManager.setStatus(req.params.id, 'paused');
  if (!summary) return res.status(404).json({ error: 'Transfer not found' });
  emitTransferToParticipants(summary, 'transfer:update', true);
  return res.json({ transfer: summary });
});

app.delete('/api/transfers/:id', async (req, res) => {
  const removed = await transferManager.deleteTransfer(req.params.id);
  if (!removed) return res.status(404).json({ error: 'Transfer not found' });

  lastEmitAt.delete(removed.id);
  io.to(`device:${removed.senderId}`).emit('transfer:removed', { id: removed.id });
  if (removed.targetId && removed.targetId !== removed.senderId) {
    io.to(`device:${removed.targetId}`).emit('transfer:removed', { id: removed.id });
  }
  return res.json({ ok: true, id: removed.id });
});

app.get('/api/transfers/:id/download', async (req, res) => {
  await transferManager.streamDownload(req.params.id, req, res);
});

// --- Socket.IO Real-Time Layer ---

io.on('connection', (socket) => {
  let currentDeviceId = null;

  socket.on('device:register', (payload = {}, ack) => {
    const requestedId =
      typeof payload.deviceId === 'string' && payload.deviceId.trim()
        ? payload.deviceId.trim().slice(0, 64)
        : crypto.randomUUID();

    const existingNames = new Set(
      Array.from(devices.values())
        .filter((d) => d.id !== requestedId)
        .map((d) => d.name)
    );

    const existingDevice = devices.get(requestedId);
    let assignedName = existingDevice?.name;

    if (!assignedName && typeof payload.preferredName === 'string') {
      const candidate = payload.preferredName.trim().slice(0, 32);
      if (candidate && !existingNames.has(candidate)) {
        assignedName = candidate;
      }
    }

    if (!assignedName) {
      assignedName = generateDeviceName(existingNames);
    }

    const userAgent = socket.handshake.headers['user-agent'] || '';
    const { kind, osLabel } = detectDeviceMeta(userAgent);
    const addresses = getLanAddresses();
    const hostHeader = (socket.handshake.headers.host || '').split(':')[0];
    const isHost = isHostRequest(hostHeader, socket.handshake.address, addresses);

    const device = {
      id: requestedId,
      socketId: socket.id,
      name: assignedName,
      kind,
      osLabel,
      isHost,
      joinedAt: existingDevice?.joinedAt || Date.now(),
    };

    currentDeviceId = requestedId;
    devices.set(requestedId, device);
    socket.join(`device:${requestedId}`);

    const snapshot = {
      me: {
        id: device.id,
        name: device.name,
        kind: device.kind,
        osLabel: device.osLabel,
        isHost: device.isHost,
      },
      devices: getPublicDeviceList(),
      chatHistory,
      clipboard: sharedClipboard,
      clipboardHistory,
      transfers: transferManager.getForDevice(requestedId),
    };

    if (typeof ack === 'function') ack(snapshot);
    broadcastDeviceList();
  });

  socket.on('device:rename', (payload = {}, ack) => {
    if (!currentDeviceId || !devices.has(currentDeviceId)) return;
    const device = devices.get(currentDeviceId);
    const existingNames = new Set(
      Array.from(devices.values())
        .filter((d) => d.id !== currentDeviceId)
        .map((d) => d.name)
    );

    let nextName = '';
    if (payload.randomize) {
      nextName = generateDeviceName(existingNames);
    } else if (typeof payload.name === 'string') {
      nextName = payload.name.trim().slice(0, 32);
    }

    if (!nextName) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Name cannot be empty' });
      return;
    }

    if (existingNames.has(nextName)) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Name already in use nearby' });
      return;
    }

    device.name = nextName;
    broadcastDeviceList();
    if (typeof ack === 'function') ack({ ok: true, name: nextName });
  });

  socket.on('chat:send', (payload = {}, ack) => {
    if (!currentDeviceId || !devices.has(currentDeviceId)) return;
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!text) return;

    const sender = devices.get(currentDeviceId);
    const message = {
      id: crypto.randomUUID(),
      senderId: sender.id,
      senderName: sender.name,
      text: text.slice(0, 2000),
      timestamp: Date.now(),
    };

    chatHistory.push(message);
    if (chatHistory.length > MAX_CHAT_HISTORY) {
      chatHistory.shift();
    }

    io.emit('chat:message', message);
    if (typeof ack === 'function') ack({ ok: true, id: message.id });
  });

  socket.on('clipboard:update', (payload = {}, ack) => {
    if (!currentDeviceId || !devices.has(currentDeviceId)) return;
    const text = typeof payload.text === 'string' ? payload.text.slice(0, 100000) : '';
    const sender = devices.get(currentDeviceId);

    sharedClipboard = {
      text,
      updatedBy: sender.name,
      updatedById: sender.id,
      updatedAt: Date.now(),
    };

    if (text.trim()) {
      const existingIdx = clipboardHistory.findIndex((item) => item.text === text);
      if (existingIdx !== -1) clipboardHistory.splice(existingIdx, 1);
      clipboardHistory.unshift({ ...sharedClipboard });
      if (clipboardHistory.length > MAX_CLIPBOARD_HISTORY) {
        clipboardHistory.pop();
      }
    }

    io.emit('clipboard:sync', {
      clipboard: sharedClipboard,
      clipboardHistory,
    });
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('disconnect', () => {
    if (!currentDeviceId) return;
    const device = devices.get(currentDeviceId);
    if (device && device.socketId === socket.id) {
      devices.delete(currentDeviceId);
      broadcastDeviceList();
    }
  });
});

async function start() {
  await transferManager.init();
  setInterval(() => {
    transferManager.cleanupExpired().catch(() => {});
  }, 60 * 60 * 1000);

  server.listen(PORT, '0.0.0.0', () => {
    const addresses = getLanAddresses();
    console.log('\n========================================');
    console.log('  LAN Drop is running (offline-ready)');
    console.log('========================================');
    console.log(`  Local:   http://localhost:${PORT}`);
    if (addresses.length > 0) {
      for (const addr of addresses) {
        console.log(`  Network: http://${addr.address}:${PORT}  (${addr.name})`);
      }
    } else {
      console.log('  Network: No active external IPv4 interface detected');
    }
    console.log('========================================\n');
  });
}

start().catch((err) => {
  console.error('Failed to start LAN Drop server:', err);
  process.exit(1);
});
