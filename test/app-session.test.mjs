// Intent: an install started from a session of an app that runs agents under its own accounts
// must not write into that account's Claude folder, nor schedule jobs that run its tools. Such a
// session sets CLAUDE_CONFIG_DIR and puts folders from ~/.claude-infinitary-* on PATH.
// Run: node --test test/app-session.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context, detectPlatform } from '../lib/context.mjs';
import { useClaudeDir } from '../lib/claude.mjs';
import { scheduleEvery, systemdUnits } from '../lib/schedule.mjs';
import { cronLine, systemdTimer } from '../modules/daily-sync/module.mjs';
import newsDigest from '../modules/news-digest/module.mjs';
import { serviceUnit, writeUnit } from '../modules/second-brain/module.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'app-session-'));
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const account = path.join(home, '.claude-infinitary-0a1b2c3d');

// A dry run writes nothing, and names every file it would write.
function plan(answers) {
  const file = path.join(tmp, 'answers.env');
  fs.writeFileSync(file, answers);
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', 'linux', '--answers', file], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: account, NO_COLOR: '1', VAULT_PATH: '' },
    stdin: 'ignore',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
}
const claudeFiles = (out) => [...out.matchAll(/would (?:write|update) (\S+)/g)].map((m) => m[1]).filter((f) => f.includes('.claude'));

for (const [name, answer, folder] of [
  ['~/.claude', '', path.join(home, '.claude')],
  ['the CLAUDE_DIR answer', 'CLAUDE_DIR=~/.claude-work\n', path.join(home, '.claude-work')],
]) {
  test(`an inherited CLAUDE_CONFIG_DIR is passed over for ${name}`, () => {
    const out = plan(`MODULES=preferences,claude-code\nPREFS_TARGETS=claude\n${answer}`);
    assert.ok(out.includes(`CLAUDE_CONFIG_DIR is ${account}; this run uses ${folder} instead`), out);
    const files = claudeFiles(out);
    assert.ok(files.includes(path.join(folder, 'settings.json')), out);
    assert.ok(files.includes(path.join(folder, 'rules', 'working-preferences.md')), out);
    assert.deepEqual(files.filter((f) => !f.startsWith(folder + path.sep) && f !== path.join(home, '.claude.json')), []);
  });
}

