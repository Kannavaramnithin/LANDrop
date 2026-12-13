(() => {
  'use strict';

  const STORAGE_ID_KEY = 'lan_drop_device_id';
  const STORAGE_NAME_KEY = 'lan_drop_device_name';
  const STORAGE_AUTOSAVE_KEY = 'lan_drop_autosave';

  function makeUuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function getOrCreateDeviceId() {
    let id = sessionStorage.getItem(STORAGE_ID_KEY);
    if (!id) {
      id = makeUuid();
      sessionStorage.setItem(STORAGE_ID_KEY, id);
    }
    return id;
  }

  const state = {
    deviceId: getOrCreateDeviceId(),
    me: null,
    devices: [],
    transfers: new Map(),
    uploadJobs: new Map(), // transferId -> { file, paused, cancelled, running }
    autoDownloadedIds: new Set(),
    chatHistory: [],
    clipboard: { text: '', updatedBy: null, updatedAt: null },
    clipboardHistory: [],
    hostInfo: null,
    hostQrHiddenByUser: false,
    pendingTargetDevice: null,
    pendingResumeTransfer: null,
    activeMobileTab: 'devices',
    unreadChat: 0,
    dragDepth: 0,
  };

  // --- DOM Elements ---
  const els = {
    connectionPill: document.getElementById('connectionPill'),
    connectionLabel: document.getElementById('connectionLabel'),
    myDeviceName: document.getElementById('myDeviceName'),
    editNameBtn: document.getElementById('editNameBtn'),
    randomNameBtn: document.getElementById('randomNameBtn'),
    toggleQrModalBtn: document.getElementById('toggleQrModalBtn'),

    hostQrCard: document.getElementById('hostQrCard'),
    hideHostQrBtn: document.getElementById('hideHostQrBtn'),
    hostQrSvg: document.getElementById('hostQrSvg'),
    ipSelect: document.getElementById('ipSelect'),
    hostJoinUrl: document.getElementById('hostJoinUrl'),
    copyJoinUrlBtn: document.getElementById('copyJoinUrlBtn'),

    devicesGrid: document.getElementById('devicesGrid'),
    deviceCountBadge: document.getElementById('deviceCountBadge'),
    emptyDevicesState: document.getElementById('emptyDevicesState'),

    transfersList: document.getElementById('transfersList'),
    transferCountBadge: document.getElementById('transferCountBadge'),
    emptyTransfersState: document.getElementById('emptyTransfersState'),
    autoDownloadToggle: document.getElementById('autoDownloadToggle'),

    chatMessages: document.getElementById('chatMessages'),
    chatForm: document.getElementById('chatForm'),
    chatInput: document.getElementById('chatInput'),

    clipboardMeta: document.getElementById('clipboardMeta'),
    clipboardInput: document.getElementById('clipboardInput'),
    pasteClipBtn: document.getElementById('pasteClipBtn'),
    copyClipBtn: document.getElementById('copyClipBtn'),
    syncClipBtn: document.getElementById('syncClipBtn'),
    clearClipBtn: document.getElementById('clearClipBtn'),
    clipboardHistoryWrap: document.getElementById('clipboardHistoryWrap'),
    clipboardHistoryList: document.getElementById('clipboardHistoryList'),

    sendFileInput: document.getElementById('sendFileInput'),
    resumeFileInput: document.getElementById('resumeFileInput'),

    qrModal: document.getElementById('qrModal'),
    closeQrModalBtn: document.getElementById('closeQrModalBtn'),
    modalQrSvg: document.getElementById('modalQrSvg'),
    modalIpSelect: document.getElementById('modalIpSelect'),
    modalJoinUrl: document.getElementById('modalJoinUrl'),
    modalCopyUrlBtn: document.getElementById('modalCopyUrlBtn'),

    renameModal: document.getElementById('renameModal'),
    closeRenameModalBtn: document.getElementById('closeRenameModalBtn'),
    cancelRenameBtn: document.getElementById('cancelRenameBtn'),
    renameForm: document.getElementById('renameForm'),
    renameInput: document.getElementById('renameInput'),

    mobileNavBtns: document.querySelectorAll('.mobile-nav-btn'),
    mobilePanels: {
      devices: document.getElementById('panelDevices'),
      transfers: document.getElementById('panelTransfers'),
      chat: document.getElementById('panelChat'),
      clipboard: document.getElementById('panelClipboard'),
    },
    mobileTransferBadge: document.getElementById('mobileTransferBadge'),
    mobileChatBadge: document.getElementById('mobileChatBadge'),
    toastContainer: document.getElementById('toastContainer'),
  };

  // Restore auto-download preference
  const savedAutoSave = localStorage.getItem(STORAGE_AUTOSAVE_KEY);
  if (savedAutoSave !== null) {
    els.autoDownloadToggle.checked = savedAutoSave === 'true';
  }
  els.autoDownloadToggle.addEventListener('change', () => {
    localStorage.setItem(STORAGE_AUTOSAVE_KEY, String(els.autoDownloadToggle.checked));
  });

  // --- Utilities ---
  function showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3200);
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const val = bytes / Math.pow(1024, idx);
    return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
  }

  function formatSpeed(bps) {
    if (!bps || bps <= 0) return '';
    return `${formatBytes(bps)}/s`;
  }

  function formatEta(remainingBytes, bps) {
    if (!bps || bps <= 0 || remainingBytes <= 0) return '';
    const secs = Math.ceil(remainingBytes / bps);
    if (secs < 60) return `${secs}s left`;
    const mins = Math.floor(secs / 60);
    const remSecs = secs % 60;
    return `${mins}m ${remSecs}s left`;
  }

  function formatTime(ts) {
    if (!ts) return '';
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  async function copyText(text) {
    if (!text) return false;
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  function deviceIconSvg(kind) {
    if (kind === 'mobile') {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <rect x="6" y="2" width="12" height="20" rx="2.5" />
        <line x1="12" y1="18" x2="12.01" y2="18" />
      </svg>`;
    }
    if (kind === 'tablet') {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <rect x="4" y="3" width="16" height="18" rx="2" />
        <line x1="12" y1="17.5" x2="12.01" y2="17.5" />
      </svg>`;
    }
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="2" y="4" width="20" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </svg>`;
  }

  function getFileFingerprint(file) {
    return `${file.name}::${file.size}::${file.lastModified}`;
  }

  // --- Host Info & QR Rendering ---
  async function loadHostInfo(selectedIp = '') {
    try {
      const qs = selectedIp ? `?ip=${encodeURIComponent(selectedIp)}` : '';
      const res = await fetch(`/api/host-info${qs}`);
      if (!res.ok) return;
      const info = await res.json();
      state.hostInfo = info;
      renderHostInfo();
    } catch {
      // Ignore transient fetch failure
    }
  }

  function populateIpSelect(selectEl, addresses, selectedIp) {
    selectEl.innerHTML = '';
    if (!addresses || addresses.length <= 1) {
      selectEl.classList.add('hidden');
      return;
    }
    selectEl.classList.remove('hidden');
    for (const addr of addresses) {
      const opt = document.createElement('option');
      opt.value = addr.address;
      opt.textContent = `${addr.address} (${addr.name})`;
      opt.selected = addr.address === selectedIp;
      selectEl.appendChild(opt);
    }
  }

  function renderHostInfo() {
    const info = state.hostInfo;
    if (!info) return;

    els.hostQrSvg.innerHTML = info.qrSvg;
    els.modalQrSvg.innerHTML = info.qrSvg;
    els.hostJoinUrl.textContent = info.joinUrl;
    els.modalJoinUrl.textContent = info.joinUrl;

    populateIpSelect(els.ipSelect, info.addresses, info.selectedIp);
    populateIpSelect(els.modalIpSelect, info.addresses, info.selectedIp);

    if (info.isHost && !state.hostQrHiddenByUser) {
      els.hostQrCard.classList.remove('hidden');
    } else {
      els.hostQrCard.classList.add('hidden');
    }
  }

  els.ipSelect.addEventListener('change', (e) => loadHostInfo(e.target.value));
  els.modalIpSelect.addEventListener('change', (e) => loadHostInfo(e.target.value));

  els.hideHostQrBtn.addEventListener('click', () => {
    state.hostQrHiddenByUser = true;
    els.hostQrCard.classList.add('hidden');
  });

  els.toggleQrModalBtn.addEventListener('click', () => {
    loadHostInfo(state.hostInfo?.selectedIp || '');
    els.qrModal.classList.remove('hidden');
  });

  els.closeQrModalBtn.addEventListener('click', () => {
    els.qrModal.classList.add('hidden');
  });

  els.qrModal.addEventListener('click', (e) => {
    if (e.target === els.qrModal) els.qrModal.classList.add('hidden');
  });

  async function handleCopyJoinUrl() {
    if (!state.hostInfo) return;
    const ok = await copyText(state.hostInfo.joinUrl);
    showToast(ok ? 'Join URL copied' : 'Select and copy the URL manually');
  }

  els.copyJoinUrlBtn.addEventListener('click', handleCopyJoinUrl);
  els.modalCopyUrlBtn.addEventListener('click', handleCopyJoinUrl);

  // --- Nearby Devices Rendering & Drag/Drop ---
  function renderDevices() {
    const myId = state.me?.id;
    const peers = state.devices.filter((d) => d.id !== myId);

    els.deviceCountBadge.textContent = String(peers.length);
    els.devicesGrid.innerHTML = '';

    if (peers.length === 0) {
      els.emptyDevicesState.classList.remove('hidden');
      return;
    }
    els.emptyDevicesState.classList.add('hidden');

    for (const peer of peers) {
      const card = document.createElement('div');
      card.className = 'device-card';
      card.tabIndex = 0;
      card.dataset.deviceId = peer.id;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `Send file to ${peer.name}`);

      card.innerHTML = `
        <div class="device-card-top">
          <div class="device-icon">${deviceIconSvg(peer.kind)}</div>
          <div class="device-info">
            <div class="device-name"></div>
            <div class="device-meta">
              <span class="device-os"></span>
              ${peer.isHost ? '<span class="host-tag">Host</span>' : ''}
            </div>
          </div>
        </div>
        <div class="device-drop-hint">Drop file here or tap to send</div>
      `;
      card.querySelector('.device-name').textContent = peer.name;
      card.querySelector('.device-os').textContent = peer.osLabel || 'Device';

      card.addEventListener('click', () => {
        state.pendingTargetDevice = peer;
        els.sendFileInput.value = '';
        els.sendFileInput.click();
      });

      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          card.click();
        }
      });

      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        card.classList.add('is-drop-target');
      });

      card.addEventListener('dragleave', (e) => {
        if (!card.contains(e.relatedTarget)) {
          card.classList.remove('is-drop-target');
        }
      });

      card.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearGlobalDragHighlight();
        card.classList.remove('is-drop-target');
        const files = Array.from(e.dataTransfer?.files || []);
        if (files.length > 0) {
          enqueueFilesForTarget(files, peer);
        }
      });

      els.devicesGrid.appendChild(card);
    }
  }

  function setGlobalDragHighlight(active) {
    const cards = els.devicesGrid.querySelectorAll('.device-card');
    cards.forEach((c) => {
      c.classList.toggle('file-dragging-anywhere', active);
      if (!active) c.classList.remove('is-drop-target');
    });
  }

  function clearGlobalDragHighlight() {
    state.dragDepth = 0;
    setGlobalDragHighlight(false);
  }

  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
      state.dragDepth += 1;
      setGlobalDragHighlight(true);
    }
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  window.addEventListener('dragleave', () => {
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) {
      setGlobalDragHighlight(false);
    }
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    clearGlobalDragHighlight();
  });

  els.sendFileInput.addEventListener('change', () => {
    const files = Array.from(els.sendFileInput.files || []);
    const target = state.pendingTargetDevice;
    state.pendingTargetDevice = null;
    if (files.length > 0 && target) {
      enqueueFilesForTarget(files, target);
    }
  });

  // --- Resumable Chunked File Transfers ---
  function enqueueFilesForTarget(files, targetDevice) {
    for (const file of files) {
      startOrResumeUpload(file, targetDevice, null);
    }
    if (window.innerWidth < 900) {
      switchMobileTab('transfers');
    }
  }

  async function startOrResumeUpload(file, targetDevice, resumeTransferId) {
    if (!state.me) {
      showToast('Wait for device connection before sending');
      return;
    }

    try {
      const initRes = await fetch('/api/transfers/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          fingerprint: getFileFingerprint(file),
          senderId: state.me.id,
          senderName: state.me.name,
          targetId: targetDevice.id,
          targetName: targetDevice.name,
          resumeTransferId,
        }),
      });

      const payload = await initRes.json();
      if (!initRes.ok) {
        showToast(payload.error || 'Failed to start transfer');
        return;
      }

      const { transfer, resumed } = payload;
      upsertTransfer(transfer);

      if (transfer.status === 'ready') {
        showToast(`"${transfer.fileName}" is ready for ${transfer.targetName}`);
        return;
      }

      if (resumed) {
        showToast(`Resuming "${transfer.fileName}" from ${formatBytes(transfer.receivedBytes)}`);
      } else {
        showToast(`Sending "${transfer.fileName}" to ${transfer.targetName}`);
      }

      const existingJob = state.uploadJobs.get(transfer.id);
      if (existingJob && existingJob.running) {
        return;
      }

      const job = {
        file,
        paused: false,
        cancelled: false,
        running: true,
      };
      state.uploadJobs.set(transfer.id, job);
      runChunkLoop(transfer, job);
    } catch (err) {
      showToast(`Transfer error: ${err.message || 'Network unreachable'}`);
    }
  }

  async function runChunkLoop(initialTransfer, job) {
    let offset = initialTransfer.receivedBytes || 0;
    const chunkSize = initialTransfer.chunkSize || 2 * 1024 * 1024;
    const totalSize = initialTransfer.size;
    let retries = 0;

    try {
      while (offset < totalSize) {
        if (job.paused || job.cancelled) {
          return;
        }

        const end = Math.min(totalSize, offset + chunkSize);
        const blob = job.file.slice(offset, end);

        try {
          const res = await fetch(`/api/transfers/${initialTransfer.id}/chunk`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/octet-stream',
              'x-offset': String(offset),
            },
            body: blob,
          });

          const data = await res.json().catch(() => ({}));

          if (res.status === 409 && typeof data.expectedOffset === 'number') {
            offset = data.expectedOffset;
            retries = 0;
            continue;
          }

          if (res.status === 410 || res.status === 404) {
            job.cancelled = true;
            return;
          }

          if (!res.ok) {
            throw new Error(data.error || `HTTP ${res.status}`);
          }

          retries = 0;
          if (data.transfer) {
            upsertTransfer(data.transfer);
            offset = data.transfer.receivedBytes;
            if (data.transfer.status === 'ready') {
              showToast(`Sent "${data.transfer.fileName}" to ${data.transfer.targetName}`);
              return;
            }
          } else {
            offset = end;
          }
        } catch (err) {
          if (job.paused || job.cancelled) return;
          retries += 1;
          if (retries > 5) {
            job.paused = true;
            await fetch(`/api/transfers/${initialTransfer.id}/pause`, { method: 'POST' }).catch(() => {});
            showToast(`Connection interrupted for "${initialTransfer.fileName}". Tap Resume when back online.`);
            return;
          }
          const delayMs = Math.min(8000, 1000 * Math.pow(2, retries - 1));
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    } finally {
      job.running = false;
    }
  }

  async function pauseTransfer(transferId) {
    const job = state.uploadJobs.get(transferId);
    if (job) job.paused = true;
    await fetch(`/api/transfers/${transferId}/pause`, { method: 'POST' }).catch(() => {});
  }

  function resumeTransfer(transfer) {
    const job = state.uploadJobs.get(transfer.id);
    if (job && job.file) {
      const target =
        state.devices.find((d) => d.id === transfer.targetId) ||
        { id: transfer.targetId, name: transfer.targetName };
      startOrResumeUpload(job.file, target, transfer.id);
      return;
    }

    state.pendingResumeTransfer = transfer;
    showToast(`Select "${transfer.fileName}" (${formatBytes(transfer.size)}) to resume`);
    els.resumeFileInput.value = '';
    els.resumeFileInput.click();
  }

  els.resumeFileInput.addEventListener('change', () => {
    const file = els.resumeFileInput.files?.[0];
    const transfer = state.pendingResumeTransfer;
    state.pendingResumeTransfer = null;
    if (!file || !transfer) return;

    if (file.name !== transfer.fileName || file.size !== transfer.size) {
      showToast(`Selected file does not match "${transfer.fileName}" (${formatBytes(transfer.size)})`);
      return;
    }

    const target =
      state.devices.find((d) => d.id === transfer.targetId) ||
      { id: transfer.targetId, name: transfer.targetName };
    startOrResumeUpload(file, target, transfer.id);
  });

  async function cancelOrRemoveTransfer(transferId) {
    const job = state.uploadJobs.get(transferId);
    if (job) job.cancelled = true;
    state.uploadJobs.delete(transferId);
    await fetch(`/api/transfers/${transferId}`, { method: 'DELETE' }).catch(() => {});
    state.transfers.delete(transferId);
    renderTransfers();
  }

  function triggerBrowserDownload(url, fileName) {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName || '';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function upsertTransfer(transfer) {
    if (!transfer || !transfer.id) return;
    state.transfers.set(transfer.id, transfer);

    const isReceiver = state.me && transfer.targetId === state.me.id;
    if (
      isReceiver &&
      transfer.status === 'ready' &&
      transfer.downloadUrl &&
      els.autoDownloadToggle.checked &&
      !state.autoDownloadedIds.has(transfer.id)
    ) {
      state.autoDownloadedIds.add(transfer.id);
      showToast(`Received "${transfer.fileName}" from ${transfer.senderName}`);
      triggerBrowserDownload(transfer.downloadUrl, transfer.fileName);
    }

    renderTransfers();
  }

  function renderTransfers() {
    const list = Array.from(state.transfers.values()).sort((a, b) => b.createdAt - a.createdAt);
    els.transferCountBadge.textContent = String(list.length);

    const activeCount = list.filter((t) => t.status === 'uploading' || (t.status === 'ready' && t.targetId === state.me?.id)).length;
    if (activeCount > 0) {
      els.mobileTransferBadge.textContent = String(activeCount);
      els.mobileTransferBadge.classList.remove('hidden');
    } else {
      els.mobileTransferBadge.classList.add('hidden');
    }

    els.transfersList.innerHTML = '';
    if (list.length === 0) {
      els.emptyTransfersState.classList.remove('hidden');
      return;
    }
    els.emptyTransfersState.classList.add('hidden');

    for (const t of list) {
      const isSender = state.me && t.senderId === state.me.id;
      const item = document.createElement('div');
      item.className = 'transfer-item';

      const badgeClass =
        t.status === 'ready'
          ? 'badge-ready'
          : t.status === 'paused'
          ? 'badge-paused'
          : 'badge-uploading';
      const statusLabel =
        t.status === 'ready'
          ? isSender
            ? 'Sent'
            : 'Ready'
          : t.status === 'paused'
          ? 'Paused'
          : isSender
          ? 'Sending'
          : 'Receiving';

      const directionText = isSender
        ? `To ${t.targetName}`
        : `From ${t.senderName}`;

      const remaining = Math.max(0, t.size - t.receivedBytes);
      const speedText = t.status === 'uploading' ? formatSpeed(t.speedBps) : '';
      const etaText = t.status === 'uploading' ? formatEta(remaining, t.speedBps) : '';
      const statsParts = [
        `${formatBytes(t.receivedBytes)} / ${formatBytes(t.size)} (${Math.round(t.progress)}%)`,
        speedText,
        etaText,
      ].filter(Boolean);

      item.innerHTML = `
        <div class="transfer-top">
          <div class="transfer-title-wrap">
            <div class="transfer-filename"></div>
            <div class="transfer-sub"></div>
          </div>
          <span class="transfer-badge ${badgeClass}">${statusLabel}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill ${t.status}" style="width: ${t.progress}%"></div>
        </div>
        <div class="transfer-bottom">
          <span class="transfer-stats"></span>
          <div class="btn-row transfer-actions"></div>
        </div>
      `;

      item.querySelector('.transfer-filename').textContent = t.fileName;
      item.querySelector('.transfer-sub').textContent = directionText;
      item.querySelector('.transfer-stats').textContent = statsParts.join(' · ');

      const actionsEl = item.querySelector('.transfer-actions');

      if (isSender && t.status === 'uploading') {
        const pauseBtn = document.createElement('button');
        pauseBtn.type = 'button';
        pauseBtn.className = 'btn btn-secondary btn-sm';
        pauseBtn.textContent = 'Pause';
        pauseBtn.addEventListener('click', () => pauseTransfer(t.id));
        actionsEl.appendChild(pauseBtn);
      }

      if (isSender && t.status === 'paused') {
        const resumeBtn = document.createElement('button');
        resumeBtn.type = 'button';
        resumeBtn.className = 'btn btn-primary btn-sm';
        resumeBtn.textContent = 'Resume';
        resumeBtn.addEventListener('click', () => resumeTransfer(t));
        actionsEl.appendChild(resumeBtn);
      }

      if (t.status === 'ready' && t.downloadUrl) {
        const dlBtn = document.createElement('a');
        dlBtn.className = 'btn btn-primary btn-sm';
        dlBtn.href = t.downloadUrl;
        dlBtn.download = t.fileName;
        dlBtn.textContent = 'Download';
        actionsEl.appendChild(dlBtn);
      }

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-danger-ghost btn-sm';
      removeBtn.textContent = t.status === 'ready' ? 'Remove' : 'Cancel';
      removeBtn.addEventListener('click', () => cancelOrRemoveTransfer(t.id));
      actionsEl.appendChild(removeBtn);

      els.transfersList.appendChild(item);
    }
  }

  // --- Chat ---
  function renderChat() {
    els.chatMessages.innerHTML = '';
    if (state.chatHistory.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty';
      empty.textContent = 'No messages yet. Say hello to nearby devices!';
      els.chatMessages.appendChild(empty);
      return;
    }

    for (const msg of state.chatHistory) {
      const isMine = state.me && msg.senderId === state.me.id;
      const wrap = document.createElement('div');
      wrap.className = `chat-bubble-wrap${isMine ? ' mine' : ''}`;

      const meta = document.createElement('div');
      meta.className = 'chat-meta';
      meta.textContent = `${isMine ? 'You' : msg.senderName} · ${formatTime(msg.timestamp)}`;

      const bubble = document.createElement('div');
      bubble.className = 'chat-bubble';
      bubble.textContent = msg.text;

      wrap.appendChild(meta);
      wrap.appendChild(bubble);
      els.chatMessages.appendChild(wrap);
    }

    els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  }

  function updateChatBadge() {
    if (state.unreadChat > 0) {
      els.mobileChatBadge.textContent = String(state.unreadChat);
      els.mobileChatBadge.classList.remove('hidden');
    } else {
      els.mobileChatBadge.classList.add('hidden');
    }
  }

  els.chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.chatInput.value.trim();
    if (!text) return;
    socket.emit('chat:send', { text });
    els.chatInput.value = '';
    els.chatInput.focus();
  });

  // --- Shared Clipboard ---
  function renderClipboard() {
    const clip = state.clipboard || {};
    if (document.activeElement !== els.clipboardInput || els.clipboardInput.value === '') {
      els.clipboardInput.value = clip.text || '';
    } else if (clip.text !== undefined && clip.updatedById !== state.me?.id) {
      els.clipboardInput.value = clip.text;
    }

    if (clip.updatedBy) {
      els.clipboardMeta.textContent = `Last updated by ${
        clip.updatedById === state.me?.id ? 'You' : clip.updatedBy
      } at ${formatTime(clip.updatedAt)}`;
    } else {
      els.clipboardMeta.textContent = 'Paste text or links to share across devices';
    }

    const history = state.clipboardHistory || [];
    if (history.length === 0) {
      els.clipboardHistoryWrap.classList.add('hidden');
      els.clipboardHistoryList.innerHTML = '';
      return;
    }

    els.clipboardHistoryWrap.classList.remove('hidden');
    els.clipboardHistoryList.innerHTML = '';
    for (const entry of history) {
      const item = document.createElement('div');
      item.className = 'clip-history-item';
      item.title = 'Click to copy this snippet';

      const preview = document.createElement('span');
      preview.className = 'clip-history-preview';
      preview.textContent = entry.text.replace(/\s+/g, ' ').trim();

      const who = document.createElement('span');
      who.className = 'clip-history-who';
      who.textContent = entry.updatedBy || '';

      item.appendChild(preview);
      item.appendChild(who);
      item.addEventListener('click', async () => {
        const ok = await copyText(entry.text);
        els.clipboardInput.value = entry.text;
        showToast(ok ? 'Copied clip from history' : 'Loaded clip into editor');
      });

      els.clipboardHistoryList.appendChild(item);
    }
  }

  els.syncClipBtn.addEventListener('click', () => {
    socket.emit('clipboard:update', { text: els.clipboardInput.value }, () => {
      showToast('Shared clipboard updated for all devices');
    });
  });

  els.clearClipBtn.addEventListener('click', () => {
    els.clipboardInput.value = '';
    socket.emit('clipboard:update', { text: '' });
  });

  els.copyClipBtn.addEventListener('click', async () => {
    const ok = await copyText(els.clipboardInput.value);
    showToast(ok ? 'Copied to your device clipboard' : 'Nothing to copy or select manually');
  });

  els.pasteClipBtn.addEventListener('click', async () => {
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function' && window.isSecureContext) {
      try {
        const text = await navigator.clipboard.readText();
        els.clipboardInput.value = text;
        socket.emit('clipboard:update', { text });
        showToast('Pasted & shared to all devices');
        return;
      } catch {
        // Fall through
      }
    }
    els.clipboardInput.focus();
    showToast('Press Ctrl+V / long-press Paste inside the box, then tap Share');
  });

  // --- Identity Rename & Randomize ---
  els.randomNameBtn.addEventListener('click', () => {
    socket.emit('device:rename', { randomize: true }, (res) => {
      if (res?.ok) {
        state.me.name = res.name;
        sessionStorage.setItem(STORAGE_NAME_KEY, res.name);
        els.myDeviceName.textContent = res.name;
        showToast(`Renamed to ${res.name}`);
      }
    });
  });

  function openRenameModal() {
    els.renameInput.value = state.me?.name || '';
    els.renameModal.classList.remove('hidden');
    els.renameInput.focus();
    els.renameInput.select();
  }

  function closeRenameModal() {
    els.renameModal.classList.add('hidden');
  }

  els.editNameBtn.addEventListener('click', openRenameModal);
  els.closeRenameModalBtn.addEventListener('click', closeRenameModal);
  els.cancelRenameBtn.addEventListener('click', closeRenameModal);
  els.renameModal.addEventListener('click', (e) => {
    if (e.target === els.renameModal) closeRenameModal();
  });

  els.renameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = els.renameInput.value.trim();
    if (!name) return;
    socket.emit('device:rename', { name }, (res) => {
      if (!res?.ok) {
        showToast(res?.error || 'Could not rename device');
        return;
      }
      state.me.name = res.name;
      sessionStorage.setItem(STORAGE_NAME_KEY, res.name);
      els.myDeviceName.textContent = res.name;
      closeRenameModal();
      showToast(`Renamed to ${res.name}`);
    });
  });

  // --- Mobile Tab Navigation ---
  function switchMobileTab(tab) {
    state.activeMobileTab = tab;
    els.mobileNavBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    Object.entries(els.mobilePanels).forEach(([key, panel]) => {
      panel.classList.toggle('active-panel', key === tab);
    });
    if (tab === 'chat') {
      state.unreadChat = 0;
      updateChatBadge();
      els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
    }
  }

  els.mobileNavBtns.forEach((btn) => {
    btn.addEventListener('click', () => switchMobileTab(btn.dataset.tab));
  });

  // --- Socket.IO Connection & Events ---
  const socket = io();

  function setConnectionStatus(status) {
    els.connectionPill.classList.remove('status-online', 'status-offline', 'status-connecting');
    if (status === 'online') {
      els.connectionPill.classList.add('status-online');
      els.connectionLabel.textContent = 'Connected';
    } else if (status === 'offline') {
      els.connectionPill.classList.add('status-offline');
      els.connectionLabel.textContent = 'Reconnecting…';
    } else {
      els.connectionPill.classList.add('status-connecting');
      els.connectionLabel.textContent = 'Connecting…';
    }
  }

  socket.on('connect', () => {
    setConnectionStatus('online');
    const preferredName = sessionStorage.getItem(STORAGE_NAME_KEY) || '';
    socket.emit(
      'device:register',
      { deviceId: state.deviceId, preferredName },
      (snapshot) => {
        if (!snapshot) return;
        state.me = snapshot.me;
        sessionStorage.setItem(STORAGE_NAME_KEY, snapshot.me.name);
        els.myDeviceName.textContent = snapshot.me.name;

        state.devices = snapshot.devices || [];
        state.chatHistory = snapshot.chatHistory || [];
        state.clipboard = snapshot.clipboard || { text: '' };
        state.clipboardHistory = snapshot.clipboardHistory || [];
        state.transfers.clear();
        for (const t of snapshot.transfers || []) {
          state.transfers.set(t.id, t);
        }

        renderDevices();
        renderTransfers();
        renderChat();
        renderClipboard();
        loadHostInfo();
      }
    );
  });

  socket.on('disconnect', () => {
    setConnectionStatus('offline');
  });

  socket.on('devices:list', (devices) => {
    state.devices = devices || [];
    renderDevices();
  });

  socket.on('transfer:update', (transfer) => {
    upsertTransfer(transfer);
  });

  socket.on('transfer:removed', ({ id }) => {
    const job = state.uploadJobs.get(id);
    if (job) job.cancelled = true;
    state.uploadJobs.delete(id);
    state.transfers.delete(id);
    renderTransfers();
  });

  socket.on('chat:message', (message) => {
    state.chatHistory.push(message);
    if (state.chatHistory.length > 100) state.chatHistory.shift();
    renderChat();

    const isMobile = window.innerWidth < 900;
    const isFromOther = state.me && message.senderId !== state.me.id;
    if (isMobile && isFromOther && state.activeMobileTab !== 'chat') {
      state.unreadChat += 1;
      updateChatBadge();
    }
  });

  socket.on('clipboard:sync', (data) => {
    if (!data) return;
    state.clipboard = data.clipboard || { text: '' };
    state.clipboardHistory = data.clipboardHistory || [];
    renderClipboard();
  });
})();
