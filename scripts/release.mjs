#!/usr/bin/env node
// release - give every merge to main a date version and a CHANGELOG.md line.
//
// A version is the UTC date of the merge, YYYY.MM.DD, with .2, .3 and so on for later merges
// the same day (2026.12.12, then 2026.12.12.2). Git tags are the record: each merge commit on
// main's first-parent line gets its own tag, so a clone anywhere can tell its version with
// `git describe --tags`.
//
// The release workflow (.github/workflows/release.yml) runs `node scripts/release.mjs` on the
// latest main. It finds every first-parent commit since the newest date tag (only the newest
// commit when there is no tag yet), skips the workflow's own changelog commits and any commit
// whose message carries [skip release], creates one tag per remaining commit and adds one line
// each to CHANGELOG.md. It prints the new tags, one per line, and prints nothing when there
// is nothing to release. The workflow then commits the changelog and pushes it with the tags.
//
// Usage:
//   node scripts/release.mjs            tag the unreleased merges and update CHANGELOG.md
//   node scripts/release.mjs --dry-run  print what it would tag, change nothing
// The same file is copied into the dotfiles repo; keep it free of dependencies.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BOT = 'github-actions[bot]';
const SKIP = '[skip release]';
const HEADER = '# Changelog\n\nOne line per merge to main, newest first. The release workflow writes it; do not edit it by hand.\n\n';

/** [year, month, day, n] for a date version, or null when the text is not one. */
export function parseVersion(text) {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d+))?$/.exec(String(text).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : 1] : null;
}

/** Negative when a is older than b, 0 when equal, positive when newer. */
export function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 4; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The UTC day of a date, as YYYY.MM.DD. */
export function dayOf(date) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}`;
}

/** The next version for a merge on `date`, given the tags that exist: the day, then .2, .3. */
export function nextVersion(tags, date) {
  const day = dayOf(date);
  const n = tags.filter((t) => parseVersion(t) && t.startsWith(day) && (t === day || t[day.length] === '.')).map((t) => parseVersion(t)[3]);
  return n.length ? `${day}.${Math.max(...n) + 1}` : day;
}

/**
 * The pull request title and number of a merge commit. A squash merge reads "Title (#12)"; a
 * merge commit reads "Merge pull request #12 from owner/branch" with the title on the next line.
 * A direct push has no number.
 */
export function describeCommit(message) {
  const [subject = '', ...rest] = String(message).split(/\r?\n/);
  const merge = /^Merge pull request #(\d+) from \S+/.exec(subject);
  if (merge) return { title: rest.map((l) => l.trim()).find(Boolean) || subject, number: Number(merge[1]) };
  const squash = /^(.*\S)\s+\(#(\d+)\)$/.exec(subject.trim());
  if (squash) return { title: squash[1], number: Number(squash[2]) };
  return { title: subject.trim(), number: null };
}

/** One CHANGELOG.md line: version, date, title and a link to the pull request. */
export function changelogLine({ version, date, title, number, repo }) {
  const day = new Date(date).toISOString().slice(0, 10);
  const pr = number ? (repo ? ` ([#${number}](https://github.com/${repo}/pull/${number}))` : ` (#${number})`) : '';
  return `- **${version}** ${day} ${title}${pr}`;
}

/** The changelog with new lines (newest first) put above the existing ones. */
export function prependChangelog(text, newLines) {
  const old = String(text || '').split(/\r?\n/);
  const first = old.findIndex((l) => l.startsWith('- '));
  const existing = first < 0 ? [] : old.slice(first).filter((l, i, all) => l || i < all.length - 1);
  return `${HEADER}${[...newLines, ...existing].join('\n')}\n`;
}

const TAG_GLOB = '[0-9][0-9][0-9][0-9].[0-9][0-9].[0-9][0-9]*';

/**
 * The version of a clone: the newest date tag on its first-parent line, or the newest line of its
 * CHANGELOG.md when that is newer, because a clone can hold the commits without their tags (a
 * fetch of one branch leaves them behind). Local commits after it keep that version. With neither,
 * the date of its last commit. Null outside a git clone.
 */
export function cloneVersion(root) {
  const run = (args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const head = run(['log', '-1', '--format=%H %cI']);
  if (head.status !== 0 || !head.stdout.trim()) return null;
  const [commit, date] = head.stdout.trim().split(' ');
  const tag = run(['describe', '--tags', '--abbrev=0', '--first-parent', '--match', TAG_GLOB, 'HEAD']);
  const log = run(['show', 'HEAD:CHANGELOG.md']);
  const found = [tag.status === 0 ? tag.stdout.trim() : '', /^- \*\*([\d.]+)\*\* /m.exec(log.stdout || '')?.[1]].filter(parseVersion).sort(compareVersions);
  return { version: found.pop() ?? dayOf(date), commit };
}

function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr || '').trim()}`);
  return r.stdout.trim();
}

/** The first-parent commits on HEAD that have no release yet, oldest first. */
export function unreleased(root) {
  const last = spawnSync('git', ['-C', root, 'describe', '--tags', '--abbrev=0', '--first-parent', '--match', TAG_GLOB, 'HEAD'], { encoding: 'utf8' });
  const range = last.status === 0 ? [`${last.stdout.trim()}..HEAD`] : ['-1', 'HEAD'];
  const out = git(root, ['log', '--first-parent', '--reverse', '--format=%H%x1f%cI%x1f%an%x1f%B%x1e', ...range]);
  return out
    .split('\x1e')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [sha, date, author, message] = s.split('\x1f');
      return { sha, date, author, message };
    })
    .filter((c) => c.author !== BOT && !c.message.includes(SKIP));
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  const root = git(path.dirname(fileURLToPath(import.meta.url)), ['rev-parse', '--show-toplevel']);
  const tags = git(root, ['tag', '--list']).split('\n').filter(Boolean);
  const lines = [];
  for (const c of unreleased(root)) {
    const version = nextVersion(tags, c.date);
    tags.push(version);
    lines.unshift(changelogLine({ version, date: c.date, ...describeCommit(c.message), repo: process.env.GITHUB_REPOSITORY }));
    if (!dryRun) git(root, ['tag', version, c.sha]);
    console.log(version);
  }
  if (!lines.length) return;
  const file = path.join(root, 'CHANGELOG.md');
  if (dryRun) {
    console.error(lines.join('\n'));
    return;
  }
  fs.writeFileSync(file, prependChangelog(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', lines));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
