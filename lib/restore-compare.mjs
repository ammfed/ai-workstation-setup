// Compares the Infinitary data of a restored home with the live one (scripts/restore-proof.mjs).
//
// A difference carries names only: a row's name and the columns that differ, a file's path, a
// ref's name and commit. No value from a database or file is ever put in one, so printing them
// cannot show a secret. The live side is only read, and its databases are copied first: SQLite
// writes beside any database it opens, even to read it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_EXCLUDE, nameMatcher, secretNameTest } from '../templates/backup/bin/backup.mjs';

/** The app's data folder under `home`. */
export const dataDir = (home, platform = process.platform) =>
  path.join(home, platform === 'darwin' ? 'Library/Application Support/infinitary' : '.config/infinitary');

export const DATABASES = ['firstmate.db', 'knowledge/knowledge.db'];

const NO_REASON = 'the backup records no reason';

/** Why the backup's plan says it holds no copy of the file at `rel` (relative to home). */
export function whyNotBackedUp(plan, rel) {
  if (plan.held?.includes(rel)) return 'the backup held it back as a possible secret';
  const big = plan.leftOut?.tooLarge?.find((t) => t.p === rel);
  if (big) return `the backup left it out for its size, ${(big.size / 1048576).toFixed(0)} MB`;
  if (plan.leftOut?.secretName?.includes(rel)) return 'the backup left it out for its name';
  return NO_REASON;
}

const stat = (file) => {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
};

/** Copy a database the app may be writing, with its -wal file, and return the copy's path. */
function copyDatabase(DatabaseSync, src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const stamp = () => ['', '-wal'].map((s) => stat(src + s)).map((s) => s && `${s.size} ${s.mtimeMs}`).join();
  for (let attempt = 1; ; attempt += 1) {
    const before = stamp();
    fs.rmSync(`${dest}-wal`, { force: true });
    fs.copyFileSync(src, dest);
    if (fs.existsSync(`${src}-wal`)) fs.copyFileSync(`${src}-wal`, `${dest}-wal`);
    // A checkpoint during the copy rewrites the main file under it, so the copy must be taken
    // between writes. An app that never pauses still leaves a copy SQLite's own check can judge.
    if (stamp() !== before && attempt < 5) continue;
    try {
      const db = new DatabaseSync(dest);
      const ok = db.prepare('PRAGMA quick_check').get().quick_check === 'ok';
      db.close();
      if (ok) return dest;
    } catch {
      // not a readable database; counted below
    }
    if (attempt >= 5) throw new Error(`could not take a readable copy of ${src}`);
  }
}

const rows = (db, table) => {
  if (!db || !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) return [];
  return db.prepare(`SELECT * FROM "${table}"`).all();
};

/** Match two lists of rows by key and name what is missing, extra or changed. */
function compareRows(diff, item, live, restored, { key, name, ignore = [] }) {
  const there = new Map(restored.map((r) => [key(r), r]));
  for (const row of live) {
    const other = there.get(key(row));
    there.delete(key(row));
    if (!other) {
      diff(item, name(row), 'missing from the restore');
      continue;
    }
    const columns = [...new Set([...Object.keys(row), ...Object.keys(other)])].filter((c) => !ignore.includes(c) && !isDeepStrictEqual(row[c], other[c]));
    if (columns.length) diff(item, name(row), `differs (${columns.join(', ')})`);
  }
  for (const row of there.values()) diff(item, name(row), 'only in the restore');
}

const byId = (r) => r.id;

function compareMainDatabase(diff, live, restored) {
  const both = (table) => [rows(live, table), rows(restored, table)];
  compareRows(diff, 'projects', ...both('projects'), { key: byId, name: (r) => r.key });
  compareRows(diff, 'project settings', ...both('repos'), { key: byId, name: (r) => r.name });
  compareRows(diff, 'project tags', ...both('project_tags'), { key: byId, name: (r) => r.name });
  // next_fire and event_cursor move each time an automation runs.
  compareRows(diff, 'automations', ...both('schedules'), { key: byId, name: (r) => r.name || r.id, ignore: ['next_fire', 'event_cursor'] });
  const [liveSettings, restoredSettings] = both('settings');
  const settings = (item, keep) => compareRows(diff, item, liveSettings.filter(keep), restoredSettings.filter(keep), { key: (r) => r.key, name: (r) => r.key });
  settings('runbooks', (r) => r.key === 'runbooks');
  settings('panels', (r) => r.key.startsWith('panel'));
  settings('app settings', (r) => r.key !== 'runbooks' && !r.key.startsWith('panel'));
}

