#!/usr/bin/env node
// page-pickup: when the user answers a Lavish review page and no agent has collected the answer,
// wake the Firstmate home that made the page, so the answer reaches its agent without the user
// telling anyone. A timer runs it every few minutes.
//
// It reads the pages through review-pages.mjs (next to this file), so the answer states are the
// ones the session-start count shows. It never collects or reads out an answer: the note it sends
// names only the page id, its title, its file and the task that made it. The agent that made the
// page still collects the answer itself with `lavish-axi poll`.
//
// Stateless between runs: each run decides from Lavish's state file and a small record of what
// it already announced (notified.json beside the config). A page is announced once for each new
// answer. A reboot or a missed run loses nothing, because the next run sees the same state. A
// note that fails is not recorded, so the next run sends it again; Firstmate's request id makes
// that repeat land once.
//
// Who made a page: the deepest of these that holds the page's file wins.
//   - a task recorded in a Firstmate home (state/<id>.meta): its worktree, or data/<id> in the home
//   - a Firstmate home: the main home, and each second-mate home its tasks record (home=)
//   - otherwise the main home, with "owner not recorded"
// The note goes to that home's inbox (`fm-inbox.sh note`, with FM_HOME set to the home), which
// wakes that home's agent: the main firstmate or a second mate. When a worker made the page, the
// note names the worker's task, and the home routes it with its own steering.
//
// Usage: node page-pickup.mjs [--config <file>] [--dry-run] [--json]
//   --config <file>  default ~/.config/ai-workstation-setup/page-pickup/config.json
//                    { "inbox": "<firstmate clone>/bin/fm-inbox.sh", "home": "<main home>", "days": 14 }
//   --dry-run        print the notes it would send; send and record nothing
//   --json           print the run as JSON
// Exit status: 0 ok (also when nothing waits), 1 a note failed or a file cannot be read, 2 usage.
//
// Installed by ai-workstation-setup (preferences module, PREFS_PAGE_PICKUP). Node built-ins only.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPages, stateFile } from './review-pages.mjs';

const USAGE = 'usage: page-pickup.mjs [--config <file>] [--dry-run] [--json]';
const DEFAULT_DAYS = 14;

export const defaultConfigFile = (home = os.homedir()) => path.join(home, '.config', 'ai-workstation-setup', 'page-pickup', 'config.json');

const expand = (p) => path.resolve(String(p).replace(/^~(?=$|\/)/, os.homedir()));

const inside = (file, dir) => {
  const rel = path.relative(dir, file);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
};

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

// One state/<id>.meta file: key=value lines (Firstmate's task record).
export function parseMeta(text) {
  const meta = {};
  for (const line of String(text).split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) meta[line.slice(0, i)] = line.slice(i + 1);
  }
  return meta;
}

function tasksOf(home) {
  const dir = path.join(home, 'state');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.meta'));
  } catch {
    return [];
  }
  const tasks = [];
  for (const name of names) {
    try {
      tasks.push({ id: name.slice(0, -'.meta'.length), ...parseMeta(fs.readFileSync(path.join(dir, name), 'utf8')) });
    } catch {
      // A task record that vanished mid-read (the task just ended) is simply skipped.
    }
  }
  return tasks;
}

/**
 * The places a page can belong to, from the main home down through the second-mate homes its
 * tasks record. Each is { dir, home, task }: task is null for a home itself.
 */
export function owners(mainHome) {
  const places = [];
  const seen = new Set();
  const queue = [path.resolve(mainHome)];
  while (queue.length) {
    const home = queue.shift();
    if (seen.has(home)) continue;
    seen.add(home);
    // A second-mate home that a task still names but that is gone is no place to wake.
    if (places.length && !fs.existsSync(path.join(home, 'state'))) continue;
    places.push({ dir: home, home, task: null });
    for (const t of tasksOf(home)) {
      if (t.kind === 'secondmate') {
        if (t.home) queue.push(path.resolve(t.home));
        continue;
      }
      if (t.worktree) places.push({ dir: path.resolve(t.worktree), home, task: t.id });
      places.push({ dir: path.join(home, 'data', t.id), home, task: t.id });
    }
  }
  return places;
}

/** The deepest place that holds `file`; the main home with no task when none does. */
export function ownerOf(file, places, mainHome) {
  let best = null;
  for (const p of places) if (inside(path.resolve(file), p.dir) && (!best || p.dir.length > best.dir.length)) best = p;
  return best ? { home: best.home, task: best.task, recorded: true } : { home: path.resolve(mainHome), task: null, recorded: false };
}

/** The page's <title>, read from the first part of its file; empty when there is none. */
export function pageTitle(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const m = buf.toString('utf8', 0, n).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  } catch {
    return '';
  }
}

const pageId = (p) => p.key || p.file;

