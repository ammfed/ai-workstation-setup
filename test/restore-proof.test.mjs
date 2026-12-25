// scripts/restore-proof.mjs, run as a person runs it: a throwaway home with Infinitary data is
// backed up by the real backup engine, then proved. Intent (the restore-proof task): restore into
// a scratch home, name every difference from the live Infinitary data and exit non-zero on any,
// fail when the app database is not in the backup, never print a secret value, never write the
// live data. The tables are cut from Infinitary 0.8.20's own schema.
// Needs git, age and node:sqlite (Node 22.13+). Run: node --test test/restore-proof.test.mjs

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engine = path.join(repoRoot, 'templates', 'backup', 'bin', 'backup.mjs');
const proofScript = path.join(repoRoot, 'scripts', 'restore-proof.mjs');
const hasAge = spawnSync('age', ['--version']).status === 0 && spawnSync('age-keygen', ['--version']).status === 0;
let sqlite = null;
try {
  sqlite = await import('node:sqlite');
} catch {
  // older Node: the tests below skip
}
const skip = process.platform !== 'linux' || !hasAge || !sqlite ? 'needs age, age-keygen and node:sqlite on Linux' : false;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-proof-'));
const email = ['tester', 'example.invalid'].join('@');
// Stands in for a secret: it is in every kind of place the proof reads.
const MARK = `marked-value-${crypto.randomBytes(8).toString('hex')}`;
const gitconfig = path.join(tmp, 'gitconfig');
fs.writeFileSync(gitconfig, `[url "${path.join(tmp, 'remotes')}/"]\n\tinsteadOf = https://git.example.invalid/\n`);
const holder = path.join(tmp, 'holder.txt');

const fakeGitleaks = path.join(tmp, 'fake-gitleaks.mjs');
fs.writeFileSync(
  fakeGitleaks,
  `#!/usr/bin/env node
import fs from 'node:fs';
const a = process.argv.slice(2);
fs.writeFileSync(a[a.indexOf('--report-path') + 1], '[]');
`,
  { mode: 0o755 },
);

