#!/usr/bin/env node
// rules-check: the check that starts each improvement run and every setup update
// (workflow-playbook-6-0-b rule N2). It only reads files and, unless --offline, asks GitHub one question.
//
// It prints three things:
//   1. Correction notes newer than the last setup update that no rule file holds yet. A correction
//      note is a Claude Code memory note marked `type: feedback` (~/.claude/projects/*/memory/).
//      A note counts as held only when a rule file contains one of its quoted phrases (four words
//      or more) word for word. Everything else is listed, so a person or agent turns it into a card.
//   2. The size of each rule file, flagging a file every session loads that is over 200 lines and
//      a SKILL.md over 500 lines.
//   3. Whether the pinned Kun copy (~/.config/ai-workstation-setup/kun/pin.json) is behind
//      Kun's upstream main, with the link that shows what changed.
//
// Usage: node rules-check.mjs [--since YYYY-MM-DD] [--offline] [--json]
//   --since    count notes changed after this day (default: the last setup update, the time
//              ~/.config/ai-workstation-setup/shipped.json was last written)
//   --offline  skip the upstream question
// Exit status: 0 ok, 2 usage.
//
// Installed by ai-workstation-setup (preferences module). Node built-ins only.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = 'usage: rules-check.mjs [--since YYYY-MM-DD] [--offline] [--json]';
const LOADED_LIMIT = 200;
const SKILL_LIMIT = 500;

const claudeDir = (env = process.env) => env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const setupDir = () => path.join(os.homedir(), '.config', 'ai-workstation-setup');

