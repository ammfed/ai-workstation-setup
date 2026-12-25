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
// https://git.example.invalid/ stands for the bare repositories under tmp/remotes. The stand-in
// remotes are local paths, which git refuses to clone a submodule from unless allowed. The
// initial branch is main, as many people set it, and the branch the fixtures use: a restore's
// git init then starts on a branch the backup also holds (review finding: such a folder was taken
// for one already checked out).
const fakeRemotes = () => fs.writeFileSync(gitconfig, `[url "${path.join(tmp, 'remotes')}/"]\n\tinsteadOf = https://git.example.invalid/\n[protocol "file"]\n\tallow = always\n[init]\n\tdefaultBranch = main\n`);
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
  fakeRemotes();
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
  // Intent (keep a design system's files named like secrets): a tokens/ folder, a tokens.css and a
  // SecretsTab component, as in the design skill the Infinitary app ships. Real key and token files stay out:
  // a data file in such a folder, token and client-secret files, a sign-in folder, and a document
  // named for the passwords it holds.
  write('.fm/data/design/tokens/colors.css', ':root { --accent: #2f6fde; }\n');
  write('.fm/data/design/tokens.css', ':root { --space-2: 8px; }\n');
  write('.fm/data/design/components/secrets/SecretsTab.prompt.md', '# Secrets tab\n');
  write('.fm/data/design/tokens/github', 'nothing\n');
  write('.fm/data/token.json', '{}\n');
  write('.fm/data/client_secret.json', '{}\n');
  write('.fm/data/auth/session.json', '{}\n');
  write('.fm/data/secrets/passwords.md', 'nothing\n');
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
  // Intent (folder rules reach a checkout's untracked files): sign-in and key folders stay out
  // inside a checkout that is cloned again, as anywhere else, while source files in a word folder
  // and ordinary nested files still go in.
  write('.fm/data/tool/auth/session.json', '{}\n');
  write('.fm/data/tool/auth/login.js', 'export const login = () => {};\n');
  write('.fm/data/tool/.ssh/config', 'Host *\n');
  write('.fm/data/tool/secrets/keys.json', '{}\n');
  write('.fm/data/tool/docs/guide.md', '# Guide\n');
  // Intent (a repository git lists as one folder inside a checkout is backed up): an untracked
  // repository with no remote is copied whole, with folder rules applied inside it, and one whose
  // commit is on its remote, below an untracked folder, is cloned again at its commit.
  const notes = path.join(home, '.fm/data/tool/notes');
  sh(`git init -q -b main "${notes}" && cd "${notes}" && echo kept > kept.md && git add . && git commit -qm notes`);
  write('.fm/data/tool/notes/draft.md', 'not committed\n');
  write('.fm/data/tool/notes/.env', 'X=1\n');
  write('.fm/data/tool/notes/auth/session.json', '{}\n');
  sh(`git init -q --bare -b main remotes/lib.git && git clone -q https://git.example.invalid/lib.git libseed && cd libseed && echo lib > lib.txt && git add . && git commit -qm lib && git push -q origin main`);
  sh(`git clone -q https://git.example.invalid/lib.git "${path.join(home, '.fm/data/tool/vendor/lib')}"`);
  write('.fm/data/tool/vendor/lib/local.txt', 'only here\n');
  write('.fm/data/tool/vendor/README.md', '# Vendor\n');
  // Intent (review choice: also back up a submodule's git data): a submodule with a commit on no
  // remote is copied whole, and its git data in the checkout's .git/modules goes in with it, so
  // the restored submodule holds that commit and its branches.
  sh(`git submodule add -q https://git.example.invalid/lib.git mod && cd mod && echo sub > sub.txt && git add . && git commit -qm sub && git branch secrets`, path.join(home, '.fm/data/tool'));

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
  // A folder left out for its name is listed, not the files in it.
  const leftOutForName = (p) => plan.leftOut.secretName.some((q) => `.fm/data/${p}` === q || `.fm/data/${p}`.startsWith(`${q}/`));
  for (const p of ['design/tokens/colors.css', 'design/tokens.css', 'design/components/secrets/SecretsTab.prompt.md']) assert.ok(!leftOutForName(p), p);
  for (const p of ['design/tokens/github', 'token.json', 'client_secret.json', 'auth/session.json', 'secrets/passwords.md']) assert.ok(plan.leftOut.secretName.includes(`.fm/data/${p}`), p);
  for (const p of ['tool/auth/session.json', 'tool/.ssh', 'tool/secrets/keys.json']) assert.ok(plan.leftOut.secretName.includes(`.fm/data/${p}`), p);
  for (const p of ['tool/auth/login.js', 'tool/docs/guide.md']) assert.ok(!leftOutForName(p), p);
  assert.deepEqual(plan.leftOut.tooLarge.map((t) => t.p), ['.fm/data/huge.bin']);
  for (const p of ['tool/notes/.env', 'tool/notes/auth/session.json']) assert.ok(plan.leftOut.secretName.includes(`.fm/data/${p}`), p);
  assert.deepEqual(
    plan.checkouts.map((c) => [c.p, c.url]),
    [
      ['.fm/data/tool', 'https://git.example.invalid/tool.git'],
      ['.fm/data/tool/vendor/lib', 'https://git.example.invalid/lib.git'],
    ],
  );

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
  for (const gone of ['.env', 'api-token.txt', 'leak.md', 'flagged.md', 'node_modules', 'huge.bin', 'archive-old', 'design/tokens/github', 'token.json', 'client_secret.json', 'auth/session.json', 'secrets/passwords.md']) assert.ok(!fs.existsSync(path.join(to, '.fm/data', gone)), gone);
  for (const gone of ['auth/session.json', '.ssh', 'secrets/keys.json']) assert.ok(!fs.existsSync(path.join(to, '.fm/data/tool', gone)), gone);
  for (const gone of ['notes/.env', 'notes/auth/session.json']) assert.ok(!fs.existsSync(path.join(to, '.fm/data/tool', gone)), gone);
  for (const repo of ['tool/notes', 'tool/vendor/lib', 'tool/mod']) assert.equal(sh('git rev-parse "HEAD^{commit}"', path.join(to, '.fm/data', repo)), sh('git rev-parse HEAD', path.join(home, '.fm/data', repo)), repo);
  // A submodule's branch named like a secret is a branch name, not a secret.
  assert.equal(sh('git rev-parse --verify -q secrets', path.join(to, '.fm/data/tool/mod')), sh('git rev-parse HEAD', path.join(home, '.fm/data/tool/mod')));
  for (const kept of ['tool/mod/sub.txt', 'tool/notes/kept.md', 'tool/notes/draft.md', 'tool/vendor/lib/local.txt', 'tool/vendor/README.md', 'tool/auth/login.js', 'tool/docs/guide.md', 'design/tokens/colors.css', 'design/tokens.css', 'design/components/secrets/SecretsTab.prompt.md']) assert.deepEqual(fs.readFileSync(path.join(to, '.fm/data', kept)), fs.readFileSync(path.join(home, '.fm/data', kept)), kept);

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
  // Intent: a correctly mapped ~/.local/bin link is not reported as a difference.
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

