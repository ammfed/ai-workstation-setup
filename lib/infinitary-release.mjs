// Which Infinitary release a restore installs. The app is a .deb installed by hand, and an older
// app refuses a data folder a newer one wrote, so a restore installs the backed-up version or a
// newer one, never an older one. Pure apart from `fetchText`, so tests feed it the downloads page.

export const DOWNLOADS_PAGE = 'https://getinfinitary.com/downloads/';

/** Numeric parts of a version, and whether it has a pre-release suffix (0.9.0-beta.1 < 0.9.0). */
function parts(v) {
  const [core, ...pre] = String(v).trim().split('-');
  return { nums: core.split('.').map((n) => parseInt(n, 10) || 0), pre: pre.join('-') };
}

/** Negative, zero or positive: a before, equal to or after b. */
export function compareVersions(a, b) {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/**
 * The .deb downloads the page lists, each { version, arch, url, sha256 }. The page carries them
 * inside its data payload as "url","sha256","deb".
 */
export function listDebs(html) {
  const re = /https:\/\/downloads\.getinfinitary\.com\/releases\/v([^/"\\]+)\/infinitary-[^"\\/]+-linux-(amd64|arm64)\.deb\\?",\\?"([0-9a-f]{64})/g;
  const out = [];
  for (const m of String(html).matchAll(re)) out.push({ version: m[1], arch: m[2], url: m[0].replace(/\\?",\\?"[0-9a-f]{64}$/, ''), sha256: m[3] });
  return out;
}

/**
 * The release to install, or a reason there is none. `pinned` is the backed-up version, `have`
 * the installed one (or null), `arch` amd64 or arm64.
 */
export function chooseDeb({ pinned, have, arch, debs }) {
  if (have && (!pinned || compareVersions(have, pinned) >= 0)) return { action: 'keep', version: have };
  const mine = debs.filter((d) => d.arch === arch);
  if (!mine.length) return { action: 'none', reason: `the downloads page lists no ${arch} .deb` };
  const newest = mine.reduce((a, b) => (compareVersions(a.version, b.version) >= 0 ? a : b));
  if (!pinned) return { action: 'install', ...newest, note: 'the backup did not record a version, so this is the newest release' };
  const exact = mine.find((d) => d.version === pinned);
  if (exact) return { action: 'install', ...exact };
  if (compareVersions(newest.version, pinned) >= 0) return { action: 'install', ...newest, note: `${pinned} is no longer listed; ${newest.version} is newer, which opens its data` };
  return { action: 'none', reason: `the newest listed release (${newest.version}) is older than the backed-up ${pinned}, and an older app refuses its data` };
}
