// Moving a backup to a different home folder: answers, user units, setup files and links written
// on the old machine name the old home, and nothing there would find the files any more.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// The restored folders, relative to home, whose files the setup and its timers read paths from.
export const MOVED_DIRS = ['.config/systemd/user', '.config/ai-workstation-setup'];
// History inside those folders: it says what happened under the old home, and nothing reads a path back from it.
const HISTORY = /(^|\/)(reports|backups)\/|\.(log(\.\d+)?|jsonl)$/;
const SHIPPED = '.config/ai-workstation-setup/shipped.json';

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
};

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Rewrites each path under oldHome. A longer name that merely starts the same
// (/home/ann2 against /home/ann) and a path that only contains it (/srv/home/ann) stay as they are.
export function rewriteHome(text, oldHome, newHome) {
  if (!oldHome || !newHome || oldHome === newHome) return text;
  const re = new RegExp(`(?<![\\w./-])${escape(oldHome.replace(/\/+$/, ''))}(?![\\w.-])`, 'g');
  return text.replace(re, () => newHome.replace(/\/+$/, ''));
}

// Returns how many lines changed; a file that does not exist, or is not text, changes nothing.
export function rewriteHomeInFile(file, oldHome, newHome, { dryRun = false } = {}) {
  if (!fs.existsSync(file)) return 0;
  const bytes = fs.readFileSync(file);
  const text = bytes.toString('utf8');
  // Writing a binary file back as text would damage it, even where only the path was to change.
  if (bytes.includes(0) || !Buffer.from(text).equals(bytes)) return 0;
  const out = rewriteHome(text, oldHome, newHome);
  if (out === text) return 0;
  if (!dryRun) fs.writeFileSync(file, out);
  const a = text.split('\n');
  const b = out.split('\n');
  return a.filter((l, i) => l !== b[i]).length;
}

/**
 * Rewrites the old home in the restored files (paths relative to `home`) that belong to
 * MOVED_DIRS. `recordFile` keeps a hash of each result, so a later verify can tell this change
 * from any other. Returns the changed paths and the ones that could not be written.
 */
export function moveRestoredHome({ home, files, oldHome, recordFile }) {
  const changed = new Map();
  const errors = [];
  for (const rel of files) {
    if (!MOVED_DIRS.some((d) => rel.startsWith(`${d}/`)) || HISTORY.test(rel)) continue;
    const abs = path.join(home, rel);
    try {
      const before = fs.existsSync(abs) ? sha256(fs.readFileSync(abs)) : null;
      if (rewriteHomeInFile(abs, oldHome, home)) changed.set(rel, before);
    } catch (err) {
      errors.push(`${rel}: ${err.message}`);
    }
  }
  // The installer refreshes only a file whose hash it recorded as shipped, so a rewritten
  // shipped file needs its new hash there or a later run calls it a local edit.
  const shippedFile = path.join(home, SHIPPED);
  const shipped = readJson(shippedFile);
  let carried = false;
  for (const [rel, before] of changed) {
    const target = path.join(home, rel);
    if (!shipped[target]?.includes(before)) continue;
    shipped[target].push(sha256(fs.readFileSync(target)));
    carried = true;
  }
  if (carried) {
    fs.writeFileSync(shippedFile, `${JSON.stringify(shipped, null, 2)}\n`);
    if (!changed.has(SHIPPED)) changed.set(SHIPPED, null);
  }
  if (changed.size) {
    const record = readJson(recordFile);
    for (const rel of changed.keys()) record[rel] = sha256(fs.readFileSync(path.join(home, rel)));
    fs.mkdirSync(path.dirname(recordFile), { recursive: true });
    fs.writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`);
  }
  return { changed: [...changed.keys()], errors };
}

/** The recorded files that still hold exactly what moveRestoredHome wrote. */
export function stillMoved({ home, recordFile }) {
  return Object.entries(readJson(recordFile))
    .filter(([rel, hash]) => {
      try {
        return sha256(fs.readFileSync(path.join(home, rel))) === hash;
      } catch {
        return false;
      }
    })
    .map(([rel]) => rel);
}
