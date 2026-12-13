const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB chunks for fast LAN throughput + fine-grained resume
const TRANSFER_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function sanitizeFileName(name) {
  const base = path.basename(String(name || 'file')).replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_');
  return base || 'file';
}

function encodeContentDisposition(fileName) {
  const fallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '\\"');
  const encoded = encodeURIComponent(fileName).replace(/['()]/g, escape).replace(/\*/g, '%2A');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

class TransferManager {
  constructor(storageDir) {
    this.storageDir = storageDir;
    this.transfers = new Map();
    this.activeWrites = new Set();
  }

  async init() {
    await fsp.mkdir(this.storageDir, { recursive: true });
    await this.loadFromDisk();
    await this.cleanupExpired();
  }

  metaPath(id) {
    return path.join(this.storageDir, `${id}.json`);
  }

  dataPath(id) {
    return path.join(this.storageDir, `${id}.part`);
  }

  async saveMeta(meta) {
    const serializable = {
      id: meta.id,
      fileName: meta.fileName,
      size: meta.size,
      mimeType: meta.mimeType,
      fingerprint: meta.fingerprint,
      senderId: meta.senderId,
      senderName: meta.senderName,
      targetId: meta.targetId,
      targetName: meta.targetName,
      receivedBytes: meta.receivedBytes,
      status: meta.status,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      completedAt: meta.completedAt || null,
    };
    await fsp.writeFile(this.metaPath(meta.id), JSON.stringify(serializable, null, 2));
  }

  async loadFromDisk() {
    const entries = await fsp.readdir(this.storageDir).catch(() => []);
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const fullPath = path.join(this.storageDir, entry);
      try {
        const raw = await fsp.readFile(fullPath, 'utf8');
        const meta = JSON.parse(raw);
        if (!meta || !meta.id) continue;

        const partFile = this.dataPath(meta.id);
        let actualSize = 0;
        try {
          const stat = await fsp.stat(partFile);
          actualSize = stat.size;
        } catch {
          actualSize = 0;
        }

        if (actualSize > meta.size) {
          actualSize = meta.size;
          await fsp.truncate(partFile, meta.size).catch(() => {});
        }

        meta.receivedBytes = actualSize;
        if (meta.size === 0 || actualSize >= meta.size) {
          meta.status = 'ready';
        } else if (meta.status === 'uploading') {
          // Server restarted mid-upload; mark paused so sender can seamlessly resume
          meta.status = 'paused';
        }
        meta.speedBps = 0;
        this.transfers.set(meta.id, meta);
      } catch {
        // Ignore corrupt metadata files
      }
    }
  }

  async cleanupExpired() {
    const now = Date.now();
    for (const [id, meta] of this.transfers.entries()) {
      if (now - (meta.updatedAt || meta.createdAt || 0) > TRANSFER_TTL_MS) {
        await this.deleteTransfer(id);
      }
    }
  }

  toPublicSummary(meta) {
    const progress = meta.size === 0 ? 100 : Math.min(100, (meta.receivedBytes / meta.size) * 100);
    return {
      id: meta.id,
      fileName: meta.fileName,
      size: meta.size,
      mimeType: meta.mimeType,
      fingerprint: meta.fingerprint,
      senderId: meta.senderId,
      senderName: meta.senderName,
      targetId: meta.targetId,
      targetName: meta.targetName,
      receivedBytes: meta.receivedBytes,
      progress: Number(progress.toFixed(2)),
      speedBps: meta.speedBps || 0,
      status: meta.status,
      chunkSize: CHUNK_SIZE,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      completedAt: meta.completedAt || null,
      downloadUrl: meta.status === 'ready' ? `/api/transfers/${meta.id}/download` : null,
    };
  }

  getForDevice(deviceId) {
    const list = [];
    for (const meta of this.transfers.values()) {
      if (meta.senderId === deviceId || meta.targetId === deviceId) {
        list.push(this.toPublicSummary(meta));
      }
    }
    list.sort((a, b) => b.createdAt - a.createdAt);
    return list;
  }

  getTransfer(id) {
    return this.transfers.get(id) || null;
  }

  /**
   * Finds an existing incomplete transfer matching explicit transferId or file fingerprint + target.
   */
  findResumable({ resumeTransferId, fingerprint, targetId, targetName }) {
    if (resumeTransferId && this.transfers.has(resumeTransferId)) {
      const existing = this.transfers.get(resumeTransferId);
      if (
        existing.fingerprint === fingerprint &&
        existing.status !== 'cancelled' &&
        existing.status !== 'ready'
      ) {
        return existing;
      }
    }

    for (const meta of this.transfers.values()) {
      if (meta.status === 'ready' || meta.status === 'cancelled') continue;
      if (meta.fingerprint !== fingerprint) continue;
      if (meta.targetId === targetId || (targetName && meta.targetName === targetName)) {
        return meta;
      }
    }
    return null;
  }

  async initTransfer({
    fileName,
    size,
    mimeType,
    fingerprint,
    senderId,
    senderName,
    targetId,
    targetName,
    resumeTransferId,
  }) {
    const safeName = sanitizeFileName(fileName);
    const totalSize = Number(size);
    if (!Number.isFinite(totalSize) || totalSize < 0) {
      throw new Error('Invalid file size');
    }

    const existing = this.findResumable({
      resumeTransferId,
      fingerprint,
      targetId,
      targetName,
    });

    if (existing) {
      const partFile = this.dataPath(existing.id);
      let diskBytes = 0;
      try {
        const stat = await fsp.stat(partFile);
        diskBytes = Math.min(stat.size, existing.size);
      } catch {
        diskBytes = 0;
      }

      existing.receivedBytes = diskBytes;
      existing.senderId = senderId;
      existing.senderName = senderName;
      existing.targetId = targetId;
      existing.targetName = targetName;
      existing.status = totalSize === 0 || diskBytes >= totalSize ? 'ready' : 'uploading';
      existing.updatedAt = Date.now();
      existing.speedBps = 0;
      existing._lastSampleTime = Date.now();
      existing._lastSampleBytes = diskBytes;
      await this.saveMeta(existing);

      return {
        resumed: diskBytes > 0,
        transfer: this.toPublicSummary(existing),
      };
    }

    const id = crypto.randomBytes(12).toString('hex');
    const now = Date.now();
    const meta = {
      id,
      fileName: safeName,
      size: totalSize,
      mimeType: mimeType || 'application/octet-stream',
      fingerprint: String(fingerprint || `${safeName}::${totalSize}`),
      senderId,
      senderName,
      targetId,
      targetName,
      receivedBytes: 0,
      status: totalSize === 0 ? 'ready' : 'uploading',
      speedBps: 0,
      createdAt: now,
      updatedAt: now,
      completedAt: totalSize === 0 ? now : null,
      _lastSampleTime: now,
      _lastSampleBytes: 0,
    };

    // Create empty .part file immediately so Range/stat always works
    await fsp.writeFile(this.dataPath(id), Buffer.alloc(0));
    await this.saveMeta(meta);
    this.transfers.set(id, meta);

    return {
      resumed: false,
      transfer: this.toPublicSummary(meta),
    };
  }

  async writeChunk(id, offset, chunkBuffer) {
    const meta = this.transfers.get(id);
    if (!meta) {
      const err = new Error('Transfer not found');
      err.statusCode = 404;
      throw err;
    }

    if (meta.status === 'cancelled') {
      const err = new Error('Transfer was cancelled');
      err.statusCode = 410;
      throw err;
    }

    if (meta.status === 'ready') {
      return { transfer: this.toPublicSummary(meta), alreadyComplete: true };
    }

    if (this.activeWrites.has(id)) {
      const err = new Error('Concurrent chunk write rejected');
      err.statusCode = 409;
      err.expectedOffset = meta.receivedBytes;
      throw err;
    }

    if (!Number.isInteger(offset) || offset < 0 || offset !== meta.receivedBytes) {
      const err = new Error(`Offset mismatch: expected ${meta.receivedBytes}, got ${offset}`);
      err.statusCode = 409;
      err.expectedOffset = meta.receivedBytes;
      throw err;
    }

    if (offset + chunkBuffer.length > meta.size) {
      const err = new Error('Chunk exceeds declared file size');
      err.statusCode = 400;
      throw err;
    }

    this.activeWrites.add(id);
    try {
      await fsp.appendFile(this.dataPath(id), chunkBuffer);
      meta.receivedBytes += chunkBuffer.length;
      meta.status = meta.receivedBytes >= meta.size ? 'ready' : 'uploading';

      const now = Date.now();
      meta.updatedAt = now;

      const elapsedMs = now - (meta._lastSampleTime || now);
      if (elapsedMs >= 350) {
        const deltaBytes = meta.receivedBytes - (meta._lastSampleBytes || 0);
        const instantBps = (deltaBytes * 1000) / elapsedMs;
        meta.speedBps = meta.speedBps ? Math.round(meta.speedBps * 0.4 + instantBps * 0.6) : Math.round(instantBps);
        meta._lastSampleTime = now;
        meta._lastSampleBytes = meta.receivedBytes;
      }

      if (meta.status === 'ready') {
        meta.completedAt = now;
        meta.speedBps = 0;
        await this.saveMeta(meta);
      } else if (meta.receivedBytes % (CHUNK_SIZE * 5) < chunkBuffer.length) {
        // Periodically checkpoint metadata without hammering disk on every chunk
        await this.saveMeta(meta);
      }

      return { transfer: this.toPublicSummary(meta), alreadyComplete: false };
    } finally {
      this.activeWrites.delete(id);
    }
  }

  async setStatus(id, status) {
    const meta = this.transfers.get(id);
    if (!meta) return null;
    if (meta.status === 'ready') return this.toPublicSummary(meta);

    meta.status = status;
    meta.speedBps = 0;
    meta.updatedAt = Date.now();
    await this.saveMeta(meta);
    return this.toPublicSummary(meta);
  }

  async deleteTransfer(id) {
    const meta = this.transfers.get(id);
    this.transfers.delete(id);
    await fsp.unlink(this.metaPath(id)).catch(() => {});
    await fsp.unlink(this.dataPath(id)).catch(() => {});
    return meta || null;
  }

  /**
   * Streams the completed transfer file with HTTP Range (206) support.
   */
  async streamDownload(id, req, res) {
    const meta = this.transfers.get(id);
    if (!meta || meta.status !== 'ready') {
      res.status(404).json({ error: 'File not available for download' });
      return;
    }

    const filePath = this.dataPath(id);
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      res.status(404).json({ error: 'File missing on server' });
      return;
    }

    const fileSize = stat.size;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', meta.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', encodeContentDisposition(meta.fileName));

    if (fileSize === 0) {
      res.setHeader('Content-Length', '0');
      res.status(200).end();
      return;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }

      let start = match[1] ? parseInt(match[1], 10) : 0;
      let end = match[2] ? parseInt(match[2], 10) : fileSize - 1;

      if (!match[1] && match[2]) {
        // Suffix byte range: bytes=-N
        const suffixLength = parseInt(match[2], 10);
        start = Math.max(0, fileSize - suffixLength);
        end = fileSize - 1;
      }

      if (start >= fileSize || end >= fileSize || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', String(end - start + 1));

      const stream = fs.createReadStream(filePath, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.destroy();
      });
      stream.pipe(res);
      return;
    }

    res.status(200);
    res.setHeader('Content-Length', String(fileSize));
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
  }
}

module.exports = {
  TransferManager,
  CHUNK_SIZE,
};
