// Tests for the Infinitary parts of templates/backup/bin/backup.mjs, against a throwaway home:
//  - a SQLite database that an app is writing (rows still in its -wal file) is backed up from a
//    consistent snapshot, so a restore opens it with every row, and a stale -wal beside the
//    restore target is set aside;
//  - a git branch called "secrets" survives in a checkout that is copied whole;
//  - the Secrets archive Infinitary saves in backup/infinitary-export/ is kept, and the key file
//    it saves beside it is not;
//  - a leading / anchors an exclude pattern to the source's top, so the data folder's own
//    secrets/, logs/ and run.json stay out while the same names further down come back.
// Needs git, age and node:sqlite (Node 22.5+). Run: node --test test/backup-infinitary.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'templates', 'backup', 'bin', 'backup.mjs');
const hasAge = spawnSync('age', ['--version']).status === 0 && spawnSync('age-keygen', ['--version']).status === 0;
let sqlite = null;
try {
  sqlite = await import('node:sqlite');
} catch {
  // older Node: the tests below skip
}
const skip = process.platform === 'win32' || !hasAge || !sqlite ? 'needs age, age-keygen and node:sqlite on a POSIX system' : false;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-infinitary-'));
const home = path.join(tmp, 'home');
const email = ['tester', 'example.invalid'].join('@');
const env = {
  ...process.env,
  HOME: home,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'),
  GIT_AUTHOR_NAME: 'tester',
  GIT_AUTHOR_EMAIL: email,
  GIT_COMMITTER_NAME: 'tester',
  GIT_COMMITTER_EMAIL: email,
};
const sh = (cmd, cwd = tmp) => {
  const r = spawnSync('sh', ['-c', cmd], { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 0, `${cmd}\n${r.stderr}`);
  return r.stdout.trim();
};
const backup = (...args) => spawnSync(process.execPath, [script, ...args, '--config', path.join(tmp, 'config.json')], { env, encoding: 'utf8' });
const write = (rel, text) => {
  const f = path.join(home, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
};
const holderFile = path.join(tmp, 'holder.txt');
const restoredRoot = path.join(tmp, 'restored');

// A stand-in for gitleaks that finds nothing: these tests are about names and snapshots.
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

test('an app database with rows still in its -wal file is backed up whole and restores with every row', { skip }, () => {
  const live = path.join(home, '.config', 'app', 'app.db');
  fs.mkdirSync(path.dirname(live), { recursive: true });
  const db = new sqlite.DatabaseSync(live);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE task(id INTEGER PRIMARY KEY, title TEXT)');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  // These rows are only in the -wal file, as when the app is writing during the backup.
  const insert = db.prepare('INSERT INTO task(title) VALUES (?)');
  for (const t of ['plan the restore', 'archive the old records', 'sort the projects']) insert.run(t);
  assert.ok(fs.statSync(`${live}-wal`).size > 0);

  // A plain copy of the database file, which is what the backup did before, loses those rows.
  const plain = path.join(tmp, 'plain-copy.db');
  fs.copyFileSync(live, plain);
  const copied = new sqlite.DatabaseSync(plain, { readOnly: true });
  assert.equal(copied.prepare('SELECT count(*) AS n FROM task').get().n, 0);
  copied.close();

  sh(`age-keygen -o "${holderFile}" 2>/dev/null`);
  fs.writeFileSync(
    path.join(tmp, 'config.json'),
    JSON.stringify({
      store: path.join(tmp, 'store'),
      state: path.join(tmp, 'state'),
      sources: ['~/.config/app'],
      databases: ['~/.config/app/app.db', '~/.config/app/not-there.db'],
      gitleaks: fakeGitleaks,
      skipMetered: false,
    }),
  );
  const init = backup('init-key', '--holder', sh(`age-keygen -y "${holderFile}"`));
  assert.equal(init.status, 0, init.stderr);
  const run = backup('run');
  assert.equal(run.status, 0, run.stderr);

  // An earlier launch of the app left side files where the restore will write.
  const target = path.join(restoredRoot, '.config', 'app');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'app.db-wal'), 'stale wal from an earlier launch');
  fs.writeFileSync(path.join(target, 'app.db-shm'), 'stale shm');
  const restored = backup('restore', '--identity', holderFile, '--root', restoredRoot);
  assert.equal(restored.status, 0, restored.stderr);
  assert.ok(fs.readdirSync(path.join(tmp, 'state', 'set-aside')).length > 0, 'the stale side files were set aside');
  const back = new sqlite.DatabaseSync(path.join(restoredRoot, '.config/app/app.db'), { readOnly: true });
  assert.deepEqual(back.prepare('SELECT title FROM task ORDER BY id').all().map((r) => r.title), ['plan the restore', 'archive the old records', 'sort the projects']);
  assert.equal(back.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  back.close();
  // Only the snapshot is stored under the database's name: no side files that could clash with it.
  assert.deepEqual(fs.readdirSync(path.join(restoredRoot, '.config/app')), ['app.db']);
  db.close();
});

test('a database that cannot be snapshotted stops the run instead of being copied raw', { skip }, () => {
  write('.config/app/broken.db', 'this is not a database file at all, only text of some length to read\n');
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfg, databases: ['~/.config/app/broken.db'] }));
  const r = backup('run');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /could not take a consistent snapshot of ~\/\.config\/app\/broken\.db/);
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(cfg));
  fs.rmSync(path.join(home, '.config/app/broken.db'));
});