// Intent: the backup carries every git ref that is on no remote (saved task work under
// refs/infinitary/, unpushed branches) for each backed-up checkout that has a remote, a restore
// puts them back, and verify names any that is missing.
test('refs that are on no remote are backed up, put back and verified', { skip }, () => {
  fakeRemotes();
  sh('git init -q --bare -b main remotes/work.git && git clone -q https://git.example.invalid/work.git wseed && cd wseed && echo base > a.txt && git add . && git commit -qm base && git push -q origin main && git checkout -qb done && echo done > done.txt && git add . && git commit -qm done && git push -q origin done');
  // `src/work` is found by the walk of a source; `dots` is only a `repos` entry, like a dotfiles clone.
  const work = path.join(home, 'src', 'work');
  const dots = path.join(home, 'dots');
  sh(`git clone -q https://git.example.invalid/work.git "${work}" && git clone -q https://git.example.invalid/work.git "${dots}"`);
  const commit = (dir, branch, file, text) => {
    sh(`git checkout -qb ${branch} origin/main && mkdir -p "$(dirname ${file})" && printf '%s\n' '${text}' > ${file} && git add -f ${file} && git commit -qm ${branch}`, dir);
    const sha = sh('git rev-parse HEAD', dir);
    sh('git checkout -q main', dir);
    return sha;
  };
  const kept = commit(work, 'tmp-kept', 'task.md', 'work a task saved');
  sh(`git update-ref refs/infinitary/kept/1a2b3c4d ${kept} && git branch -qD tmp-kept`, work);
  const feature = commit(work, 'feature', 'lib/password.mjs', 'export const askPassword = () => {};');
  // Source files and filled-in-elsewhere templates are not held back for their names.
  sh('git checkout -q feature && echo "MODULES=core" > answers.full-workflow.env && echo "API_URL=" > .env.example && git add -f . && git commit -qm templates && git checkout -q main', work);
  const featureTip = sh('git rev-parse feature', work);
  commit(work, 'env-file', '.env', 'X=1');
  commit(work, 'flagged', 'notes.md', 'FLAG-ME');
  sh('git tag -a -m release v1 main', work);
  const tag = sh('git rev-parse v1', work);
  sh('echo stashed >> a.txt && git stash push -q', work);
  const stash = sh('git rev-parse refs/stash', work);
  sh('git branch -q done origin/done', work);
  // dots: main holds a commit that was never pushed, and the remote has moved on since.
  sh('echo mine > mine.txt && git add . && git commit -qm mine', dots);
  const mine = sh('git rev-parse HEAD', dots);
  sh('cd wseed && git checkout -q main && echo later > later.txt && git add . && git commit -qm later && git push -q origin main');

  sh('age-keygen -o refs-holder.txt 2>/dev/null');
  const holder = sh('age-keygen -y refs-holder.txt');
  const cfg = path.join(tmp, 'refs-config.json');
  fs.writeFileSync(cfg, JSON.stringify({ store: path.join(tmp, 'refs-store'), state: path.join(tmp, 'refs-state'), sources: ['~/src'], repos: [{ name: 'dotfiles', path: '~/dots' }], gitleaks: fakeGitleaks, skipMetered: false }));
  const engine = (...args) => spawnSync(process.execPath, [script, ...args, '--config', cfg], { env, encoding: 'utf8' });
  const identity = ['--identity', path.join(tmp, 'refs-holder.txt')];
  assert.equal(engine('init-key', '--holder', holder).status, 0);

  const first = engine('run');
  assert.equal(first.status, 0, first.stderr);
  // The two refs whose commits add a secret are named; the unpushed commit of dots is saved, so it
  // is not reported as one a restore cannot get.
  assert.match(first.stdout, /add what looks like a secret: src\/work refs\/heads\/env-file, src\/work refs\/heads\/flagged /);
  assert.ok(!/is on no remote branch/.test(first.stdout), first.stdout);
  const plan = JSON.parse(engine('plan', ...identity).stdout);
  const names = Object.fromEntries(plan.refs.map((b) => [b.p, b.refs.map((r) => r.name).sort()]));
  assert.deepEqual(names, {
    dots: ['refs/heads/main'],
    'src/work': ['refs/heads/feature', 'refs/infinitary/kept/1a2b3c4d', 'refs/stash', 'refs/tags/v1'],
  });

  // Nothing changed: no new blob, and the held refs are not reported again.
  const blobs = () => sh('find refs-store/blobs -name "*.age" | sort');
  const before = blobs();
  const again = engine('run');
  assert.equal(again.stdout, '', again.stderr);
  assert.equal(blobs(), before);

  // A held-back ref stays held back, and named, under a new name.
  sh('git branch -m flagged renamed', work);
  assert.match(engine('run').stdout, /add what looks like a secret: src\/work refs\/heads\/renamed /);
  const held = JSON.parse(engine('plan', ...identity).stdout).refs.find((b) => b.p === 'src/work');
  assert.ok(!held.refs.some((r) => r.name === 'refs/heads/renamed'), 'its commits are not in the backup');

  // A restore elsewhere: restore.sh clones the `repos` entries first, then the records step.
  const to = path.join(tmp, 'refs-restored');
  sh(`git clone -q https://git.example.invalid/work.git "${path.join(to, 'dots')}"`);
  const restored = engine('restore', ...identity, '--root', to);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(restored.stdout, /5 ref\(s\) put back/);
  const at = (repo, ref) => sh(`git -C "${path.join(to, repo)}" rev-parse ${ref}`);
  assert.equal(at('src/work', 'refs/infinitary/kept/1a2b3c4d'), kept);
  assert.equal(at('src/work', 'refs/heads/feature'), featureTip);
  assert.equal(at('src/work', 'refs/tags/v1'), tag);
  assert.equal(at('src/work', 'refs/stash'), stash);
  assert.match(sh(`git -C "${path.join(to, 'src/work')}" stash list`), /^stash@\{0\}/);
  assert.equal(at('dots', 'refs/heads/main'), mine);
  assert.equal(fs.readFileSync(path.join(to, 'dots', 'mine.txt'), 'utf8'), 'mine\n');
  sh(`git -C "${path.join(to, 'src/work')}" fsck --connectivity-only`);
  const verify = () => engine('verify', ...identity, '--root', to);
  const clean = verify();
  assert.match(clean.stdout, /and 5 ref\(s\) .*: 0 difference/, clean.stdout);

  // verify names a missing ref; one that only moved on still counts.
  const restoredWork = path.join(to, 'src', 'work');
  sh(`git update-ref -d refs/infinitary/kept/1a2b3c4d && git update-ref refs/heads/feature "$(git commit-tree -p feature -m more 'feature^{tree}')"`, restoredWork);
  const missing = verify();
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /src\/work: ref refs\/infinitary\/kept\/1a2b3c4d missing/);
  assert.match(missing.stdout, /: 1 difference/);

  // A ref that holds other work is never moved: the backed-up one goes beside it.
  sh(`git update-ref refs/infinitary/kept/1a2b3c4d ${feature}`, restoredWork);
  const second = engine('restore', ...identity, '--root', to);
  assert.match(second.stdout, /refs\/infinitary\/kept\/1a2b3c4d has other work here; the backed-up one is at refs\/restored\/infinitary\/kept\/1a2b3c4d/);
  assert.equal(at('src/work', 'refs/infinitary/kept/1a2b3c4d'), feature);
  assert.equal(at('src/work', 'refs/restored/infinitary/kept/1a2b3c4d'), kept);
});