/** A home with two projects, their data, skills and config, and a backup of it. */
function world(name, backupConfig = {}, beforeBackup = () => {}) {
  const root = path.join(tmp, name);
  const home = path.join(root, 'home');
  const data = path.join(home, '.config', 'infinitary');
  const env = {
    ...process.env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_AUTHOR_NAME: 'tester',
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: 'tester',
    GIT_COMMITTER_EMAIL: email,
  };
  const sh = (cmd, cwd = root) => {
    const r = spawnSync('sh', ['-c', cmd], { cwd, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `${cmd}\n${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (rel, text) => {
    const f = path.join(home, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  const db = (rel, fn) => {
    const f = path.join(data, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const d = new sqlite.DatabaseSync(f);
    try {
      return fn(d);
    } finally {
      d.close();
    }
  };
  fs.mkdirSync(home, { recursive: true });

  // One project cloned by the backup from its remote, with a saved ref only this machine has.
  const remote = path.join(tmp, 'remotes', `${name}-garden.git`);
  sh(`git init -q --bare -b main "${remote}" && git clone -q "${remote}" seed && cd seed && git checkout -qb main && echo beds > plan.txt && git add . && git commit -qm "plan the beds" && git push -q origin main`);
  sh(`git clone -q https://git.example.invalid/${name}-garden.git repos/garden`, home);
  const garden = path.join(home, 'repos', 'garden');
  const head = sh('git rev-parse HEAD', garden);
  const saved = sh(`git commit-tree -p HEAD -m "saved task work" "HEAD^{tree}"`, garden);
  sh(`git update-ref refs/infinitary/kept/GDN-4 ${saved}`, garden);
  // And one with no remote, which the backup copies whole.
  const shed = path.join(home, 'repos', 'shed');
  sh(`git init -q -b main "${shed}" && cd "${shed}" && echo tools > list.txt && git add . && git commit -qm "list the tools"`);

  db('firstmate.db', (d) => {
    d.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE repos (id TEXT PRIMARY KEY, path TEXT, name TEXT, delivery TEXT, autonomy INTEGER, rigor TEXT);
      CREATE TABLE projects (id TEXT PRIMARY KEY, key TEXT, name TEXT, kind TEXT, next_seq INTEGER);
      CREATE TABLE schedules (id TEXT PRIMARY KEY, name TEXT, state TEXT, prompt TEXT, next_fire INTEGER, time_zone TEXT);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`);
    d.prepare('INSERT INTO repos VALUES (?, ?, ?, ?, ?, ?)').run('r1', garden, 'garden', 'direct-pr', 0, 'standard');
    d.prepare('INSERT INTO repos VALUES (?, ?, ?, ?, ?, ?)').run('r2', shed, 'shed', 'local-only', 0, 'quick');
    d.prepare('INSERT INTO projects VALUES (?, ?, ?, ?, ?)').run('p1', 'GDN', 'Garden', 'repo', 5);
    d.prepare('INSERT INTO schedules VALUES (?, ?, ?, ?, ?, ?)').run('s1', 'Monday tidy', 'on', `Tidy the list. ${MARK}`, 100, 'Europe/Lisbon');
    const set = d.prepare('INSERT INTO settings VALUES (?, ?)');
    set.run('color-theme', '"harbor"');
    set.run('custom-api-file', JSON.stringify(MARK));
    set.run('runbooks', '{"computer-cleanup":true}');
    set.run('panels', '[]');
  });
  db('knowledge/knowledge.db', (d) => {
    d.exec(`CREATE TABLE directions (id TEXT PRIMARY KEY, scope TEXT, text TEXT, revision INTEGER, retired INTEGER);
      CREATE TABLE entries (id TEXT PRIMARY KEY, kind TEXT, lifecycle TEXT);
      CREATE TABLE sources (id TEXT PRIMARY KEY, kind TEXT);`);
    d.prepare('INSERT INTO directions VALUES (?, ?, ?, ?, ?)').run('d:plain-words', 'everywhere', `Write plainly. ${MARK}`, 1, 0);
    d.prepare('INSERT INTO entries VALUES (?, ?, ?)').run('e1', 'finding', 'active');
  });
  write('.config/infinitary/fleet/personal/runbooks/watering/SKILL.md', '# Watering\n');
  write('.claude/skills/pruning/SKILL.md', '# Pruning\n');
  write('.claude/settings.json', JSON.stringify({ env: { NOTE: MARK } }));
  write('.commandcode/config.json', '{"model":"small"}\n');
  // A faithful restore of these still matches: a skill link that already leads nowhere, and a file
  // the backup never takes.
  fs.symlinkSync(path.join(root, 'retired-skill'), path.join(home, '.claude/skills/retired'));
  write('.claude/skills/pruning/.DS_Store', 'finder\n');

  beforeBackup(db, write);
  const config = path.join(root, 'config.json');
  const store = path.join(root, 'store');
  fs.writeFileSync(
    config,
    JSON.stringify({
      store,
      state: path.join(root, 'state'),
      sources: ['~/.config/infinitary', '~/.claude/settings.json', '~/.claude/skills', '~/.commandcode', '~/repos'],
      databases: ['~/.config/infinitary/firstmate.db', '~/.config/infinitary/knowledge/knowledge.db'],
      gitleaks: fakeGitleaks,
      skipMetered: false,
      ...backupConfig,
    }),
  );
  const backup = (...args) => {
    const r = spawnSync(process.execPath, [engine, ...args, '--config', config], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  if (!fs.existsSync(holder)) sh(`age-keygen -o "${holder}" 2>/dev/null`);
  backup('init-key', '--holder', sh(`age-keygen -y "${holder}"`));
  backup('run');

  const scratch = path.join(root, 'scratch');
  const prove = () => {
    const r = spawnSync(process.execPath, [proofScript, '--backup', store, '--identity', holder, '--home', scratch], { env, encoding: 'utf8' });
    assert.ok(!`${r.stdout}${r.stderr}`.includes(MARK), 'no value from a file or database is printed');
    assert.ok(!fs.existsSync(scratch), 'the scratch home is removed');
    return r;
  };
  return { home, data, env, sh, write, db, garden, head, saved, prove };
}

/** Every file of the data folder with a hash of its content. */
const fingerprint = (dir) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .sort()
    .map((f) => `${f} ${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}`);

test('a restore that matches passes, and each later change to the live home is named', { skip }, () => {
  const w = world('changed');
  const same = w.prove();
  assert.equal(same.status, 0, `${same.stdout}${same.stderr}`);
  assert.match(same.stdout, /everything compared is the same/);

  w.db('firstmate.db', (d) => {
    d.prepare('UPDATE repos SET rigor = ? WHERE id = ?').run('reviewed', 'r1');
    d.prepare('UPDATE projects SET name = ? WHERE id = ?').run('Allotment', 'p1');
    d.prepare('UPDATE schedules SET state = ?, next_fire = ? WHERE id = ?').run('paused', 999, 's1');
    d.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(`${MARK}-new`), 'custom-api-file');
    d.prepare('UPDATE settings SET value = ? WHERE key = ?').run('{}', 'runbooks');
    d.prepare('INSERT INTO settings VALUES (?, ?)').run('keyboard', '{}');
    d.prepare('DELETE FROM settings WHERE key = ?').run('panels');
  });
  w.db('knowledge/knowledge.db', (d) => {
    d.prepare('UPDATE directions SET retired = 1 WHERE id = ?').run('d:plain-words');
    d.prepare('INSERT INTO entries VALUES (?, ?, ?)').run('e2', 'finding', 'active');
  });
  w.write('.config/infinitary/fleet/personal/runbooks/watering/SKILL.md', '# Watering, twice\n');
  w.write('.claude/skills/grafting/SKILL.md', '# Grafting\n');
  // The backup leaves out a data file in a folder named like a secret.
  w.write('.claude/skills/pruning/tokens/github', 'nothing\n');
  fs.rmSync(path.join(w.home, '.commandcode', 'config.json'));
  w.write('.claude/settings.json', JSON.stringify({ env: { NOTE: `${MARK}-new` } }));
  w.sh('git commit -q --allow-empty -m "add compost" && git branch seedlings', w.garden);

  const before = fingerprint(w.data);
  const changed = w.prove();
  assert.equal(changed.status, 1, `${changed.stdout}${changed.stderr}`);
  const now = w.sh('git rev-parse HEAD', w.garden);
  const short = (sha) => sha.slice(0, 12);
  for (const line of [
    'projects: GDN differs (name)',
    'project settings: garden differs (rigor)',
    'automations: Monday tidy differs (state)',
    'app settings: custom-api-file differs (value)',
    'app settings: keyboard missing from the restore',
    'runbooks: runbooks differs (value)',
    'panels: panels only in the restore',
    'directions: d:plain-words differs (retired)',
    'knowledge: active findings 2 live, 1 in the restore',
    'personal workspace (runbooks, panels, skills): ~/.config/infinitary/fleet/personal/runbooks/watering/SKILL.md differs',
    'skills: ~/.claude/skills/grafting/SKILL.md missing from the restore',
    'skills: ~/.claude/skills/pruning/tokens/github missing from the restore (the backup leaves out files with secret-looking names)',
    'Command Code config: ~/.commandcode/config.json only in the restore',
    'Claude config: ~/.claude/settings.json differs',
    `checkouts: garden commit ${short(now)} live, ${short(w.head)} in the restore`,
    `checkouts: garden ref refs/heads/main at ${short(now)} live, ${short(w.head)} in the restore`,
    `checkouts: garden ref refs/heads/seedlings missing from the restore (${short(now)})`,
  ]) {
    assert.ok(changed.stdout.split('\n').includes(`  ${line}`), `${line}\n${changed.stdout}`);
  }
  assert.match(changed.stdout, /^17 difference\(s\)$/m);
  assert.deepEqual(fingerprint(w.data), before, 'the live data folder is not written');
});

test('a backup that does not hold the app database fails, with the backup\'s reason', { skip }, () => {
  // The database is over the size cap and no `databases` entry takes a snapshot of it.
  const config = { databases: ['~/.config/infinitary/knowledge/knowledge.db'], maxFileMB: 1 };
  const w = world('no-database', config, (db) =>
    db('firstmate.db', (d) => d.exec('PRAGMA journal_mode=DELETE; CREATE TABLE notes (body BLOB); INSERT INTO notes VALUES (zeroblob(2097152))')),
  );
  const r = w.prove();
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^ {2}database: firstmate\.db is not in the backup: the backup left it out for its size, 2 MB$/m);
});

test('a file the backup held back as a possible secret is named with that reason', { skip }, () => {
  // Intent: the proof says why a file is missing, as for the SettingsScreen.jsx of the design skill
  // the Infinitary app ships, which gitleaks holds back for its sample key. Here the backup's own
  // pattern holds it back.
  const w = world('held', {}, (db, write) => write('.claude/skills/pruning/SettingsScreen.jsx', `const sample = 'ghp_${'A1b2C3d4'.repeat(5)}';\n`));
  const r = w.prove();
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^ {2}skills: ~\/\.claude\/skills\/pruning\/SettingsScreen\.jsx missing from the restore \(the backup held it back as a possible secret\)$/m);
});

/**
 * A dotfiles repository whose links-only command links ~/.claude/settings.json, ~/.claude/CLAUDE.md
 * and a skill through ~/.dotfiles, as the dotfiles setup script does, run in the live home before
 * the backup. The backup takes the links but not ~/.dotfiles, and not CLAUDE.md.
 */
function withDotfiles(name, relink = './bin/links-only.sh') {
  const remote = path.join(tmp, 'remotes', `${name}-dotfiles.git`);
  return world(name, { repos: [{ name: 'dotfiles', path: '~/repos/dotfiles', relink }] }, (db, write) => {
    const home = path.join(tmp, name, 'home');
    const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: gitconfig, GIT_AUTHOR_NAME: 'tester', GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: 'tester', GIT_COMMITTER_EMAIL: email };
    const sh = (cmd, cwd) => assert.equal(spawnSync('sh', ['-c', cmd], { cwd, env }).status, 0, cmd);
    const dotfiles = path.join(home, 'repos', 'dotfiles');
    const put = (rel, text, mode) => {
      fs.mkdirSync(path.dirname(path.join(dotfiles, rel)), { recursive: true });
      fs.writeFileSync(path.join(dotfiles, rel), text, { mode });
    };
    sh(`git init -q --bare -b main "${remote}" && git init -q -b main "${dotfiles}"`, home);
    put('home/.claude/settings.json', JSON.stringify({ env: { NOTE: MARK } }));
    put('home/AGENTS.md', '# Rules for every agent\n');
    put('home/.claude/skills/stow/SKILL.md', '# Stow\n');
    put(
      'bin/links-only.sh',
      `#!/bin/sh
set -e
root=$(cd "$(dirname "$0")/.." && pwd -P)
ln -sfn "$root" "$HOME/.dotfiles"
src="$HOME/.dotfiles/home"
link() { [ -L "$2" ] || { mkdir -p "$(dirname "$2")"; ln -s "$src/$1" "$2"; }; }
link .claude/settings.json "$HOME/.claude/settings.json"
link AGENTS.md "$HOME/.claude/CLAUDE.md"
link .claude/skills/stow "$HOME/.claude/skills/stow"
`,
      0o755,
    );
    sh(`git add . && git commit -qm "dotfiles" && git remote add origin https://git.example.invalid/${name}-dotfiles.git && git push -q origin main`, dotfiles);
    fs.rmSync(path.join(home, '.claude', 'settings.json'));
    sh('./bin/links-only.sh', dotfiles);
  });
}

test('the dotfiles relink command runs in the scratch home, so the links it makes match', { skip }, () => {
  // Intent (the restore proof links task): settings.json, CLAUDE.md and the personal skills that
  // the dotfiles link through ~/.dotfiles no longer show as missing from the restore.
  const w = withDotfiles('dotfiles-links');
  const r = w.prove();
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^ {2}relinked: ran \.\/bin\/links-only\.sh in ~\/repos\/dotfiles$/m);
  assert.match(r.stdout, /everything compared is the same/);
  const live = path.join(tmp, 'dotfiles-links', 'home');
  assert.equal(fs.readlinkSync(path.join(live, '.dotfiles')), path.join(live, 'repos', 'dotfiles'), 'the live ~/.dotfiles is not repointed');
});

test('a dotfiles relink command that fails is named as a restore failure', { skip }, () => {
  // Intent (the restore-proof task): exit non-zero when something did not restore.
  const w = withDotfiles('dotfiles-fails', './bin/links-only.sh && exit 3');
  const r = w.prove();
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^ {2}restore: the dotfiles relink command \(\.\/bin\/links-only\.sh && exit 3\) failed \(see above\)$/m);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
