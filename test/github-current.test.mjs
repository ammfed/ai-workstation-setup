// Tests for templates/preferences/bin/github-current.mjs: which projects and clones the GitHub
// check flags and which it leaves alone, that a failed question is never read as "nothing there",
// and that the preferences module installs it with a config of the person's own.
// Run: node --test test/github-current.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspect } from '../templates/preferences/bin/github-current.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'templates', 'preferences', 'bin', 'github-current.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'github-current-'));
const DAY = 24 * 3_600_000;
const ago = (days) => new Date(Date.now() - days * DAY);

process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
for (const who of ['AUTHOR', 'COMMITTER']) Object.assign(process.env, { [`GIT_${who}_NAME`]: 'tester', [`GIT_${who}_EMAIL`]: 'tester' });
const git = (dir, ...args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};

/** A folder with one deliverable last changed `days` ago. */
function work(folder, days, name = 'report.md') {
  fs.mkdirSync(path.join(folder, 'task'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'task', name), 'work\n');
  fs.utimesSync(path.join(folder, 'task', name), ago(days), ago(days));
}

/** A stand-in for gh: `repos` maps owner/name to days since its last push, `issues` a label to days since its update. */
const github = ({ repos = {}, issues = {}, down = false }) => (...args) => {
  if (down) return { ok: false, out: '', error: 'HTTP 502: Bad Gateway' };
  if (args[0] === 'api') {
    const days = repos[args[1].slice('repos/'.length)];
    return days === undefined ? { ok: false, out: '', error: 'gh: Not Found (HTTP 404)' } : { ok: true, out: ago(days).toISOString(), error: '' };
  }
  const days = issues[args[args.indexOf('--label') + 1]];
  return { ok: true, out: JSON.stringify(days === undefined ? [] : [{ updatedAt: ago(days + 5).toISOString() }, { updatedAt: ago(days).toISOString() }]), error: '' };
};
const states = (lines) => Object.fromEntries(lines.map((l) => [l.name, l.state]));

let n = 0;
const box = () => {
  const dir = path.join(tmp, `box${++n}`);
  fs.mkdirSync(dir);
  return dir;
};

test('a project whose newest work is over a day ahead of its repo or issue is flagged; one that is current is not', () => {
  const dir = box();
  const homes = path.join(dir, 'homes');
  const registry = [];
  const mate = (name, days) => {
    work(path.join(homes, name, 'data'), days);
    registry.push(`- ${name} - a domain (home: ${path.join(homes, name)}; scope: x; projects: ; added 2026-01-01)`);
  };
  mate('repo-behind', 1);
  mate('repo-current', 1);
  mate('issue-behind', 0);
  mate('issue-current', 0);
  mate('issue-named', 0);
  mate('no-issue', 0);
  mate('either', 0);
  mate('kept-here', 0);
  registry.push('- far - another machine (host: box; root: /srv; home: /srv/far; scope: x; projects: ; added 2026-01-01)');
  fs.mkdirSync(path.join(dir, 'fm', 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'fm', 'data', 'secondmates.md'), registry.join('\n'));
  work(path.join(dir, 'garden'), 0, 'plan.html');

  const lines = inspect(
    {
      firstmateHome: path.join(dir, 'fm'),
      homeRepo: 'you/home',
      projects: {
        'repo-behind': { repo: 'you/behind' },
        'repo-current': { repo: 'you/current' },
        'issue-named': { label: 'project:other-name' },
        either: { repo: 'you/behind', label: 'project:either' },
        garden: { folder: path.join(dir, 'garden') },
      },
      localOnly: { 'kept-here': 'on purpose' },
    },
    {
      gh: github({
        repos: { 'you/behind': 21, 'you/current': 1.5 },
        // repo-behind has a fresh issue too, which must not hide its stale repo.
        issues: { 'project:repo-behind': 0, 'project:issue-behind': 3, 'project:issue-current': 0.5, 'project:other-name': 0, 'project:either': 0, 'project:garden': 0 },
      }),
    },
  );
  assert.deepEqual(states(lines), {
    'repo-behind': 'BEHIND',
    'repo-current': 'ok',
    'issue-behind': 'BEHIND',
    'issue-current': 'ok',
    'issue-named': 'ok',
    'no-issue': 'NO RECORD',
    either: 'ok',
    'kept-here': 'local only',
    garden: 'ok',
  });
  assert.deepEqual(lines.filter((l) => l.flagged).map((l) => l.name), ['repo-behind', 'issue-behind', 'no-issue']);
  assert.match(lines[0].detail, /\(you\/behind\) newest: task[\\/]report\.md$/);
});

