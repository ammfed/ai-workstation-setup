// Tests for templates/claude-code/bin/update-check.mjs against throwaway git repositories:
// a clone behind its template gets one line with the count, an up-to-date clone gets
// nothing, a fork compares with `upstream`, a check runs at most once in 24 hours, and an
// unreachable remote, a missing clone or the opt-out variable print nothing and exit 0.
// The installer's hook entry is added once however often it runs, and answering no removes it.
// After a restore into a new home, herdr's hook naming the old home is dropped once herdr adds its own.
// Each installed hook is matched by its script's place, so a person's own hook with the same file name stays.
// Run: node --test test/update-check.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context, detectPlatform } from '../lib/context.mjs';
import { dropOtherHomeHooks, hookPlace, removeHook, removeSessionStartHook, setHook, settingsPath } from '../lib/claude.mjs';
import { CARD_VOICE_MATCHER } from '../modules/claude-code/module.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'templates', 'claude-code', 'bin', 'update-check.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'update-check-test-'));
const globalConfig = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalConfig, '');
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: globalConfig,
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test',
};
delete env.AI_WORKSTATION_SETUP_NO_UPDATE_CHECK;

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A bare template repo, a working copy to publish from, and a fresh home folder. */
function setup() {
  const base = path.join(tmp, `t${++n}`);
  const bare = path.join(base, 'template.git');
  const work = path.join(base, 'work');
  const home = path.join(base, 'home');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(home);
  git(base, 'init', '--quiet', '--bare', '--initial-branch=main', bare);
  git(work, 'init', '--quiet', '--initial-branch=main');
  fs.writeFileSync(path.join(work, 'README.md'), 'v1\n');
  git(work, 'add', '-A');
  git(work, 'commit', '--quiet', '-m', 'v1');
  git(work, 'remote', 'add', 'origin', bare);
  git(work, 'push', '--quiet', 'origin', 'main');
  const clone = path.join(base, 'clone');
  git(base, 'clone', '--quiet', bare, clone);
  return { base, bare, work, home, clone, state: path.join(home, '.config', 'ai-workstation-setup', 'update-check.json') };
}

function publish(t, count) {
  for (let i = 0; i < count; i += 1) {
    fs.appendFileSync(path.join(t.work, 'README.md'), `change ${i}\n`);
    git(t.work, 'commit', '--quiet', '-am', `change ${i}`);
  }
  git(t.work, 'push', '--quiet', 'origin', 'main');
}

