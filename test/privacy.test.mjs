// Tests for scripts/privacy-scan.sh against throwaway local git repositories: the real script
// scans each one, the way it scans this clone before a push. Needs bash, like the script.
// Run: node --test test/privacy.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scan = path.join(repoRoot, 'scripts', 'privacy-scan.sh');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-test-'));
const globalConfig = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalConfig, '');
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig, PRIVACY_SCAN_DOCKER: '0', NO_COLOR: '1' };

// Built at run time so this file does not itself hold an address the scan would report.
const personal = ['someone', 'mail.test'].join('@');
const noreply = { name: 'someone', email: '123456+someone@users.noreply.github.com' };
const webFlow = { name: 'GitHub', email: 'noreply@github.com' };

function git(dir, args, extra = {}) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...env, ...extra } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
function makeRepo() {
  const dir = path.join(tmp, `r${++n}`);
  fs.mkdirSync(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  return dir;
}

/** Commits the given files as `author`, committed by `committer`; returns the short sha the scan prints. */
function commit(dir, { author = noreply, committer = author, files = {}, remove = [], message = 'change' } = {}) {
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
  if (Object.keys(files).length) git(dir, ['add', ...Object.keys(files)]);
  if (remove.length) git(dir, ['rm', '-q', ...remove]);
  git(dir, ['commit', '-q', '--allow-empty', '-m', message], {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: committer.name,
    GIT_COMMITTER_EMAIL: committer.email,
  });
  return git(dir, ['rev-parse', '--short=12', 'HEAD']);
}

// `out` is everything the run printed, for assertion messages; the script's own report is
// on stdout, so tests that match its shape use `stdout` and are not thrown off by a tool it
// calls (gitleaks logs its scan summary to stderr).
function runScan(dir, denylist = path.join(tmp, 'no-denylist')) {
  const r = spawnSync('bash', [scan, '--denylist', denylist], { cwd: dir, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
}

test('GitHub noreply identities pass: your own and the one github.com commits merges with', () => {
  const dir = makeRepo();
  commit(dir, { files: { 'README.md': 'hello\n' } });
  commit(dir, { committer: webFlow, message: 'Merge pull request #1 from someone/branch' });
  const { code, out, stdout } = runScan(dir);
  assert.equal(code, 0, out);
  assert.match(stdout, /\nclean\n?$/, out);
});

test('a personal author or committer address is reported by commit, without the address', () => {
  const dir = makeRepo();
  commit(dir, { files: { 'README.md': 'hello\n' } });
  const byAuthor = commit(dir, { author: { name: 'someone', email: personal }, committer: noreply });
  const byCommitter = commit(dir, { author: noreply, committer: { name: 'someone', email: personal } });
  const { code, out } = runScan(dir);
  assert.equal(code, 1, out);
  assert.ok(out.includes(`[email] commit ${byAuthor}:author\n`), out);
  assert.ok(out.includes(`[email] commit ${byCommitter}:committer\n`), out);
  assert.ok(!out.includes(`commit ${byAuthor}:committer`), out);
  assert.ok(!out.includes(personal), out);
});

test('an address committed and later deleted is reported by commit and file, never by content', () => {
  const dir = makeRepo();
  const added = commit(dir, { files: { 'notes.txt': `write to ${personal}\n` } });
  const removed = commit(dir, { remove: ['notes.txt'] });
  const { code, out } = runScan(dir);
  assert.equal(code, 1, out);
  assert.ok(out.includes(`[email] commit ${added}:notes.txt\n`), out);
  assert.ok(out.includes(`[email] commit ${removed}:notes.txt\n`), out);
  assert.ok(!out.includes(personal), out);
});

test('a noreply address on a line does not hide a personal one next to it', () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, 'notes.txt'), `${noreply.email} or ${personal}\n`);
  const { code, out } = runScan(dir);
  assert.equal(code, 1, out);
  assert.ok(out.includes('[email] notes.txt:1\n'), out);
});

