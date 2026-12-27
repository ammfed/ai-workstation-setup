// Tests for scripts/apply-to-machine.sh: dry run, apply, a second run, undo, and what it must
// leave alone. A temporary folder stands in for the home, with invented settings.
// Run: node --test test/apply-to-machine.test.mjs

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { claudeDir } from '../lib/claude.mjs';
import { planSettings, reminderCommand, savedReminders } from '../scripts/apply-to-machine.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const unix = process.platform !== 'win32';
const sampleHome = path.join(os.tmpdir(), 'sample-home');
const shipped = (rel) => fs.readFileSync(path.join(repoRoot, 'templates', rel), 'utf8');

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-to-machine-'));
  const claude = path.join(home, '.claude');
  const hook = path.join(claude, 'hooks', 'context-reminder.mjs');
  const settings = path.join(claude, 'settings.json');
  const other = { matcher: 'Edit', hooks: [{ type: 'command', command: 'lint-check' }] };
  const before = {
    env: { SAMPLE: '1' },
    model: 'sonnet',
    statusLine: { type: 'command', command: 'my-status-line' },
    modelSettings: { 'sample-model': { effortLevel: 'low' } },
    enabledPlugins: { 'diagram-design@diagram-design': true },
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `node "${hook}" auto` }] }], PostToolUse: [other] },
  };
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify(before));
  // A copy the setup shipped earlier, as its record of shipped files says: refreshed without a question.
  const older = shipped('claude-code/bin/context-reminder.mjs').replace('Installed by', 'Shipped by');
  fs.writeFileSync(hook, older);
  const record = path.join(home, '.config', 'ai-workstation-setup', 'shipped.json');
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, JSON.stringify({ [hook]: [crypto.createHash('sha256').update(older).digest('hex')] }));
  const env = { ...process.env, HOME: home };
  delete env.CLAUDE_CONFIG_DIR;
  const run = (...args) => spawnSync('bash', [path.join(repoRoot, 'scripts', 'apply-to-machine.sh'), ...args], { encoding: 'utf8', env, input: '' });
  const sets = () => {
    const root = path.join(home, '.config', 'ai-workstation-setup', 'apply-backups');
    return fs.existsSync(root) ? fs.readdirSync(root) : [];
  };
  return { home, claude, hook, settings, before, other, run, sets };
}

test('the reminder command keeps its threshold and text and gains --user', () => {
  assert.equal(reminderCommand('/h/r.mjs', 'node "/old/context-reminder.mjs" auto'), 'node "/h/r.mjs" auto --user');
  assert.equal(reminderCommand('/h/r.mjs', 'node "/old/context-reminder.mjs" 200000 --user "Save now."'), 'node "/h/r.mjs" 200000 --user "Save now."');
  assert.equal(reminderCommand('/h/r.mjs', undefined), 'node "/h/r.mjs" auto --user');
});

test('the settings plan adds hooks and missing keys and keeps everything else', () => {
  const home = sampleHome;
  const settings = { theme: 'dark', model: 'sonnet', modelSettings: { 'claude-opus-5-5': { effortLevel: 'xhigh' } }, statusLine: { command: 'mine' } };
  const { data, changes } = planSettings(settings, { home, statusLine: 'keep', gitClone: false });
  assert.equal(data.theme, 'dark');
  assert.equal(data.model, 'sonnet');
  assert.equal(data.effortLevel, 'medium');
  assert.ok(changes.includes('set the default effort to medium'));
  assert.deepEqual(data.modelSettings, settings.modelSettings);
  assert.deepEqual(data.statusLine, { command: 'mine' });
  assert.deepEqual(Object.keys(data.hooks), ['UserPromptSubmit', 'PostToolUse', 'SessionStart']);
  assert.equal(changes.length, 4);
  assert.ok(!changes.some((ch) => /fable/.test(ch)), 'no Fable level is pinned');
  assert.deepEqual(planSettings(data, { home, statusLine: 'keep', gitClone: false }).changes, []);
});

test('the settings plan sets the default model and effort only when you have not set them', () => {
  const { data, changes } = planSettings({}, { home: sampleHome, statusLine: 'keep', gitClone: false });
  assert.equal(data.model, 'opus');
  assert.equal(data.effortLevel, 'medium');
  assert.deepEqual(data.modelSettings, { 'claude-opus-5-5': { effortLevel: 'medium' } });
  assert.ok(changes.includes('set the default model to opus'));
  const own = planSettings({ model: 'haiku', effortLevel: 'low' }, { home: sampleHome, statusLine: 'keep', gitClone: false }).data;
  assert.equal(own.model, 'haiku');
  assert.equal(own.effortLevel, 'low');
});