test('the commands a run starts get the same Claude folder', () => {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  const seen = () => spawnSync(process.execPath, ['-p', 'String(process.env.CLAUDE_CONFIG_DIR)'], { encoding: 'utf8' }).stdout.trim();
  try {
    process.env.CLAUDE_CONFIG_DIR = account;
    useClaudeDir({ home, values: {} });
    // Unset, not ~/.claude: Claude Code moves .claude.json into a folder the variable names.
    assert.equal(seen(), 'undefined');
    process.env.CLAUDE_CONFIG_DIR = account;
    useClaudeDir({ home, values: {} }, path.join(home, '.claude-work'));
    assert.equal(seen(), path.join(home, '.claude-work'));
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

// Records what a scheduler writes, as a crontab or unit files, in place of the real ones.
function recorder(osName, { systemd = true } = {}) {
  const written = [];
  return {
    written,
    os: osName,
    home,
    platform: {},
    info() {},
    ok() {},
    todo() {},
    step: (_label, fn) => fn(),
    template: () => '',
    has: () => true,
    capture: (cmd) => (systemd && cmd.startsWith('systemctl') ? 'enabled' : null),
    writeFile: async (file, text) => written.push(text) && true,
    run: (_cmd, opts) => opts?.input && written.push(opts.input),
  };
}

test('no scheduled job keeps a folder of an app account on PATH', async () => {
  const saved = process.env.PATH;
  const kept = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'bin'), path.resolve('/usr/bin')];
  process.env.PATH = [path.join(account, 'rm-guard', 'f00d'), kept[0], kept[1], account, kept[2]].join(path.delimiter);
  try {
    const time = { hour: 7, minute: 30, text: '07:30' };
    const spec = { name: 'job', tag: 'tag', what: 'Job', label: 'local.job', script: '/x/job.mjs', minutes: 15 };
    const digest = { NEWS_DIGEST_EVERY_HOURS: '6', NEWS_DIGEST_SCHEDULE: 'auto', NEWS_DIGEST_SOURCES: path.join(home, 'sources.txt') };
    const writers = {
      'systemd timer': (ctx) => scheduleEvery(ctx, spec),
      'launchd agent': [recorder('macos'), (ctx) => scheduleEvery(ctx, spec)],
      crontab: [recorder('linux', { systemd: false }), (ctx) => scheduleEvery(ctx, spec)],
      'daily-sync timer': (ctx) => systemdTimer(ctx, '/x/daily-sync.mjs', time, 6),
      'daily-sync crontab': (ctx) => cronLine(ctx, '/x/daily-sync.mjs', time, 6),
      'news-digest timer': (ctx) => newsDigest.install(Object.assign(ctx, { get: (k) => digest[k] })),
      'news-digest launchd': [recorder('macos'), (ctx) => newsDigest.install(Object.assign(ctx, { get: (k) => digest[k] }))],
      'news-digest crontab': [recorder('linux', { systemd: false }), (ctx) => newsDigest.install(Object.assign(ctx, { get: (k) => digest[k] }))],
    };
    for (const [name, writer] of Object.entries(writers)) {
      const [ctx, write] = Array.isArray(writer) ? writer : [recorder('linux'), writer];
      await write(ctx);
      const jobs = ctx.written.filter((text) => /PATH/.test(text));
      assert.ok(jobs.length, `${name} wrote a job with a PATH`);
      for (const text of jobs) {
        assert.doesNotMatch(text, /\.claude-infinitary-/, name);
        // A unit file escapes each backslash.
        assert.ok(text.replaceAll('\\\\', '\\').includes(kept.join(path.delimiter)), `${name} keeps the other folders in order:\n${text}`);
      }
    }
  } finally {
    process.env.PATH = saved;
  }
});

test('a rerun takes an app account folder out of a unit an earlier run wrote', async () => {
  const own = fs.mkdtempSync(path.join(tmp, 'rerun-'));
  const ctx = new Context({ platform: { ...detectPlatform(), os: 'linux', home: own }, dryRun: false, interactive: false, answers: new Map(), prompter: null, repoRoot });
  ctx.beginModule('schedule');
  ctx.capture = () => 'enabled';
  ctx.run = () => {};
  const saved = process.env.PATH;
  const stale = path.join(account, 'rm-guard');
  try {
    process.env.PATH = path.resolve('/usr/bin');
    const spec = { name: 'job', tag: 'tag', what: 'Job', script: '/x/job.mjs', minutes: 15 };
    const unit = path.join(own, '.config', 'systemd', 'user', 'job.service');
    await ctx.writeFile(unit, systemdUnits(spec).service.replace('PATH=', () => `PATH=${stale}${path.delimiter}`));
    await scheduleEvery(ctx, spec);
    assert.doesNotMatch(fs.readFileSync(unit, 'utf8'), /\.claude-infinitary-/);

    // A second-brain unit is rewritten by ownership, without the record of shipped files.
    const vault = { about: 'check the vault', vault: path.join(own, 'vault'), script: '/x/check.mjs' };
    const before = serviceUnit({ ...vault, all: { PATH: `${stale}${path.delimiter}${process.env.PATH}` } });
    const file = path.join(own, 'second-brain-check.service');
    fs.writeFileSync(file, before);
    const after = serviceUnit({ ...vault, all: { PATH: process.env.PATH } });
    await writeUnit(ctx, file, after, [after]);
    assert.equal(fs.readFileSync(file, 'utf8'), after);
  } finally {
    process.env.PATH = saved;
  }
});