test('a branch named secrets survives in a checkout that is copied whole', { skip }, () => {
  const work = path.join(home, 'projects', 'tool');
  fs.mkdirSync(work, { recursive: true });
  // No remote, so the checkout is copied whole, refs included.
  sh('git init -q -b main . && echo one > a.txt && git add . && git commit -qm init', work);
  for (const b of ['secrets', 'team-secrets/rotation', 'fix-secrets-leak']) sh(`git branch "${b}"`, work);
  sh('git pack-refs --all', work);
  sh('git branch loose-secrets-branch', work);
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfg, databases: [], sources: ['~/projects'] }));
  const run = backup('run');
  assert.equal(run.status, 0, run.stderr);
  const to = path.join(tmp, 'restored-refs');
  assert.equal(backup('restore', '--identity', holderFile, '--root', to).status, 0);
  const branches = sh('git branch --format="%(refname:short)"', path.join(to, 'projects', 'tool')).split('\n').sort();
  assert.deepEqual(branches, ['fix-secrets-leak', 'loose-secrets-branch', 'main', 'secrets', 'team-secrets/rotation']);
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(cfg));
});

test('the Secrets archive in infinitary-export is kept, the key file the app saves beside it is not', { skip }, () => {
  const dir = '.config/ai-workstation-setup/backup/infinitary-export';
  // The pair the app saves: the archive, and a 32-byte key file named after it.
  fs.mkdirSync(path.join(home, dir), { recursive: true });
  fs.writeFileSync(path.join(home, dir, 'Secrets.infinitary-recovery'), Buffer.from('0123456789abcdef'.repeat(8)));
  fs.writeFileSync(path.join(home, dir, 'Secrets.infinitary-recovery-key'), Buffer.alloc(32, 9));
  write(`${dir}/notes.txt`, 'a stray file\n');
  write(`${dir}/nested/Secrets.infinitary-recovery`, 'not top level\n');
  write('.config/ai-workstation-setup/other/my-secrets.json', 'not in the export folder\n');
  write('.config/ai-workstation-setup/other/infinitary-export/Secrets.infinitary-recovery', 'a folder with the same name elsewhere\n');
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfg, sources: ['~/.config/ai-workstation-setup'] }));
  const run = backup('run');
  assert.equal(run.status, 0, run.stderr);
  const to = path.join(tmp, 'restored-export');
  assert.equal(backup('restore', '--identity', holderFile, '--root', to).status, 0);
  assert.deepEqual(fs.readdirSync(path.join(to, dir)), ['Secrets.infinitary-recovery']);
  assert.deepEqual(fs.readFileSync(path.join(to, dir, 'Secrets.infinitary-recovery')), Buffer.from('0123456789abcdef'.repeat(8)));
  assert.ok(!fs.existsSync(path.join(to, '.config/ai-workstation-setup/other/my-secrets.json')));
  assert.ok(!fs.existsSync(path.join(to, '.config/ai-workstation-setup/other/infinitary-export/Secrets.infinitary-recovery')));
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(cfg));
});