test('unchanged submodules of a re-cloned checkout come back at their recorded commits', { skip }, () => {
  // Intent (a restore brings back a re-cloned checkout's submodules at their recorded commits, not
  // empty folders): `dep` sits at an older commit than its remote's newest, with its own submodule
  // `leaf`; `own` is at a commit only this machine has; `other` was never initialized here.
  // Intent (review finding: a nested submodule's change hidden by its parent's ignore setting is
  // not taken for an unchanged one): `dep/drift` has moved past the commit dep records, under
  // ignore = all, and must come back at its own commit; `dep/dirt` has a changed file, under
  // ignore = dirty, and must come back with it.
  fakeRemotes();
  sh('git init -q --bare -b main remotes/leaf.git && git clone -q https://git.example.invalid/leaf.git leafseed && cd leafseed && echo leaf > leaf.txt && git add . && git commit -qm leaf && git push -q origin main');
  sh('git init -q --bare -b main remotes/dep.git && git clone -q https://git.example.invalid/dep.git depseed && cd depseed && echo one > dep.txt && git submodule add -q https://git.example.invalid/leaf.git leaf && git submodule add -q https://git.example.invalid/leaf.git drift && git config -f .gitmodules submodule.drift.ignore all && git submodule add -q https://git.example.invalid/leaf.git dirt && git config -f .gitmodules submodule.dirt.ignore dirty && git add . && git commit -qm one && git push -q origin main');
  const pinned = sh('git rev-parse HEAD', path.join(tmp, 'depseed'));
  sh('cd depseed && echo two > dep.txt && git commit -qam two && git push -q origin main');
  sh('cd leafseed && echo newer > leaf.txt && git commit -qam newer && git push -q origin main');
  const leafTip = sh('git rev-parse HEAD', path.join(tmp, 'leafseed'));
  sh(`git init -q --bare -b main remotes/app.git && git clone -q https://git.example.invalid/app.git appseed && cd appseed && echo app > app.txt && git submodule add -q https://git.example.invalid/dep.git dep && git -C dep checkout -q ${pinned} && git submodule add -q https://git.example.invalid/leaf.git other && git add . && git commit -qm app && git push -q origin main`);
  const app = path.join(home, 'apps', 'app');
  sh(`git clone -q https://git.example.invalid/app.git "${app}" && cd "${app}" && git submodule update -q --init --recursive -- dep`);
  sh('git submodule add -q https://git.example.invalid/leaf.git own && cd own && echo mine > mine.txt && git add . && git commit -qm mine && cd .. && git add . && git commit -qm own && git push -q origin main', app);
  sh(`git -C dep/drift checkout -q ${leafTip} && echo edited > dep/dirt/leaf.txt`, app);
  const leafFirst = sh('git rev-parse HEAD', path.join(app, 'dep/dirt'));
  const leafHead = sh('git rev-parse HEAD', path.join(app, 'dep/leaf'));
  const ownHead = sh('git rev-parse HEAD', path.join(app, 'own'));
  assert.equal(sh('git status --porcelain --ignore-submodules=none', app), '');

  sh('age-keygen -o sub-holder.txt 2>/dev/null');
  const cfg = path.join(tmp, 'sub-config.json');
  fs.writeFileSync(cfg, JSON.stringify({ store: path.join(tmp, 'sub-store'), state: path.join(tmp, 'sub-state'), sources: ['~/apps'], gitleaks: fakeGitleaks, skipMetered: false }));
  const engine = (...args) => spawnSync(process.execPath, [script, ...args, '--config', cfg], { env, encoding: 'utf8' });
  const identity = ['--identity', path.join(tmp, 'sub-holder.txt')];
  assert.equal(engine('init-key', '--holder', sh('age-keygen -y sub-holder.txt')).status, 0);
  const ran = engine('run');
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, '');
  const plan = JSON.parse(engine('plan', ...identity).stdout);
  assert.deepEqual(plan.checkouts.map((c) => [c.p, c.head, c.submodules]), [
    ['apps/app', sh('git rev-parse HEAD', app), [{ p: 'dep', head: pinned }, { p: 'dep/leaf', head: leafHead }]],
    ['apps/app/dep/dirt', leafFirst, []],
    ['apps/app/dep/drift', leafTip, []],
  ]);

  const to = path.join(tmp, 'sub-restored');
  const restored = engine('restore', ...identity, '--root', to);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(restored.stdout, /3 checkout\(s\) cloned, 2 submodule\(s\)/);
  const at = (repo) => path.join(to, 'apps/app', repo);
  assert.equal(sh('git rev-parse HEAD', at('dep')), pinned);
  assert.equal(fs.readFileSync(at('dep/dep.txt'), 'utf8'), 'one\n');
  assert.equal(sh('git rev-parse HEAD', at('dep/leaf')), leafHead);
  assert.equal(fs.readFileSync(at('dep/leaf/leaf.txt'), 'utf8'), 'leaf\n');
  assert.equal(sh('git rev-parse HEAD', at('dep/drift')), leafTip);
  assert.equal(fs.readFileSync(at('dep/drift/leaf.txt'), 'utf8'), 'newer\n');
  assert.equal(sh('git rev-parse HEAD', at('dep/dirt')), leafFirst);
  assert.equal(fs.readFileSync(at('dep/dirt/leaf.txt'), 'utf8'), 'edited\n');
  // Copied whole, since its remote cannot give that commit back.
  assert.equal(sh('git rev-parse "HEAD^{commit}"', at('own')), ownHead);
  assert.equal(fs.readFileSync(at('own/mine.txt'), 'utf8'), 'mine\n');
  assert.deepEqual(fs.readdirSync(at('other')), []);
  const verify = () => engine('verify', ...identity, '--root', to);
  assert.match(verify().stdout, / 0 difference/);

  // verify names a submodule that is an empty folder again, and the restore run again fetches it.
  sh('git submodule deinit -q -f leaf', at('dep'));
  const missing = verify();
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /apps\/app\/dep\/leaf: submodule missing/);
  assert.match(engine('restore', ...identity, '--root', to).stdout, /0 checkout\(s\) cloned, 1 submodule\(s\)/);
  assert.equal(sh('git rev-parse HEAD', at('dep/leaf')), leafHead);
  assert.match(verify().stdout, / 0 difference/);
});

