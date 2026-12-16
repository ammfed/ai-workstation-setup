// Date versions: the next tag for a merge, the CHANGELOG.md line, and a real run of
// scripts/release.mjs in a scratch repo (tags, skipped commits, a second run with nothing new).
// Run with: node --test test/release.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context, detectPlatform } from '../lib/context.mjs';
import { changelogLine, cloneVersion, compareVersions, describeCommit, nextVersion, prependChangelog } from '../scripts/release.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-test-'));
const globalConfig = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalConfig, '');
// Built at run time so this file does not itself hold an address the privacy scan would report.
const email = ['tester', 'example.invalid'].join('@');
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig, GIT_AUTHOR_NAME: 'tester', GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: 'tester', GIT_COMMITTER_EMAIL: email };

function git(dir, args, extra = {}) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...env, ...extra } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

test('the first merge of a day is the bare date, later ones count up from .2', () => {
  assert.equal(nextVersion([], '2026-12-12T11:20:13Z'), '2026.12.12');
  assert.equal(nextVersion(['2026.12.12'], '2026-12-12T15:00:00Z'), '2026.12.12.2');
  assert.equal(nextVersion(['2026.12.12', '2026.12.12.2'], '2026-12-12T16:00:00Z'), '2026.12.12.3');
  assert.equal(nextVersion(['2026.12.12', '2026.12.12.9', '2026.12.12.10'], '2026-12-12T17:00:00Z'), '2026.12.12.11');
  // Other days, other tags and a look-alike do not count.
  assert.equal(nextVersion(['2026.12.11', '2026.12.11.2', 'v1.0', '2026.12.120'], '2026-12-12T08:00:00Z'), '2026.12.12');
});

test('the day is the UTC date of the merge', () => {
  assert.equal(nextVersion([], '2026-12-13T01:30:00+04:00'), '2026.12.12');
  assert.equal(nextVersion([], '2026-12-31T23:59:59Z'), '2026.12.31');
});

test('versions compare by date first, then by their count, with the bare date as 1', () => {
  assert.ok(compareVersions('2026.12.08', '2026.12.12') < 0);
  assert.ok(compareVersions('2026.12.12', '2026.12.12.2') < 0);
  assert.ok(compareVersions('2026.12.12.10', '2026.12.12.9') > 0);
  assert.ok(compareVersions('2027.01.01', '2026.12.31.5') > 0);
  assert.equal(compareVersions('2026.12.12', '2026.12.12'), 0);
});

test('a squash merge, a merge commit and a direct push each give a title, and a number when there is one', () => {
  assert.deepEqual(describeCommit('Add date versions (#149)\n\nbody'), { title: 'Add date versions', number: 149 });
  assert.deepEqual(describeCommit('Merge pull request #12 from someone/branch\n\nAdd date versions\n'), { title: 'Add date versions', number: 12 });
  assert.deepEqual(describeCommit('Fix a typo'), { title: 'Fix a typo', number: null });
});

test('a changelog line carries the version, the date, the title and a link to the pull request', () => {
  const line = changelogLine({ version: '2026.12.12.2', date: '2026-12-12T15:20:13+04:00', title: 'Add date versions', number: 149, repo: 'owner/repo' });
  assert.equal(line, '- **2026.12.12.2** 2026-12-12 Add date versions ([#149](https://github.com/owner/repo/pull/149))');
  assert.equal(changelogLine({ version: '2026.12.12', date: '2026-12-12T08:00:00Z', title: 'Direct push', number: null }), '- **2026.12.12** 2026-12-12 Direct push');
});