test('a pattern with a leading slash matches only at the top of the source', async () => {
  // Intent (nameMatcher's leading-slash anchor): /logs/ and /run.json name the source's own logs
  // folder and run.json, not ones further down; logs/ without the slash still matches anywhere.
  const { nameMatcher } = await import('../templates/backup/bin/backup.mjs');
  const anchored = nameMatcher(['/logs/', '/run.json']);
  assert.equal(anchored('logs', 'logs', true), true);
  assert.equal(anchored('run.json', 'run.json', false), true);
  assert.equal(anchored('crewmates/a1/evidence/logs', 'logs', true), false);
  assert.equal(anchored('crewmates/a1/evidence/run.json', 'run.json', false), false);
  assert.equal(anchored('logs', 'logs', false), false);
  assert.equal(nameMatcher(['logs/'])('crewmates/a1/evidence/logs', 'logs', true), true);
});

test('the Infinitary data folder is backed up without task working folders, sign-ins and scratch', { skip }, async () => {
  const { INFINITARY_EXCLUDE } = await import('../modules/daily-sync/module.mjs');
  // Intent (INFINITARY_EXCLUDE anchors worktrees/*, /secrets/, /logs/ and /run.json to the data
  // folder's top): the same names further down are kept, and a data file in a secrets folder there
  // is still left out by its folder's name.
  const keep = [
    '.config/inf/saved-data-format.json', '.config/inf/fleet/tool/worktrees/t1/notes.md', '.config/inf/knowledge/notes.md',
    '.config/inf/crewmates/a1/evidence/run.json', '.config/inf/crewmates/a1/evidence/logs/check.log',
    '.config/inf/fleet/tool/src/components/secrets/SecretsTab.tsx',
  ];
  const drop = [
    '.config/inf/worktrees/t1/src/a.txt', '.config/inf/worktrees/t1/.git', '.config/inf/forges/github.com/sign-in.json', '.config/inf/models/m.bin',
    '.config/inf/logs/a.log', '.config/inf/run.json', '.config/inf/secrets/README.md', '.config/inf/fleet/tool/src/components/secrets/values.json',
  ];
  // Intent (the backup holds no kept crew browser profile, Chrome's or Edge's): files the engine
  // would otherwise take from a real kept profile, its open tabs, site storage and sync state.
  for (const profile of ['task-browser-chrome-kept', 'task-browser-edge-kept']) {
    for (const p of ['Default/Sessions/Session_13442678839484863', 'Default/IndexedDB/https_github.com_0.indexeddb.leveldb/000003.log', 'Default/Sync Data/LevelDB/000003.log', 'Default/History']) {
      drop.push(`.config/inf/${profile}/${p}`);
    }
  }
  for (const p of [...keep, ...drop]) write(p, 'x\n');
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfg, databases: [], sources: [{ path: '~/.config/inf', exclude: INFINITARY_EXCLUDE }] }));
  assert.equal(backup('run').status, 0);
  const to = path.join(tmp, 'restored-inf');
  assert.equal(backup('restore', '--identity', holderFile, '--root', to).status, 0);
  for (const p of keep) assert.ok(fs.existsSync(path.join(to, p)), p);
  for (const p of drop) assert.ok(!fs.existsSync(path.join(to, p)), p);
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(cfg));
});