test('refs that exist only inside an unchanged submodule are backed up, put back and verified', { skip }, () => {
  // Intent (a restore of a re-cloned checkout puts back the branches, tags and stash that exist
  // only inside its unchanged submodules, as it does for the checkout itself): `lib` is unchanged
  // at a pushed commit, with an unpushed branch, a tag and a refs/infinitary ref only here, a stash,
  // and a branch whose commit adds a .env file; its submodule `lib/core` has an unpushed branch.
  // The checkout has a stash of its own, so a lib that is not there must not be read as having it.
  fakeRemotes();
  sh('git init -q --bare -b main remotes/subcore.git && git clone -q https://git.example.invalid/subcore.git subcoreseed && cd subcoreseed && echo core > core.txt && git add . && git commit -qm core && git push -q origin main');
  sh('git init -q --bare -b main remotes/sublib.git && git clone -q https://git.example.invalid/sublib.git sublibseed && cd sublibseed && echo lib > lib.txt && git submodule add -q https://git.example.invalid/subcore.git core && git add . && git commit -qm lib && git push -q origin main && git tag pushed && git push -q origin pushed && git checkout -qb done && echo done > done.txt && git add . && git commit -qm done && git push -q origin done');
  sh('git init -q --bare -b main remotes/subsite.git && git clone -q https://git.example.invalid/subsite.git subsiteseed && cd subsiteseed && echo site > site.txt && git submodule add -q https://git.example.invalid/sublib.git lib && git add . && git commit -qm site && git push -q origin main');
  const site = path.join(home, 'sites', 'site');
  sh(`git clone -q https://git.example.invalid/subsite.git "${site}" && cd "${site}" && git submodule update -q --init --recursive`);
  const lib = path.join(site, 'lib');
  const core = path.join(lib, 'core');
  const branch = (dir, name, file, text) => {
    sh(`git checkout -qb ${name} && printf '%s\n' '${text}' > ${file} && git add -f ${file} && git commit -qm ${name}`, dir);
    const sha = sh('git rev-parse HEAD', dir);
    sh('git checkout -q --detach HEAD@{1}', dir);
    return sha;
  };
  const wip = branch(lib, 'wip', 'wip.txt', 'lib work in progress');
  const kept = branch(lib, 'tmp-kept', 'task.md', 'lib task saved');
  sh(`git update-ref refs/infinitary/kept/5e6f7a8b ${kept} && git branch -qD tmp-kept`, lib);
  branch(lib, 'env-file', '.env', 'X=1');
  sh('git branch -q done origin/done && git tag -a -m local v2 HEAD && echo stashed >> lib.txt && git stash push -q', lib);
  const tag = sh('git rev-parse v2', lib);
  const stash = sh('git rev-parse refs/stash', lib);
  const coreWip = branch(core, 'core-wip', 'more.txt', 'core work in progress');
  sh('echo mine >> site.txt && git stash push -q', site);
  const libHead = sh('git rev-parse HEAD', lib);
  assert.equal(sh('git status --porcelain --ignore-submodules=none', site), '');

  sh('age-keygen -o subrefs-holder.txt 2>/dev/null');
  const cfg = path.join(tmp, 'subrefs-config.json');
  fs.writeFileSync(cfg, JSON.stringify({ store: path.join(tmp, 'subrefs-store'), state: path.join(tmp, 'subrefs-state'), sources: ['~/sites'], gitleaks: fakeGitleaks, skipMetered: false }));
  const engine = (...args) => spawnSync(process.execPath, [script, ...args, '--config', cfg], { env, encoding: 'utf8' });
  const identity = ['--identity', path.join(tmp, 'subrefs-holder.txt')];
  assert.equal(engine('init-key', '--holder', sh('age-keygen -y subrefs-holder.txt')).status, 0);
  const ran = engine('run');
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /add what looks like a secret: sites\/site\/lib refs\/heads\/env-file /);
  const plan = JSON.parse(engine('plan', ...identity).stdout);
  const names = Object.fromEntries(plan.refs.map((b) => [b.p, b.refs.map((r) => r.name).sort()]));
  assert.deepEqual(names, {
    'sites/site': ['refs/stash'],
    'sites/site/lib': ['refs/heads/wip', 'refs/infinitary/kept/5e6f7a8b', 'refs/stash', 'refs/tags/v2'],
    'sites/site/lib/core': ['refs/heads/core-wip'],
  });
  const blobs = () => sh('find subrefs-store/blobs -name "*.age" | sort');
  const before = blobs();
  const again = engine('run');
  assert.equal(again.stdout, '', again.stderr);
  assert.equal(blobs(), before);

  // lib's remote is away: its refs and core's are named, and verify does not take the checkout's
  // own stash for lib's.
  const to = path.join(tmp, 'subrefs-restored');
  fs.renameSync(path.join(tmp, 'remotes/sublib.git'), path.join(tmp, 'remotes/sublib-away.git'));
  const failed = engine('restore', ...identity, '--root', to);
  assert.equal(failed.status, 0, failed.stderr);
  assert.match(failed.stdout, /sites\/site\/lib: 4 ref\(s\) not put back, because the submodule is not fetched/);
  assert.match(failed.stdout, /sites\/site\/lib\/core: 1 ref\(s\) not put back, because the submodule is not fetched/);
  const at = (repo, ref) => sh(`git -C "${path.join(to, 'sites/site', repo)}" rev-parse ${ref}`);
  assert.equal(at('', 'refs/stash'), sh('git rev-parse refs/stash', site));
  const verify = () => engine('verify', ...identity, '--root', to);
  const away = verify();
  assert.equal(away.status, 1);
  assert.match(away.stdout, /sites\/site\/lib: ref refs\/stash missing/);
  assert.match(away.stdout, /sites\/site\/lib\/core: ref refs\/heads\/core-wip missing/);

  fs.renameSync(path.join(tmp, 'remotes/sublib-away.git'), path.join(tmp, 'remotes/sublib.git'));
  const restored = engine('restore', ...identity, '--root', to);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(restored.stdout, /2 submodule\(s\), 0 git folder\(s\) made anew, 5 ref\(s\) put back/);
  assert.equal(at('lib', 'HEAD'), libHead);
  assert.equal(at('lib', 'refs/heads/wip'), wip);
  assert.equal(at('lib', 'refs/infinitary/kept/5e6f7a8b'), kept);
  assert.equal(at('lib', 'refs/tags/v2'), tag);
  assert.equal(at('lib', 'refs/stash'), stash);
  assert.match(sh(`git -C "${path.join(to, 'sites/site/lib')}" stash list`), /^stash@\{0\}/);
  assert.equal(at('lib/core', 'refs/heads/core-wip'), coreWip);
  assert.notEqual(spawnSync('git', ['-C', path.join(to, 'sites/site/lib'), 'rev-parse', '--verify', '-q', 'refs/heads/env-file'], { env }).status, 0, 'a held-back ref is not put back');
  sh(`git -C "${path.join(to, 'sites/site/lib')}" fsck --connectivity-only`);
  assert.match(verify().stdout, /and 6 ref\(s\) .*: 0 difference/);

  sh('git update-ref -d refs/heads/core-wip', path.join(to, 'sites/site/lib/core'));
  const missing = verify();
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /sites\/site\/lib\/core: ref refs\/heads\/core-wip missing/);
  assert.match(missing.stdout, /: 1 difference/);
});