function check(t, extraEnv = {}, clone = t.clone) {
  const r = spawnSync(process.execPath, [script, clone], {
    encoding: 'utf8',
    env: { ...env, HOME: t.home, USERPROFILE: t.home, ...extraEnv },
    timeout: 30000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  return r.stdout;
}

const message = (out) => (out ? JSON.parse(out).systemMessage : '');

test('a clone behind the template gets one line with the count and the commands', () => {
  const t = setup();
  publish(t, 3);
  const out = check(t);
  assert.match(message(out), /^ai-workstation-setup: 3 updates available\. Run .*update.*, then .*install.*\.$/);
  assert.match(JSON.parse(out).hookSpecificOutput.additionalContext, /3 updates available/);
  assert.equal(JSON.parse(fs.readFileSync(t.state, 'utf8')).behind, 3);
});

test('one commit behind reads as one update', () => {
  const t = setup();
  publish(t, 1);
  assert.match(message(check(t)), /: 1 update available\./);
});

test('an up-to-date clone prints nothing but records the check', () => {
  const t = setup();
  assert.equal(check(t), '');
  assert.equal(JSON.parse(fs.readFileSync(t.state, 'utf8')).behind, 0);
});

test('a fork compares with its upstream remote, not origin', () => {
  const t = setup();
  const fork = path.join(t.base, 'fork.git');
  git(t.base, 'clone', '--quiet', '--bare', t.bare, fork);
  git(t.clone, 'remote', 'set-url', 'origin', fork);
  git(t.clone, 'remote', 'add', 'upstream', t.bare);
  publish(t, 2);
  assert.match(message(check(t)), /: 2 updates available\./);
});

test('the check runs at most once in 24 hours', () => {
  const t = setup();
  assert.equal(check(t), '');
  publish(t, 2);
  assert.equal(check(t), '', 'a second check inside 24 hours stays quiet');
  const state = JSON.parse(fs.readFileSync(t.state, 'utf8'));
  fs.writeFileSync(t.state, JSON.stringify({ ...state, checkedAt: Date.now() - 25 * 3600 * 1000 }));
  assert.match(message(check(t)), /: 2 updates available\./, 'after 24 hours it checks again');
  assert.equal(check(t), '', 'and shows the line once, not in every session');
});

test('an unreachable remote prints nothing, exits 0 and waits a day before trying again', () => {
  const t = setup();
  git(t.clone, 'remote', 'set-url', 'origin', path.join(t.base, 'gone.git'));
  assert.equal(check(t), '');
  assert.ok(fs.existsSync(t.state), 'a failed check is recorded, so an offline machine is not slowed every session');
});

test('a missing clone, a folder that is not a clone and a broken state file print nothing', () => {
  const t = setup();
  assert.equal(check(t, {}, path.join(t.base, 'nowhere')), '');
  assert.equal(check(t, {}, t.home), '');
  fs.mkdirSync(path.dirname(t.state), { recursive: true });
  fs.writeFileSync(t.state, '{ not json');
  publish(t, 1);
  assert.match(message(check(t)), /: 1 update available\./, 'a broken state file counts as no earlier check');
});

test('AI_WORKSTATION_SETUP_NO_UPDATE_CHECK silences it without a fetch', () => {
  const t = setup();
  publish(t, 1);
  assert.equal(check(t, { AI_WORKSTATION_SETUP_NO_UPDATE_CHECK: '1' }), '');
  assert.ok(!fs.existsSync(t.state));
});

test('a fetch that hangs is stopped by the timeout, silently', () => {
  const t = setup();
  const hang = path.join(t.base, 'hang.cjs');
  fs.writeFileSync(hang, 'setTimeout(() => {}, 120000);');
  git(t.clone, 'remote', 'set-url', 'origin', 'ssh://example.invalid/template.git');
  const start = Date.now();
  assert.equal(check(t, { GIT_SSH_COMMAND: `"${process.execPath}" "${hang}"` }), '');
  assert.ok(Date.now() - start < 25000, `took ${Date.now() - start} ms`);
});

test('the hook is added once on every rerun, kept beside other hooks, and removed on no', () => {
  const home = fs.mkdtempSync(path.join(tmp, 'install-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun: false, interactive: false, answers: new Map(), prompter: null, repoRoot });
  ctx.beginModule('test');
  const command = `node "${path.join(home, '.claude', 'hooks', 'update-check.mjs')}" "${repoRoot}"`;
  setHook(ctx, 'SessionStart', 'other-hook', 'other-hook');
  setHook(ctx, 'SessionStart', 'update-check.mjs', command);
  setHook(ctx, 'SessionStart', 'update-check.mjs', command);
  const hooks = () => JSON.parse(fs.readFileSync(settingsPath(ctx), 'utf8')).hooks.SessionStart.flatMap((m) => m.hooks.map((h) => h.command));
  assert.deepEqual(hooks(), ['other-hook', command]);
  removeHook(ctx, 'SessionStart', 'update-check.mjs');
  assert.deepEqual(hooks(), ['other-hook']);
  assert.equal(removeHook(ctx, 'SessionStart', 'update-check.mjs'), false, 'removing an absent hook changes nothing');
});

test('the old bare lavish-axi session hook is removed by its exact command, and a hook that only mentions it stays', () => {
  const home = fs.mkdtempSync(path.join(tmp, 'install-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun: false, interactive: false, answers: new Map(), prompter: null, repoRoot });
  ctx.beginModule('test');
  setHook(ctx, 'SessionStart', 'lavish-axi --help', 'lavish-axi --help');
  setHook(ctx, 'SessionStart', 'gh-axi', 'gh-axi');
  fs.writeFileSync(settingsPath(ctx), JSON.stringify({ hooks: { SessionStart: [...JSON.parse(fs.readFileSync(settingsPath(ctx), 'utf8')).hooks.SessionStart, { hooks: [{ type: 'command', command: 'lavish-axi' }] }] } }));
  const hooks = () => JSON.parse(fs.readFileSync(settingsPath(ctx), 'utf8')).hooks.SessionStart.flatMap((m) => m.hooks.map((h) => h.command));
  removeSessionStartHook(ctx, 'lavish-axi');
  assert.deepEqual(hooks(), ['lavish-axi --help', 'gh-axi']);
  assert.equal(removeSessionStartHook(ctx, 'lavish-axi'), false, 'a second run changes nothing');
});

// The bug: after a restore into a new home, `herdr integration install claude` (0.9.5) adds its hook
// beside the old home's, which names a file that does not exist. The settings below are what it wrote.
function herdrRestored(t, settings) {
  const home = fs.mkdtempSync(path.join(tmp, 'install-'));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') });
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun: false, interactive: false, answers: new Map(), prompter: null, repoRoot });
  ctx.beginModule('test');
  const current = path.join(home, '.claude', 'hooks', 'herdr-agent-state.sh');
  fs.mkdirSync(path.dirname(settingsPath(ctx)), { recursive: true });
  fs.writeFileSync(settingsPath(ctx), JSON.stringify(settings(current)));
  return { ctx, current, read: () => JSON.parse(fs.readFileSync(settingsPath(ctx), 'utf8')) };
}
const herdr = (file, q = "'") => ({ type: 'command', command: `bash ${q}${file}${q} session`, timeout: 10 });

test("herdr's hook naming another home is dropped once herdr added this home's, and other hooks stay", (t) => {
  const guard = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node "/home/olduser/.claude/hooks/git-guard.mjs"' }] };
  const others = [{ hooks: [{ type: 'command', command: 'obsidian-axi' }] }, { hooks: [{ type: 'command', command: 'echo herdr-agent-state.sh' }] }, { hooks: [herdr('/opt/tools/herdr-agent-state.sh')] }];
  const added = (current) => ({ matcher: '^(startup|resume|clear|compact|fork)$', hooks: [herdr(current)] });
  const { ctx, current, read } = herdrRestored(t, (current) => ({
    hooks: { PreToolUse: [guard], SessionStart: [{ hooks: [herdr('/home/olduser/.claude/hooks/herdr-agent-state.sh')] }, ...others, { hooks: [herdr('$HOME/.claude/hooks/herdr-agent-state.sh', '"')] }, added(current)] },
  }));
  assert.equal(dropOtherHomeHooks(ctx, current), true);
  assert.deepEqual(read().hooks, { PreToolUse: [guard], SessionStart: [...others, added(current)] });
  assert.equal(dropOtherHomeHooks(ctx, current), false, 'a second run changes nothing');
});

test("herdr's only hook stays when none names this home's file, such as before herdr ran", (t) => {
  const restored = { hooks: { SessionStart: [{ hooks: [herdr('/home/olduser/.claude/hooks/herdr-agent-state.sh')] }] } };
  const { ctx, current, read } = herdrRestored(t, () => restored);
  assert.equal(dropOtherHomeHooks(ctx, current), false);
  assert.deepEqual(read(), restored);
});

// The bug: setup matched its hooks by file name alone, so a hook of the person's own that runs another
// script with the same name was replaced, or removed on a no. Each hook this setup installs in Claude
// Code's hooks folder, with the event, arguments and matcher its module gives it.
const INSTALLED = [
  ['UserPromptSubmit', 'context-reminder.mjs', ' auto --user'],
  ['PostToolUse', 'context-reminder.mjs', ' auto --user'],
  ['SessionStart', 'context-reminder.mjs', ' auto --user'],
  ['PreToolUse', 'stow-gate.mjs', ' auto'],
  ['PreToolUse', 'helper-model-gate.mjs', '', 'Agent|Task'],
  ['PreToolUse', 'git-guard.mjs', '', 'Bash'],
  ['PreToolUse', 'card-voice.mjs', '', CARD_VOICE_MATCHER],
  ['SessionStart', 'update-check.mjs', ` "${repoRoot}"`],
  ['UserPromptSubmit', 'firstmate-session-name.mjs', ''],
];

test("an installer hook replaces its copy from another home and keeps the person's own hook with the same file name", (t) => {
  const hook = (command, matcher) => ({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command }] });
  const own = {};
  const start = {};
  for (const [event, file, args, matcher] of INSTALLED) {
    own[event] ??= [];
    start[event] ??= [];
    own[event].push(hook(`node "/opt/mine/${file}"${args}`, matcher));
    start[event].push(own[event].at(-1), hook(`node "${path.join(tmp, 'olduser', '.claude', 'hooks', file)}"${args}`, matcher), hook(`node "$HOME/.claude/hooks/${file}"${args}`, matcher));
  }
  const { ctx, read } = herdrRestored(t, () => ({ hooks: start }));
  const installed = {};
  for (const [event, file, args, matcher] of INSTALLED) {
    const command = `node "${path.join(ctx.home, '.claude', 'hooks', file)}"${args}`;
    assert.equal(setHook(ctx, event, hookPlace(ctx, file), command, { matcher }), true, `${event} ${file}`);
    installed[event] = [...(installed[event] || []), hook(command, matcher)];
  }
  assert.deepEqual(read().hooks, Object.fromEntries(Object.keys(own).map((e) => [e, [...own[e], ...installed[e]]])));
  for (const [event, file, args, matcher] of INSTALLED) {
    const command = `node "${path.join(ctx.home, '.claude', 'hooks', file)}"${args}`;
    assert.equal(setHook(ctx, event, hookPlace(ctx, file), command, { matcher }), false, `a second run changes nothing: ${event} ${file}`);
  }
  for (const [event, file] of INSTALLED) removeHook(ctx, event, hookPlace(ctx, file));
  assert.deepEqual(read().hooks, own, 'answering no removes only the installed hooks');
});
