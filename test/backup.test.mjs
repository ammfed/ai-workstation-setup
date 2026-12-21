// Tests for templates/backup/bin/backup.mjs against a throwaway home folder: a backup holds no
// plain text, leaves out secret-named and secret-holding files and files over the size cap, records
// a git checkout to clone again, and a restore into another folder is byte for byte the same
// (content, mode, time, and the text of links, except absolute links into the old home, which
// point into the new folder). The data key opens only with a holder's key, and a holder can be
// added and removed without touching the files. A second run with no change adds no blob.
// Needs git and age on PATH (skipped without age); gitleaks is replaced by a stand-in script.
// Run: node --test test/backup.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'templates', 'backup', 'bin', 'backup.mjs');
const hasAge = spawnSync('age', ['--version']).status === 0 && spawnSync('age-keygen', ['--version']).status === 0;
const skip = process.platform === 'win32' || !hasAge ? 'needs age and age-keygen on PATH (and a POSIX system)' : false;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-test-'));
const home = path.join(tmp, 'home');
const email = ['tester', 'example.invalid'].join('@');
const gitconfig = path.join(tmp, 'gitconfig');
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
const sh = (cmd, cwd = tmp) => {
  const r = spawnSync('sh', ['-c', cmd], { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 0, `${cmd}\n${r.stderr}`);
  return r.stdout.trim();
};
const backup = (...args) => spawnSync(process.execPath, [script, ...args, '--config', path.join(tmp, 'config.json')], { env, encoding: 'utf8' });
const write = (rel, text, mode) => {
  const f = path.join(home, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  if (mode) fs.chmodSync(f, mode);
  return f;
};
const blobCount = () => sh('find store/blobs -name "*.age" | wc -l');

// A stand-in for gitleaks: flags every file whose text says FLAG-ME, in gitleaks' JSON report form.
const fakeGitleaks = path.join(tmp, 'fake-gitleaks.mjs');
fs.writeFileSync(
  fakeGitleaks,
  `#!/usr/bin/env node
import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2); const dir = a[1]; const out = a[a.indexOf('--report-path') + 1];
const found = [];
const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else if (fs.readFileSync(p, 'utf8').includes('FLAG-ME')) found.push({ File: p }); } };
walk(dir);
// The scan must get copies: a hard link would add a second link to a live file.
const linked = (d) => fs.readdirSync(d).some((n) => { const p = path.join(d, n); const st = fs.statSync(p); return st.isDirectory() ? linked(p) : st.nlink > 1; });
if (linked(dir)) { console.error('a scanned file is a hard link'); process.exit(3); }
fs.writeFileSync(out, JSON.stringify(found));
`,
  { mode: 0o755 },
);

test('backup, restore and verify, byte for byte, with nothing in plain text', { skip }, () => {
  fs.writeFileSync(gitconfig, `[url "${path.join(tmp, 'remotes')}/"]\n\tinsteadOf = https://git.example.invalid/\n`);
  // The records: text, a binary bigger than one chunk, a link, odd modes and times.
  write('.fm/data/notes.md', 'the captain said hello\n', 0o640);
  sh(`touch -d '2024-02-03 04:05:06' "${path.join(home, '.fm/data/notes.md')}"`);
  fs.writeFileSync(path.join(home, '.fm/data/big.bin'), Buffer.alloc(3 * 1024 * 1024 + 17, 7));
  fs.symlinkSync('notes.md', path.join(home, '.fm/data/link.md'));
  // Intent: a restore into another home moves absolute links into that home (and leaves others alone).
  fs.symlinkSync(path.join(home, '.fm/data/notes.md'), path.join(home, '.fm/data/abs-link.md'));
  fs.symlinkSync('/usr/bin', path.join(home, '.fm/data/outside-link'));
  write('.fm/data/run.sh', '#!/bin/sh\necho hi\n', 0o750);
  write('.fm/state/job.json', '{"ok":true}\n');
  write('.claude/projects/p1/memory/MEMORY.md', 'remember this\n');
  // Never in a backup: secret names, secret content, bulk and oversized files.
  write('.fm/data/.env', 'X=1\n');
  // The installer's answers file is kept despite its name, and still goes through the secret scan.
  write('.fm/data/answers.env', 'MODULES=core\n');
  write('.fm/data/old/answers.env', 'FLAG-ME\n');
  write('.fm/data/api-token.txt', 'nothing\n');
  write('.fm/data/leak.md', `key ghp_${'A1b2C3d4'.repeat(5)}\n`);
  write('.fm/data/flagged.md', 'FLAG-ME\n');
  write('.fm/data/node_modules/x/index.js', 'x\n');
  fs.writeFileSync(path.join(home, '.fm/data/huge.bin'), Buffer.alloc(6 * 1024 * 1024));
  write('.fm/data/archive-old/a.md', 'old\n');
  // A checkout whose commit is on its remote, with one changed and one untracked file.
  sh(`git init -q --bare -b main remotes/tool.git && git clone -q https://git.example.invalid/tool.git seed && cd seed && echo one > a.txt && echo two > b.txt && git add . && git commit -qm init && git push -q origin main`);
  sh(`git clone -q https://git.example.invalid/tool.git "${path.join(home, '.fm/data/tool')}"`);
  // A checkout on a branch that was merged and deleted upstream: its stale origin/gone ref must not
  // count, so it is copied whole.
  sh(`cd seed && git checkout -qb gone && echo three > c.txt && git add . && git commit -qm gone && git push -q origin gone`);
  sh(`git clone -q -b gone https://git.example.invalid/tool.git "${path.join(home, '.fm/data/merged')}" && cd seed && git push -q origin --delete gone`);
  write('.fm/data/tool/a.txt', 'one, changed\n');
  write('.fm/data/tool/new.txt', 'untracked\n');

  sh(`age-keygen -o holder.txt 2>/dev/null`);
  const holder = sh('age-keygen -y holder.txt');
  fs.writeFileSync(
    path.join(tmp, 'config.json'),
    JSON.stringify({
      store: path.join(tmp, 'store'),
      state: path.join(tmp, 'state'),
      sources: [{ path: '~/.fm', parts: ['data', 'state'], exclude: ['archive-old/'] }, '~/.claude/projects/*/memory'],
      maxFileMB: 5,
      chunkMB: 1,
      gitleaks: fakeGitleaks,
      skipMetered: false,
    }),
  );

  const init = backup('init-key', '--holder', holder);
  assert.equal(init.status, 0, init.stderr);
  const dataPub = init.stdout.trim();
  assert.match(dataPub, /^age1/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8')).recipients, [dataPub]);

  const first = backup('run');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /held back 3 new file/);

  // No path or content of the records is readable in the store.
  const grep = spawnSync('grep', ['-rlaE', 'captain said|remember this|notes\\.md|MEMORY', path.join(tmp, 'store'), '--exclude-dir=.git'], { encoding: 'utf8' });
  assert.equal(grep.stdout, '');

  const plan = JSON.parse(backup('plan', '--identity', path.join(tmp, 'holder.txt')).stdout);
  assert.deepEqual(plan.held.sort(), ['.fm/data/flagged.md', '.fm/data/leak.md', '.fm/data/old/answers.env']);
  assert.ok(!plan.leftOut.secretName.includes('.fm/data/answers.env'));
  assert.ok(plan.leftOut.secretName.includes('.fm/data/.env'));
  assert.ok(plan.leftOut.secretName.includes('.fm/data/api-token.txt'));
  assert.deepEqual(plan.leftOut.tooLarge.map((t) => t.p), ['.fm/data/huge.bin']);
  assert.equal(plan.checkouts.length, 1);
  assert.equal(plan.checkouts[0].url, 'https://git.example.invalid/tool.git');

  // A run with nothing changed writes no new blob.
  const before = blobCount();
  const again = backup('run');
  assert.equal(again.status, 0);
  assert.equal(blobCount(), before);
  // and prints nothing, so the daily pass has nothing to report.
  assert.equal(again.stdout, '');

  // A restore into an empty folder is the same, byte for byte (links into the old home aside).
  const to = path.join(tmp, 'restored');
  const restored = backup('restore', '--identity', path.join(tmp, 'holder.txt'), '--root', to);
  assert.equal(restored.status, 0, restored.stderr);
  const verify = backup('verify', '--identity', path.join(tmp, 'holder.txt'), '--root', to);
  assert.equal(verify.status, 0, verify.stdout);
  assert.match(verify.stdout, / 0 difference/);
  assert.deepEqual(fs.readFileSync(path.join(to, '.fm/data/big.bin')), fs.readFileSync(path.join(home, '.fm/data/big.bin')));
  assert.equal(fs.statSync(path.join(to, '.fm/data/run.sh')).mode & 0o777, 0o750);
  assert.equal(fs.statSync(path.join(to, '.fm/data/notes.md')).mtimeMs, fs.statSync(path.join(home, '.fm/data/notes.md')).mtimeMs);
  assert.equal(fs.readlinkSync(path.join(to, '.fm/data/link.md')), 'notes.md');
  assert.equal(fs.readlinkSync(path.join(to, '.fm/data/abs-link.md')), path.join(to, '.fm/data/notes.md'));
  assert.equal(fs.readlinkSync(path.join(to, '.fm/data/outside-link')), '/usr/bin');
  assert.equal(fs.readFileSync(path.join(to, '.fm/data/abs-link.md'), 'utf8'), fs.readFileSync(path.join(home, '.fm/data/notes.md'), 'utf8'));

  // Intent: a file the restore changed on purpose is not reported; every other difference still is.
  fs.writeFileSync(path.join(to, '.fm/data/answers.env'), 'MODULES=core\nSETUP_OVERLAY=/new/home\n');
  const rewritten = (...extra) => backup('verify', '--identity', path.join(tmp, 'holder.txt'), '--root', to, ...extra);
  assert.match(rewritten().stdout, /answers\.env: size/);
  assert.match(rewritten('--changed-on-purpose', '.fm/data/answers.env').stdout, / 0 difference/);
  // A missing rewritten file is still reported.
  fs.renameSync(path.join(to, '.fm/data/answers.env'), path.join(to, '.fm/data/answers.env.hidden'));
  assert.match(rewritten('--changed-on-purpose', '.fm/data/answers.env').stdout, /answers\.env: missing/);
  fs.renameSync(path.join(to, '.fm/data/answers.env.hidden'), path.join(to, '.fm/data/answers.env'));
  fs.writeFileSync(path.join(to, '.fm/data/answers.env'), 'MODULES=core\n');

  // Intent: verify catches a restored link that still points into the old home.
  fs.rmSync(path.join(to, '.fm/data/abs-link.md'));
  fs.symlinkSync(path.join(home, '.fm/data/notes.md'), path.join(to, '.fm/data/abs-link.md'));
  const stale = backup('verify', '--identity', path.join(tmp, 'holder.txt'), '--root', to);
  assert.equal(stale.status, 1);
  assert.match(stale.stdout, /abs-link\.md: link points to .*, was .* \(expected /);
  // and a link that points as recorded but at nothing is reported as broken.
  fs.rmSync(path.join(to, '.fm/data/abs-link.md'));
  fs.symlinkSync(path.join(to, '.fm/data/notes.md'), path.join(to, '.fm/data/abs-link.md'));
  const target = path.join(to, '.fm/data/notes.md');
  fs.renameSync(target, `${target}.hidden`);
  const broken = backup('verify', '--identity', path.join(tmp, 'holder.txt'), '--root', to);
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /abs-link\.md: link to .* is broken/);
  fs.renameSync(`${target}.hidden`, target);
  assert.equal(fs.readFileSync(path.join(to, '.fm/data/tool/a.txt'), 'utf8'), 'one, changed\n');
  assert.equal(fs.readFileSync(path.join(to, '.fm/data/tool/b.txt'), 'utf8'), 'two\n');
  assert.equal(fs.readFileSync(path.join(to, '.fm/data/answers.env'), 'utf8'), 'MODULES=core\n');
  assert.equal(fs.readFileSync(path.join(to, '.fm/data/merged/c.txt'), 'utf8'), 'three\n');
  assert.ok(fs.existsSync(path.join(to, '.fm/data/merged/.git/HEAD')));
  assert.ok(!fs.existsSync(path.join(to, '.fm/data/old/answers.env')));
  for (const gone of ['.env', 'api-token.txt', 'leak.md', 'flagged.md', 'node_modules', 'huge.bin', 'archive-old']) assert.ok(!fs.existsSync(path.join(to, '.fm/data', gone)), gone);

  // A changed file shows up in verify, and the next run stores only it.
  write('.fm/data/notes.md', 'changed\n', 0o640);
  const differs = backup('verify', '--identity', path.join(tmp, 'holder.txt'));
  assert.equal(differs.status, 1);
  assert.match(differs.stdout, /\.fm\/data\/notes\.md: (size|content)/);
  assert.equal(backup('run').status, 0);
  assert.equal(blobCount(), before);
});

test('only a holder opens the backup, and holders change without re-encrypting the files', { skip }, () => {
  sh('age-keygen -o other.txt 2>/dev/null');
  const other = sh('age-keygen -y other.txt');
  assert.notEqual(backup('plan', '--identity', path.join(tmp, 'other.txt')).status, 0);
  const blobs = sh('git -C store rev-parse HEAD:blobs');
  const added = backup('add-holder', '--identity', path.join(tmp, 'holder.txt'), '--holder', other, '--check-identity', path.join(tmp, 'other.txt'));
  assert.equal(added.status, 0, added.stderr);
  assert.equal(backup('plan', '--identity', path.join(tmp, 'other.txt')).status, 0);
  const removed = backup('remove-holder', '--identity', path.join(tmp, 'other.txt'), '--holder', sh('age-keygen -y holder.txt'));
  assert.equal(removed.status, 0, removed.stderr);
  assert.notEqual(backup('plan', '--identity', path.join(tmp, 'holder.txt')).status, 0);
  assert.equal(sh('git -C store rev-parse HEAD:blobs'), blobs);
  // A private key is refused where a public one belongs, and the last holder cannot be removed.
  assert.notEqual(backup('add-holder', '--identity', path.join(tmp, 'other.txt'), '--holder', 'AGE-SECRET-KEY-1XYZ').status, 0);
  assert.notEqual(backup('remove-holder', '--identity', path.join(tmp, 'other.txt'), '--holder', other).status, 0);
});

test('a backup without gitleaks or without recipients refuses to run', { skip }, () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfg, gitleaks: path.join(tmp, 'no-such-gitleaks') }));
  assert.equal(backup('run').status, 2);
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfg, recipients: [] }));
  assert.equal(backup('run').status, 2);
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(cfg));
});

