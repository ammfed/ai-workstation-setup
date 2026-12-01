// Firstmate homes as this setup finds them, shared by the modules that write into homes and by
// the hook guard in lib/claude.mjs.

import fs from 'node:fs';
import path from 'node:path';

// Local second-mate homes from the primary's data/secondmates.md: "(home: <path>; ...)" per
// route, skipping remote routes (host:), whose homes live on another machine. The format is
// owned by the secondmate-provisioning skill in the firstmate clone.
export function localSecondmateHomes(registry) {
  const homes = [];
  for (const line of String(registry || '').split('\n')) {
    if (!line.startsWith('- ') || /\(host:/.test(line)) continue;
    const m = line.match(/\(home: ([^;)]+)[;)]/);
    if (m) homes.push(m[1].trim());
  }
  return homes;
}

/** Every local second-mate home the main home's registry lists (none when it has no registry). */
export function registeredHomes(opsHome) {
  const registry = path.join(opsHome, 'data', 'secondmates.md');
  return fs.existsSync(registry) ? localSecondmateHomes(fs.readFileSync(registry, 'utf8')) : [];
}

/**
 * The homes this run may write into (FIRSTMATE_MATE_HOMES): "all" (or empty) for every registered
 * home, "none" for none, or a comma-separated list of home folder names or full paths. A home that
 * is left out is never touched, so a home added to the registry later waits for the person to list it.
 */
export function pickHomes(homes, choice) {
  const raw = String(choice ?? 'all').trim();
  if (!raw || raw === 'all') return { chosen: [...homes], left: [] };
  const names = raw === 'none' ? [] : raw.split(',').map((s) => s.trim()).filter(Boolean);
  const picked = (home) => names.some((n) => n === home || n === path.basename(home));
  return { chosen: homes.filter(picked), left: homes.filter((h) => !picked(h)) };
}
