const ADJECTIVES = [
  'Amber', 'Arctic', 'Brisk', 'Calm', 'Cedar', 'Clear', 'Cobalt', 'Copper',
  'Coral', 'Crisp', 'Daring', 'Dawn', 'Emerald', 'Fierce', 'Frost', 'Gentle',
  'Golden', 'Harbor', 'Indigo', 'Ivory', 'Jade', 'Lively', 'Lunar', 'Maple',
  'Misty', 'Neon', 'Noble', 'Nova', 'Olive', 'Pebble', 'Pine', 'Polar',
  'Quick', 'Quiet', 'Rapid', 'River', 'Ruby', 'Sage', 'Silver', 'Solar',
  'Steady', 'Storm', 'Sunny', 'Swift', 'Timber', 'Velvet', 'Vivid', 'Willow',
];

const NOUNS = [
  'Alpaca', 'Badger', 'Beaver', 'Bison', 'Bobcat', 'Condor', 'Cougar', 'Crane',
  'Dolphin', 'Eagle', 'Falcon', 'Ferret', 'Finch', 'Fox', 'Gazelle', 'Gecko',
  'Hawk', 'Heron', 'Husky', 'Ibex', 'Jaguar', 'Jay', 'Kestrel', 'Koala',
  'Lemur', 'Lynx', 'Macaw', 'Marmot', 'Mink', 'Narwhal', 'Ocelot', 'Orca',
  'Osprey', 'Otter', 'Owl', 'Panda', 'Panther', 'Pelican', 'Penguin', 'Plover',
  'Puffin', 'Puma', 'Quail', 'Raven', 'Robin', 'Seal', 'Sparrow', 'Wren',
];

/**
 * Generates a unique human-friendly device name not present in `existingNames`.
 */
function generateDeviceName(existingNames = new Set()) {
  for (let i = 0; i < 60; i += 1) {
    const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
    const candidate = `${adj} ${noun}`;
    if (!existingNames.has(candidate)) {
      return candidate;
    }
  }
  const suffix = Math.floor(10 + Math.random() * 90);
  return `LAN Device ${suffix}`;
}

/**
 * Infers simple device category and OS label from a User-Agent string.
 */
function detectDeviceMeta(userAgent = '') {
  const ua = userAgent.toLowerCase();

  let osLabel = 'Browser';
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod')) {
    osLabel = 'iOS';
  } else if (ua.includes('android')) {
    osLabel = 'Android';
  } else if (ua.includes('windows')) {
    osLabel = 'Windows';
  } else if (ua.includes('mac os') || ua.includes('macintosh')) {
    osLabel = 'macOS';
  } else if (ua.includes('linux')) {
    osLabel = 'Linux';
  }

  let kind = 'desktop';
  if (ua.includes('ipad') || ua.includes('tablet')) {
    kind = 'tablet';
  } else if (
    ua.includes('mobile') ||
    ua.includes('iphone') ||
    ua.includes('ipod') ||
    (ua.includes('android') && !ua.includes('tablet'))
  ) {
    kind = 'mobile';
  }

  return { kind, osLabel };
}

module.exports = {
  generateDeviceName,
  detectDeviceMeta,
};
