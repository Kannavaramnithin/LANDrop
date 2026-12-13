const os = require('os');
const QRCode = require('qrcode');

const VIRTUAL_IFACE_PATTERN =
  /(vethernet|virtual|vmware|vbox|docker|wsl|hyper-v|loopback|tailscale|zerotier|hamachi|tun|tap)/i;

/**
 * Ranks a network interface so physical Wi-Fi/Ethernet LAN IPs appear first.
 */
function scoreInterface(name, address) {
  let score = 0;
  if (!VIRTUAL_IFACE_PATTERN.test(name)) score += 100;
  if (/^(wi-fi|wifi|wlan|ethernet|en\d|eth\d)/i.test(name)) score += 30;
  if (address.startsWith('192.168.')) score += 25;
  else if (address.startsWith('10.')) score += 15;
  else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) score += 10;
  return score;
}

/**
 * Returns detected non-internal IPv4 addresses sorted by likelihood of being the primary LAN IP.
 */
function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      const isIPv4 = entry.family === 'IPv4' || entry.family === 4;
      if (!isIPv4 || entry.internal) continue;
      // Skip link-local 169.254.x.x addresses
      if (entry.address.startsWith('169.254.')) continue;

      candidates.push({
        name,
        address: entry.address,
        score: scoreInterface(name, entry.address),
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.map(({ name, address }) => ({ name, address }));
}

/**
 * Normalizes an IP address (strips IPv6-mapped ::ffff: prefix).
 */
function normalizeIp(ip) {
  if (!ip) return '';
  return ip.replace(/^::ffff:/, '');
}

/**
 * Determines whether an HTTP request or socket originates from the host machine itself.
 */
function isHostRequest(hostname, remoteAddress, lanAddresses) {
  const host = (hostname || '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return true;
  }

  const normalizedRemote = normalizeIp(remoteAddress);
  if (normalizedRemote === '127.0.0.1' || normalizedRemote === '::1') {
    return true;
  }

  return lanAddresses.some((entry) => entry.address === normalizedRemote);
}

/**
 * Generates an inline SVG QR code string for a target URL.
 */
async function generateQrSvg(url) {
  return QRCode.toString(url, {
    type: 'svg',
    margin: 1,
    width: 220,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

module.exports = {
  getLanAddresses,
  isHostRequest,
  generateQrSvg,
};