test('a linked worktree or submodule copied whole comes back as a working repository of its own', { skip }, () => {
  // Intent (a folder copied whole whose .git file points at a git folder the backup does not hold
  // restores as a working git folder): `code/app-feature` is a linked worktree of a re-cloned
  // checkout, on a branch with a commit only here; `wt/loose` is one detached at a commit only
  // here, of a repository with no remote outside every source; `vendor/mod` is a submodule with
  // an unpushed commit whose git folder, in the checkout's .git/modules, lies outside its source.
  // Each must come back at its commit and branch, with the same changes, into another root.
  // Intent (a restored checkout does not keep listing a worktree that came back as its own
  // repository): `code/solo` has no remote, so it is copied whole, with `code/solo-wt` beside it.
  // Intent (review finding: a rebuilt worktree carries only its own branch, and one whose remote
  // is a local path, which a new machine lacks, carries its whole history): `code/near-wt` is a
  // worktree of a clone of a local path.
  fakeRemotes();
  sh('git init -q --bare -b main remotes/wapp.git && git clone -q https://git.example.invalid/wapp.git wappseed && cd wappseed && echo app > app.txt && git add . && git commit -qm app && git push -q origin main');
  const app = path.join(home, 'code/app');
  sh(`git clone -q https://git.example.invalid/wapp.git "${app}" && git -C "${app}" worktree add -q -b feature ../app-feature`);
  const feature = path.join(home, 'code/app-feature');
  sh('echo feature > feature.txt && git add . && git commit -qm feature && echo changed >> app.txt && echo scratch > scratch.md', feature);
  const solo = path.join(home, 'code/solo');
  sh(`git init -q -b main "${solo}" && cd "${solo}" && echo solo > solo.txt && git add . && git commit -qm solo && git worktree add -q -b side ../solo-wt && cd ../solo-wt && echo side > side.txt && git add . && git commit -qm side`);
  sh('git init -q --bare -b main remotes/near.git && git clone -q https://git.example.invalid/near.git nearseed && cd nearseed && echo near > near.txt && git add . && git commit -qm near && git push -q origin main');
  const near = path.join(home, 'code/near');
  sh(`git clone -q "${path.join(tmp, 'remotes/near.git')}" "${near}" && git -C "${near}" worktree add -q -b topic ../near-wt && cd "${near}-wt" && echo topic > topic.txt && git add . && git commit -qm topic`);
  const lib = path.join(home, 'hidden/lib');
  const loose = path.join(home, 'wt/loose');
  sh(`git init -q -b main "${lib}" && cd "${lib}" && echo one > lib.txt && git add . && git commit -qm one && echo two > lib.txt && git commit -qam two && git worktree add -q --detach "${loose}" && cd "${loose}" && echo three > lib.txt && git commit -qam three`);
  sh('git init -q --bare -b main remotes/wlib.git && git clone -q https://git.example.invalid/wlib.git wlibseed && cd wlibseed && echo lib > mod.txt && git add . && git commit -qm lib && git push -q origin main');
  sh('git init -q --bare -b main remotes/wouter.git && git clone -q https://git.example.invalid/wouter.git wouterseed && cd wouterseed && echo outer > outer.txt && git submodule add -q https://git.example.invalid/wlib.git vendor/mod && git commit -qm outer && git push -q origin main');
  const mod = path.join(home, 'sub/proj/vendor/mod');
  sh(`git clone -q --recurse-submodules https://git.example.invalid/wouter.git "${path.join(home, 'sub/proj')}" && cd "${mod}" && git checkout -q main && echo mine > mod.txt && git commit -qam mine`);
  const repos = { 'code/app-feature': feature, 'code/solo-wt': path.join(home, 'code/solo-wt'), 'code/near-wt': path.join(home, 'code/near-wt'), 'wt/loose': loose, 'sub/proj/vendor/mod': mod };
  const was = Object.fromEntries(
    Object.entries(repos).map(([p, dir]) => [p, { head: sh('git rev-parse HEAD', dir), branch: spawnSync('git', ['-C', dir, 'symbolic-ref', '--short', '-q', 'HEAD'], { env, encoding: 'utf8' }).stdout.trim(), status: sh('git status --porcelain', dir), log: sh('git log --format=%H', dir) }]),
  );
  assert.equal(was['code/app-feature'].status, 'M app.txt\n?? scratch.md');
  assert.equal(was['wt/loose'].branch, '');

  sh('age-keygen -o wt-holder.txt 2>/dev/null');
  const cfg = path.join(tmp, 'wt-config.json');
  fs.writeFileSync(cfg, JSON.stringify({ store: path.join(tmp, 'wt-store'), state: path.join(tmp, 'wt-state'), sources: ['~/code', '~/sub/proj/vendor', '~/wt/loose'], gitleaks: fakeGitleaks, skipMetered: false }));
  const engine = (...args) => spawnSync(process.execPath, [script, ...args, '--config', cfg], { env, encoding: 'utf8' });
  const identity = ['--identity', path.join(tmp, 'wt-holder.txt')];
  assert.equal(engine('init-key', '--holder', sh('age-keygen -y wt-holder.txt')).status, 0);
  const ran = engine('run');
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, '');
  const plan = JSON.parse(engine('plan', ...identity).stdout);
  assert.deepEqual(plan.checkouts.map((c) => c.p), ['code/app']);
  assert.deepEqual(
    plan.rebuilt.map((r) => [r.p, r.url, r.head, r.branch]).sort(),
    [
      ['code/app-feature', 'https://git.example.invalid/wapp.git', was['code/app-feature'].head, 'feature'],
      ['code/near-wt', '', was['code/near-wt'].head, 'topic'],
      ['code/solo-wt', '', was['code/solo-wt'].head, 'side'],
      ['sub/proj/vendor/mod', 'https://git.example.invalid/wlib.git', was['sub/proj/vendor/mod'].head, 'main'],
      ['wt/loose', '', was['wt/loose'].head, ''],
    ],
  );

  // Intent (a restore run again finishes a git folder whose fetch failed): the submodule's remote
  // is away during the first restore.
  const to = path.join(tmp, 'wt-restored');
  fs.renameSync(path.join(tmp, 'remotes/wlib.git'), path.join(tmp, 'wlib-away.git'));
  const offline = engine('restore', ...identity, '--root', to);
  fs.renameSync(path.join(tmp, 'wlib-away.git'), path.join(tmp, 'remotes/wlib.git'));
  assert.equal(offline.status, 0, offline.stderr);
  assert.match(offline.stdout, /sub\/proj\/vendor\/mod: fetch from https:\/\/git\.example\.invalid\/wlib\.git failed/);
  assert.match(offline.stdout, /sub\/proj\/vendor\/mod: no commit checked out/);
  assert.match(offline.stdout, /1 checkout\(s\) cloned, .* 4 git folder\(s\) made anew/);
  const restored = engine('restore', ...identity, '--root', to);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(restored.stdout, /0 checkout\(s\) cloned, .* 1 git folder\(s\) made anew/);
  for (const [p, w] of Object.entries(was)) {
    const dir = path.join(to, p);
    assert.ok(fs.lstatSync(path.join(dir, '.git')).isDirectory(), `${p}/.git is a folder`);
    assert.equal(sh('git rev-parse HEAD', dir), w.head, p);
    assert.equal(spawnSync('git', ['-C', dir, 'symbolic-ref', '--short', '-q', 'HEAD'], { env, encoding: 'utf8' }).stdout.trim(), w.branch, p);
    assert.equal(sh('git status --porcelain', dir), w.status, p);
    assert.equal(sh('git log --format=%H', dir), w.log, p);
  }
  assert.equal(fs.readFileSync(path.join(to, 'code/app-feature/app.txt'), 'utf8'), 'app\nchanged\n');
  assert.equal(fs.readFileSync(path.join(to, 'code/app-feature/scratch.md'), 'utf8'), 'scratch\n');
  assert.equal(fs.readFileSync(path.join(to, 'wt/loose/lib.txt'), 'utf8'), 'three\n');
  assert.equal(fs.readFileSync(path.join(to, 'sub/proj/vendor/mod/mod.txt'), 'utf8'), 'mine\n');
  assert.equal(sh('git config --get remote.origin.url', path.join(to, 'sub/proj/vendor/mod')), 'https://git.example.invalid/wlib.git');
  assert.equal(sh('git for-each-ref --format="%(refname)" refs/heads', path.join(to, 'code/solo-wt')), 'refs/heads/side');
  const verify = () => engine('verify', ...identity, '--root', to);
  assert.match(verify().stdout, / 0 difference/);
  // The checkout copied whole lists only itself, so the worktree's branch can be checked out there.
  assert.equal(sh('git worktree list --porcelain', path.join(to, 'code/solo')).split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
  sh('git checkout -q side', path.join(to, 'code/solo'));
  const before = sh(`find "${path.join(tmp, 'wt-store/blobs')}" -name "*.age" | wc -l`);
  const again = engine('run');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, '');
  assert.equal(sh(`find "${path.join(tmp, 'wt-store/blobs')}" -name "*.age" | wc -l`), before);
  // verify names a rebuilt folder whose commit is no longer the backed-up one.
  sh('git checkout -q --detach HEAD~1', path.join(to, 'code/app-feature'));
  const moved = verify();
  assert.equal(moved.status, 1);
  assert.match(moved.stdout, new RegExp(`code/app-feature: git folder at ${sh('git rev-parse --short=12 HEAD~1', feature)}, was ${was['code/app-feature'].head.slice(0, 12)}`));
});