test('work that cannot be compared is flagged as unknown or gone, never as ok', () => {
  const dir = box();
  work(path.join(dir, 'a'), 0);
  const config = (projects, homeRepo = 'you/home') => ({ homeRepo, projects });
  const a = { folder: path.join(dir, 'a') };
  assert.deepEqual(states(inspect(config({ a }), { gh: github({ down: true }) })), { a: 'UNKNOWN' });
  assert.deepEqual(states(inspect(config({ a: { ...a, repo: 'you/deleted' } }), { gh: github({}) })), { a: 'REPO GONE' });
  assert.deepEqual(states(inspect(config({ a }, ''), { gh: github({}) })), { a: 'NO RECORD' });
  assert.deepEqual(states(inspect(config({ a: { folder: path.join(dir, 'moved') } }), { gh: github({}) })), { a: 'UNKNOWN' });
  // Bookkeeping at the top of the folder, and files that are not deliverables, are not work.
  fs.mkdirSync(path.join(dir, 'b', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'b', 'report.md'), '');
  fs.writeFileSync(path.join(dir, 'b', 'logs', 'run.txt'), '');
  assert.deepEqual(states(inspect(config({ b: { folder: path.join(dir, 'b') } }), { gh: github({}) })), { b: 'ok' });
});

test('clones with unpushed commits, no GitHub remote or a deleted repo are flagged; a pushed one is silent', () => {
  const dir = box();
  const clones = path.join(dir, 'clones');
  const clone = (name, repo) => {
    const at = path.join(clones, name);
    git(dir, 'init', '-q', '-b', 'main', at);
    git(at, 'commit', '-q', '--allow-empty', '-m', 'one');
    if (!repo) return at;
    git(at, 'remote', 'add', 'origin', `https://github.com/${repo}.git`);
    git(at, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    return at;
  };
  clone('pushed', 'you/pushed');
  git(clone('ahead', 'you/ahead'), 'commit', '-q', '--allow-empty', '-m', 'two');
  clone('gone', 'you/gone');
  clone('never', null);
  clone('kept-here', null);
  fs.mkdirSync(path.join(clones, 'not-a-clone'));
  const gh = github({ repos: { 'you/pushed': 0, 'you/ahead': 0 } });
  const lines = inspect({ clones: [clones, path.join(dir, 'no-such-folder')], localOnly: { 'kept-here': 'on purpose' } }, { gh });
  assert.deepEqual(states(lines), { ahead: 'UNPUSHED', gone: 'REPO GONE', 'kept-here': 'local only', never: 'NO RECORD' });
  // An entry may be one clone, and homeRepo may be the local folder of its clone.
  assert.deepEqual(states(inspect({ clones: [path.join(clones, 'ahead')] }, { gh })), { ahead: 'UNPUSHED' });
  work(path.join(dir, 'course'), 0);
  const [line] = inspect({ homeRepo: path.join(clones, 'pushed'), projects: { course: { folder: path.join(dir, 'course') } } }, { gh: github({ issues: { 'project:course': 0 } }) });
  assert.match(line.detail, /\(you\/pushed issue project:course\)/);
});

test('the command exits 1 when something is flagged, 0 when nothing is, and 2 when it could not check', { skip: process.platform === 'win32' }, () => {
  const dir = box();
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n[ -n "$GH_DOWN" ] && { echo 'no network' >&2; exit 1; }\ncase "$*" in "api user"*) echo you ;; *) echo "[{\\"updatedAt\\":\\"$UPDATED\\"}]" ;; esac\n`, { mode: 0o755 });
  work(path.join(dir, 'course'), 0);
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ homeRepo: 'you/home', projects: { course: { folder: path.join(dir, 'course') } } }));
  const run = (env = {}, config = file) =>
    spawnSync(process.execPath, [script, '--config', config], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, UPDATED: ago(0).toISOString(), ...env } });
  const ok = run();
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^ok +course: /);
  const behind = run({ UPDATED: ago(21).toISOString() });
  assert.equal(behind.status, 1);
  assert.match(behind.stdout, /^BEHIND +course: /);
  const down = run({ GH_DOWN: '1' });
  assert.equal(down.status, 2);
  assert.match(down.stderr, /nothing was checked \(no network\)/);
  assert.equal(run({}, path.join(dir, 'missing.json')).status, 2);
});