test('a denylisted term in a commit author name is reported', () => {
  const dir = makeRepo();
  const denylist = path.join(tmp, 'denylist.txt');
  fs.writeFileSync(denylist, '# private terms\nzorblax\n');
  commit(dir, { files: { 'README.md': 'hello\n' } });
  const named = commit(dir, { author: { name: 'Zorblax Person', email: noreply.email } });
  const { code, out } = runScan(dir, denylist);
  assert.equal(code, 1, out);
  assert.ok(out.includes(`[denylist] commit ${named}:author\n`), out);
  assert.ok(!/zorblax/i.test(out), out);
});

test('a history hit in a file with a non-ASCII name is reported under that file\'s real name', () => {
  const dir = makeRepo();
  const denylist = path.join(tmp, 'denylist-non-ascii.txt');
  fs.writeFileSync(denylist, 'zorblax\n');
  const file = 'notes-café.md';
  const added = commit(dir, { files: { [file]: 'met zorblax today\n' } });
  const removed = commit(dir, { remove: [file] });
  const { code, out, stdout } = runScan(dir, denylist);
  assert.equal(code, 1, out);
  const hits = stdout.split('\n').filter((line) => line.startsWith('  [denylist] ')).sort();
  assert.deepEqual(hits, [`  [denylist] commit ${added}:${file}`, `  [denylist] commit ${removed}:${file}`].sort(), out);
  assert.ok(!/zorblax/i.test(out), out);
});

// The local scan has to pass on main while real private terms stay blocked: the shipped
// allowlist names the public workflow repository and the invented home folders in test data,
// and must not hide a home folder or repository that only starts the same way.
test('the shipped allowlist passes the public workflow repo and invented home folders, not near misses', () => {
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(repoRoot, 'scripts', 'privacy-allow.txt'), path.join(dir, 'scripts', 'privacy-allow.txt'));
  // Joined at run time so this file holds no line the real scan reports.
  const home = (...parts) => ['', 'home', ...parts].join('/');
  const owner = ['amm', 'fed'].join('');
  const denylist = path.join(tmp, 'denylist-allow.txt');
  fs.writeFileSync(denylist, `${home('')}\n${owner}\n`);
  fs.writeFileSync(path.join(dir, 'notes.txt'), [
    'npx -y skills add ammfed/infinitary-workflow --skill workflow-playbook-6-0-b',
    String.raw`assert.match(out, /would run: npx -y skills add ammfed\/infinitary-workflow --skill workflow-playbook-6-0-b/);`,
    "  'HOME_ONLY=/home/ann',",
    '// (/home/ann2 against /home/ann) and a path that only contains it (/srv/home/ann) stay as they are.',
    `command: 'node "/home/olduser/.claude/hooks/git-guard.mjs"'`,
    "assert.equal(index.entries[0].path, '/home/u/f0');",
    `VAULT_PATH="${home('anna', 'second-brain')}"`,
    `command: 'node "${home('olduser2', '.claude', 'hooks', 'git-guard.mjs')}"'`,
    `path: '${home('u2', 'f0')}'`,
    `https://github.com/${owner}/private-notes`,
    '',
  ].join('\n'));
  const { code, out, stdout } = runScan(dir, denylist);
  assert.equal(code, 1, out);
  const hits = stdout.split('\n').filter((line) => line.startsWith('  [denylist] ')).sort();
  assert.deepEqual(hits, ['  [denylist] notes.txt:7', '  [denylist] notes.txt:8', '  [denylist] notes.txt:9', '  [denylist] notes.txt:10'].sort(), out);
});

// With no --denylist, the scan has to find the person's own list from any clone or linked
// worktree, so nobody scans with a list made up on the spot. These run the scan the way a
// person does, with no flag, and a scratch HOME standing in for theirs.
let homes = 0;
function makeHome(terms) {
  const home = path.join(tmp, `home${++homes}`);
  fs.mkdirSync(home);
  if (terms) {
    fs.mkdirSync(path.join(home, '.config', 'ai-workstation-setup'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'ai-workstation-setup', 'privacy-denylist.txt'), terms);
  }
  return home;
}

function runScanNoFlag(dir, home, args = []) {
  const { PRIVACY_DENYLIST, ...rest } = env;
  const r = spawnSync('bash', [scan, ...args], { cwd: dir, encoding: 'utf8', env: { ...rest, HOME: home } });
  return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
}

