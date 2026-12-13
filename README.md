# LAN Drop

A zero-account, offline-first LAN file-sharing, chat, and shared clipboard web app built with **Node.js**, **Express**, and **Socket.IO** on the backend, and plain **HTML, CSS, and JavaScript** on the frontend.

## Features

- **Automatic Device Discovery & Random Names**: Every browser tab or device that connects gets a unique random name (e.g., `Amber Falcon`, `Cobalt Otter`) and appears live in **Nearby Devices**. You can rename or randomize your device name anytime.
- **Drag-and-Drop File Sharing**: Drag and drop one or more files directly onto any device card (or tap/click a device card on mobile) to send files directly to that device.
- **Resumable Large File Transfers**: Files upload in 2 MB binary chunks with real-time progress bars, transfer speed, ETA, **Pause / Resume**, automatic retry on transient Wi-Fi drops, and **HTTP Range (`206 Partial Content`)** resumable downloads. Even if you refresh or re-drop the same file onto the same target, the server resumes from the last received byte on disk.
- **Host QR Code**: When opened on the host computer, the **Scan to Join on Phone** card displays a locally generated SVG QR code and network URL so phones on the same Wi-Fi can join in one scan.
- **Live LAN Chat**: Send instant messages to everyone on the network with recent message history for newly joined devices.
- **Shared Clipboard**: Sync text, links, and snippets across all connected devices with a history of recent clips and an HTTP-safe copy fallback.
- **100% Offline & Mobile-Friendly**: No accounts, no external CDNs, and no internet connection required. Responsive desktop layout and thumb-friendly mobile navigation tabs.

---

## Setup Instructions

### 1. Prerequisites
- **Node.js** (v18 or newer recommended). Verify with:
  ```bash
  node -v
  ```

### 2. Install Dependencies
From the project folder (`f:\LAN`), install the packages (`express`, `socket.io`, `qrcode`):
```bash
npm install
```

### 3. Start the Server
```bash
npm start
```
By default, the server listens on port `3000` across all network interfaces (`0.0.0.0`). To use a custom port:
```powershell
# Windows PowerShell
$env:PORT=8080; npm start
```
```bash
# macOS / Linux
PORT=8080 npm start
```

When started, the terminal automatically prints the local URL and all detected LAN URLs, for example:
```text
========================================
  LAN Drop is running (offline-ready)
========================================
  Local:   http://localhost:3000
  Network: http://192.168.1.42:3000  (Wi-Fi)
========================================
```

### 4. Join from Other Devices
1. Open `http://localhost:3000` on the host computer.
2. On a phone or tablet connected to the **same Wi-Fi network**, scan the **QR code** shown on the host screen—or open a browser and visit `http://<HOST_LOCAL_IP>:3000`.

---

## How to Find the Host's Local IP Address

Although LAN Drop prints your local IP automatically in the terminal and displays it in the host QR panel (with a dropdown if you have multiple network adapters), you can also look it up manually:

### Windows (PowerShell or Command Prompt)
1. Open **Command Prompt** or **PowerShell**.
2. Run:
   ```cmd
   ipconfig
   ```
3. Look under your active adapter (**Wireless LAN adapter Wi-Fi** or **Ethernet adapter**) for **IPv4 Address** (commonly `192.168.x.x` or `10.x.x.x`).

### macOS
1. Open **Terminal** and run:
   ```bash
   ipconfig getifaddr en0
   ```
   *(Use `en1` if you are on Ethernet/another interface, or check **System Settings → Network → Wi-Fi → Details → TCP/IP → IP Address**.)*

### Linux
1. Open a terminal and run:
   ```bash
   hostname -I
   ```
   or:
   ```bash
   ip -4 addr show scope global
   ```
2. Look for the `inet` IPv4 address on your Wi-Fi (`wlan0` / `wlp...`) or Ethernet (`eth0` / `enp...`) interface.

---

## Troubleshooting LAN Connections

- **Phone cannot open the page / times out**:
  - Make sure the host PC and phone are on the **same Wi-Fi network / subnet** (not guest Wi-Fi, which often enables AP/client isolation).
  - **Windows Firewall**: On first run, allow **Node.js** when Windows prompts for Private/Public network access, or allow inbound TCP port `3000` on your Private network profile.
  - **Multiple network adapters** (VPN, Docker, WSL, Hyper-V): Use the **Host Address** dropdown in the QR card to select your real Wi-Fi/Ethernet IP (usually `192.168.x.x`).
- **Temporary Transfer Files**:
  - Uploaded chunks and completed transfer files are stored in `.transfers/` inside the project folder and automatically cleaned up after 24 hours (or immediately when you click **Cancel** / **Remove**).