const listDir = (dir) => {
  try {
    return fs.readdirSync(dir).map((name) => path.join(dir, name));
  } catch {
    return [];
  }
};
const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** Memory notes marked `type: feedback` changed after `since` (ms), each { file, description, quotes, mtime }. */
export function correctionNotes(base, since) {
  const notes = [];
  for (const project of listDir(path.join(base, 'projects'))) {
    for (const file of listDir(path.join(project, 'memory'))) {
      if (!file.endsWith('.md') || path.basename(file) === 'MEMORY.md') continue;
      const mtime = fs.statSync(file).mtimeMs;
      if (mtime <= since) continue;
      const text = read(file);
      const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
      if (!/^\s*type:\s*feedback\b/m.test(front)) continue;
      const description = (/^description:\s*(.*)$/m.exec(front)?.[1].trim() ?? '').replace(/^"(.*)"$/, '$1');
      // Quoted phrases of four words or more: the user's own words, when the note keeps them.
      const quotes = [...text.matchAll(/["“]([^"”\n]+)["”]/g)].map((m) => m[1].trim()).filter((q) => q.split(/\s+/).length >= 4);
      notes.push({ file, description, quotes, mtime });
    }
  }
  return notes.sort((a, b) => a.mtime - b.mtime);
}

/** The rule files: what every session loads, and the skills. */
export function ruleFiles(base) {
  const loaded = [path.join(base, 'CLAUDE.md'), ...listDir(path.join(base, 'rules')).filter((f) => f.endsWith('.md'))];
  const skills = [];
  for (const dir of listDir(path.join(base, 'skills'))) {
    for (const file of listDir(dir)) if (file.endsWith('.md')) skills.push(file);
  }
  return { loaded: loaded.filter((f) => fs.existsSync(f)), skills };
}

/** Whether a rule file already holds a note: one of its quoted phrases, word for word. */
export function held(note, texts) {
  const flat = (s) => s.replace(/\s+/g, ' ').toLowerCase();
  const all = flat(texts.join('\n'));
  return note.quotes.some((q) => all.includes(flat(q)));
}

/** Lines and approximate tokens (characters / 4) of each file, with a flag when it is too long. */
export function sizes({ loaded, skills }) {
  const one = (file, limit, why) => {
    const text = read(file);
    const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    return { file, lines, tokens: Math.round(text.length / 4), over: lines > limit ? why : '' };
  };
  return [
    ...loaded.map((f) => one(f, LOADED_LIMIT, `over ${LOADED_LIMIT} lines and loaded in every session`)),
    ...skills.map((f) => one(f, path.basename(f) === 'SKILL.md' ? SKILL_LIMIT : Infinity, `over ${SKILL_LIMIT} lines for a SKILL.md`)),
  ];
}

/** How far Kun's upstream main is ahead of the pinned copy, or why that is not known. */
export async function kunBehind(pinFile, { offline = false, fetchImpl = globalThis.fetch } = {}) {
  let pin;
  try {
    pin = JSON.parse(fs.readFileSync(pinFile, 'utf8'));
  } catch {
    return { note: 'no pinned Kun copy' };
  }
  const url = `https://github.com/${pin.repo}/compare/${pin.ref}...main`;
  if (offline) return { ref: pin.ref, url, note: 'not checked (offline)' };
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${pin.repo}/compare/${pin.ref}...main`, {
      headers: { 'User-Agent': 'ai-workstation-setup-rules-check', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ref: pin.ref, url, note: `not known: GitHub answered ${res.status}` };
    const { ahead_by: ahead } = await res.json();
    return { ref: pin.ref, url, ahead };
  } catch (err) {
    return { ref: pin.ref, url, note: `not known: ${err.message}` };
  }
}

const tilde = (file) => (file.startsWith(os.homedir()) ? `~${file.slice(os.homedir().length)}` : file);

async function main(argv) {
  const opts = { since: null, offline: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--offline') opts.offline = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--since' && /^\d{4}-\d\d-\d\d$/.test(argv[i + 1] ?? '')) opts.since = Date.parse(`${argv[++i]}T00:00:00Z`);
    else if (a === '-h' || a === '--help') return console.log(USAGE), 0;
    else return console.error(`rules-check: unknown argument ${a}\n${USAGE}`), 2;
  }
  const base = claudeDir();
  let since = opts.since;
  let sinceWhy = 'given';
  if (since === null) {
    try {
      since = fs.statSync(path.join(setupDir(), 'shipped.json')).mtimeMs;
      sinceWhy = 'the last setup update';
    } catch {
      since = 0;
      sinceWhy = 'no setup update recorded, so every note';
    }
  }
  const files = ruleFiles(base);
  const texts = [...files.loaded, ...files.skills].map(read);
  const open = correctionNotes(base, since).filter((n) => !held(n, texts));
  const sized = sizes(files);
  const kun = await kunBehind(path.join(setupDir(), 'kun', 'pin.json'), { offline: opts.offline });

  if (opts.json) return console.log(JSON.stringify({ since: new Date(since).toISOString(), open, sizes: sized, kun }, null, 2)), 0;
  console.log(`rules-check: correction notes since ${new Date(since).toISOString().slice(0, 10)} (${sinceWhy})`);
  console.log(`${open.length} not held by a rule file yet${open.length ? ', each one a card:' : ''}`);
  for (const n of open) console.log(`  ${tilde(n.file)}  ${n.description}`);
  console.log('rule files every session loads:');
  for (const s of sized.filter((x) => files.loaded.includes(x.file))) console.log(`  ${s.lines} lines, about ${s.tokens} tokens  ${tilde(s.file)}${s.over ? `  (${s.over})` : ''}`);
  const long = sized.filter((x) => !files.loaded.includes(x.file) && x.over);
  if (long.length) console.log('skills too long:');
  for (const s of long) console.log(`  ${s.lines} lines  ${tilde(s.file)}  (${s.over})`);
  if (kun.ahead > 0) console.log(`pinned Kun ${kun.ref.slice(0, 7)}: upstream main is ${kun.ahead} commits ahead; review ${kun.url}`);
  else if (kun.ahead === 0) console.log(`pinned Kun ${kun.ref.slice(0, 7)}: up to date with upstream main`);
  else console.log(`pinned Kun: ${kun.note}${kun.url ? ` (${kun.url})` : ''}`);
  return 0;
}

const self = process.argv[1] && fs.realpathSync(process.argv[1]);
if (self && self === fs.realpathSync(fileURLToPath(import.meta.url))) process.exitCode = await main(process.argv.slice(2));