test('a reminder hook of your own keeps its registered command', () => {
  const command = `node "${path.join(claudeDir({ home: sampleHome }), 'hooks', 'context-reminder.mjs')}" auto`;
  const settings = { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command }] }] } };
  const { data } = planSettings(settings, { home: sampleHome, statusLine: 'keep', gitClone: false, reminderCurrent: false });
  assert.equal(data.hooks.PostToolUse[0].hooks[0].command, command);
});

// The bug: a reminder hook of the person's own that runs another context-reminder.mjs was taken for
// the installed one, which then copied its threshold and replaced it.
test('a hook running another context-reminder.mjs stays and lends the installed reminder nothing', () => {
  const own = { hooks: [{ type: 'command', command: 'node "/opt/mine/context-reminder.mjs" 120000 "Mine."' }] };
  const { data } = planSettings({ hooks: { UserPromptSubmit: [own] } }, { home: sampleHome, statusLine: 'keep', gitClone: false });
  const installed = { hooks: [{ type: 'command', command: `node "${path.join(claudeDir({ home: sampleHome }), 'hooks', 'context-reminder.mjs')}" auto --user` }] };
  assert.deepEqual(data.hooks.UserPromptSubmit, [own, installed]);
});

test('saved answers of no keep the reminder hooks out of the settings plan', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-answers-'));
  try {
    const file = path.join(dir, 'answers.env');
    assert.deepEqual(savedReminders(file), { context: true, compact: true, update: true }, 'no answers file: the defaults');
    fs.writeFileSync(file, '# saved\nCLAUDE_COMPACT_REMINDER=no\nCLAUDE_UPDATE_REMINDER=no\n');
    const reminders = savedReminders(file);
    assert.deepEqual(reminders, { context: true, compact: false, update: false });
    const { data, changes } = planSettings({}, { home: sampleHome, statusLine: 'keep', gitClone: true, reminders });
    assert.deepEqual(Object.keys(data.hooks), ['UserPromptSubmit', 'PostToolUse']);
    assert.ok(!changes.some((ch) => ch.includes('SessionStart')), changes.join('\n'));

    fs.writeFileSync(file, 'CLAUDE_CONTEXT_REMINDER=no\n');
    const none = planSettings({}, { home: sampleHome, statusLine: 'keep', gitClone: true, reminders: savedReminders(file) });
    assert.deepEqual(Object.keys(none.data.hooks), ['SessionStart']);
    assert.ok(none.data.hooks.SessionStart[0].hooks[0].command.includes('update-check.mjs'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-to-machine: dry run, apply, a second run, then undo', { skip: !unix }, () => {
  const f = fixture();
  const oldSettings = fs.readFileSync(f.settings, 'utf8');
  const oldHook = fs.readFileSync(f.hook, 'utf8');

  let r = f.run('--dry-run');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /would register the context reminder on PostToolUse/);
  assert.match(r.stdout, /would ask: Your status line/);
  assert.equal(fs.readFileSync(f.settings, 'utf8'), oldSettings);
  assert.equal(fs.readFileSync(f.hook, 'utf8'), oldHook);
  assert.deepEqual(f.sets(), []);

  r = f.run();
  assert.equal(r.status, 0, r.stderr);
  const after = JSON.parse(fs.readFileSync(f.settings, 'utf8'));
  const command = `node "${f.hook}" auto --user`;
  for (const key of ['env', 'model', 'statusLine', 'enabledPlugins']) assert.deepEqual(after[key], f.before[key], key);
  assert.deepEqual(after.modelSettings, { 'sample-model': { effortLevel: 'low' }, 'claude-opus-5-5': { effortLevel: 'medium' } });
  assert.deepEqual(after.hooks.UserPromptSubmit, [{ hooks: [{ type: 'command', command }] }]);
  assert.deepEqual(after.hooks.PostToolUse, [f.other, { hooks: [{ type: 'command', command }] }]);
  assert.equal(after.hooks.SessionStart.filter((m) => m.hooks[0].command.includes('context-reminder.mjs')).length, 1);
  assert.equal(after.hooks.SessionStart.filter((m) => m.hooks[0].command.includes('update-check.mjs')).length, 1);
  assert.equal(fs.readFileSync(f.hook, 'utf8'), shipped('claude-code/bin/context-reminder.mjs'));
  assert.equal(fs.readFileSync(path.join(f.claude, 'agents', 'reader.md'), 'utf8'), shipped('claude-code/agents/reader.md'));
  assert.equal(fs.existsSync(path.join(f.claude, 'statusline-gauges.mjs')), false);
  assert.equal(f.sets().length, 1);

  const applied = fs.readFileSync(f.settings, 'utf8');
  r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /nothing to change/);
  assert.equal(fs.readFileSync(f.settings, 'utf8'), applied);
  assert.equal(f.sets().length, 1);

  r = f.run('--undo');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(f.settings, 'utf8'), oldSettings);
  assert.equal(fs.readFileSync(f.hook, 'utf8'), oldHook);
  assert.equal(fs.existsSync(path.join(f.claude, 'agents', 'reader.md')), false);
  assert.equal(fs.existsSync(path.join(f.claude, 'hooks', 'update-check.mjs')), false);

  r = f.run('--undo');
  assert.equal(r.status, 1);
});