function compareKnowledge(diff, live, restored) {
  for (const table of ['directions', 'direction_heard', 'direction_until']) {
    const key = (r) => (table === 'directions' ? r.id : `${r.id} revision ${r.revision}`);
    compareRows(diff, 'directions', rows(live, table), rows(restored, table), { key, name: key });
  }
  const counts = (db) => {
    const out = new Map();
    const add = (k) => out.set(k, (out.get(k) || 0) + 1);
    for (const e of rows(db, 'entries')) add(`${e.lifecycle} ${e.kind}s`);
    for (const s of rows(db, 'sources')) add(`${s.kind} sources`);
    for (const t of ['revisions', 'assessments', 'relations']) for (const _ of rows(db, t)) add(t);
    return out;
  };
  const [a, b] = [counts(live), counts(restored)];
  for (const k of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    if (a.get(k) !== b.get(k)) diff('knowledge', k, `${a.get(k) || 0} live, ${b.get(k) || 0} in the restore`);
  }
}

// ---------------------------------------------------------------- folders and files

const isBulk = nameMatcher(DEFAULT_EXCLUDE);
const inside = (dir, p) => p === dir || p.startsWith(dir + path.sep);

/**
 * Every file under `home/rel`, links followed, as path → content hash. A file the backup leaves
 * out, for its own name or a folder's, is never read and maps to null. A restored link that leads back into the live
 * home would compare the live file with itself, so it is marked instead.
 */
function tree(home, rel, liveHome) {
  const names = secretNameTest();
  const out = new Map();
  const restored = home !== liveHome;
  const visit = (r, seen, leftOut, inWordFolder) => {
    const abs = path.join(home, r);
    const own = fs.lstatSync(abs, { throwIfNoEntry: false });
    // Absent altogether is not an entry. What the backup never takes is not compared, and like the
    // backup this judges a link as a file, whatever it leads to.
    if (!own || (r !== rel && isBulk(r, path.basename(r), own.isDirectory()))) return;
    let real;
    try {
      real = fs.realpathSync(abs);
    } catch {
      return out.set(r, 'a broken link');
    }
    if (restored && !inside(fs.realpathSync(home), real) && inside(liveHome, real)) return out.set(r, 'a link into the live home');
    const st = fs.statSync(real);
    const name = path.basename(r);
    const secret = leftOut || names.leftOut(r.split(path.sep).join('/'), name, st.isDirectory(), inWordFolder);
    if (secret && st.isFile()) return out.set(r, null);
    if (st.isFile()) return out.set(r, crypto.createHash('sha256').update(fs.readFileSync(real)).digest('hex'));
    if (!st.isDirectory() || seen.has(real)) return;
    const nextInWordFolder = inWordFolder || names.wordFolder(name);
    for (const n of fs.readdirSync(real).sort()) if (n !== '.git') visit(path.join(r, n), new Set([...seen, real]), secret, nextInWordFolder);
  };
  visit(rel, new Set(), false, false);
  return out;
}

function compareTree(diff, item, liveHome, restoredHome, rel, plan) {
  const live = tree(liveHome, rel, liveHome);
  const restored = tree(restoredHome, rel, liveHome);
  for (const [p, hash] of live) {
    if (!restored.has(p)) {
      // A file made after the backup has no reason; one the backup did not take has its reason.
      const why = hash === null ? 'the backup leaves out files with secret-looking names' : whyNotBackedUp(plan, p.split(path.sep).join('/'));
      diff(item, `~/${p}`, why === NO_REASON ? 'missing from the restore' : `missing from the restore (${why})`);
    } else if (hash !== null && restored.get(p) !== hash) diff(item, `~/${p}`, restored.get(p)?.startsWith('a ') ? `is ${restored.get(p)} in the restore` : 'differs');
  }
  for (const p of restored.keys()) if (!live.has(p)) diff(item, `~/${p}`, 'only in the restore');
}

export const SKILL_FOLDERS = ['.claude/skills', '.agents/skills', '.codex/skills', '.commandcode/skills'];
export const CONFIG_FILES = {
  'Claude config': ['.claude/settings.json', '.claude/settings.local.json', '.claude/CLAUDE.md', '.claude/keybindings.json', '.claude/agents', '.claude/commands', '.claude/hooks', '.claude/output-styles'],
  'Command Code config': ['.commandcode/config.json', '.commandcode/settings.json', '.commandcode/AGENTS.md'],
};

// ---------------------------------------------------------------- checkouts