test('the places Infinitary refuses as its sign-ins and keys stay out; same-named project folders come back', { skip }, async () => {
  const { INFINITARY_EXCLUDE } = await import('../modules/daily-sync/module.mjs');
  // Intent: each place the app's files command refuses in its data folder (Infinitary's
  // docs/files.md, "What is refused") stays out of the backup.
  const data = '.config/inf-refused';
  const drop = [
    'integrations/connections.json', 'integrations/google.json', 'integrations/inbox/2026-12-25.json',
    'devices/standbys.json', 'devices/abilities.json', 'sign-in/trust.json',
    'web-sign-ins/3aeb002460381c6f258e8395d3026f57.json', 'task-browser-profiles/edge-7/Default/Preferences',
    'task-channel/b0d85ba99accf7b637.key', 'task-channel/b0d85ba99accf7b637.json', 'pi-agent/sessions/t1.jsonl',
    'joined/home.json', 'decisions/typesafe/key', 'decisions/typesafe/state.json',
    'Partitions/task-browser-kept/Default/Preferences', 'display.auth.4821.part',
    'moved-away/m-1766700000/web-sign-ins/a.json', 'moved-away/m-1766700000/sign-ins-left/forges.json',
    'moved-away/m-1766700000/handed-over/made-since/integrations/connections.json', 'work/home.json',
    'work/claude-login.json', 'work/claude-accounts/a1.json', 'work/web-sign-ins/b.json',
    'work/sign-ins-made-since/web-sign-ins/c.json', 'work/pi-agent/sessions/t2.jsonl',
    'work/task-channel/a5519289c82a0563fa.key', 'work/task-channel/a5519289c82a0563fa.json',
    'work/display.auth.4822.part', 'work/chromium/Default/Preferences',
    'work/standby/copy/integrations/connections.json', 'work/standby/blobs/ab/abcdef', 'work/standby/redo.json',
    'work/home-arriving/m-1766700000/files/devices/standbys.json',
  ];
  const keep = [
    'saved-data-format.json', 'fleet/tool/docs/decisions/0001-backup.md', 'fleet/tool/src/devices/list.ts',
    'fleet/tool/src/integrations/github.ts', 'fleet/tool/work/home.json', 'crewmates/c1/evidence/sign-in/screen.txt',
    'work/tasks/t1/notes.md', 'fleet/tool/test/display.auth.1.part',
  ];
  for (const p of [...drop, ...keep]) write(`${data}/${p}`, 'x\n');
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfg, databases: [], sources: [{ path: `~/${data}`, exclude: INFINITARY_EXCLUDE }] }));
  assert.equal(backup('run').status, 0);
  const to = path.join(tmp, 'restored-refused');
  assert.equal(backup('restore', '--identity', holderFile, '--root', to).status, 0);
  const restored = fs.readdirSync(path.join(to, data), { recursive: true })
    .filter((p) => fs.statSync(path.join(to, data, p)).isFile())
    .map((p) => p.split(path.sep).join('/'));
  assert.deepEqual(restored.sort(), [...keep].sort());
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(cfg));
});

test('a keepAll source backs up secret-named, secret-looking and large files; another source still holds them back', { skip }, () => {
  const token = `key ghp_${'A1b2C3d4'.repeat(5)}\n`;
  for (const dir of ['raw', 'plain']) {
    write(`${dir}/mail/passwords-from-vendor.txt`, 'a mail about a password\n');
    write(`${dir}/mail/mail-1.eml`, token);
    fs.writeFileSync(path.join(home, dir, 'mail', 'recording.bin'), Buffer.alloc(1536 * 1024, 5));
  }
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  // A first run without keepAll holds the files back; turning it on later must still take them.
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfg, databases: [], maxFileMB: 1, sources: ['~/raw'] }));
  assert.equal(backup('run').status, 0);
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfg, databases: [], maxFileMB: 1, sources: [{ path: '~/raw', keepAll: true, maxFileMB: 2 }, '~/plain'] }));
  assert.equal(backup('run').status, 0);
  const to = path.join(tmp, 'restored-keepall');
  assert.equal(backup('restore', '--identity', holderFile, '--root', to).status, 0);
  assert.deepEqual(fs.readdirSync(path.join(to, 'raw/mail')).sort(), ['mail-1.eml', 'passwords-from-vendor.txt', 'recording.bin']);
  assert.equal(fs.readFileSync(path.join(to, 'raw/mail/mail-1.eml'), 'utf8'), token);
  assert.deepEqual(fs.readdirSync(path.join(to, 'plain/mail')), []);
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(cfg));
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