test('apply-to-machine leaves a hook you edited and refuses settings it cannot read', { skip: !unix }, () => {
  const f = fixture();
  fs.writeFileSync(f.hook, '// a hook of my own\n');
  let r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(f.hook, 'utf8'), '// a hook of my own\n');
  assert.equal(JSON.parse(fs.readFileSync(f.settings, 'utf8')).hooks.PostToolUse[1].hooks[0].command, `node "${f.hook}" auto`);

  fs.writeFileSync(f.settings, '{ not json');
  r = f.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not valid JSON/);
  assert.equal(fs.readFileSync(f.settings, 'utf8'), '{ not json');

  assert.equal(f.run('--sideways').status, 2);
});

// Intent: an update run from an app session plans for ~/.claude, not the app account's folder.
test('an inherited CLAUDE_CONFIG_DIR does not choose the folder the update writes', { skip: !unix }, () => {
  const f = fixture();
  const account = path.join(f.home, '.claude-infinitary-0a1b2c3d');
  const env = { ...process.env, HOME: f.home, CLAUDE_CONFIG_DIR: account };
  const r = spawnSync('bash', [path.join(repoRoot, 'scripts', 'apply-to-machine.sh'), '--dry-run'], { encoding: 'utf8', env, input: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`CLAUDE_CONFIG_DIR is ${account}; this run uses ${f.claude} instead`), r.stdout);
  assert.match(r.stdout, /would register the context reminder on PostToolUse/);
  assert.ok(r.stdout.includes(path.join(f.claude, 'agents')), r.stdout);
  assert.ok(!r.stdout.includes(path.join(account, path.sep)), r.stdout);
});

// Intent: a HOME set to a test folder never lets a saved CLAUDE_DIR reach the real files.
// The clone is reached through a link, as under macOS temporary folders: the script must still run.
test('a real update under a test HOME refuses a CLAUDE_DIR outside it', { skip: !unix }, () => {
  const f = fixture();
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-clone-'));
  for (const part of ['lib', 'modules', 'scripts', 'templates']) fs.cpSync(path.join(repoRoot, part), path.join(clone, part), { recursive: true });
  // Temporary too, so even a broken guard touches nothing real.
  const outside = path.join(clone, '..', `${path.basename(clone)}-claude`);
  fs.writeFileSync(path.join(clone, 'answers.env'), `CLAUDE_DIR=${outside}\n`);
  const link = `${clone}-link`;
  fs.symlinkSync(clone, link);
  const r = spawnSync('bash', [path.join(link, 'scripts', 'apply-to-machine.sh')], { encoding: 'utf8', env: { ...process.env, HOME: f.home }, input: '' });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /CLAUDE_DIR points outside it/);
  assert.equal(fs.existsSync(outside), false);
});

// The partial update keeps the person's private overlay on the files it writes, new or refreshed.
test('a file the update writes carries the private overlay, and a past overlaid version is refreshed', { skip: !unix }, () => {
  const f = fixture();
  const dir = path.join(f.home, '.dotfiles', 'setup-overlay');
  const overlay = path.join(dir, '.claude', 'agents', 'reader.md.overlay.json');
  const git = (...args) => assert.equal(spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=0+t@users.noreply.github.com', '-c', 'commit.gpgsign=false', ...args]).status, 0, args.join(' '));
  fs.mkdirSync(path.dirname(overlay), { recursive: true });
  git('init', '-q');
  fs.writeFileSync(overlay, JSON.stringify({ edits: [{ find: 'model: haiku', replace: 'model: old' }] }));
  git('add', '.');
  git('commit', '-qm', 'first overlay');
  fs.writeFileSync(overlay, JSON.stringify({ edits: [{ find: 'model: haiku', replace: 'model: mine' }] }));
  git('commit', '-qam', 'second overlay');
  // The reader an earlier run wrote: the template with the first overlay laid over it, not in the shipped record.
  const reader = path.join(f.claude, 'agents', 'reader.md');
  fs.mkdirSync(path.dirname(reader), { recursive: true });
  fs.writeFileSync(reader, shipped('claude-code/agents/reader.md').replace('model: haiku', 'model: old'));
  const r = f.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const now = fs.readFileSync(reader, 'utf8');
  assert.match(now, /^model: mine$/m);
  assert.doesNotMatch(now, /^model: (haiku|old)$/m);
});