/** The note for one home: page id, title, file and owning task, and never any answer text. */
export function noteText(items) {
  const lines = items.map((i) => {
    const who = i.task ? `made by task ${i.task}` : i.recorded ? 'made in this home, no task recorded' : 'owner not recorded';
    return `- page ${i.id}, "${i.title || path.basename(i.file)}", file ${i.file}, ${who}`;
  });
  return [
    `page-pickup: the user answered ${items.length === 1 ? 'a review page' : `${items.length} review pages`} and no agent has collected the answer yet.`,
    ...lines,
    'Route each one to the agent that made the page, so it collects the answer itself with `lavish-axi poll <file>`. A page with no task is yours to route. This note holds no answer text.',
  ].join('\n');
}

/**
 * What this run sends, from the pages and the record of what was announced before.
 * Returns { notes: [{ home, items, requestId, text }], keep } where keep is the record of the
 * pages still waiting that were already announced (a page that was collected or ended drops out).
 */
export function plan({ pages, record, places, mainHome, title = pageTitle }) {
  const waiting = pages.filter((p) => p.state === 'answered');
  const keep = {};
  const byHome = new Map();
  for (const p of waiting) {
    const id = pageId(p);
    if (record[id] === p.answerId) {
      keep[id] = p.answerId;
      continue;
    }
    const owner = ownerOf(p.file, places, mainHome);
    const item = { id, answerId: p.answerId, file: p.file, title: title(p.file), ...owner };
    if (!byHome.has(owner.home)) byHome.set(owner.home, []);
    byHome.get(owner.home).push(item);
  }
  const notes = [...byHome].map(([home, items]) => {
    const sig = items.map((i) => `${i.id}:${i.answerId}`).sort().join(',');
    const requestId = `page-pickup:${crypto.createHash('sha256').update(sig).digest('hex').slice(0, 24)}`;
    return { home, items, requestId, text: noteText(items) };
  });
  return { notes, keep };
}

/** Send one note into a home's inbox; true when Firstmate confirmed it saved and announced it. */
export function sendNote(inbox, note, env = process.env) {
  const r = spawnSync(inbox, ['note', '--request-id', note.requestId, '-'], { input: note.text, encoding: 'utf8', env: { ...env, FM_HOME: note.home }, timeout: 60_000 });
  return { ok: r.status === 0, status: r.status, error: (r.stderr || r.error?.message || '').trim() };
}

export function run({ configFile = defaultConfigFile(), dryRun = false, now = Date.now(), env = process.env, send = sendNote } = {}) {
  const config = readJson(configFile, null);
  if (!config) throw new Error(`no config at ${configFile}`);
  if (!config.home) throw new Error(`${configFile} names no Firstmate home ("home")`);
  if (!config.inbox) throw new Error(`${configFile} names no inbox command ("inbox")`);
  const mainHome = expand(config.home);
  const inbox = expand(config.inbox);
  const recordFile = path.join(path.dirname(configFile), 'notified.json');
  const record = readJson(recordFile, {}).notified || {};
  const days = Number.isFinite(config.days) ? config.days : DEFAULT_DAYS;
  const pages = readPages({ file: stateFile(env), days, all: true, now });
  const { notes, keep } = plan({ pages, record, places: owners(mainHome), mainHome });
  const results = [];
  for (const note of notes) {
    const r = dryRun ? { ok: true, dryRun: true } : send(inbox, note, env);
    results.push({ home: note.home, pages: note.items.map((i) => i.id), requestId: note.requestId, ...r });
    if (r.ok) for (const i of note.items) keep[i.id] = i.answerId;
  }
  if (!dryRun) writeJson(recordFile, { notified: keep });
  return { notes, results };
}

function main(argv) {
  const opts = { configFile: defaultConfigFile(), dryRun: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--config' && argv[i + 1]) opts.configFile = expand(argv[++i]);
    else if (a === '-h' || a === '--help') return console.log(USAGE), 0;
    else return console.error(`page-pickup: unknown argument ${a}\n${USAGE}`), 2;
  }
  let out;
  try {
    out = run(opts);
  } catch (err) {
    console.error(`page-pickup: ${err.message}`);
    return 1;
  }
  if (opts.json) console.log(JSON.stringify(out, null, 2));
  else if (!out.notes.length) console.log('page-pickup: no new answers to announce');
  else {
    for (const [i, r] of out.results.entries()) {
      const what = r.dryRun ? 'would send' : r.ok ? 'sent' : `FAILED (exit ${r.status}: ${r.error})`;
      console.log(`page-pickup: ${what} a note for ${r.pages.length} page(s) to ${r.home}`);
      if (opts.dryRun) console.log(out.notes[i].text);
    }
  }
  return out.results.every((r) => r.ok) ? 0 : 1;
}

const self = process.argv[1] && fs.realpathSync(process.argv[1]);
if (self && self === fs.realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
