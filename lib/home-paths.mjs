// Moving a backup to a different home folder: answers and links written on the old machine name
// the old home, and nothing there would find the files any more.

import fs from 'node:fs';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Rewrites each path under oldHome. A longer name that merely starts the same
// (/home/ann2 against /home/ann) and a path that only contains it (/srv/home/ann) stay as they are.
export function rewriteHome(text, oldHome, newHome) {
  if (!oldHome || !newHome || oldHome === newHome) return text;
  const re = new RegExp(`(?<![\\w./-])${escape(oldHome.replace(/\/+$/, ''))}(?![\\w.-])`, 'g');
  return text.replace(re, () => newHome.replace(/\/+$/, ''));
}

// Returns how many lines changed; a file that does not exist changes nothing.
export function rewriteHomeInFile(file, oldHome, newHome, { dryRun = false } = {}) {
  if (!fs.existsSync(file)) return 0;
  const text = fs.readFileSync(file, 'utf8');
  const out = rewriteHome(text, oldHome, newHome);
  if (out === text) return 0;
  if (!dryRun) fs.writeFileSync(file, out);
  const a = text.split('\n');
  const b = out.split('\n');
  return a.filter((l, i) => l !== b[i]).length;
}