test('the manifest lists versions and the programs in ~/.local/bin', { skip }, () => {
  write('.local/bin/tool', '#!/bin/sh\n', 0o755);
  fs.symlinkSync('tool', path.join(home, '.local/bin/tool-link'));
  const r = backup('manifest');
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(r.stdout);
  assert.match(m.versions.node, /^v\d+/);
  assert.equal(m.localBin.tool.size, 10);
  assert.match(m.localBin.tool.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(m.localBin['tool-link'], { link: 'tool' });
});

test('the tools step does not call a link into the old home different once restored under a new home', { skip }, () => {
  // Intent: a correctly mapped ~/.local/bin link is not reported as a difference (DOTF-50).
  fs.symlinkSync(path.join(home, '.local/bin/tool'), path.join(home, '.local/bin/abs-tool'));
  assert.equal(backup('run').status, 0, 'the run needs a current holder');
  const other = path.join(tmp, 'other-home');
  fs.mkdirSync(path.join(other, '.local/bin'), { recursive: true });
  fs.copyFileSync(path.join(home, '.local/bin/tool'), path.join(other, '.local/bin/tool'));
  fs.chmodSync(path.join(other, '.local/bin/tool'), 0o755);
  fs.symlinkSync(path.join(other, '.local/bin/tool'), path.join(other, '.local/bin/abs-tool'));
  fs.symlinkSync('tool', path.join(other, '.local/bin/tool-link'));
  const r = spawnSync(process.execPath, [script, 'tools', '--dry-run', '--identity', path.join(tmp, 'other.txt'), '--config', path.join(tmp, 'config.json')], { env: { ...env, HOME: other }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /tool-link|apt|\S/s, 'the step printed nothing, so it did not run');
  assert.ok(!/abs-tool/.test(r.stdout), r.stdout);
  fs.rmSync(path.join(other, '.local/bin/abs-tool'));
  fs.symlinkSync('/usr/bin/env', path.join(other, '.local/bin/abs-tool'));
  const wrong = spawnSync(process.execPath, [script, 'tools', '--dry-run', '--identity', path.join(tmp, 'other.txt'), '--config', path.join(tmp, 'config.json')], { env: { ...env, HOME: other }, encoding: 'utf8' });
  assert.match(wrong.stdout, /~\/\.local\/bin\/abs-tool: links to \/usr\/bin\/env/);
});

// Bug: restoring a real 181625-entry index crashed because readIndex spread each shard into push().
test('readIndex reads a shard of 181625 entries, and several shards in order', { skip }, async () => {
  const { readIndex } = await import('../templates/backup/bin/backup.mjs');
  const store = path.join(tmp, 'big-store');
  fs.mkdirSync(path.join(store, 'index'), { recursive: true });
  sh(`age-keygen -o big-holder.txt 2>/dev/null`);
  const pub = sh(`age-keygen -y big-holder.txt`);
  const seal = (rel, value) => {
    const plain = path.join(tmp, 'seal.gz');
    fs.writeFileSync(plain, zlib.gzipSync(JSON.stringify(value)));
    sh(`age -r ${pub} -o "${path.join(store, rel)}" "${plain}"`);
  };
  const mk = (n, from) => Array.from({ length: n }, (_, i) => ({ path: `/home/u/f${from + i}`, size: i }));
  seal('index/big.age', mk(181625, 0));
  seal('index/small.age', mk(3, 181625));
  seal('index.age', { manifest: {}, shards: [{ name: 'big', count: 181625 }, { name: 'small', count: 3 }] });
  const index = await readIndex({ store, age: 'age' }, path.join(tmp, 'big-holder.txt'));
  assert.equal(index.entries.length, 181628);
  assert.equal(index.entries[0].path, '/home/u/f0');
  assert.equal(index.entries[181624].path, '/home/u/f181624');
  assert.equal(index.entries[181627].path, '/home/u/f181627');
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('a file that grows after it is listed is backed up at its listed size', async () => {
  const { chunkIds, readChunk } = await import('../templates/backup/bin/backup.mjs');
  const crypto = await import('node:crypto');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-grow-'));
  const id = (salt, data) => crypto.createHash('sha256').update(salt).update(data).digest('hex');
  try {
    // Listed empty, then a log line was written before it was hashed.
    const log = path.join(dir, 'run.log');
    fs.writeFileSync(log, 'backup: started\n');
    assert.deepEqual(chunkIds(log, 0, 'salt', 1), [id('salt', Buffer.alloc(0))]);
    assert.equal(readChunk(log, 0, 1, 0).length, 0);
    // Listed at 1.5 MB in 1 MB chunks, then it grew: the last chunk stops at the listed size.
    const big = path.join(dir, 'big.bin');
    const data = Buffer.alloc(2 * 1024 * 1024, 7);
    fs.writeFileSync(big, data);
    const listed = 1.5 * 1024 * 1024;
    const ids = chunkIds(big, listed, 'salt', 1);
    assert.deepEqual(ids, [id('salt', data.subarray(0, 1024 * 1024)), id('salt', data.subarray(1024 * 1024, listed))]);
    assert.equal(id('salt', readChunk(big, 1, 1, listed - 1024 * 1024)), ids[1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