const git = (dir, ...args) => {
  const r = spawnSync('git', ['--no-optional-locks', '-C', dir, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return r.status === 0 ? r.stdout.trim() : '';
};

/** The refs of a clone apart from the remote-tracking ones, name → commit. */
const refsOf = (dir) =>
  new Map(
    git(dir, 'for-each-ref', '--format=%(objectname) %(refname) %(symref)')
      .split('\n')
      .map((l) => l.split(' '))
      .filter(([, name, symref]) => name && !symref && !name.startsWith('refs/remotes/'))
      .map(([sha, name]) => [name, sha]),
  );

function compareCheckout(diff, name, liveDir, dir) {
  const item = 'checkouts';
  if (!fs.existsSync(path.join(dir, '.git'))) return diff(item, name, 'missing from the restore');
  const head = (d) => git(d, 'rev-parse', '--verify', '-q', 'HEAD');
  const short = (sha) => sha.slice(0, 12) || 'no commit';
  if (head(liveDir) !== head(dir)) diff(item, name, `commit ${short(head(liveDir))} live, ${short(head(dir))} in the restore`);
  const live = refsOf(liveDir);
  const restored = refsOf(dir);
  // A branch the remote holds comes back as origin's, not as a local branch, and nothing is lost.
  const onOrigin = (ref, sha) => {
    if (!ref.startsWith('refs/heads/')) return false;
    const tracking = `refs/remotes/origin/${ref.slice('refs/heads/'.length)}`;
    return spawnSync('git', ['-C', dir, 'merge-base', '--is-ancestor', sha, tracking], { stdio: 'ignore' }).status === 0;
  };
  for (const [ref, sha] of live) {
    if (!restored.has(ref)) {
      if (!onOrigin(ref, sha)) diff(item, name, `ref ${ref} missing from the restore (${short(sha)})`);
    } else if (restored.get(ref) !== sha) diff(item, name, `ref ${ref} at ${short(sha)} live, ${short(restored.get(ref))} in the restore`);
  }
  for (const [ref, sha] of restored) {
    // A clone makes the remote's default branch, and the restore keeps a set-aside commit under refs/restored.
    if (live.has(ref) || ref.startsWith('refs/restored/') || onOrigin(ref, sha)) continue;
    diff(item, name, `ref ${ref} only in the restore (${short(sha)})`);
  }
}

// ---------------------------------------------------------------- all of it

/**
 * Returns { differences: ['item: name what'], notes: [] }. `restored` is the scratch home, `work`
 * a scratch folder for the database copies, `plan` the backup's plan.
 */
export async function compareHomes({ live, restored, work, plan }) {
  const { DatabaseSync } = await import('node:sqlite');
  const differences = [];
  const notes = [];
  const diff = (item, name, what) => differences.push(`${item}: ${name} ${what}`);
  const opened = [];
  const open = (home, side, file) => {
    const src = path.join(dataDir(home), file);
    if (!fs.existsSync(src)) return null;
    const db = new DatabaseSync(copyDatabase(DatabaseSync, src, path.join(work, side, file)));
    opened.push(db);
    return db;
  };

  const dbs = {};
  for (const file of DATABASES) {
    const a = open(live, 'live', file);
    const b = open(restored, 'restored', file);
    const rel = path.relative(live, path.join(dataDir(live), file)).split(path.sep).join('/');
    // The app database is required whatever else matches: without it nothing above it came back.
    if (!b && (a || file === DATABASES[0])) diff('database', path.basename(file), `is not in the backup: ${whyNotBackedUp(plan, rel)}`);
    else if (b && !a) diff('database', path.basename(file), 'only in the restore');
    dbs[file] = [a, b];
  }
  const [main, restoredMain] = dbs[DATABASES[0]];
  if (restoredMain) compareMainDatabase(diff, main, restoredMain);
  else notes.push('projects, project settings, automations and app settings were not compared: there is no app database to compare');
  const [knowledge, restoredKnowledge] = dbs[DATABASES[1]];
  if (restoredKnowledge) compareKnowledge(diff, knowledge, restoredKnowledge);

  const files = (item, ...rels) => rels.forEach((rel) => compareTree(diff, item, live, restored, rel, plan));
  const data = path.relative(live, dataDir(live));
  files('personal workspace (runbooks, panels, skills)', path.join(data, 'fleet', 'personal'));
  files('installed runbooks and panels', path.join(data, 'plugins'));
  files('skills', ...SKILL_FOLDERS);
  for (const [item, rels] of Object.entries(CONFIG_FILES)) files(item, ...rels);

  for (const repo of rows(main, 'repos')) {
    const rel = path.relative(live, repo.path);
    if (rel.startsWith('..') || path.isAbsolute(rel)) diff('checkouts', repo.name, 'is outside the home folder, so no restore brings it back');
    else if (!fs.existsSync(path.join(repo.path, '.git'))) notes.push(`checkouts: ${repo.name} is not a git checkout at ~/${rel} on the live side, so there is nothing to compare`);
    else compareCheckout(diff, repo.name, repo.path, path.join(restored, rel));
  }
  for (const db of opened) db.close();
  return { differences, notes };
}