function addWorktree(dir) {
  const wt = `${dir}-wt`;
  git(dir, ['worktree', 'add', '-q', '-b', 'wt', wt]);
  return wt;
}

test('with no --denylist, a worktree scan reads ~/.config/ai-workstation-setup/privacy-denylist.txt', () => {
  const dir = makeRepo();
  const added = commit(dir, { files: { 'notes.txt': 'hello\nmet zorblax today\n' } });
  const wt = addWorktree(dir);
  const home = makeHome('# private terms\nzorblax\n');
  const { code, out, stdout } = runScanNoFlag(wt, home);
  assert.equal(code, 1, out);
  const hits = stdout.split('\n').filter((line) => line.startsWith('  [denylist] ')).sort();
  assert.deepEqual(hits, ['  [denylist] notes.txt:2', `  [denylist] commit ${added}:notes.txt`].sort(), out);
  assert.ok(stdout.includes('checked 1 private terms from ~/.config/ai-workstation-setup/privacy-denylist.txt\n'), out);
  assert.ok(!out.includes(home), out);
  assert.ok(!/zorblax/i.test(out), out);
});

test('--denylist reads only that file, not the list in ~/.config', () => {
  const dir = makeRepo();
  commit(dir, { files: { 'notes.txt': 'met zorblax today\n' } });
  const home = makeHome('zorblax\n');
  const denylist = path.join(tmp, 'denylist-explicit.txt');
  fs.writeFileSync(denylist, 'quuxling\n');
  const { code, out, stdout } = runScanNoFlag(dir, home, ['--denylist', denylist]);
  assert.equal(code, 0, out);
  assert.ok(stdout.includes(`checked 1 private terms from ${denylist}\n`), out);
});

test('a worktree scan reads the .privacy-denylist.txt kept in the main clone', () => {
  const dir = makeRepo();
  const added = commit(dir, { files: { 'notes.txt': 'met zorblax today\n' } });
  const wt = addWorktree(dir);
  fs.writeFileSync(path.join(dir, '.privacy-denylist.txt'), 'zorblax\n');
  const { code, out, stdout } = runScanNoFlag(wt, makeHome());
  assert.equal(code, 1, out);
  const hits = stdout.split('\n').filter((line) => line.startsWith('  [denylist] ')).sort();
  assert.deepEqual(hits, ['  [denylist] notes.txt:1', `  [denylist] commit ${added}:notes.txt`].sort(), out);
  // Only the file name and the clone's folder name: a temp folder's spelling differs by OS.
  assert.ok(stdout.includes(`/${path.basename(dir)}/.privacy-denylist.txt\n`), out);
});

test('when both lists exist, the one in ~/.config is read and the main clone\'s is not', () => {
  const dir = makeRepo();
  commit(dir, { files: { 'notes.txt': 'met zorblax today\nand quuxling too\n' } });
  const wt = addWorktree(dir);
  fs.writeFileSync(path.join(dir, '.privacy-denylist.txt'), 'quuxling\n');
  const { code, out, stdout } = runScanNoFlag(wt, makeHome('zorblax\n'));
  assert.equal(code, 1, out);
  const hits = stdout.split('\n').filter((line) => line.startsWith('  [denylist] notes.txt'));
  assert.deepEqual(hits, ['  [denylist] notes.txt:1'], out);
  assert.ok(stdout.includes('checked 1 private terms from ~/.config/ai-workstation-setup/privacy-denylist.txt\n'), out);
});

// CI has no list: the scan still passes, and says where it looked without the home folder.
test('with no list anywhere, the denylist check is skipped and names where it looked', () => {
  const dir = makeRepo();
  commit(dir, { files: { 'README.md': 'hello\n' } });
  const home = makeHome();
  const { code, out, stdout } = runScanNoFlag(dir, home);
  assert.equal(code, 0, out);
  assert.match(stdout, new RegExp(`no denylist found: skipped\\. Looked for:\\n  ~/\\.config/ai-workstation-setup/privacy-denylist\\.txt\\n  \\S*/${path.basename(dir)}/\\.privacy-denylist\\.txt\\n`), out);
  assert.ok(!out.includes(home), out);
  assert.match(stdout, /\nclean\n?$/, out);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