test('a run whose only new file the built-in patterns flag holds it back and goes on', { skip }, () => {
  // Intent (bug found in live proof: with every file to scan flagged before gitleaks, no file was
  // staged for it and gitleaks failed on the missing folder, which stopped the run).
  const token = `deploy with ghp_${'aB3dE5fG7h'.repeat(4)}\n`;
  write('flagged-only/deploy.md', token);
  const cfg = path.join(tmp, 'flagged-config.json');
  fs.writeFileSync(cfg, JSON.stringify({ store: path.join(tmp, 'flagged-store'), state: path.join(tmp, 'flagged-state'), sources: ['~/flagged-only'], recipients: [sh('age-keygen -o flagged-holder.txt 2>/dev/null && age-keygen -y flagged-holder.txt')], gitleaks: fakeGitleaks, skipMetered: false }));
  const ran = spawnSync(process.execPath, [script, 'run', '--config', cfg], { env, encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /held back 1 new file\(s\) that look like they hold a secret: flagged-only\/deploy\.md/);
});

test('a second backup run started while one is going does nothing', { skip }, () => {
  // Intent: the backup-only runs between daily passes never run over another one.
  const cfg = path.join(tmp, 'lock-config.json');
  const state = path.join(tmp, 'lock-state');
  fs.writeFileSync(cfg, JSON.stringify({ store: path.join(tmp, 'lock-store'), state, sources: [], recipients: [sh('age-keygen -o lock-holder.txt 2>/dev/null && age-keygen -y lock-holder.txt')], gitleaks: fakeGitleaks, skipMetered: false }));
  fs.mkdirSync(state);
  const engine = () => spawnSync(process.execPath, [script, 'run', '--verbose', '--config', cfg], { env, encoding: 'utf8' });
  const lock = path.join(state, 'run.lock');
  fs.writeFileSync(lock, String(process.pid));
  const busy = engine();
  assert.equal(busy.status, 0, busy.stderr);
  assert.match(busy.stderr, /another backup run is in progress/);
  assert.ok(fs.existsSync(lock), 'the other run keeps its lock');
  // A lock whose process is gone is taken over.
  fs.writeFileSync(lock, String(spawnSync(process.execPath, ['-e', '']).pid));
  const taken = engine();
  assert.ok(!/another backup run/.test(taken.stderr), taken.stderr);
  assert.ok(!fs.existsSync(lock), 'the lock goes when the run ends');
  // So is an old lock whose process number now belongs to another user's process (number 1).
  fs.writeFileSync(lock, '1');
  fs.utimesSync(lock, new Date(Date.now() - 7 * 3600_000), new Date(Date.now() - 7 * 3600_000));
  const reused = engine();
  assert.ok(!/another backup run/.test(reused.stderr), reused.stderr);
});

// Intent: restore.sh gives a clone back "the same as this exact moment", also when the commit it had
// checked out was never pushed.
test('restore.sh checks out an unpushed commit on another branch, and a detached one', { skip }, () => {
  fakeRemotes();
  sh('git init -q --bare -b main remotes/notes.git && git clone -q https://git.example.invalid/notes.git nseed && cd nseed && echo base > a.txt && git add . && git commit -qm base && git push -q origin main');
  const branched = path.join(home, 'branched');
  const detached = path.join(home, 'detached');
  sh(`git clone -q https://git.example.invalid/notes.git "${branched}" && git clone -q https://git.example.invalid/notes.git "${detached}"`);
  sh('git checkout -qb draft && echo draft > draft.txt && git add . && git commit -qm draft', branched);
  // Its default branch holds an unpushed commit too, so the records step moves that one first.
  sh('git checkout -q main && echo ahead > ahead.txt && git add . && git commit -qm ahead && git checkout -q draft', branched);
  const ahead = sh('git rev-parse main', branched);
  sh('git checkout -q --detach && echo loose > loose.txt && git add . && git commit -qm loose', detached);
  const draft = sh('git rev-parse HEAD', branched);
  const loose = sh('git rev-parse HEAD', detached);

  const cfg = path.join(tmp, 'head-config.json');
  fs.writeFileSync(cfg, JSON.stringify({ store: path.join(tmp, 'head-store'), state: path.join(tmp, 'head-state'), sources: [], repos: [{ name: 'branched', path: '~/branched' }, { name: 'detached', path: '~/detached' }], gitleaks: fakeGitleaks, skipMetered: false }));
  sh('age-keygen -o head-holder.txt 2>/dev/null');
  const engine = (...args) => spawnSync(process.execPath, [script, ...args, '--config', cfg], { env, encoding: 'utf8' });
  assert.equal(engine('init-key', '--holder', sh('age-keygen -y head-holder.txt')).status, 0);
  const ran = engine('run');
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(!/is on no remote branch/.test(ran.stdout), ran.stdout);

  const to = path.join(tmp, 'head-restored');
  // The records step refuses while the app runs; this machine's own processes must not decide that.
  const bin = path.join(tmp, 'no-app-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const restore = (step) =>
    spawnSync(path.join(repoRoot, 'restore.sh'), ['--backup', path.join(tmp, 'head-store'), '--identity', path.join(tmp, 'head-holder.txt'), '--store', path.join(tmp, 'head-copy'), '--step', step], {
      env: { ...env, HOME: to, PATH: `${bin}${path.delimiter}${env.PATH}` },
      // As a person runs it from anywhere: the script finds its own files.
      cwd: tmp,
      encoding: 'utf8',
    });
  fs.mkdirSync(to);
  assert.equal(restore('vault').status, 0);
  const records = restore('records');
  assert.equal(records.status, 0, records.stdout + records.stderr);
  const at = (repo) => [sh(`git -C "${path.join(to, repo)}" rev-parse HEAD`), sh(`git -C "${path.join(to, repo)}" rev-parse --abbrev-ref HEAD`)];
  assert.deepEqual(at('branched'), [draft, 'draft']);
  assert.equal(sh(`git -C "${path.join(to, 'branched')}" rev-parse main`), ahead);
  assert.deepEqual(at('detached'), [loose, 'HEAD']);
  assert.equal(fs.readFileSync(path.join(to, 'detached', 'loose.txt'), 'utf8'), 'loose\n');
  assert.match(records.stdout, /branched: checked out .* on draft\. Its setup command and copied files ran on an older commit/);
});

// Intent: the backup repository keeps every version, a restore fetches only the newest, and
// backups still push from that shallow copy.
test('restore.sh and a backup with no copy fetch only the newest backup version, and later backups still push', { skip }, () => {
  fakeRemotes();
  sh('git init -q --bare -b main remotes/versions.git');
  // file:// goes through git's transfer protocol; a plain path would ignore the depth.
  const url = `file://${path.join(tmp, 'remotes', 'versions.git')}`;
  const note = write('versions/note.txt', 'first\n');
  const config = { store: path.join(tmp, 'ver-store'), state: path.join(tmp, 'ver-state'), remote: url, sources: ['~/versions'], repos: [], gitleaks: fakeGitleaks, skipMetered: false };
  const cfg = path.join(tmp, 'ver-config.json');
  fs.writeFileSync(cfg, JSON.stringify(config));
  sh('age-keygen -o ver-holder.txt 2>/dev/null');
  const engine = (file, ...args) => {
    const r = spawnSync(process.execPath, [script, ...args, '--config', file], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  };
  engine(cfg, 'init-key', '--holder', sh('age-keygen -y ver-holder.txt'));
  const blobs = () => sh('git ls-tree -r --format="%(objectname)" main blobs', path.join(tmp, 'remotes', 'versions.git')).split('\n');
  // Backs up `text` and returns the git object of its blob.
  const version = (text) => {
    const before = blobs();
    fs.writeFileSync(note, text);
    engine(cfg, 'run');
    const added = blobs().filter((b) => !before.includes(b));
    assert.equal(added.length, 1);
    return added[0];
  };
  const first = version('first\n');
  const second = version('second\n');

  const to = path.join(tmp, 'ver-restored');
  fs.mkdirSync(to);
  const copy = path.join(tmp, 'ver-copy');
  const bin = path.join(tmp, 'ver-bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const restore = (step) =>
    spawnSync(path.join(repoRoot, 'restore.sh'), ['--backup', url, '--identity', path.join(tmp, 'ver-holder.txt'), '--store', copy, '--step', step], {
      env: { ...env, HOME: to, PATH: `${bin}${path.delimiter}${env.PATH}` },
      cwd: tmp,
      encoding: 'utf8',
    });
  const has = (object, dir = copy) => spawnSync('git', ['-C', dir, 'cat-file', '-e', object], { env }).status === 0;
  const tip = () => sh('git rev-parse main', path.join(tmp, 'remotes', 'versions.git'));

  const restored = restore('records');
  assert.equal(restored.status, 0, restored.stdout + restored.stderr);
  assert.equal(fs.readFileSync(path.join(to, 'versions', 'note.txt'), 'utf8'), 'second\n');
  assert.equal(sh('git rev-list --count HEAD', copy), '1');
  assert.deepEqual([has(first), has(second)], [false, true]);

  const third = version('third\n');
  const fourth = version('fourth\n');
  const again = restore('template');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(sh('git rev-parse HEAD', copy), tip());
  assert.deepEqual([has(third), has(fourth)], [false, true]);

  // The restored machine's own daily backup runs from the shallow copy.
  const here = path.join(tmp, 'ver-here.json');
  fs.writeFileSync(here, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, 'utf8')), store: copy, state: path.join(tmp, 'ver-here-state') }));
  const kept = Number(sh(`git --git-dir remotes/versions.git rev-list --count main`));
  fs.writeFileSync(note, 'fifth\n');
  engine(here, 'run');
  assert.equal(sh(`git --git-dir remotes/versions.git rev-list --count main`), String(kept + 1));
  assert.equal(restore('template').status, 0);

  // A backup whose push failed stays, when the repository has moved on without it.
  const away = JSON.parse(fs.readFileSync(here, 'utf8'));
  fs.writeFileSync(here, JSON.stringify({ ...away, remote: '' }));
  fs.writeFileSync(note, 'never pushed\n');
  engine(here, 'run');
  const unpushed = sh('git rev-parse HEAD', copy);
  const nothingNewer = restore('template');
  assert.equal(nothingNewer.status, 0, nothingNewer.stdout + nothingNewer.stderr);
  assert.equal(sh('git rev-parse HEAD', copy), unpushed);
  sh('git clone -q remotes/versions.git ver-other && cd ver-other && git commit -q --allow-empty -m elsewhere && git push -q origin main');
  const diverged = restore('template');
  assert.notEqual(diverged.status, 0);
  assert.match(diverged.stdout, /holds a backup that was never pushed/);
  assert.equal(sh('git rev-parse HEAD', copy), unpushed);

  // The daily backup whose own copy is gone takes only the newest version too, and keeps pushing.
  fs.rmSync(config.store, { recursive: true });
  const before = Number(sh(`git --git-dir remotes/versions.git rev-list --count main`));
  version('sixth\n');
  assert.equal(sh('git rev-list --count HEAD', config.store), '2');
  assert.equal(has(fourth, config.store), false);
  version('seventh\n');
  assert.equal(sh(`git --git-dir remotes/versions.git rev-list --count main`), String(before + 2));
  assert.equal(sh('git rev-parse HEAD', config.store), tip());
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