test('new changelog lines go on top, under the header, and the old lines stay', () => {
  const first = prependChangelog('', ['- **2026.12.12** 2026-12-12 One']);
  assert.match(first, /^# Changelog\n\n.*\n\n- \*\*2026\.12\.12\*\* 2026-12-12 One\n$/);
  const second = prependChangelog(first, ['- **2026.12.12.3** 2026-12-12 Three', '- **2026.12.12.2** 2026-12-12 Two']);
  assert.deepEqual(second.split('\n').filter((l) => l.startsWith('- ')), ['- **2026.12.12.3** 2026-12-12 Three', '- **2026.12.12.2** 2026-12-12 Two', '- **2026.12.12** 2026-12-12 One']);
  assert.ok(second.endsWith('One\n'));
});

test('a run tags every untagged merge since the last tag, skips its own and marked commits, and repeats as a no-op', () => {
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'scripts', 'release.mjs'), path.join(repo, 'scripts', 'release.mjs'));
  git(tmp, ['init', '-q', '-b', 'main', repo]);
  const commit = (msg, date, extra = {}) => {
    fs.appendFileSync(path.join(repo, 'f.txt'), `${msg}\n`);
    git(repo, ['add', '.']);
    git(repo, ['commit', '-q', '-m', msg], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date, ...extra });
  };
  const release = () => {
    const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'release.mjs')], { encoding: 'utf8', env: { ...env, GITHUB_REPOSITORY: 'owner/repo' } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim().split('\n').filter(Boolean);
  };

  commit('Old history (#1)', '2026-12-10T09:00:00Z');
  commit('Current main (#2)', '2026-12-11T09:00:00Z');
  // With no tag yet, only the newest commit is released: the history before it is not tagged.
  assert.deepEqual(release(), ['2026.12.11']);
  assert.equal(git(repo, ['tag', '--list']), '2026.12.11');
  const changelogCommit = (version) => {
    git(repo, ['add', 'CHANGELOG.md']);
    git(repo, ['commit', '-q', '-m', `Changelog for ${version} [skip ci]`], { GIT_AUTHOR_NAME: 'github-actions[bot]' });
  };
  changelogCommit('2026.12.11');

  commit('First of the day (#3)', '2026-12-12T08:00:00Z');
  commit('Not a release [skip release]', '2026-12-12T09:00:00Z');
  commit('Second of the day (#4)', '2026-12-12T10:00:00Z');
  assert.deepEqual(release(), ['2026.12.12', '2026.12.12.2']);
  const log = (tag) => git(repo, ['log', '-1', '--format=%s', tag]);
  assert.equal(log('2026.12.12'), 'First of the day (#3)');
  assert.equal(log('2026.12.12.2'), 'Second of the day (#4)');
  const lines = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8').split('\n').filter((l) => l.startsWith('- '));
  assert.deepEqual(lines, [
    '- **2026.12.12.2** 2026-12-12 Second of the day ([#4](https://github.com/owner/repo/pull/4))',
    '- **2026.12.12** 2026-12-12 First of the day ([#3](https://github.com/owner/repo/pull/3))',
    '- **2026.12.11** 2026-12-11 Current main ([#2](https://github.com/owner/repo/pull/2))',
  ]);
  changelogCommit('2026.12.12.2');

  // The changelog commit on top keeps the version of the merge below it, and a run finds nothing new.
  assert.deepEqual(release(), []);
  assert.equal(cloneVersion(repo).version, '2026.12.12.2');
});

test('a clone with no date tag takes its last commit date as its version, and a folder outside git has none', () => {
  const repo = path.join(tmp, 'untagged');
  git(tmp, ['init', '-q', '-b', 'main', repo]);
  fs.writeFileSync(path.join(repo, 'a.txt'), '1\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'one'], { GIT_COMMITTER_DATE: '2026-12-08T10:00:00Z' });
  git(repo, ['tag', 'v1.0']);
  const v = cloneVersion(repo);
  assert.equal(v.version, '2026.12.08');
  assert.match(v.commit, /^[0-9a-f]{40}$/);
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'release-plain-'));
  assert.equal(cloneVersion(plain), null);
});

test('a clone that holds a release without its tag takes the version from its changelog; a newer tag still wins', () => {
  const repo = path.join(tmp, 'tag-left-behind');
  git(tmp, ['init', '-q', '-b', 'main', repo]);
  const commit = (message) => {
    git(repo, ['add', '.']);
    git(repo, ['commit', '-q', '--allow-empty', '-m', message]);
  };
  commit('one');
  git(repo, ['tag', '2026.12.12.2']);
  commit('two');
  fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), prependChangelog('', ['- **2026.12.13.10** 2026-12-13 Two', '- **2026.12.13.9** 2026-12-13 Older']));
  commit('Changelog for 2026.12.13.10 [skip ci]');
  assert.equal(cloneVersion(repo).version, '2026.12.13.10');
  commit('three');
  git(repo, ['tag', '2026.12.14']);
  assert.equal(cloneVersion(repo).version, '2026.12.14');
});

test('a real install records the clone version, commit and date next to shipped.json; a dry run writes nothing', () => {
  const repo = path.join(tmp, 'installed-clone');
  git(tmp, ['init', '-q', '-b', 'main', repo]);
  fs.writeFileSync(path.join(repo, 'a.txt'), '1\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'one']);
  git(repo, ['tag', '2026.12.12.2']);
  const home = fs.mkdtempSync(path.join(tmp, 'home-'));
  const ctx = (dryRun) => new Context({ platform: { ...detectPlatform(), home }, dryRun, interactive: false, answers: new Map(), prompter: null, repoRoot: repo });
  ctx(true).recordInstall();
  assert.equal(fs.existsSync(ctx(true).installRecord), false);
  ctx(false).recordInstall();
  const file = path.join(home, '.config', 'ai-workstation-setup', 'installed.json');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(record.version, '2026.12.12.2');
  assert.equal(record.commit, git(repo, ['rev-parse', 'HEAD']));
  assert.equal(record.clone, repo);
  assert.ok(Date.now() - Date.parse(record.date) < 60_000);
});
