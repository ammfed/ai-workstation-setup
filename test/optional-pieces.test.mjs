// Tests for the optional pieces: the Pixel Agents settings and office-names patch, the
// office-names helper, the stow reminder, the Firstmate session names, the merge permission, the link-open guard, the
// lavish-axi wrapper, skill updates, OpenWhispr AppImage detection, and the value checks
// behind their questions, and the clone folders of the backpass gate. Invented values and
// invented program text only; a temporary folder stands in for the home.
// Run: node --test test/optional-pieces.test.mjs

import assert from 'node:assert/strict';
import { backupsOf } from './backups-helper.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context, Skip, detectPlatform, withoutPath } from '../lib/context.mjs';
import { Prompter } from '../lib/prompt.mjs';
import { installSkill, setHook, settingsPath } from '../lib/claude.mjs';
import { PACKS, installPack } from '../modules/skills/packs.mjs';
import { cswapThreshold, researchBrowserPort } from '../modules/agent-clis/module.mjs';
import { createHash } from 'node:crypto';
import { PATCH_MARKER, PRISTINE_SHA256, earlierOfficeNamesHelper, mergePixelSettings, patchPixelAgents, patchPixelCli, planPixelPatch } from '../modules/agent-clis/pixel-agents.mjs';
import { GIT_HOOK_NAMES, GITLEAKS, PR_MERGE_RULES, registerContextReminder, reminderTokens } from '../modules/claude-code/module.mjs';
import backpass, { scheduledCrontab } from '../modules/backpass/module.mjs';
import { cloneRootDirs, listCloneRoots } from '../templates/backpass/bin/backpass-gate.mjs';
import { MARKITDOWN_SPEC, findOpenWhisprAppImage, installMarkitdown, openGuardSeconds } from '../modules/extras/module.mjs';
import firstmate, { WEEKLY_ITEM, hasWeeklyItem, isLinkedWorktree, nextMonday, stowTokens } from '../modules/firstmate/module.mjs';
import openrouter, { MODEL_CHOICES, withEnv } from '../modules/openrouter/module.mjs';
import dotfiles, { parseLinks } from '../modules/dotfiles/module.mjs';
import preferences from '../modules/preferences/module.mjs';
import { renderBriefInclude } from '../modules/preferences/render.mjs';
import skills, { removeOldPlaybook, writeBundledSkill } from '../modules/skills/module.mjs';
import { cursorBlinkMs } from '../modules/terminal/module.mjs';
import { officeNames } from '../templates/pixel-agents/bin/pixel-office-names.mjs';
import { taskTitle, titleFor } from '../templates/claude-code/bin/firstmate-session-name.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const unix = process.platform !== 'win32';

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'optional-pieces-'));
}

function context(home, { dryRun = false } = {}) {
  const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun, interactive: false, answers: new Map(), prompter: null, repoRoot });
  ctx.beginModule('test');
  return ctx;
}

// A stand-in for the three places pixel-agents 1.4.1 hands a folder name on.
const FAKE_CLI = [
  '#!/usr/bin/env node',
  '"use strict";',
  'const n={sessionId:"s-1",folderName:"repo-a"},S={sessionId:"s-2",folderName:"repo-b"},f={sessionId:"s-3",folderName:"repo-c"},d={},g="k";',
  'const a={folderName:n.folderName,teamName:n.teamName};',
  'S.folderName&&(d[g]=S.folderName);',
  'const c={type:"agentCreated",id:l,folderName:f.folderName,x:1};',
].join('\n');

test('the office-names patch applies to a known version, once, after the strict directive', () => {
  const out = patchPixelCli(FAKE_CLI, '1.4.1');
  assert.ok(out.startsWith('#!/usr/bin/env node\n"use strict";\n'));
  assert.ok(out.includes(PATCH_MARKER));
  assert.ok(out.includes('folderName:(__awsName(n.sessionId)||n.folderName)'));
  assert.ok(out.includes('folderName:(__awsName(f.sessionId)||f.folderName)'));
  assert.equal(patchPixelCli(out, '1.4.1'), out);
});

test('the office-names patch refuses an unknown version and unexpected program text', () => {
  assert.throws(() => patchPixelCli(FAKE_CLI, '9.9.9'), (e) => e instanceof Skip && /not a version/.test(e.message));
  assert.throws(() => patchPixelCli(FAKE_CLI.replace('S.folderName&&', 'S.label&&'), '1.4.1'), (e) => e instanceof Skip && /0 times/.test(e.message));
  const twice = `${FAKE_CLI}\nconst b={folderName:n.folderName,teamName:n.teamName};`;
  assert.throws(() => patchPixelCli(twice, '1.4.1'), (e) => e instanceof Skip && /2 times/.test(e.message));
});

test('patched code takes a name from the names file and falls back to the folder', { skip: !unix }, () => {
  const home = tempHome();
  fs.mkdirSync(path.join(home, '.pixel-agents'));
  fs.writeFileSync(path.join(home, '.pixel-agents', 'agent-names.json'), JSON.stringify({ 's-1': 'Planner', 's-3': 'Builder' }));
  const body = patchPixelCli(FAKE_CLI, '1.4.1').replace(/^#!.*\n/, '');
  const probe = `const l=1;${body.replace('"use strict";', '')}\nconsole.log(JSON.stringify([a.folderName,d.k,c.folderName]));`;
  const file = path.join(home, 'probe.js');
  fs.writeFileSync(file, probe);
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['Planner', 'repo-b', 'Builder']);
});

// What an earlier, different office-names patch leaves behind: its own lookup, and none of the
// three places the shipped patch looks for.
const HAND_PATCHED = FAKE_CLI.replace('folderName:n.folderName,', 'folderName:__other(n),')
  .replace('S.folderName&&(d[g]=S.folderName)', '__other(S)&&(d[g]=__other(S))')
  .replace('folderName:f.folderName,x', 'folderName:__other(f),x');
const hash = (text) => createHash('sha256').update(text).digest('hex');

test('a pristine file is patched as it is, and copies beside it are not needed', () => {
  const plan = planPixelPatch(FAKE_CLI, '1.4.1', [], hash(FAKE_CLI));
  assert.deepEqual(plan, { patched: patchPixelCli(FAKE_CLI, '1.4.1'), from: null });
  const done = planPixelPatch(plan.patched, '1.4.1', [], hash(FAKE_CLI));
  assert.equal(done.patched, plan.patched);
});

test('a file another patch changed is patched from the untouched copy beside it, proved by its hash', () => {
  const siblings = [
    { name: 'cli.js.bak-20260101', text: HAND_PATCHED },
    { name: 'cli.js.orig', text: FAKE_CLI },
  ];
  const plan = planPixelPatch(HAND_PATCHED, '1.4.1', siblings, hash(FAKE_CLI));
  assert.equal(plan.from, 'cli.js.orig');
  assert.equal(plan.patched, patchPixelCli(FAKE_CLI, '1.4.1'));
  assert.ok(!plan.patched.includes('__other'));
});

test('a file another patch changed, with no untouched copy, is refused with the way out', () => {
  const edited = [{ name: 'cli.js.orig', text: `${FAKE_CLI}\n// edited` }];
  for (const siblings of [[], edited]) {
    assert.throws(
      () => planPixelPatch(HAND_PATCHED, '1.4.1', siblings, hash(FAKE_CLI)),
      (e) => e instanceof Skip && /already changed by another patch/.test(e.message) && /npm install -g pixel-agents@1\.4\.1/.test(e.message) && !/anchor/.test(e.message),
    );
  }
  const older = HAND_PATCHED.replace('"use strict";', '"use strict";\n/* ai-workstation-setup: office names */');
  assert.throws(() => planPixelPatch(older, '1.4.1', [], hash(FAKE_CLI)), (e) => e instanceof Skip && /older version of this office-names patch/.test(e.message));
});

test('an unknown version is refused before anything else, even with an untouched copy beside it', () => {
  const siblings = [{ name: 'cli.js.orig', text: FAKE_CLI }];
  for (const source of [FAKE_CLI, HAND_PATCHED]) {
    assert.throws(() => planPixelPatch(source, '9.9.9', siblings, hash(FAKE_CLI)), (e) => e instanceof Skip && /not a version this patch was written for/.test(e.message));
  }
});

test('the installer step restores a hand-patched cli.js from its untouched copy and keeps a backup', { skip: !unix }, async () => {
  const home = tempHome();
  const root = path.join(home, 'npm-root');
  const dist = path.join(root, 'pixel-agents', 'dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(root, 'pixel-agents', 'package.json'), JSON.stringify({ name: 'pixel-agents', version: '1.4.1' }));
  fs.writeFileSync(path.join(dist, 'cli.js'), HAND_PATCHED);
  fs.writeFileSync(path.join(dist, 'cli.js.orig'), FAKE_CLI);
  const ctx = context(home);
  ctx.capture = (cmd) => (cmd === 'npm root -g' ? root : null);
  const saved = PRISTINE_SHA256['1.4.1'];
  PRISTINE_SHA256['1.4.1'] = hash(FAKE_CLI);
  try {
    await patchPixelAgents(ctx);
    assert.equal(fs.readFileSync(path.join(dist, 'cli.js'), 'utf8'), patchPixelCli(FAKE_CLI, '1.4.1'));
    const backups = backupsOf(home, path.join(dist, 'cli.js'));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(backups[0], 'utf8'), HAND_PATCHED);
    assert.equal(fs.readFileSync(path.join(dist, 'cli.js.orig'), 'utf8'), FAKE_CLI);
    await patchPixelAgents(ctx);
    assert.equal(backupsOf(home, path.join(dist, 'cli.js')).length, 1);
  } finally {
    PRISTINE_SHA256['1.4.1'] = saved;
  }
});

// A stand-in for herdr 0.9: `herdr <noun> list` prints { id, result: { type, <nouns>: [...] } },
// and an agent has no name of its own (`agent` is its kind).
const HERDR_09 = {
  agent: { id: 'r1', result: { type: 'agent_list', agents: [
    { agent: 'claude', agent_session: { agent: 'claude', kind: 'id', source: 'herdr:claude', value: 's-1' }, agent_status: 'idle', pane_id: 'p1', tab_id: 't1', workspace_id: 'w1' },
    { agent: 'claude', agent_session: { agent: 'claude', kind: 'id', source: 'herdr:claude', value: 's-2' }, agent_status: 'working', pane_id: 'p2', tab_id: 't2', workspace_id: 'w1' },
    { agent: 'claude', agent_session: { agent: 'claude', kind: 'id', source: 'herdr:claude', value: 's-3' }, agent_status: 'idle', pane_id: 'p3', tab_id: 't3', workspace_id: 'w2' },
    { agent: 'claude', agent_status: 'idle', pane_id: 'p4', tab_id: 't3', workspace_id: 'w2' },
  ] } },
  tab: { id: 'r2', result: { type: 'tab_list', tabs: [
    { tab_id: 't1', label: 'xy-planner', number: 1, workspace_id: 'w1' },
    { tab_id: 't2', label: 'Docs site', number: 2, workspace_id: 'w1' },
    { tab_id: 't3', label: '1', number: 1, workspace_id: 'w2' },
  ] } },
  workspace: { id: 'r3', result: { type: 'workspace_list', workspaces: [
    { workspace_id: 'w1', label: 'Alpha', number: 1 },
    { workspace_id: 'w2', label: 'Beta', number: 2 },
  ] } },
};
const HERDR_09_NAMES = { 's-1': 'planner', 's-2': 'Docs site', 's-3': 'Beta' };

test('office names with herdr 0.9 output, where an agent has no name, come from tab then workspace labels', () => {
  const r = (noun, key) => HERDR_09[noun].result[key];
  assert.deepEqual(officeNames(r('agent', 'agents'), r('tab', 'tabs'), r('workspace', 'workspaces'), 'xy-'), HERDR_09_NAMES);
});

// Installs the shipped helper (prefix xy-) and a fake herdr 0.9 into a temporary home.
function helperHome() {
  const home = tempHome();
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const helper = context(home).template('pixel-agents/bin/pixel-office-names.mjs', { TAB_PREFIX: 'xy-' });
  fs.writeFileSync(path.join(bin, 'pixel-office-names'), helper, { mode: 0o755 });
  const fake = path.join(home, 'fake-bin');
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, 'herdr.json'), JSON.stringify(HERDR_09));
  fs.writeFileSync(
    path.join(fake, 'herdr'),
    `#!${process.execPath}\nconst all=require(${JSON.stringify(path.join(fake, 'herdr.json'))});\nprocess.stdout.write(JSON.stringify(all[process.argv[2]]));\n`,
    { mode: 0o755 },
  );
  const env = { ...process.env, HOME: home, PATH: `${fake}${path.delimiter}${process.env.PATH}` };
  return { home, helper: path.join(bin, 'pixel-office-names'), env };
}

test('pixel-office-names --print reads herdr 0.9 and prints the names without writing a file', { skip: !unix }, () => {
  const { home, helper, env } = helperHome();
  const r = spawnSync(process.execPath, [helper, '--print'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), HERDR_09_NAMES);
  assert.equal(fs.existsSync(path.join(home, '.pixel-agents')), false);
});

test('patched code asks the helper for names, with no names file and nothing running', { skip: !unix }, () => {
  const { home, env } = helperHome();
  const body = patchPixelCli(FAKE_CLI, '1.4.1').replace(/^#!.*\n/, '');
  const file = path.join(home, 'probe.js');
  fs.writeFileSync(file, `const l=1;${body.replace('"use strict";', '')}\nconsole.log(JSON.stringify([a.folderName,d.k,c.folderName]));`);
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['planner', 'Docs site', 'Beta']);
});

test('only an earlier office-names helper is taken for one the installer may replace', () => {
  const home = tempHome();
  const file = path.join(home, 'pixel-office-names');
  const shipped = '#!/usr/bin/env node\n// writes .pixel-agents/agent-names.json; --print prints it\n';
  assert.equal(earlierOfficeNamesHelper(file, shipped), false);
  fs.writeFileSync(file, '#!/bin/bash\n# writes ~/.pixel-agents/agent-names.json from herdr\n');
  assert.equal(earlierOfficeNamesHelper(file, shipped), true);
  fs.writeFileSync(file, shipped);
  assert.equal(earlierOfficeNamesHelper(file, shipped), false);
  fs.writeFileSync(file, '#!/bin/bash\n# my own tool that shares the name\n');
  assert.equal(earlierOfficeNamesHelper(file, shipped), false);
  fs.writeFileSync(file, '#!/bin/bash\n# agent-names.json, and answers --print too\n');
  assert.equal(earlierOfficeNamesHelper(file, shipped), false);
});

test('Pixel Agents settings fill in what is missing and keep what you set', () => {
  const config = mergePixelSettings({ standalone: { soundEnabled: true }, vscode: { showAreas: false } });
  assert.deepEqual(config.standalone, { alwaysShowLabels: true, watchAllSessions: true, showAreas: true, soundEnabled: true });
  assert.deepEqual(config.vscode, { showAreas: false });
});

test('office names come from the agent name, then the tab label without its prefix, then the workspace', () => {
  const agents = [
    { agent_session: { value: 'a' }, name: 'reviewer', tab_id: 't1', workspace_id: 'w1' },
    { agent_session: { value: 'b' }, tab_id: 't2', workspace_id: 'w1' },
    { agent_session: { value: 'c' }, tab_id: 't3', workspace_id: 'w2' },
    { agent_session: { value: 'd' }, tab_id: 't3', workspace_id: 'w3' },
    { tab_id: 't2', workspace_id: 'w1' },
  ];
  const tabs = [
    { tab_id: 't1', label: 'xy-ignored' },
    { tab_id: 't2', label: 'xy-sample-task' },
    { tab_id: 't3', label: '2' },
  ];
  const workspaces = [
    { workspace_id: 'w1', label: 'Alpha' },
    { workspace_id: 'w2', label: 'Beta' },
  ];
  assert.deepEqual(officeNames(agents, tabs, workspaces, 'xy-'), { a: 'reviewer', b: 'sample-task', c: 'Beta' });
  assert.equal(officeNames(agents, tabs, workspaces, '').b, 'xy-sample-task');
});

test('a stow reminder hook lands only in the settings file it is given', () => {
  const home = tempHome();
  const ctx = context(home);
  const local = path.join(home, 'fleet', '.claude', 'settings.local.json');
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, JSON.stringify({ env: { SAMPLE: '1' } }));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    setHook(ctx, 'UserPromptSubmit', 'context-reminder.mjs', 'node "context-reminder.mjs" 200000 "Run /stow now"', { file: local });
    setHook(ctx, 'UserPromptSubmit', 'context-reminder.mjs', 'node "context-reminder.mjs" 300000 "Run /stow now"', { file: local });
    const s = JSON.parse(fs.readFileSync(local, 'utf8'));
    assert.equal(s.env.SAMPLE, '1');
    assert.deepEqual(s.hooks.UserPromptSubmit, [{ hooks: [{ type: 'command', command: 'node "context-reminder.mjs" 300000 "Run /stow now"' }] }]);
    assert.equal(fs.existsSync(settingsPath(ctx)), false);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

// Runs the shipped context-reminder hook once, as Claude Code would, for a session whose
// latest turn used `tokens` of context and that started in `project`. Returns the reply's
// hookSpecificOutput, or null when the hook stays quiet.
function reminderReply(home, project, tokens, args, { event = 'UserPromptSubmit', session = `s${tokens}` } = {}) {
  const transcript = path.join(home, `${tokens}.jsonl`);
  const turn = { type: 'assistant', message: { usage: { input_tokens: tokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } };
  fs.writeFileSync(transcript, `${JSON.stringify(turn)}\n`);
  const input = { hook_event_name: event, session_id: session, transcript_path: transcript, cwd: project };
  const script = path.join(repoRoot, 'templates', 'claude-code', 'bin', 'context-reminder.mjs');
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), TMPDIR: home, TMP: home, TEMP: home };
  const r = spawnSync(process.execPath, [script, ...args], { input: JSON.stringify(input), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

function runReminder(home, project, tokens, args, opts) {
  return reminderReply(home, project, tokens, args, opts)?.additionalContext || '';
}

function writeSettings(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

test('an auto save point sits at seven eighths of the auto-compact window that applies', () => {
  const home = tempHome();
  writeSettings(path.join(home, '.claude', 'settings.json'), { autoCompactWindow: 400000 });
  const plain = path.join(home, 'work');
  const coordinator = path.join(home, 'coordinator');
  fs.mkdirSync(path.join(plain, 'sub'), { recursive: true });
  writeSettings(path.join(coordinator, '.claude', 'settings.local.json'), { autoCompactWindow: 200000 });

  assert.equal(runReminder(home, plain, 340000, ['auto']), '');
  assert.match(runReminder(home, path.join(plain, 'sub'), 360000, ['auto']), /save what matters/);
  assert.equal(runReminder(home, coordinator, 170000, ['auto', 'Run /stow now']), '');
  assert.match(runReminder(home, coordinator, 180000, ['auto', 'Run /stow now']), /^Run \/stow now/);
});

test('an auto save point without any auto-compact window falls back to 150000 tokens', () => {
  const home = tempHome();
  assert.equal(runReminder(home, home, 140000, ['auto']), '');
  assert.match(runReminder(home, home, 160000, ['auto']), /save what matters/);
});

test("the default reminder yields to a project's own reminder", () => {
  const home = tempHome();
  const coordinator = path.join(home, 'coordinator');
  const command = 'node "context-reminder.mjs" auto "Run /stow now"';
  writeSettings(path.join(coordinator, '.claude', 'settings.local.json'), { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command }] }] } });
  assert.equal(runReminder(home, coordinator, 500000, ['auto']), '');
  assert.match(runReminder(home, coordinator, 500001, ['auto', 'Run /stow now']), /Run \/stow now/);
});

test("the user-level reminder yields to a project's own reminder even with custom text", () => {
  const home = tempHome();
  const coordinator = path.join(home, 'coordinator');
  const plain = path.join(home, 'plain');
  fs.mkdirSync(plain, { recursive: true });
  const command = 'node "context-reminder.mjs" auto "Run /stow now"';
  writeSettings(path.join(coordinator, '.claude', 'settings.local.json'), { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command }] }] } });
  const user = ['auto', '--user', 'Save your notes now'];
  assert.equal(runReminder(home, coordinator, 500000, user), '');
  assert.match(runReminder(home, coordinator, 500001, ['auto', 'Run /stow now']), /Run \/stow now/);
  assert.match(runReminder(home, plain, 500002, user), /^Save your notes now/);
});

test('the reminder answers for the event it was called for', () => {
  const home = tempHome();
  for (const event of ['UserPromptSubmit', 'PostToolUse']) {
    const reply = reminderReply(home, home, 160000, ['150000'], { event, session: `s-${event}` });
    assert.equal(reply.hookEventName, event);
    assert.match(reply.additionalContext, /save what matters/);
  }
});

test('a long run of tool calls gets one reminder per crossing', () => {
  const home = tempHome();
  const run = (tokens, event = 'PostToolUse') => runReminder(home, home, tokens, ['150000'], { event, session: 'long-run' });
  assert.equal(run(140000), '');
  assert.match(run(151000), /save what matters/);
  for (const tokens of [152000, 160000, 170000]) assert.equal(run(tokens), '');
  assert.equal(run(175000, 'UserPromptSubmit'), '');
  assert.equal(run(120000), ''); // compacted: below 90% re-arms it
  assert.match(run(155000), /save what matters/);
});

test('the context reminder is registered on prompts and on tool calls, once each', () => {
  const home = tempHome();
  const ctx = context(home);
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    writeSettings(settingsPath(ctx), { env: { SAMPLE: '1' } });
    const command = 'node "context-reminder.mjs" auto --user';
    registerContextReminder(ctx, command, true);
    registerContextReminder(ctx, command, true);
    const s = JSON.parse(fs.readFileSync(settingsPath(ctx), 'utf8'));
    const entry = [{ hooks: [{ type: 'command', command }] }];
    assert.deepEqual(s.hooks, { UserPromptSubmit: entry, PostToolUse: entry, SessionStart: entry });
    assert.equal(s.env.SAMPLE, '1');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test('reminder thresholds are auto or a whole number of tokens', () => {
  assert.equal(reminderTokens('auto', 'CLAUDE_CONTEXT_REMINDER_TOKENS'), 'auto');
  assert.equal(reminderTokens(' 150000 ', 'CLAUDE_CONTEXT_REMINDER_TOKENS'), 150000);
  assert.throws(() => reminderTokens('35%', 'CLAUDE_CONTEXT_REMINDER_TOKENS'), /CLAUDE_CONTEXT_REMINDER_TOKENS/);
  assert.throws(() => reminderTokens('1000', 'CLAUDE_CONTEXT_REMINDER_TOKENS'), /50000/);
});

test('the merge permission is a pair of gh and gh-axi allow rules', () => {
  assert.deepEqual(PR_MERGE_RULES, ['Bash(gh pr merge:*)', 'Bash(gh-axi pr merge:*)']);
});

test('writeFile replace keeps a backup and writes without asking', async () => {
  const home = tempHome();
  const file = path.join(home, 'tool.js');
  fs.writeFileSync(file, 'old');
  const ctx = context(home);
  assert.equal(await ctx.writeFile(file, 'new', { onConflict: 'replace' }), true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
  assert.equal(backupsOf(home, file).length, 1);
  assert.equal(await context(home, { dryRun: true }).writeFile(file, 'newer', { onConflict: 'replace' }), true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
});

test('question values are checked', () => {
  assert.equal(stowTokens('350000'), 350000);
  assert.equal(stowTokens('auto'), 'auto');
  assert.throws(() => stowTokens('35%'), /FIRSTMATE_STOW_REMINDER_TOKENS/);
  assert.throws(() => stowTokens('1000'), /50000/);
  assert.equal(cswapThreshold(''), null);
  assert.equal(cswapThreshold('85'), 85);
  assert.throws(() => cswapThreshold('20'), /CSWAP_AUTO_THRESHOLD/);
  assert.equal(researchBrowserPort('9444'), 9444);
  assert.throws(() => researchBrowserPort('80'), /RESEARCH_BROWSER_PORT/);
  assert.equal(openGuardSeconds('7'), 7);
  assert.throws(() => openGuardSeconds('0'), /OPEN_GUARD_SECONDS/);
  assert.equal(cursorBlinkMs('0'), 0);
  assert.throws(() => cursorBlinkMs('fast'), /TERMINAL_CURSOR_BLINK_MS/);
});

function capture(fn) {
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  return Promise.resolve()
    .then(fn)
    .finally(() => (console.log = log))
    .then(() => lines.join('\n'));
}

// A home with grilling installed by the skills CLI (in its lock file) and teach copied in by hand.
function skillsHome() {
  const home = tempHome();
  for (const name of ['grilling', 'teach']) {
    fs.mkdirSync(path.join(home, '.claude', 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
  }
  fs.mkdirSync(path.join(home, '.agents'));
  fs.writeFileSync(path.join(home, '.agents', '.skill-lock.json'), JSON.stringify({ version: 3, skills: { grilling: { source: 'example/skills' } } }));
  return home;
}

test('an installed skill is kept, or updated through the skills CLI, or added again when the CLI does not track it', async () => {
  const home = skillsHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const ctx = context(home, { dryRun: true });
    const kept = await capture(() => installSkill(ctx, 'example/skills', 'grilling'));
    assert.match(kept, /skill grilling already installed/);
    assert.doesNotMatch(kept, /would run/);
    const update = { update: true };
    assert.match(await capture(() => installSkill(ctx, 'example/skills', 'grilling', update)), /would run: npx -y skills update grilling -g -y/);
    assert.match(await capture(() => installSkill(ctx, 'example/skills', 'teach', update)), /would run: npx -y skills add example\/skills --skill teach -g -a claude-code -y/);
    assert.match(await capture(() => installSkill(ctx, 'example/skills', 'tdd', update)), /would run: npx -y skills add example\/skills --skill tdd -g -a claude-code -y/);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test('a skill pinned to a tag is added at that tag, and an update adds it again instead of moving it to the newest version', async () => {
  const home = skillsHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const ctx = context(home, { dryRun: true });
    const pinned = { update: true, ref: 'v1.2.3' };
    assert.match(await capture(() => installSkill(ctx, 'example/skills', 'grilling', pinned)), /would run: npx -y skills add example\/skills#v1\.2\.3 --skill grilling -g -a claude-code -y/);
    assert.match(await capture(() => installSkill(ctx, 'example/skills', 'tdd', { ref: 'v1.2.3' })), /would run: npx -y skills add example\/skills#v1\.2\.3 --skill tdd/);
    // A skill already at its pinned tag is kept, even with updates on; a new tag adds it again, even with updates off.
    fs.mkdirSync(path.join(home, '.config', 'ai-workstation-setup'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'ai-workstation-setup', 'skill-pins.json'), JSON.stringify({ grilling: 'v1.2.3' }));
    const same = await capture(() => installSkill(ctx, 'example/skills', 'grilling', pinned));
    assert.match(same, /skill grilling already installed at v1\.2\.3/);
    assert.doesNotMatch(same, /would run/);
    assert.match(await capture(() => installSkill(ctx, 'example/skills', 'grilling', { ref: 'v1.3.0' })), /would run: npx -y skills add example\/skills#v1\.3\.0 --skill grilling/);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test('a backup of a file inside a skill folder goes to the setup backups folder, not into the skill', async () => {
  const home = tempHome();
  const skill = path.join(home, '.claude', 'skills', 'example');
  fs.mkdirSync(skill, { recursive: true });
  const file = path.join(skill, 'SKILL.md');
  fs.writeFileSync(file, 'old\n');
  const other = path.join(home, 'notes.txt');
  fs.writeFileSync(other, 'old\n');
  const ctx = context(home);
  await ctx.writeFile(file, 'new\n', { onConflict: 'replace' });
  await ctx.writeFile(other, 'new\n', { onConflict: 'replace' });
  assert.deepEqual(fs.readdirSync(skill), ['SKILL.md'], 'nothing but the skill stays in its folder');
  const kept = path.join(home, '.config', 'ai-workstation-setup', 'backups', 'skills', 'example');
  const copies = fs.readdirSync(kept).filter((n) => n.startsWith('SKILL.md.bak-'));
  assert.equal(copies.length, 1);
  assert.equal(fs.readFileSync(path.join(kept, copies[0]), 'utf8'), 'old\n');
  assert.equal(backupsOf(home, other).length, 1, 'other files go to the same backups folder');
  assert.deepEqual(fs.readdirSync(home).filter((n) => n.includes('.bak-')), [], 'none beside the file');
});

test('a service file that differs only in its PATH line is up to date', async () => {
  const home = tempHome();
  const file = path.join(home, 'example.service');
  const unit = (p) => `[Service]\nEnvironment="PATH=${p}"\nExecStart=/bin/true\n`;
  fs.writeFileSync(file, unit('/old/bin'));
  const ctx = context(home);
  assert.equal(await ctx.writeFile(file, unit('/new/bin'), { onConflict: 'ask', same: withoutPath }), false);
  assert.equal(fs.readFileSync(file, 'utf8'), unit('/old/bin'));
  const plist = (p) => `<dict><key>PATH</key><string>${p}</string></dict>\n`;
  assert.equal(withoutPath(plist('/a')), withoutPath(plist('/b')));
  assert.notEqual(withoutPath(unit('/a').replace('true', 'false')), withoutPath(unit('/b')), 'any other difference still counts');
});

test('a service file that differs only in quotes around a plain ExecStart path is up to date', async () => {
  const home = tempHome();
  const file = path.join(home, 'example.service');
  const unit = (exec) => `[Service]\nExecStart=${exec}\nRestart=always\n`;
  fs.writeFileSync(file, unit('/opt/bin/cswap auto'));
  const ctx = context(home);
  assert.equal(await ctx.writeFile(file, unit('"/opt/bin/cswap" auto'), { onConflict: 'ask', same: withoutPath }), false, 'bare on disk, quoted in the template');
  fs.writeFileSync(file, unit('"/opt/bin/cswap" auto'));
  assert.equal(await ctx.writeFile(file, unit('/opt/bin/cswap auto'), { onConflict: 'ask', same: withoutPath }), false, 'quoted on disk, bare in the template');
  assert.notEqual(withoutPath(unit('"/opt/my bin/cswap" auto')), withoutPath(unit('/opt/my bin/cswap auto')), 'a path with a space needs its quotes');
  assert.notEqual(withoutPath(unit('"/opt/bin/a" auto')), withoutPath(unit('"/opt/bin/b" auto')), 'a different path still counts');
});

test('the skill update question is asked only when a chosen skill is installed, and defaults to yes', async () => {
  const home = skillsHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const ask = (chosen) => {
      const ctx = context(home, { dryRun: true });
      ctx.values.SKILLS = chosen;
      return skills.questions.find((q) => q.key === 'SKILLS_UPDATE').when(ctx);
    };
    assert.equal(ask(['tdd', 'codebase-design']), false);
    assert.equal(ask(['teach', 'tdd']), true);
    const choices = skills.questions.find((q) => q.key === 'SKILLS');
    for (const name of ['tdd', 'codebase-design']) assert.ok(choices.default.includes(name), name);
    for (const name of ['grilling', 'to-spec', 'to-tickets']) assert.ok(choices.choices.some((c) => c.value === name && c.repo === 'mattpocock/skills'), name);
    assert.equal(skills.questions.find((q) => q.key === 'SKILLS_UPDATE').default, true);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test('workflow-playbook-6-0-b is downloaded from the workflow repository with the skills CLI, not copied from this repo', () => {
  const choice = skills.questions.find((q) => q.key === 'SKILLS').choices.find((c) => c.value === 'workflow-playbook-6-0-b');
  assert.equal(choice.repo, 'ammfed/infinitary-workflow');
  assert.equal(fs.existsSync(path.join(repoRoot, 'templates', 'skills', 'workflow-playbook-6-0-b')), false, 'the playbook has one home, the workflow repository');
  const { code, out } = skillsDryRun('SKILLS=workflow-playbook-6-0-b\n');
  assert.equal(code, 0, out);
  assert.match(out, /would run: npx -y skills add ammfed\/infinitary-workflow --skill workflow-playbook-6-0-b -g -a claude-code -y/);
});

test('after the playbook is downloaded the installer adds the principle checker, the opt-in styles and keeps a local edit', async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const choice = skills.questions.find((q) => q.key === 'SKILLS').choices.find((c) => c.value === 'workflow-playbook-6-0-b');
    const dir = path.join(home, '.claude', 'skills');
    fs.mkdirSync(path.join(dir, 'workflow-playbook-6-0-b'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'workflow-playbook-6-0-b', 'SKILL.md'), '# Workflow playbook 6.0.b\n');
    await capture(() => choice.after(context(home)));
    const checker = path.join(dir, 'workflow-playbook-6-0-b', 'principles', 'bin', 'principle-check.mjs');
    assert.equal(fs.readFileSync(checker, 'utf8'), fs.readFileSync(path.join(repoRoot, 'templates', 'principles', 'bin', 'principle-check.mjs'), 'utf8'));
    for (const name of ['government-build-style', 'shot-prompts']) {
      assert.equal(fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8'), fs.readFileSync(path.join(repoRoot, 'templates', 'skills', name, 'SKILL.md'), 'utf8'), `${name} is written`);
    }
    fs.writeFileSync(path.join(home, 'good.html'), '<!doctype html><style>body{line-height:1.6}</style><button>Send report</button>');
    fs.writeFileSync(path.join(home, 'bad.html'), '<!doctype html><style>body{line-height:1.6}</style><button><svg></svg></button>');
    assert.equal(spawnSync(process.execPath, [checker, path.join(home, 'good.html')]).status, 0, 'the installed checker passes a good page');
    assert.equal(spawnSync(process.execPath, [checker, path.join(home, 'bad.html')]).status, 1, 'and fails a page with an icon-only button');
    assert.match(await capture(() => choice.after(context(home))), /principle-check\.mjs is already up to date/);
    // The playbook's stage-board.md names the script beside it; Windows has no executable bit.
    const board = path.join(dir, 'workflow-playbook-6-0-b', 'stage-board.sh');
    assert.equal(fs.readFileSync(board, 'utf8'), fs.readFileSync(path.join(repoRoot, 'templates', 'stage-board', 'stage-board.sh'), 'utf8'));
    if (process.platform !== 'win32') assert.equal(fs.statSync(board).mode & 0o111, 0o111, 'the installed script is executable');
    fs.appendFileSync(path.join(dir, 'shot-prompts', 'SKILL.md'), '\nA local rule.\n');
    assert.match(await capture(() => writeBundledSkill(context(home), 'shot-prompts')), /local edit/);
    assert.match(fs.readFileSync(path.join(dir, 'shot-prompts', 'SKILL.md'), 'utf8'), /A local rule\./);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

// Source: the captain's choice to remove the forced Kun install and its supervisor claims.
test('picking workflow-playbook-6-0-b does not install kun when kun is unticked', () => {
  const offered = skills.questions.find((x) => x.key === 'SKILLS').choices.map((c) => c.value).join(',');
  const without = skillsDryRun(`SKILLS=tdd,workflow-playbook-6-0-b\nSKILLS_OFFERED=${offered}\n`);
  assert.equal(without.code, 0, without.out);
  assert.match(without.out, /would install: tdd, workflow-playbook-6-0-b\n/);
  assert.doesNotMatch(without.out, /kunchenguid\/kun /);
  const withKun = skillsDryRun(`SKILLS=kun,workflow-playbook-6-0-b\nSKILLS_OFFERED=${offered}\n`);
  assert.match(withKun.out, /would install: kun, workflow-playbook-6-0-b\n/);
  assert.equal(withKun.out.match(/skills add kunchenguid\/kun#6c43e629927e2d2387ece67af6b200dc481db600 --skill kun /g)?.length, 1, withKun.out);
});

// Source: the owner's choice to back up and remove an old 6.0.a folder.
test('an old workflow-playbook 6.0.a folder is backed up file by file, removed, and one line says so', async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const dir = path.join(home, '.claude', 'skills', 'workflow-playbook');
    fs.mkdirSync(path.join(dir, 'principles', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '# Workflow playbook 6.0.a\n');
    fs.writeFileSync(path.join(dir, 'principles', 'bin', 'principle-check.mjs'), '// the old checker\n');
    const dry = context(home, { dryRun: true });
    const previewed = await capture(() => removeOldPlaybook(dry));
    assert.match(previewed, /would back up and remove the old 6\.0\.a playbook folder/);
    assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')), 'a dry run removes nothing');
    const out = await capture(() => removeOldPlaybook(context(home)));
    assert.equal(fs.existsSync(dir), false, 'the folder is gone');
    assert.match(out, /removed the old 6\.0\.a playbook folder; a backup of its files is kept under ~\/\.config/);
    const backups = fs.readdirSync(path.join(home, '.config'), { recursive: true }).map(String);
    assert.ok(backups.some((n) => /SKILL\.md\.bak-/.test(n)), 'SKILL.md is backed up');
    assert.ok(backups.some((n) => /principle-check\.mjs\.bak-/.test(n)), 'the checker is backed up');
    await capture(() => removeOldPlaybook(context(home)));
    assert.ok(!fs.existsSync(dir), 'a second run finds nothing to do');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

// Source: the owner's choice to back up and remove an old 6.0.a folder.
// The skills CLI installs a global skill into ~/.agents and links it into Claude Code; its lock file tracks it.
// The CLI call is stubbed here so the test stays offline.
test('an old 6.0.a playbook the skills CLI installed is backed up and handed to the CLI to remove, with its link', async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const target = path.join(home, '.agents', 'skills', 'workflow-playbook');
    fs.mkdirSync(path.join(target, 'principles', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(target, 'SKILL.md'), '# Workflow playbook 6.0.a\n');
    fs.writeFileSync(path.join(target, 'principles', 'bin', 'principle-check.mjs'), '// the old checker\n');
    fs.writeFileSync(path.join(home, '.agents', '.skill-lock.json'), JSON.stringify({ version: 3, skills: { 'workflow-playbook': { source: 'ammfed/infinitary-workflow' } } }));
    fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
    const link = path.join(home, '.claude', 'skills', 'workflow-playbook');
    fs.symlinkSync(target, link, 'dir');
    const ctx = context(home);
    const calls = [];
    ctx.run = async (cmd, opts) => calls.push({ cmd, env: opts?.env });
    await capture(() => removeOldPlaybook(ctx));
    assert.deepEqual(calls.map((c) => c.cmd), ['npx -y skills remove workflow-playbook -g -a claude-code -y'], 'the CLI removes the tracked skill');
    assert.equal(calls[0].env.HOME, home, 'the CLI runs with the person home');
    assert.throws(() => fs.lstatSync(link), /ENOENT/, 'the link is gone');
    const backups = fs.readdirSync(path.join(home, '.config'), { recursive: true }).map(String);
    assert.ok(backups.some((n) => /SKILL\.md\.bak-/.test(n)), 'SKILL.md is backed up before the removal');
    assert.ok(backups.some((n) => /principle-check\.mjs\.bak-/.test(n)), 'the checker is backed up before the removal');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

// Source: the captain's choice to track the default branch and accept only the playbook major this setup is written for (6.x).
test('a downloaded playbook of another major version stops the step before the checker is written', async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const choice = skills.questions.find((q) => q.key === 'SKILLS').choices.find((c) => c.value === 'workflow-playbook-6-0-b');
    const dir = path.join(home, '.claude', 'skills', 'workflow-playbook-6-0-b');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '# Workflow playbook 7.0\n');
    await assert.rejects(() => choice.after(context(home)), /now serves playbook 7, and this setup is written for 6\.x/);
    assert.equal(fs.existsSync(path.join(dir, 'principles')), false);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test('an OpenWhispr AppImage in ~/.local/opt or ~/Applications is found', () => {
  const home = tempHome();
  assert.equal(findOpenWhisprAppImage(home), null);
  fs.mkdirSync(path.join(home, 'Applications'));
  fs.writeFileSync(path.join(home, 'Applications', 'notes.AppImage'), '');
  assert.equal(findOpenWhisprAppImage(home), null);
  fs.writeFileSync(path.join(home, 'Applications', 'open-whispr-1.0.0-x86_64.AppImage'), '');
  assert.equal(findOpenWhisprAppImage(home), path.join(home, 'Applications', 'open-whispr-1.0.0-x86_64.AppImage'));
  fs.mkdirSync(path.join(home, '.local', 'opt'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'opt', 'OpenWhispr.AppImage'), '');
  assert.equal(findOpenWhisprAppImage(home), path.join(home, '.local', 'opt', 'OpenWhispr.AppImage'));
});

function fakeTool(dir, name, line) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${line} $*"\n`, { mode: 0o755 });
}

test('the link-open guard drops a repeat of the same link and passes others on', { skip: !unix }, () => {
  const home = tempHome();
  const bin = path.join(home, 'bin');
  fakeTool(path.join(home, 'real'), 'xdg-open', 'REAL');
  fs.mkdirSync(bin);
  const guard = fs.readFileSync(path.join(repoRoot, 'templates', 'desktop', 'xdg-open.sh'), 'utf8').replace(/\{\{WINDOW_SECONDS\}\}/g, '30');
  fs.writeFileSync(path.join(bin, 'xdg-open'), guard, { mode: 0o755 });
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: '', XDG_CACHE_HOME: '', PATH: `${bin}:${path.join(home, 'real')}:/usr/bin:/bin` };
  const open = (url) => spawnSync('xdg-open', [url], { encoding: 'utf8', env }).stdout.trim();
  assert.equal(open('https://example.com/one'), 'REAL https://example.com/one');
  assert.equal(open('https://example.com/one'), '');
  assert.equal(open('https://example.com/two'), 'REAL https://example.com/two');
  assert.match(fs.readFileSync(path.join(home, '.local', 'state', 'xdg-open-guard.log'), 'utf8'), /skipped a repeat of https:\/\/example.com\/one/);
});

test('the lavish-axi wrapper sets no-open and runs the next lavish-axi on PATH', { skip: !unix }, () => {
  const home = tempHome();
  const bin = path.join(home, 'bin');
  const real = path.join(home, 'real');
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, 'lavish-axi'), '#!/bin/sh\necho "real no_open=$LAVISH_AXI_NO_OPEN $*"\n', { mode: 0o755 });
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(repoRoot, 'templates', 'lavish', 'lavish-axi.sh'), path.join(bin, 'lavish-axi'));
  fs.chmodSync(path.join(bin, 'lavish-axi'), 0o755);
  const env = { ...process.env, LAVISH_AXI_NO_OPEN: '', NVM_BIN: '', PATH: `${bin}:${real}:/usr/bin:/bin` };
  const r = spawnSync('lavish-axi', ['page.html'], { encoding: 'utf8', env });
  assert.equal(r.stdout.trim(), 'real no_open=1 page.html');
  const alone = spawnSync(path.join(bin, 'lavish-axi'), [], { encoding: 'utf8', env: { ...env, PATH: `${bin}:/usr/bin:/bin` } });
  assert.equal(alone.status, 127);
});

test('only the last three backups of a file are kept, and a fourth removes the oldest', () => {
  const home = tempHome();
  const file = path.join(home, 'rules', 'note.md');
  const other = path.join(home, 'rules', 'other.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'now');
  fs.writeFileSync(other, 'other');
  const folder = path.join(home, '.config', 'ai-workstation-setup', 'backups', 'files', 'rules');
  fs.mkdirSync(folder, { recursive: true });
  for (const stamp of ['20260101-000001', '20260101-000002', '20260101-000003']) {
    fs.writeFileSync(path.join(folder, `note.md.bak-${stamp}`), stamp);
  }
  fs.writeFileSync(path.join(folder, 'other.md.bak-20250101-000001'), 'keep');
  context(home).backup(file); // the fourth copy
  const kept = backupsOf(home, file).map((f) => path.basename(f));
  assert.equal(kept.length, 3);
  assert.ok(!kept.includes('note.md.bak-20260101-000001'), 'the oldest copy is gone');
  assert.ok(kept.includes('note.md.bak-20260101-000003'));
  assert.equal(backupsOf(home, other).length, 1, 'another file keeps its own copies');
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['note.md', 'other.md'], 'nothing beside the file');
});

test('a file this run created is not backed up when the same run changes it again', async () => {
  const home = tempHome();
  const file = path.join(home, 'settings.json');
  const ctx = context(home);
  ctx.updateJson(file, (s) => (s.a = 1));
  ctx.updateJson(file, (s) => (s.b = 2));
  await ctx.writeFile(path.join(home, 'note.txt'), 'one');
  await ctx.writeFile(path.join(home, 'note.txt'), 'two', { onConflict: 'replace' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 1, b: 2 });
  assert.deepEqual(fs.readdirSync(home).filter((f) => f.includes('.bak-')), []);
  // A file that was there before the run is still backed up, once.
  const next = context(home);
  next.updateJson(file, (s) => (s.c = 3));
  assert.equal(backupsOf(home, file).length, 1);
});

test('addUserPath adds a folder to PATH in the shell profile once, and skips one already on PATH', { skip: !unix }, async () => {
  const home = tempHome();
  const ctx = new Context({ platform: { ...detectPlatform(), os: 'linux', shell: 'bash', home }, dryRun: false, interactive: false, answers: new Map(), prompter: null, repoRoot });
  ctx.beginModule('test');
  await ctx.addUserPath(path.join(home, '.local', 'bin'));
  await ctx.addUserPath(path.join(home, '.local', 'bin'));
  const rc = fs.readFileSync(path.join(home, '.bashrc'), 'utf8');
  assert.equal(rc.split('\n').filter((l) => l.includes('.local/bin')).length, 1);
  assert.match(rc, /case ":\$PATH:" in \*":\$HOME\/\.local\/bin:"\*\) ;; \*\) export PATH="\$HOME\/\.local\/bin:\$PATH" ;; esac/);
  const first = process.env.PATH.split(path.delimiter)[0];
  await ctx.addUserPath(first);
  assert.doesNotMatch(fs.readFileSync(path.join(home, '.bashrc'), 'utf8'), new RegExp(first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('a question with useDefault takes its default without asking', async () => {
  const asked = [];
  const prompter = { ask: async (q) => (asked.push(q.key), 'typed') };
  const ctx = new Context({ platform: { ...detectPlatform(), home: tempHome() }, dryRun: true, interactive: true, answers: new Map([['SAVED', 'kept']]), prompter, repoRoot });
  assert.equal(await ctx.ask({ key: 'QUIET', type: 'text', default: 'recommended', useDefault: () => true }), 'recommended');
  assert.equal(await ctx.ask({ key: 'SAVED', type: 'text', default: 'recommended', useDefault: () => true }), 'kept');
  assert.equal(await ctx.ask({ key: 'LOUD', type: 'text', default: 'recommended', useDefault: () => false }), 'typed');
  assert.deepEqual(asked, ['LOUD']);
});

test('preferences ask where to write, whether to go through each one and whether to prepare the next stage only when you choose; the rest take the recommended answer unless you do', () => {
  const qs = preferences.questions;
  assert.deepEqual(qs.slice(0, 3).map((q) => q.key), ['PREFS_TARGETS', 'PREFS_REVIEW_EACH', 'PREFS_PAGE_PREPARE_NEXT']);
  assert.equal(qs[1].default, false);
  assert.equal(qs[2].useDefault, undefined, 'preparing the next stage is asked when you choose for yourself');
  assert.equal(qs[2].default, false, 'a review page waits for your answer');
  assert.ok(!qs.some((q) => q.alwaysAsk), 'going ahead with the plan asks no preference');
  const ctx = { get: (k) => ({ PREFS_REVIEW_EACH: false })[k] };
  for (const q of qs.slice(3)) assert.equal(q.useDefault?.(ctx), true, q.key);
  const each = { get: (k) => ({ PREFS_REVIEW_EACH: true })[k] };
  for (const q of qs.slice(3)) assert.equal(q.useDefault(each), false, q.key);
});

test('the Firstmate brief include carries the house style to workers only when it is chosen', () => {
  assert.equal(renderBriefInclude((k) => ({ PREFS_WRITING_STYLE: 'plain' })[k]), '');
  const text = renderBriefInclude((k) => ({ PREFS_WRITING_STYLE: 'ste' })[k]);
  assert.match(text, /^## Writing style/);
  assert.match(text, /status lines, reports, questions and notes for firstmate/);
  assert.match(text, /ASD-STE100/);
  assert.doesNotMatch(text, /Delivery contract: mode=/);
});

test('the vision skill comes from its own upstream repository', () => {
  const q = skills.questions.find((x) => x.key === 'SKILLS');
  const vision = q.choices.find((c) => c.value === 'vision');
  assert.equal(vision?.repo, 'kunchenguid/vision');
});

// Source: the video and image packs are off by default and offered as picks, and only they are.
test('the default skill set is every skill on offer but the video and image picks, so a fresh clone gets the full set', () => {
  const q = skills.questions.find((x) => x.key === 'SKILLS');
  assert.deepEqual([...q.default].sort(), q.choices.map((c) => c.value).filter((v) => !['higgsfield-skills', 'hyperframes-skills'].includes(v)).sort());
  const full = ['kun', 'vision', 'grilling', 'teach', 'tdd', 'codebase-design', 'to-spec', 'to-tickets', 'to-questionnaire', 'wayfinder', 'find-docs', 'no-mistakes', 'retro', 'workflow-playbook-6-0-b', 'motion-designer', 'composio-cli'];
  for (const name of full) assert.ok(q.default.includes(name), name);
  assert.deepEqual(q.choices.find((c) => c.value === 'wayfinder').helpers, ['domain-modeling', 'research', 'prototype']);
  const retro = q.choices.find((c) => c.value === 'retro');
  assert.equal(retro.repo, 'mattpocock/skills');
  assert.deepEqual(retro.helpers, ['writing-for-agents']);
});

test('choosing retro also installs writing-for-agents, both by the official command', () => {
  const { code, out } = skillsDryRun(`SKILLS=retro\nSKILLS_OFFERED=${skills.questions.find((x) => x.key === 'SKILLS').choices.map((c) => c.value).join(',')}\n`);
  assert.equal(code, 0, out);
  assert.match(out, /would run: npx -y skills add mattpocock\/skills --skill retro -g -a claude-code -y/);
  assert.match(out, /would run: npx -y skills add mattpocock\/skills --skill writing-for-agents -g -a claude-code -y/);
  assert.match(out, /would install: retro, writing-for-agents \(for retro\)\n/);
  assert.equal(fs.existsSync(path.join(repoRoot, 'templates/skills/retro')), false, 'retro is installed, never copied into this repo');
  assert.equal(fs.existsSync(path.join(repoRoot, 'templates/skills/writing-for-agents')), false);
});

// Ask the skills questions the way a rerun does, from saved answers.
async function askSkills(saved) {
  const ctx = new Context({ platform: { ...detectPlatform(), home: tempHome() }, dryRun: true, interactive: false, answers: new Map(Object.entries(saved)), prompter: null, repoRoot });
  ctx.beginModule('skills');
  const out = await capture(async () => {
    for (const q of skills.questions.filter((x) => x.key !== 'SKILLS_UPDATE')) await ctx.ask(q);
  });
  return { skills: ctx.values.SKILLS, offered: ctx.values.SKILLS_OFFERED, out };
}

test('a rerun adds the skills that are new since the last answer, and keeps a skill you unticked off', async () => {
  const all = skills.questions.find((x) => x.key === 'SKILLS').choices.map((c) => c.value);
  const { skills: chosen, offered, out } = await askSkills({ SKILLS: 'kun,tdd', SKILLS_OFFERED: all.filter((v) => v !== 'wayfinder').join(',') });
  assert.deepEqual(chosen, ['kun', 'tdd', 'wayfinder']);
  assert.match(out, /new skills added to your selection: wayfinder/);
  assert.deepEqual(offered.split(','), all, 'the list on offer now is saved for the next rerun');
  const again = await askSkills({ SKILLS: 'kun,tdd', SKILLS_OFFERED: all.join(',') });
  assert.deepEqual(again.skills, ['kun', 'tdd'], 'nothing new, so the saved choice stands');
  assert.doesNotMatch(again.out, /new skills added/);
});

test('a rerun of an install older than the offered list gets the full default set, but "none" stays none', async () => {
  const all = skills.questions.find((x) => x.key === 'SKILLS').choices.map((c) => c.value);
  const { skills: chosen } = await askSkills({ SKILLS: 'kun,grilling,teach,tdd,codebase-design,find-docs' });
  assert.deepEqual([...chosen].sort(), all.filter((v) => !['higgsfield-skills', 'hyperframes-skills'].includes(v)).sort());
  assert.deepEqual((await askSkills({ SKILLS: 'none' })).skills, []);
});

// A dry run of the skills module alone, in an empty home. A simulated OS (not the host's) sees no tools on PATH.
const simulatedOs = process.platform === 'linux' ? 'macos' : 'linux';
function skillsDryRun(answers = '', modules = 'skills') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-run-'));
  const file = path.join(dir, 'answers.env');
  fs.writeFileSync(file, answers);
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', simulatedOs, '--answers', file, '--modules', modules], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', HOME: dir, USERPROFILE: dir, CLAUDE_CONFIG_DIR: path.join(dir, '.claude') },
    stdin: 'ignore',
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

// Source: the video and image packs are off by default and offered as picks.
test('the video and image skills are installed only when a person picks them', () => {
  const plain = skillsDryRun();
  assert.equal(plain.code, 0, plain.out);
  assert.doesNotMatch(plain.out, /higgsfield|hyperframes|media-use/);
  const offered = skills.questions.find((x) => x.key === 'SKILLS').choices.map((c) => c.value).join(',');
  const picked = skillsDryRun(`SKILLS=higgsfield-skills,hyperframes-skills\nSKILLS_OFFERED=${offered}\n`);
  assert.equal(picked.code, 0, picked.out);
  const listed = [...picked.out.matchAll(/would install skill (\S+) from (\S+) at /g)].map((m) => `${m[2]} ${m[1]}`);
  assert.deepEqual(listed, [
    ...['generate', 'brandkit', 'faceless-video', 'marketplace-cards', 'product-photoshoot', 'soul-id', 'video-explainer', 'websites', 'youtube-thumbnail']
      .map((name) => `higgsfield-ai/skills higgsfield-${name}`),
    ...['hyperframes', 'hyperframes-cli', 'hyperframes-registry', 'media-use'].map((name) => `heygen-com/hyperframes ${name}`),
  ]);
});

// Source: each skill is installed as its upstream ships it, and HyperFrames ships fonts and audio.
// The bytes are the start of a font file in that repository.
test('a pack skill gets its binary files byte for byte, and writing them again changes nothing', async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  const font = Buffer.from('774f4632000100000000559400100000', 'hex');
  const upstream = () => {
    const dir = tempHome();
    fs.mkdirSync(path.join(dir, 'skills', 'hyperframes', 'fonts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', 'hyperframes', 'SKILL.md'), '---\nname: hyperframes\n---\n');
    fs.writeFileSync(path.join(dir, 'skills', 'hyperframes', 'fonts', 'JetBrainsMono-700.woff2'), font);
    return dir;
  };
  const installed = path.join(home, '.claude', 'skills', 'hyperframes', 'fonts', 'JetBrainsMono-700.woff2');
  const install = () => capture(() => installPack(context(home), PACKS.hyperframes, ['hyperframes'], { fetch: upstream }));
  try {
    await install();
    assert.deepEqual(fs.readFileSync(installed), font);
    // Without the pin the pack is written again, over the same files.
    fs.rmSync(path.join(home, '.config', 'ai-workstation-setup', 'skill-pins.json'));
    await install();
    assert.deepEqual(backupsOf(home, installed), []);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

// Source: a rerun replaces the copies an older setup broke, which it made by copying every file as
// text; pstack's guide pictures are JPEG files. The bytes are the start of a JPEG file.
test('a rerun over a copy an older setup broke rewrites its pictures and keeps its text edits', async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  const claude = path.join(home, '.claude');
  const jpeg = Buffer.from('ffd8ffe000104a46494600010100', 'hex');
  const broken = Buffer.from(jpeg.toString('utf8'));
  const upstream = () => {
    const root = path.join(tempHome(), 'harness', 'pstack', 'claude-code');
    const put = (rel, content) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
    };
    put('skills/poteto-help/SKILL.md', '---\nname: poteto-help\n---\n');
    put('skills/poteto-help/router.jpg', jpeg);
    put('README.md', '# pstack\n');
    put('docs/guide/README.md', '# Guide\n');
    put('docs/guide/images/router.jpg', jpeg);
    put('agents/poteto.md', '---\nname: poteto\n---\n');
    return path.resolve(root, '../../..');
  };
  const files = {
    'skills/poteto-help/SKILL.md': '---\nname: poteto-help\n---\nA local rule.\n',
    'skills/poteto-help/router.jpg': broken,
    'pstack/README.md': '# pstack\n',
    'pstack/docs/guide/README.md': '# Guide\nA local note.\n',
    'pstack/docs/guide/images/router.jpg': broken,
    'agents/poteto.md': '---\nname: poteto\n---\n',
  };
  const install = (fetch) => capture(() => installPack(context(home), PACKS.pstack, ['poteto-help'], { fetch }));
  try {
    // The copy an older setup left: at the pin, with its pictures broken and two local edits since.
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(claude, rel)), { recursive: true });
      fs.writeFileSync(path.join(claude, rel), content);
    }
    fs.mkdirSync(path.join(home, '.config', 'ai-workstation-setup'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'ai-workstation-setup', 'skill-pins.json'), JSON.stringify({ 'poteto-help': PACKS.pstack.ref, 'cursor/plugins support files': PACKS.pstack.ref }));
    const plan = await capture(() => installPack(context(home, { dryRun: true }), PACKS.pstack, ['poteto-help'], { fetch: () => assert.fail('a dry run fetches nothing') }));
    assert.deepEqual(plan.match(/would copy .*/g), ['would copy any pictures, fonts or audio in skill poteto-help and the docs and agents of cursor/plugins again, in case an earlier setup broke them']);
    await install(upstream);
    for (const rel of ['skills/poteto-help/router.jpg', 'pstack/docs/guide/images/router.jpg']) {
      assert.deepEqual(fs.readFileSync(path.join(claude, rel)), jpeg, rel);
      assert.deepEqual(backupsOf(home, path.join(claude, rel)).map((f) => fs.readFileSync(f)), [broken], rel);
    }
    for (const rel of ['skills/poteto-help/SKILL.md', 'pstack/docs/guide/README.md']) {
      assert.equal(fs.readFileSync(path.join(claude, rel), 'utf8'), files[rel], rel);
      assert.deepEqual(backupsOf(home, path.join(claude, rel)), [], rel);
    }
    const again = await install(() => assert.fail('nothing to fetch once the copy is repaired'));
    assert.match(again, /skill poteto-help already installed at /);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test('a skill whose tool is missing is skipped with a clear line, and the run still exits 0', () => {
  const { code, out } = skillsDryRun();
  assert.equal(code, 0, out);
  assert.match(out, /skipped: composio-cli: the composio CLI is not installed \(install it, then rerun with --modules skills\)/);
  assert.match(out, /skipped: no-mistakes: the no-mistakes CLI is not installed \(install it, then rerun with --modules skills\)/);
  assert.doesNotMatch(out, /would run: composio setup/);
  assert.doesNotMatch(out, /--skill no-mistakes/);
});

test('a skill whose tool this run installs is not skipped', () => {
  const { code, out } = skillsDryRun('AGENT_CLIS=no-mistakes,composio\n', 'agent-clis,skills');
  assert.equal(code, 0, out);
  assert.doesNotMatch(out, /skipped: (no-mistakes|composio-cli):/);
  assert.match(out, /would run: npx -y skills add kunchenguid\/no-mistakes --skill no-mistakes/);
});

test('motion-designer is installed from its upstream, not copied into this repo', () => {
  const { code, out } = skillsDryRun();
  assert.equal(code, 0, out);
  assert.match(out, /would run: npx -y skills add dylantarre\/animation-principles --skill motion-designer -g -a claude-code -y/);
});

test('the end of the install lists the skills installed and skipped, then says to restart Claude Code', () => {
  const { code, out } = skillsDryRun();
  assert.equal(code, 0, out);
  const tail = out.slice(out.indexOf('\nSummary'));
  assert.match(tail, /would install: kun, vision, grilling, teach, tdd, codebase-design, to-spec, to-tickets, to-questionnaire, setup-matt-pocock-skills, triage, diagnosing-bugs, wayfinder, domain-modeling \(for wayfinder\), research \(for wayfinder\), prototype \(for wayfinder\), find-docs, stow, retro, writing-for-agents \(for retro\), ask-matt, matt-code-review, improve-codebase-architecture, implement, pr, wizard, emil-skills, pstack-skills, workflow-playbook-6-0-b, motion-designer\n/);
  assert.match(tail, /skipped: no-mistakes: the no-mistakes CLI is not installed/);
  assert.match(tail, /skipped: composio-cli: the composio CLI is not installed/);
  assert.doesNotMatch(tail, /failed:/);
  assert.match(tail, /Restart Claude Code so the new skills load\.\n?$/);
});

test('a skill whose download fails is reported as failed, and the others still install', async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const ctx = context(home);
    ctx.values.SKILLS = ['kun', 'tdd'];
    ctx.values.SKILLS_UPDATE = false;
    ctx.run = (cmd) => {
      if (cmd.includes('--skill tdd')) throw new Error('command failed (exit 1)');
    };
    await capture(() => skills.install(ctx));
    assert.deepEqual(ctx.record.failures, ['tdd: command failed (exit 1)']);
    assert.ok(ctx.record.report.some((l) => /^installed: kun$/.test(l)), ctx.record.report.join('\n'));
    assert.ok(ctx.record.report.some((l) => /^failed: tdd: command failed \(exit 1\)$/.test(l)), ctx.record.report.join('\n'));
    assert.equal(ctx.record.report.at(-1), 'Restart Claude Code so the new skills load.');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

// ---- firstmate: FM_HOME is never pinned on the clone or exported from the shell startup file

const gitq = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

// A temporary home with a firstmate clone, a separate operational home, and two second-mate
// homes in the registry: one standalone folder, one linked git worktree of the clone.
function firstmateFixture() {
  const home = tempHome();
  const dir = path.join(home, 'fm-clone');
  const ops = path.join(home, 'fm-ops');
  fs.mkdirSync(dir, { recursive: true });
  gitq(dir, 'init', '-q');
  gitq(dir, '-c', 'user.name=t', '-c', `user.email=${['t', 'example.invalid'].join('@')}`, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'seed');
  const standalone = path.join(home, 'mate-standalone');
  const linked = path.join(home, 'mate-linked');
  fs.mkdirSync(standalone, { recursive: true });
  gitq(dir, 'worktree', 'add', '-q', '-b', 'mate', linked);
  for (const m of [standalone, linked]) fs.writeFileSync(path.join(m, '.fm-secondmate-home'), '');
  fs.mkdirSync(path.join(ops, 'data'), { recursive: true });
  fs.writeFileSync(path.join(ops, 'data', 'secondmates.md'), [`- standalone (home: ${standalone}; role: a)`, `- linked (home: ${linked}; role: b)`, ''].join('\n'));
  return { home, dir, ops, standalone, linked };
}

async function runFirstmate(f, extra = {}) {
  const answers = {
    FIRSTMATE_DIR: f.dir,
    FIRSTMATE_HOME: f.ops,
    FIRSTMATE_PIN_HOME: 'yes',
    FIRSTMATE_DISPATCH: 'none',
    FIRSTMATE_STOW_REMINDER: 'no',
    FIRSTMATE_WATCH_UPDATES: 'no',
    ...extra,
  };
  const ctx = new Context({
    platform: { ...detectPlatform(), os: 'linux', shell: 'bash', home: f.home },
    dryRun: false,
    interactive: false,
    answers: new Map(Object.entries(answers)),
    prompter: null,
    repoRoot,
  });
  ctx.beginModule('firstmate');
  ctx.ensureTool = async () => {};
  // CI runners have no tasks-axi; the weekly item step only needs it on PATH.
  const has = ctx.has.bind(ctx);
  ctx.has = (tool) => tool === 'tasks-axi' || has(tool);
  ctx.ran = [];
  ctx.run = (cmd) => ctx.ran.push(cmd);
  for (const q of firstmate.questions) if (!q.when || q.when(ctx)) await ctx.ask(q);
  await capture(() => firstmate.install(ctx));
  return ctx;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const settingsOf = (where) => path.join(where, '.claude', 'settings.local.json');

test('the firstmate module writes only into the second-mate homes FIRSTMATE_MATE_HOMES names, and never touches one left out', { skip: !unix }, async () => {
  const f = firstmateFixture();
  const ctx = await runFirstmate(f, { FIRSTMATE_MATE_HOMES: 'mate-linked', FIRSTMATE_STOW_REMINDER: 'yes', FIRSTMATE_WEEKLY_ITEM: 'yes' });
  assert.deepEqual(ctx.record.failures, []);
  assert.deepEqual(fs.readdirSync(f.standalone), ['.fm-secondmate-home'], 'the home left out gets no settings, backlog or anything else');
  assert.ok(ctx.record.skips.some((s) => s.includes(`${f.standalone} is not in FIRSTMATE_MATE_HOMES`)));
  assert.ok(fs.existsSync(settingsOf(f.linked)), 'the chosen home gets its stow reminder');
  assert.ok(ctx.ran.some((cmd) => cmd.includes('tasks-axi add') && cmd.includes(f.linked)), 'and its weekly item');
  assert.ok(!ctx.ran.some((cmd) => cmd.includes(f.standalone)), 'no command names the home left out');
  // "all", the default, keeps every registered home; "none" touches none.
  assert.equal((await runFirstmate(firstmateFixture())).get('FIRSTMATE_MATE_HOMES'), 'all');
  const g = firstmateFixture();
  const none = await runFirstmate(g, { FIRSTMATE_MATE_HOMES: 'none', FIRSTMATE_WEEKLY_ITEM: 'yes' });
  for (const m of [g.standalone, g.linked]) assert.ok(!none.ran.some((cmd) => cmd.includes(m)), m);
});

test('a retired file that a settings file of any home still registers as a hook is kept, as the stow gate was', { skip: !unix }, async () => {
  const f = firstmateFixture();
  const claude = path.join(f.home, '.claude');
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = claude;
  try {
    const ctx = new Context({
      platform: { ...detectPlatform(), os: 'linux', shell: 'bash', home: f.home },
      dryRun: false,
      interactive: false,
      answers: new Map(Object.entries({ FIRSTMATE_DIR: f.dir, FIRSTMATE_HOME: f.ops })),
      prompter: null,
      repoRoot,
    });
    ctx.beginModule('claude-code');
    const gate = path.join(claude, 'hooks', 'stow-gate.mjs');
    await capture(() => ctx.writeFile(gate, '// the stow gate\n'));
    // Only a second-mate home, not the user's own settings, still registers it (the 30 Nov case).
    fs.mkdirSync(path.join(f.standalone, '.claude'), { recursive: true });
    const hook = { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `node "${gate}" 150000` }] }] } };
    fs.writeFileSync(settingsOf(f.standalone), JSON.stringify(hook));
    let removed;
    await capture(() => (removed = ctx.removeShipped(gate, 'retired')));
    assert.equal(removed, false);
    assert.ok(fs.existsSync(gate), 'a registered hook file stays');
    assert.ok(ctx.record.todos.some((t) => t.includes('still a hook in') && t.includes(settingsOf(f.standalone))));
    // The same file with no registration left goes, as before.
    fs.writeFileSync(settingsOf(f.standalone), JSON.stringify({ hooks: {} }));
    await capture(() => (removed = ctx.removeShipped(gate, 'retired')));
    assert.equal(removed, true);
    assert.ok(!fs.existsSync(gate));
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

test('isLinkedWorktree tells a git worktree from a main checkout and a plain folder', { skip: !unix }, () => {
  const f = firstmateFixture();
  assert.equal(isLinkedWorktree(f.linked), true);
  assert.equal(isLinkedWorktree(f.dir), false);
  assert.equal(isLinkedWorktree(f.standalone), false);
});

test('a fresh firstmate run pins no FM_HOME on the clone or a worktree home, and exports none', { skip: !unix }, async () => {
  const f = firstmateFixture();
  const ctx = await runFirstmate(f);
  assert.deepEqual(ctx.record.failures, []);
  assert.equal(fs.existsSync(settingsOf(f.dir)), false);
  assert.equal(fs.existsSync(settingsOf(f.linked)), false);
  assert.equal(readJson(settingsOf(f.standalone)).env.FM_HOME, f.standalone);
  const rc = fs.readFileSync(path.join(f.home, '.bashrc'), 'utf8');
  assert.doesNotMatch(rc, /export FM_HOME/);
  assert.match(rc, new RegExp(`^: "\\$\\{FM_HOME:=${f.ops}\\}"  # ai-workstation-setup$`, 'm'));
  // A second run changes nothing.
  const before = fs.readFileSync(path.join(f.home, '.bashrc'), 'utf8');
  await runFirstmate(f);
  assert.equal(fs.readFileSync(path.join(f.home, '.bashrc'), 'utf8'), before);
});

test('the FM_HOME default never overrides an FM_HOME set earlier in the shell', { skip: !unix }, async () => {
  const f = firstmateFixture();
  await runFirstmate(f);
  const rc = path.join(f.home, '.bashrc');
  const run = (pre) => spawnSync('bash', ['-c', `${pre}\n. "${rc}"\nprintf %s "$FM_HOME"`], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: f.home } }).stdout;
  assert.equal(run(''), f.ops);
  assert.equal(run('export FM_HOME=/per/directory/home'), '/per/directory/home');
});

test('a re-run over an older install removes the clone pin and the rc export, and keeps everything else', { skip: !unix }, async () => {
  const f = firstmateFixture();
  fs.mkdirSync(path.join(f.dir, '.claude'), { recursive: true });
  fs.writeFileSync(settingsOf(f.dir), JSON.stringify({ env: { FM_HOME: f.ops, KEEP: '1' }, permissions: { allow: ['Bash(ls)'] } }));
  const rc = path.join(f.home, '.bashrc');
  fs.writeFileSync(rc, ['alias ll="ls -l"', `export FM_HOME="${f.ops}"  # ai-workstation-setup`, 'export OTHER=1  # ai-workstation-setup', 'export FM_HOME_NOTE=mine', ''].join('\n'));
  await runFirstmate(f);
  assert.deepEqual(readJson(settingsOf(f.dir)), { env: { KEEP: '1' }, permissions: { allow: ['Bash(ls)'] } });
  assert.ok(backupsOf(f.home, settingsOf(f.dir).replace(/settings\.json$/, 'settings.local.json')).length > 0);
  const text = fs.readFileSync(rc, 'utf8');
  assert.doesNotMatch(text, /^export FM_HOME=/m);
  assert.match(text, /alias ll="ls -l"/);
  assert.match(text, /export OTHER=1/);
  assert.match(text, /export FM_HOME_NOTE=mine/);
  assert.ok(backupsOf(f.home, rc).length > 0);

  // A pin that was the only setting leaves no empty env behind.
  fs.writeFileSync(settingsOf(f.dir), JSON.stringify({ env: { FM_HOME: f.ops } }));
  await runFirstmate(f);
  assert.deepEqual(readJson(settingsOf(f.dir)), {});
});

test('without an operational home the firstmate run removes an older export and adds none', { skip: !unix }, async () => {
  const f = firstmateFixture();
  const rc = path.join(f.home, '.bashrc');
  fs.writeFileSync(rc, `export FM_HOME="${f.dir}"  # ai-workstation-setup\nexport FM_HOME=/mine\n`);
  const ctx = new Context({
    platform: { ...detectPlatform(), os: 'linux', shell: 'bash', home: f.home },
    dryRun: false,
    interactive: false,
    answers: new Map(Object.entries({ FIRSTMATE_DIR: f.dir, FIRSTMATE_HOME: '', FIRSTMATE_DISPATCH: 'none', FIRSTMATE_STOW_REMINDER: 'no', FIRSTMATE_WATCH_UPDATES: 'no' })),
    prompter: null,
    repoRoot,
  });
  ctx.beginModule('firstmate');
  ctx.ensureTool = async () => {};
  ctx.run = () => {};
  for (const q of firstmate.questions) if (!q.when || q.when(ctx)) await ctx.ask(q);
  await capture(() => firstmate.install(ctx));
  assert.equal(fs.readFileSync(rc, 'utf8'), 'export FM_HOME=/mine\n');
});

test('the weekly improvement item comes up from the next Monday, and a backlog that has it, open or closed, is left alone', () => {
  assert.equal(nextMonday(new Date('2026-11-24T10:00:00Z')), '2026-11-30');
  assert.equal(nextMonday(new Date('2026-11-29T23:00:00Z')), '2026-11-30');
  assert.equal(nextMonday(new Date('2026-11-30T08:00:00Z')), '2026-12-07');
  assert.equal(hasWeeklyItem(''), false);
  assert.equal(hasWeeklyItem('## Queued\n- [ ] weekly-improvement-2 - Something else (kind: task)\n'), false);
  assert.equal(hasWeeklyItem(`## Queued\n- [ ] ${WEEKLY_ITEM.id} - x (kind: task) (hold-kind: future)\n`), true);
  assert.equal(hasWeeklyItem(`## Done\n- [x] ${WEEKLY_ITEM.id} - x (kind: task)\n`), true);
  // No timer: the item is a backlog row, and nothing in it schedules a run.
  assert.doesNotMatch(JSON.stringify(WEEKLY_ITEM), /cron|systemd|launchd|schedule/i);
});

test('each home backlog gets one weekly improvement item through tasks-axi, held until next Monday, and a re-run adds none', { skip: !unix }, async () => {
  const f = firstmateFixture();
  const run = async (extra = {}) => {
    const ctx = new Context({
      platform: { ...detectPlatform(), os: 'linux', shell: 'bash', home: f.home },
      dryRun: false,
      interactive: false,
      answers: new Map(Object.entries({ FIRSTMATE_DIR: f.dir, FIRSTMATE_HOME: f.ops, FIRSTMATE_DISPATCH: 'none', FIRSTMATE_STOW_REMINDER: 'no', FIRSTMATE_WATCH_UPDATES: 'no', ...extra })),
      prompter: null,
      repoRoot,
    });
    ctx.beginModule('firstmate');
    ctx.ensureTool = async () => {};
    const commands = [];
    ctx.run = (cmd) => commands.push(cmd);
    ctx.has = (bin) => bin === 'tasks-axi';
    for (const q of firstmate.questions) if (!q.when || q.when(ctx)) await ctx.ask(q);
    await capture(() => firstmate.install(ctx));
    assert.deepEqual(ctx.record.failures, []);
    return commands.filter((c) => c.startsWith('tasks-axi '));
  };
  const first = await run();
  // The main home and both second-mate homes, each an add then a dated future hold on its own backlog.
  assert.equal(first.length, 6, first.join('\n'));
  for (const home of [f.ops, f.standalone, f.linked]) {
    const file = `'${path.join(home, 'data', 'backlog.md')}'`;
    const mine = first.filter((c) => c.endsWith(`--file ${file}`));
    assert.match(mine[0], new RegExp(`^tasks-axi add ${WEEKLY_ITEM.id} '.*\\(recurring, weekly\\)' --kind task --queue --body '`));
    assert.match(mine[1], new RegExp(`^tasks-axi hold ${WEEKLY_ITEM.id} --reason '[^()]+' --kind future --until \\d{4}-\\d{2}-\\d{2} `));
  }
  // A home whose backlog already has it gets nothing; FIRSTMATE_WEEKLY_ITEM=no adds none anywhere.
  for (const home of [f.ops, f.standalone, f.linked]) {
    fs.mkdirSync(path.join(home, 'data'), { recursive: true });
    fs.writeFileSync(path.join(home, 'data', 'backlog.md'), `## Queued\n- [ ] ${WEEKLY_ITEM.id} - x (kind: task)\n`);
  }
  assert.deepEqual(await run(), []);
  fs.rmSync(path.join(f.standalone, 'data', 'backlog.md'));
  assert.deepEqual(await run({ FIRSTMATE_WEEKLY_ITEM: 'no' }), []);
});

// The openrouter module with invented answers; a temporary folder stands in for the Firstmate home.
async function runOpenrouter(home, fmHome, answers, { dryRun = false } = {}) {
  const ctx = new Context({
    platform: { ...detectPlatform(), home },
    dryRun,
    interactive: false,
    answers: new Map(Object.entries({ OPENROUTER_FIRSTMATE_HOME: fmHome, OPENROUTER_MODEL: 'typesafe/jev-1.13', ...answers })),
    prompter: null,
    repoRoot,
  });
  ctx.beginModule('openrouter');
  const key = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  try {
    for (const q of openrouter.questions) if (!q.when || q.when(ctx)) await ctx.ask(q);
    const out = await capture(() => openrouter.install(ctx));
    return { out };
  } finally {
    if (key !== undefined) process.env.OPENROUTER_API_KEY = key;
  }
}

const HOME_ENV = ['# my settings', 'TYPESAFE_API_KEY=ts-invented', 'OPENROUTER_API_KEY=or-invented', 'FMX_DRY_RUN=1', ''].join('\n');

test('opting in adds the two dispatch lines to a Firstmate .env and keeps its other lines', { skip: !unix }, async () => {
  const home = tempHome();
  const fmHome = path.join(home, 'fm');
  fs.mkdirSync(fmHome);
  const env = path.join(fmHome, '.env');
  fs.writeFileSync(env, HOME_ENV, { mode: 0o640 });
  const { out } = await runOpenrouter(home, fmHome, { OPENROUTER_FIRSTMATE: 'yes' });
  assert.equal(fs.readFileSync(env, 'utf8'), `${HOME_ENV}FM_DISPATCH_PROVIDER=openrouter\nFM_DISPATCH_MODEL=typesafe/jev-1.13\n`);
  assert.equal(fs.statSync(env).mode & 0o777, 0o640);
  assert.doesNotMatch(out, /or-invented|ts-invented/);
  assert.doesNotMatch(out, /OPENROUTER_API_KEY in/);

  // A re-run changes nothing and makes no second backup.
  const backups = () => backupsOf(home, env).length;
  assert.equal(backups(), 1);
  const again = await runOpenrouter(home, fmHome, { OPENROUTER_FIRSTMATE: 'yes' });
  assert.equal(fs.readFileSync(env, 'utf8'), `${HOME_ENV}FM_DISPATCH_PROVIDER=openrouter\nFM_DISPATCH_MODEL=typesafe/jev-1.13\n`);
  assert.match(again.out, /already routes Firstmate dispatch through OpenRouter/);
  assert.equal(backups(), 1);
});

test('the dispatch lines are updated in place, and a dry run or an opt-out writes nothing', { skip: !unix }, async () => {
  assert.equal(
    withEnv('A=1\nFM_DISPATCH_MODEL=old/model\nB=2\n', { FM_DISPATCH_PROVIDER: 'openrouter', FM_DISPATCH_MODEL: 'typesafe/jev-1.13' }),
    'A=1\nFM_DISPATCH_MODEL=typesafe/jev-1.13\nB=2\nFM_DISPATCH_PROVIDER=openrouter\n',
  );
  const home = tempHome();
  const fmHome = path.join(home, 'fm');
  fs.mkdirSync(fmHome);
  const env = path.join(fmHome, '.env');
  fs.writeFileSync(env, HOME_ENV);
  const dry = await runOpenrouter(home, fmHome, { OPENROUTER_FIRSTMATE: 'yes' }, { dryRun: true });
  assert.match(dry.out, /would set FM_DISPATCH_PROVIDER=openrouter and FM_DISPATCH_MODEL=typesafe\/jev-1.13/);
  const off = await runOpenrouter(home, fmHome, { OPENROUTER_FIRSTMATE: 'no' });
  assert.equal(fs.readFileSync(env, 'utf8'), HOME_ENV);
  assert.deepEqual(fs.readdirSync(fmHome), ['.env']);
  assert.match(off.out, /answer yes to OPENROUTER_FIRSTMATE/);

  // With no .env yet, the opt-out still creates none.
  const empty = path.join(home, 'fm-empty');
  await runOpenrouter(home, empty, { OPENROUTER_FIRSTMATE: 'no' });
  assert.equal(fs.existsSync(empty), false);
});

test('a new Firstmate .env is private, and a missing key becomes a to-do', { skip: !unix }, async () => {
  const home = tempHome();
  const fmHome = path.join(home, 'fm');
  fs.mkdirSync(fmHome);
  const { out } = await runOpenrouter(home, fmHome, { OPENROUTER_FIRSTMATE: 'yes' });
  const env = path.join(fmHome, '.env');
  assert.equal(fs.readFileSync(env, 'utf8'), 'FM_DISPATCH_PROVIDER=openrouter\nFM_DISPATCH_MODEL=typesafe/jev-1.13\n');
  assert.equal(fs.statSync(env).mode & 0o777, 0o600);
  assert.match(out, /OPENROUTER_API_KEY in .*fm\/\.env or your environment/);
});

test('an openrouter-only run writes into the saved Firstmate clone, not another folder', { skip: !unix }, async () => {
  const home = tempHome();
  const clone = path.join(home, 'my-firstmate');
  fs.mkdirSync(clone);
  const fmHome = process.env.FM_HOME;
  process.env.FM_HOME = path.join(home, 'stale-fm-home');
  try {
    await runOpenrouter(home, '', { OPENROUTER_FIRSTMATE: 'yes', FIRSTMATE_DIR: clone, FIRSTMATE_HOME: '' });
  } finally {
    if (fmHome === undefined) delete process.env.FM_HOME;
    else process.env.FM_HOME = fmHome;
  }
  assert.equal(fs.readFileSync(path.join(clone, '.env'), 'utf8'), 'FM_DISPATCH_PROVIDER=openrouter\nFM_DISPATCH_MODEL=typesafe/jev-1.13\n');
  assert.equal(fs.existsSync(path.join(home, 'stale-fm-home')), false);
  assert.equal(fs.existsSync(path.join(home, '.firstmate')), false);
});

test('a missing Firstmate home is skipped, not created, so a later clone is not blocked', { skip: !unix }, async () => {
  const home = tempHome();
  const fmHome = path.join(home, 'firstmate');
  const { out } = await runOpenrouter(home, fmHome, { OPENROUTER_FIRSTMATE: 'yes' });
  assert.match(out, /skipped: Firstmate dispatch: .*firstmate does not exist/);
  assert.equal(fs.existsSync(fmHome), false);
});

test('with no OpenRouter model answer, nothing is picked: the model steps are skipped and a to-do is listed', { skip: !unix }, async () => {
  const home = tempHome();
  const fmHome = path.join(home, 'fm');
  fs.mkdirSync(fmHome);
  const { out } = await runOpenrouter(home, fmHome, { OPENROUTER_MODEL: '', OPENROUTER_FIRSTMATE: 'yes' });
  assert.deepEqual(fs.readdirSync(fmHome), []);
  assert.match(out, /to do: choose an OpenRouter model/);
  assert.match(out, /skipped: Firstmate dispatch: no OpenRouter model chosen/);
  assert.doesNotMatch(out, /set FM_DISPATCH/);
  // The key file is still handled.
  assert.equal(fs.existsSync(path.join(home, '.config', 'ai-workstation-setup', 'openrouter', '.env')), true);
  // A question with no saved answer in a non-interactive run stays empty too.
  const bare = await runOpenrouter(home, fmHome, { OPENROUTER_MODEL: undefined, OPENROUTER_FIRSTMATE: 'yes' });
  assert.match(bare.out, /to do: choose an OpenRouter model/);
  assert.deepEqual(fs.readdirSync(fmHome), []);
});

// The openrouter model question asked through the real prompter, with typed input stood in.
async function askModel(typed) {
  const q = openrouter.questions.find((x) => x.key === 'OPENROUTER_MODEL');
  const prompter = new Prompter();
  const inputs = [...typed];
  prompter.question = async () => inputs.shift();
  const ctx = new Context({ platform: { ...detectPlatform(), home: tempHome() }, interactive: true, answers: new Map(), prompter, repoRoot });
  ctx.beginModule('openrouter');
  const out = [];
  const write = process.stdout.write;
  process.stdout.write = (t) => (out.push(String(t)), true);
  try {
    return { value: await ctx.ask(q), shown: out.join('') };
  } finally {
    process.stdout.write = write;
  }
}

test('the model question lists Jev with no default, and takes a list pick or a typed id', async () => {
  const q = openrouter.questions.find((x) => x.key === 'OPENROUTER_MODEL');
  assert.equal(q.default, '');
  assert.ok(MODEL_CHOICES.some((c) => c.value === 'typesafe/jev-1.13'));
  assert.ok(q.alwaysAsk);
  const jev = await askModel(['1']);
  assert.equal(jev.value, 'typesafe/jev-1.13');
  assert.match(jev.shown, /1\) typesafe\/jev-1\.13/);
  assert.doesNotMatch(jev.shown, /\(default\)/);
  const typed = await askModel([String(MODEL_CHOICES.length + 1), 'acme/some-model-2.1']);
  assert.equal(typed.value, 'acme/some-model-2.1');
  // A moving alias is refused and asked again.
  const alias = await askModel([String(MODEL_CHOICES.length + 1), 'acme/some-model-latest', 'acme/some-model-2.1']);
  assert.equal(alias.value, 'acme/some-model-2.1');
  assert.match(alias.shown, /Not valid/);
  const skip = await askModel(['']);
  assert.equal(skip.value, '');
});

test('a typed custom id reaches the Firstmate dispatch line, and a bad id in an answers file is refused', { skip: !unix }, async () => {
  const home = tempHome();
  const fmHome = path.join(home, 'fm');
  fs.mkdirSync(fmHome);
  await runOpenrouter(home, fmHome, { OPENROUTER_MODEL: 'acme/some-model-2.1', OPENROUTER_FIRSTMATE: 'yes' });
  assert.match(fs.readFileSync(path.join(fmHome, '.env'), 'utf8'), /^FM_DISPATCH_MODEL=acme\/some-model-2\.1$/m);
  await assert.rejects(runOpenrouter(home, fmHome, { OPENROUTER_MODEL: 'acme/some-model-latest' }), /not one of/);
});

test('the backpass gate lists the clone folders its config names in the backpass user config, and keeps what is there', () => {
  const home = tempHome();
  // Two pool slots hold a folder of clones, a third holds none, and a file sits beside them.
  for (const slot of ['pool-a/1', 'pool-a/2']) fs.mkdirSync(path.join(home, slot, 'clones'), { recursive: true });
  fs.mkdirSync(path.join(home, 'pool-a', '3'), { recursive: true });
  fs.writeFileSync(path.join(home, 'pool-a', 'state.json'), '{}');
  const wanted = ['1', '2'].map((slot) => path.join(home, 'pool-a', slot, 'clones'));
  assert.deepEqual(cloneRootDirs([path.join(home, 'pool-*', '*', 'clones')]), wanted);
  assert.deepEqual(cloneRootDirs([path.join(home, 'pool-a', '1', 'clones'), path.join(home, 'missing', '*')]), [wanted[0]]);
  assert.deepEqual(cloneRootDirs([]), []);

  const file = path.join(home, 'config', 'backpass', 'config.json');
  listCloneRoots(file, []);
  assert.equal(fs.existsSync(file), false, 'no clone folders, so no file is written');
  listCloneRoots(file, wanted);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { discovery: { cloneRoots: wanted } });

  // Settings the person made stay, and a folder is listed once.
  fs.writeFileSync(file, JSON.stringify({ jobs: 2, discovery: { since: '14d', cloneRoots: ['/their/own'] } }));
  listCloneRoots(file, wanted);
  listCloneRoots(file, wanted);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { jobs: 2, discovery: { since: '14d', cloneRoots: ['/their/own', ...wanted] } });

  // A file that is not JSON is the person's to fix, so it is left as it is.
  fs.writeFileSync(file, 'not json');
  listCloneRoots(file, wanted);
  assert.equal(fs.readFileSync(file, 'utf8'), 'not json');
});

test('the backpass module writes the clone folders into the gate config, and importing the gate runs nothing', async () => {
  const home = tempHome();
  const ctx = context(home);
  ctx.values.BACKPASS_PROJECTS = path.join(home, 'work', 'app');
  ctx.values.BACKPASS_CLONE_ROOTS = '~/pool-*/*/clones, ~/other';
  ctx.values.BACKPASS_DENYLIST = path.join(home, 'deny.txt');
  ctx.values.BACKPASS_AGENT = 'claude';
  ctx.values.BACKPASS_MODEL = 'claude-opus-5-5';
  ctx.values.BACKPASS_SCHEDULE = 'none';
  ctx.ensureTool = async () => {};
  await backpass.install(ctx);
  const base = path.join(home, '.config', 'ai-workstation-setup', 'backpass');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(base, 'config.json'), 'utf8')).cloneRoots, ['~/pool-*/*/clones', '~/other']);
  assert.equal(fs.existsSync(path.join(base, 'runs.log')), false);
});

// A dotfiles clone with a home/ folder, and answers for the dotfiles module.
function dotfilesHome() {
  const home = tempHome();
  const clone = path.join(home, 'repos', 'dots');
  fs.mkdirSync(path.join(clone, 'home'), { recursive: true });
  fs.writeFileSync(path.join(clone, 'home', '.vimrc'), 'set mouse=c\n');
  fs.writeFileSync(path.join(clone, 'home', '.bashrc'), 'clone copy\n');
  fs.writeFileSync(path.join(clone, 'home', 'AGENTS.md'), '# shared rules\n');
  for (const dir of ['.claude', '.codex']) fs.mkdirSync(path.join(home, dir));
  return { home, clone };
}

function dotfilesContext(home, clone, { dryRun = false } = {}) {
  const ctx = context(home, { dryRun });
  Object.assign(ctx.values, { DOTFILES_DIR: clone, DOTFILES_LINKS: '.vimrc, .bashrc', DOTFILES_AGENTS_FILE: 'home/AGENTS.md', DOTFILES_AGENTS_TOOLS: ['claude', 'codex', 'opencode', 'gemini'] });
  return ctx;
}

test('dotfiles links through ~/.dotfiles, backs up a same-text file and keeps a different one', { skip: !unix }, async () => {
  const { home, clone } = dotfilesHome();
  fs.writeFileSync(path.join(home, '.vimrc'), 'set mouse=c\n');
  fs.writeFileSync(path.join(home, '.bashrc'), 'live copy with newer edits\n');
  const saved = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    const dry = await capture(() => dotfiles.install(dotfilesContext(home, clone, { dryRun: true })));
    assert.match(dry, /would link .*\.vimrc/);
    assert.equal(fs.lstatSync(path.join(home, '.vimrc')).isSymbolicLink(), false, 'a dry run changes nothing');

    const ctx = dotfilesContext(home, clone);
    const out = await capture(() => dotfiles.install(ctx));
    const fixed = path.join(home, '.dotfiles');
    assert.equal(fs.readlinkSync(fixed), clone);
    assert.equal(fs.readlinkSync(path.join(home, '.vimrc')), path.join(fixed, 'home', '.vimrc'));
    assert.equal(fs.readdirSync(home).filter((f) => f.startsWith('.vimrc.bak-')).length, 1, 'the same-text file is backed up');
    assert.equal(fs.readFileSync(path.join(home, '.bashrc'), 'utf8'), 'live copy with newer edits\n', 'a different live file is kept');
    assert.match(out, /\.bashrc differs from .*merge/);
    for (const link of ['.claude/CLAUDE.md', '.codex/AGENTS.md']) assert.equal(fs.readlinkSync(path.join(home, link)), path.join(fixed, 'home', 'AGENTS.md'));
    assert.equal(fs.existsSync(path.join(home, '.config', 'opencode')), false, 'no folder is made for a tool that is not there');
    assert.match(out, /opencode does not exist|opencode is not set up/);

    // An edit through the link is an edit in the clone.
    fs.appendFileSync(path.join(home, '.codex', 'AGENTS.md'), 'one more rule\n');
    assert.match(fs.readFileSync(path.join(clone, 'home', 'AGENTS.md'), 'utf8'), /one more rule/);

    const again = await capture(() => dotfiles.install(dotfilesContext(home, clone)));
    assert.match(again, /already links/);
    assert.equal(fs.readdirSync(home).filter((f) => f.startsWith('.vimrc.bak-')).length, 1, 'a rerun makes no new backup');
  } finally {
    if (saved !== undefined) process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

test('dotfiles leaves a ~/.dotfiles that points elsewhere and refuses paths outside the clone', { skip: !unix }, async () => {
  const { home, clone } = dotfilesHome();
  fs.symlinkSync(path.join(home, 'elsewhere'), path.join(home, '.dotfiles'));
  const out = await capture(() => dotfiles.install(dotfilesContext(home, clone)));
  assert.match(out, /points at .*elsewhere/);
  assert.equal(fs.lstatSync(path.join(home, '.claude', 'CLAUDE.md'), { throwIfNoEntry: false }), undefined, 'nothing links through a wrong ~/.dotfiles');

  fs.rmSync(path.join(home, '.dotfiles'));
  const ctx = dotfilesContext(home, clone);
  ctx.values.DOTFILES_LINKS = '../outside';
  assert.match(await capture(() => dotfiles.install(ctx)), /must be a path inside your dotfiles clone/);
  assert.deepEqual(parseLinks(' .bashrc, ,.config/x.toml '), ['.bashrc', '.config/x.toml']);
});

// An invented launch record in an operational-inbox folder, and the doorbell line naming it.
function launchRecord(body) {
  const dir = path.join(tempHome(), 'state', 'operational-inbox');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '1-test.msg');
  fs.writeFileSync(file, body);
  return { file, prompt: `: Firstmate operational input waiting: read '${file}' and handle its contents as Firstmate operational input.` };
}

test('a task id becomes a session name in full words', () => {
  assert.equal(taskTitle('ai-workstation-mate'), 'AI workstation mate');
  assert.equal(taskTitle('session-names'), 'Session names');
  assert.equal(taskTitle('aws-followup-findings'), 'AWS followup findings');
  assert.equal(taskTitle('daily_sync.stall'), 'Daily sync stall');
});

test('the session-name hook names a session only from a Firstmate launch brief', () => {
  const brief = '\u2063FIRSTMATE_OP: v1 launch-brief: # Task\nReport to: echo x >> /srv/fm/state/ai-workstation-mate.status\n';
  const { file, prompt } = launchRecord(brief);
  assert.equal(titleFor({ prompt }), 'AI workstation mate');
  // A session that already has a name keeps it.
  assert.equal(titleFor({ prompt, session_title: 'mine' }), '');
  // Any other prompt, or a doorbell for something that is not a launch brief, stays quiet.
  assert.equal(titleFor({ prompt: 'hello' }), '');
  fs.writeFileSync(file, '\u2063FIRSTMATE_OP: v1 from-firstmate: see /srv/fm/state/other-task.status');
  assert.equal(titleFor({ prompt }), '');
  // A missing record, or a record outside an operational-inbox folder, stays quiet.
  fs.rmSync(file);
  assert.equal(titleFor({ prompt }), '');
  const stray = path.join(tempHome(), 'x.msg');
  fs.writeFileSync(stray, brief);
  assert.equal(titleFor({ prompt: `: Firstmate operational input waiting: read '${stray}' and handle it.` }), '');
});

test('the session-name hook prints the sessionTitle Claude Code reads, and nothing for other prompts', () => {
  const script = path.join(repoRoot, 'templates', 'claude-code', 'bin', 'firstmate-session-name.mjs');
  const { prompt } = launchRecord('\u2063FIRSTMATE_OP: v1 launch-brief: status in /h/state/session-names.status\n');
  const run = (input) => spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
  const named = run(JSON.stringify({ prompt, session_id: 's' }));
  assert.equal(named.status, 0);
  assert.deepEqual(JSON.parse(named.stdout), { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', sessionTitle: 'Session names' } });
  for (const input of [JSON.stringify({ prompt: 'hello' }), 'not json', '']) {
    const r = run(input);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});

test('the firstmate run adds the session-name hook by default and removes it on no', { skip: !unix }, async () => {
  const f = firstmateFixture();
  await runFirstmate(f);
  const settings = path.join(f.home, '.claude', 'settings.json');
  const hooks = () => (readJson(settings).hooks?.UserPromptSubmit || []).flatMap((m) => m.hooks.map((h) => h.command));
  const script = path.join(f.home, '.claude', 'hooks', 'firstmate-session-name.mjs');
  assert.deepEqual(hooks(), [`node "${script}"`]);
  assert.ok(fs.existsSync(script));
  await runFirstmate(f, { FIRSTMATE_SESSION_NAMES: 'no' });
  assert.deepEqual(hooks(), []);
});

// Runs the shipped stow gate once, as Claude Code would before a tool call, for a session whose
// transcript holds `entries`. Returns the deny reason, or '' when the call is allowed.
function gateReply(home, entries, { args = ['auto'], tool = 'Bash', toolInput = {}, cwd = home } = {}) {
  const transcript = path.join(home, `gate-${Math.random().toString(36).slice(2)}.jsonl`);
  fs.writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const input = { hook_event_name: 'PreToolUse', transcript_path: transcript, cwd, tool_name: tool, tool_input: toolInput };
  const script = path.join(repoRoot, 'templates', 'claude-code', 'bin', 'stow-gate.mjs');
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
  const r = spawnSync(process.execPath, [script, ...args], { input: JSON.stringify(input), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout) return '';
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny');
  return out.permissionDecisionReason;
}

const turn = (tokens) => ({ type: 'assistant', message: { usage: { input_tokens: tokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
const stowCall = (tokens) => ({ type: 'assistant', message: { usage: turn(tokens).message.usage, content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'stow' } }] } });

test('the stow gate refuses tool calls past three quarters of the auto-compact window until a stow starts', () => {
  const home = tempHome();
  writeSettings(path.join(home, '.claude', 'settings.json'), { autoCompactWindow: 400000 });
  assert.equal(gateReply(home, [turn(290000)]), '', 'below the line every call runs');
  assert.match(gateReply(home, [turn(310000)]), /Stow gate: context is 310000 tokens, past the stow line of 300000 \(auto-compaction at 400000\)/);
  assert.equal(gateReply(home, [turn(310000)], { tool: 'Skill', toolInput: { skill: 'stow' } }), '', 'the stow skill itself runs');
  assert.equal(gateReply(home, [turn(305000), stowCall(310000), turn(320000)]), '', 'a started stow opens the gate');
  assert.equal(gateReply(home, [turn(305000), { type: 'user', message: { content: '<command-name>/stow</command-name>' } }, turn(320000)]), '', 'a typed /stow counts');
  assert.match(gateReply(home, [stowCall(100000), turn(320000)]), /past the stow line/, 'a stow far below the line does not count');
  assert.match(gateReply(home, [stowCall(310000), { subtype: 'compact_boundary' }, turn(310000)]), /past the stow line/, 'a compaction re-arms the gate');
  assert.equal(gateReply(home, [turn(200000)], { args: ['250000'] }), '');
  assert.match(gateReply(home, [turn(260000)], { args: ['250000'] }), /stow line of 250000/);
});

test('the stow gate without a window gates at 150000 and allows the call on bad input', () => {
  const home = tempHome();
  assert.equal(gateReply(home, [turn(140000)]), '');
  assert.match(gateReply(home, [turn(160000)]), /stow line of 150000\./);
  const script = path.join(repoRoot, 'templates', 'claude-code', 'bin', 'stow-gate.mjs');
  const r = spawnSync(process.execPath, [script], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('the stow gate answers without waiting for stdin to close', async () => {
  const home = tempHome();
  const transcript = path.join(home, 't.jsonl');
  fs.writeFileSync(transcript, JSON.stringify(turn(160000)) + '\n');
  const { spawn } = await import('node:child_process');
  const script = path.join(repoRoot, 'templates', 'claude-code', 'bin', 'stow-gate.mjs');
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
  const run = (payload) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [script], { env });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      const started = Date.now();
      const kill = setTimeout(() => child.kill(), 10000);
      child.on('exit', (code) => { clearTimeout(kill); resolve({ code, out, ms: Date.now() - started }); });
      if (payload) child.stdin.write(payload); // stdin is never closed
    });
  const full = await run(JSON.stringify({ transcript_path: transcript, cwd: home, tool_name: 'Bash', tool_input: {} }));
  assert.equal(full.code, 0);
  assert.match(full.out, /"permissionDecision":"deny"/, 'a complete payload is answered at once');
  assert.ok(full.ms < 1500, `took ${full.ms} ms`);
  const silent = await run('');
  assert.equal(silent.code, 0);
  assert.equal(silent.out, '', 'no payload in 2 seconds allows the call');
  assert.ok(silent.ms < 5000, `took ${silent.ms} ms`);
});

test('the stow gate is off by default and a dry run registers it on PreToolUse when chosen', () => {
  const home = tempHome();
  const answers = path.join(home, 'answers.env');
  fs.writeFileSync(answers, 'CLAUDE_STOW_GATE=yes\nCLAUDE_STOW_GATE_TOKENS=250000\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib', 'installer.mjs'), '--dry-run', '--yes', '--modules', 'claude-code', '--answers', answers], { encoding: 'utf8', env });
  assert.match(r.stdout, /PreToolUse hook stow-gate\.mjs/, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`would write ${path.join(home, '.claude', 'hooks', 'stow-gate.mjs')}`), r.stdout);
  const example = fs.readFileSync(path.join(repoRoot, 'answers.example.env'), 'utf8');
  assert.match(example, /^CLAUDE_STOW_GATE=no$/m);
});

// Runs the shipped helper model gate once, as Claude Code would before an Agent call.
// Returns the deny reason, or '' when the call is allowed.
function helperGateReply(toolInput, { tool = 'Agent', env = {}, raw, home = tempHome(), cwd = home } = {}) {
  const script = path.join(repoRoot, 'templates', 'claude-code', 'bin', 'helper-model-gate.mjs');
  const input = raw ?? JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, cwd });
  const childEnv = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), ...env };
  if (!('CLAUDE_CODE_SUBAGENT_MODEL_FORCE' in env)) delete childEnv.CLAUDE_CODE_SUBAGENT_MODEL_FORCE;
  const r = spawnSync(process.execPath, [script], { input, encoding: 'utf8', env: childEnv });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout) return '';
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.equal(out.permissionDecision, 'deny');
  return out.permissionDecisionReason;
}

test('the helper model gate refuses a helper with no model named and allows a named one', () => {
  const task = { description: 'Find endpoints', prompt: 'List the API endpoints', subagent_type: 'general-purpose' };
  const reason = helperGateReply(task);
  assert.match(reason, /^Helper model gate: name a model for this helper\./);
  assert.match(reason, /models-and-research skill/);
  assert.ok(!reason.includes('\n'), 'the reason is one line');
  assert.match(helperGateReply({ ...task, model: '' }), /name a model/, 'an empty model is not a name');
  assert.match(helperGateReply({ ...task, model: '  ' }), /name a model/);
  assert.match(helperGateReply(task, { tool: 'Task' }), /name a model/, 'the old Task name is gated too');
  assert.match(helperGateReply({ prompt: 'x' }), /name a model/, 'no subagent_type is still a helper');
  assert.equal(helperGateReply({ ...task, model: 'haiku' }), '');
  assert.equal(helperGateReply({ ...task, model: 'sonnet' }, { tool: 'Task' }), '');
  assert.equal(helperGateReply({ ...task, subagent_type: 'fork' }), '', 'a fork runs on its parent model by design');
  assert.equal(helperGateReply(task, { env: { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' } }), '', 'a forced model cannot be passed, so nothing is refused');
  assert.match(helperGateReply(task, { env: { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '' } }), /name a model/);
  assert.equal(helperGateReply({ command: 'ls' }, { tool: 'Bash' }), '', 'other tools are never touched');
  assert.equal(helperGateReply(null, { raw: 'not json' }), '', 'bad input allows the call');
});

const agentFile = (dir, name, model) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}-file.md`), `---\nname: ${name}\ndescription: sample\n${model === undefined ? '' : `model: ${model}\n`}---\n\nBody.\n`);
};

test('the helper model gate allows an agent type whose own definition names a model', () => {
  const home = tempHome();
  const userAgents = path.join(home, '.claude', 'agents');
  agentFile(userAgents, 'reader', 'haiku');
  agentFile(path.join(userAgents, 'nested'), 'deep-reader', '"sonnet"');
  agentFile(userAgents, 'copycat', 'inherit');
  agentFile(userAgents, 'plain');
  const call = (type, opts = {}) => helperGateReply({ description: 'd', prompt: 'p', subagent_type: type }, { home, ...opts });
  assert.equal(call('reader'), '', 'a user agent with model: haiku runs as defined');
  assert.equal(call('deep-reader'), '', 'agent folders are scanned recursively and quotes are dropped');
  assert.match(call('copycat'), /name a model/, 'model: inherit still needs a named model');
  assert.match(call('plain'), /name a model/, 'a definition with no model still needs a named model');
  assert.match(call('reader-file'), /name a model/, 'the type is the frontmatter name, not the file name');
  assert.match(call('general-purpose'), /name a model/, 'a built-in type has no definition to read');
  assert.match(call('some-plugin:reviewer'), /name a model/, 'a plugin type has no definition to read');

  const repo = path.join(home, 'repo');
  const sub = path.join(repo, 'pkg', 'app');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(sub, { recursive: true });
  agentFile(path.join(repo, '.claude', 'agents'), 'project-helper', 'sonnet');
  agentFile(path.join(sub, '.claude', 'agents'), 'reader', 'inherit');
  assert.equal(call('project-helper', { cwd: sub }), '', 'project agents are found from cwd up to the repository root');
  assert.match(call('project-helper'), /name a model/, 'a project agent outside cwd is not used');
  assert.match(call('reader', { cwd: sub }), /name a model/, 'the closest definition wins over the user one');
});

test('the helper model gate is on by default and installs beside existing PreToolUse hooks', () => {
  const home = tempHome();
  const ctx = context(home);
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const mine = { matcher: 'Agent', hooks: [{ type: 'command', command: 'my-own-agent-check' }] };
    writeSettings(settingsPath(ctx), { hooks: { PreToolUse: [mine] } });
    const command = 'node "/x/.claude/hooks/helper-model-gate.mjs"';
    setHook(ctx, 'PreToolUse', 'helper-model-gate.mjs', 'node "/old/helper-model-gate.mjs"');
    setHook(ctx, 'PreToolUse', 'helper-model-gate.mjs', command, { matcher: 'Agent|Task' });
    setHook(ctx, 'PreToolUse', 'helper-model-gate.mjs', command, { matcher: 'Agent|Task' });
    const s = readJson(settingsPath(ctx));
    assert.deepEqual(s.hooks.PreToolUse, [mine, { matcher: 'Agent|Task', hooks: [{ type: 'command', command }] }]);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
  const answers = path.join(home, 'answers.env');
  fs.writeFileSync(answers, '');
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib', 'installer.mjs'), '--dry-run', '--yes', '--modules', 'claude-code', '--answers', answers], { encoding: 'utf8', env });
  assert.match(r.stdout, /PreToolUse hook helper-model-gate\.mjs/, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`would write ${path.join(home, '.claude', 'hooks', 'helper-model-gate.mjs')}`), r.stdout);
  assert.match(fs.readFileSync(path.join(repoRoot, 'answers.example.env'), 'utf8'), /^CLAUDE_HELPER_MODEL_GATE=yes$/m);
});

test('markitdown installs one pinned, Office-only spec through uv or pipx, with a version check', async () => {
  assert.equal(MARKITDOWN_SPEC, 'markitdown[docx,pptx,xlsx]==0.1.9');
  for (const extra of ['pdf', 'audio', 'az-doc-intel', 'az-content-understanding', 'all']) assert.ok(!MARKITDOWN_SPEC.includes(extra));
  const ctx = context(tempHome(), { dryRun: true });
  ctx.platform.simulated = true;
  let spec;
  const orig = ctx.ensureTool.bind(ctx);
  ctx.ensureTool = (s) => { spec = s; return orig(s); };
  await installMarkitdown(ctx);
  assert.equal(spec.name, 'markitdown');
  assert.match(spec.check.cmd, /^markitdown --version$/);
  assert.ok(spec.check.expect.test('markitdown 0.1.9'));
  const ran = [];
  await spec.install.default({ dryRun: false, platform: { simulated: false }, has: (n) => n === 'uv', run: (c) => ran.push(c) });
  assert.deepEqual(ran, [`uv tool install '${MARKITDOWN_SPEC}'`]);
  assert.throws(() => spec.install.default({ dryRun: false, platform: {}, has: () => false, run() {} }), Skip);
});

test('backpass: answering none takes away the schedule an earlier run added, and a crontab already right is left alone', () => {
  const line = '*/30 * * * * node gate.mjs --scheduled >/dev/null 2>&1 # ai-workstation-setup backpass';
  const other = '0 5 * * * unrelated';
  assert.equal(scheduledCrontab(`${other}\n${line}\n`, null), `${other}\n`, 'none removes only the backpass line');
  assert.equal(scheduledCrontab(`${other}\n`, null), null, 'no backpass line: nothing is rewritten');
  assert.equal(scheduledCrontab(`${other}\n`, line), `${other}\n${line}\n`, '30m adds the line');
  assert.equal(scheduledCrontab(`${other}\n${line}\n`, line), null, 'already there: nothing is rewritten');
  assert.equal(scheduledCrontab(`${other}\n${line.replace('gate', 'old')}\n`, line), `${other}\n${line}\n`, 'an older line is replaced');
});

// Runs the shipped git guard once, as Claude Code would before a Bash call; '' when allowed.
function gitGuardReply(command, tool = 'Bash') {
  const script = path.join(repoRoot, 'templates', 'claude-code', 'bin', 'git-guard.mjs');
  const r = spawnSync(process.execPath, [script], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout) return '';
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny');
  return out.permissionDecisionReason;
}

test('the git guard blocks force-push, hard reset, clean and deleting a branch, and nothing else', () => {
  const blocked = [
    'git push --force', 'git push -f origin main', 'git push origin +main', 'git push --force-with-lease=main:abc origin main', 'git push --mirror',
    'git push origin --delete old', 'git push origin :old', 'git reset --hard', 'git -C /tmp/x reset --hard HEAD~1', 'git clean -fdx', 'git clean',
    'git branch -D topic', 'git branch -d topic', 'git branch --delete topic', 'cd x && git push -f', 'sh -c "git push -f"', "bash -lc 'git reset --hard'",
    'git branch --merged | xargs -n 1 git branch -d', 'FOO=1 git push -f', 'sudo git clean -fd', 'echo $(git reset --hard)', 'git -c core.x=y push --force', 'eval git push -f',
  ];
  for (const c of blocked) assert.match(gitGuardReply(c), /^Git guard: blocked, because .*give the user the exact command to run themselves\.$/, c);
  const allowed = [
    'git push', 'git push -u origin fm/topic', 'git push --follow-tags', 'git commit -m "never git reset --hard or git push -f"', 'git reset HEAD~1',
    'git reset --soft HEAD~1', 'git clean -n', 'git clean -nd', 'git clean --dry-run', 'git branch -a', 'git branch -m old new', 'git stash',
    'git checkout -- .', 'git log --format="%H -f"', 'git fetch --prune', 'echo git', 'gh-axi pr view 3',
  ];
  for (const c of allowed) assert.equal(gitGuardReply(c), '', c);
  assert.equal(gitGuardReply('git push -f', 'Edit'), '', 'only the Bash tool is read');
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'templates', 'claude-code', 'bin', 'git-guard.mjs')], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '', 'an unreadable payload allows the call');
});

test('the git guard and the secret scan are off unless the person says yes, and on they register the hook and the hooks folder', () => {
  const run = (text) => {
    const home = tempHome();
    const answers = path.join(home, 'answers.env');
    fs.writeFileSync(answers, text);
    const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib', 'installer.mjs'), '--dry-run', '--yes', '--modules', 'claude-code', '--answers', answers], { encoding: 'utf8', env });
    return { home, out: r.stdout + r.stderr };
  };
  const off = run('');
  assert.doesNotMatch(off.out, /would (write|update).*git-guard|gitleaks|core\.hooksPath/, off.out);
  const on = run('CLAUDE_GIT_GUARD=yes\nCLAUDE_SECRET_SCAN=yes\n');
  assert.match(on.out, /PreToolUse hook git-guard\.mjs/, on.out);
  assert.ok(on.out.includes(`would write ${path.join(on.home, '.claude', 'hooks', 'git-guard.mjs')}`), on.out);
  for (const name of ['pre-commit', 'pre-push', 'commit-msg']) assert.ok(on.out.includes(`would write ${path.join(on.home, '.config', 'ai-workstation-setup', 'git-hooks', name)}`), `${name}: ${on.out}`);
  assert.match(on.out, /git config --global core\.hooksPath/);
  assert.match(fs.readFileSync(path.join(repoRoot, 'answers.example.env'), 'utf8'), /^CLAUDE_GIT_GUARD=no$[\s\S]*^CLAUDE_SECRET_SCAN=no$/m);
  assert.equal(GITLEAKS.check.cmd, 'gitleaks version');
  assert.ok(GITLEAKS.check.expect.test('8.30.1'));
  // Every Windows package manager the installer detects has a package, so the step never skips on one.
  assert.deepEqual(GITLEAKS.install.windows, { pkg: { winget: 'Gitleaks.Gitleaks', scoop: 'gitleaks', choco: 'gitleaks' } });
  assert.deepEqual(GITLEAKS.install.macos, { pkg: { brew: 'gitleaks' } });
});

test('the global pre-commit hook stops a commit gitleaks flags and runs the repository\'s own hooks', { skip: !unix }, () => {
  const home = tempHome();
  const hooks = path.join(home, 'git-hooks');
  fs.mkdirSync(hooks);
  for (const name of GIT_HOOK_NAMES) {
    fs.copyFileSync(path.join(repoRoot, 'templates', 'claude-code', 'git-hook.sh'), path.join(hooks, name));
    fs.chmodSync(path.join(hooks, name), 0o755);
  }
  // A stand-in gitleaks: it fails when the staged change holds the word LEAK, as the real one does on a secret.
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gitleaks'), '#!/bin/sh\necho "gitleaks $*" >> "$HOME/gitleaks-calls"\nif git diff --cached | grep -q LEAK; then exit 1; fi\nexit 0\n', { mode: 0o755 });
  const global = path.join(home, 'gitconfig');
  fs.writeFileSync(global, `[core]\n\thooksPath = ${hooks}\n[user]\n\tname = tester\n\temail = ${['tester', 'example.invalid'].join('@')}\n`);
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1', PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const repo = path.join(home, 'repo');
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env });
  spawnSync('git', ['init', '-q', repo], { env });
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\necho own >> "$HOME/own-hook-ran"\n', { mode: 0o755 });

  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
  git('add', 'a.txt');
  assert.equal(git('commit', '-q', '-m', 'clean').status, 0);
  assert.match(fs.readFileSync(path.join(home, 'gitleaks-calls'), 'utf8'), /^gitleaks git --pre-commit --redact --staged --verbose$/m);
  assert.equal(fs.readFileSync(path.join(home, 'own-hook-ran'), 'utf8').trim(), 'own', "the repository's own commit-msg hook still runs");

  fs.writeFileSync(path.join(repo, 'b.txt'), 'LEAK\n');
  git('add', 'b.txt');
  const stopped = git('commit', '-q', '-m', 'leak');
  assert.notEqual(stopped.status, 0, 'a flagged commit is stopped');
  assert.match(stopped.stderr, /Secret scan: gitleaks found what looks like a secret/);
  assert.equal(git('rev-list', '--count', 'HEAD').stdout.trim(), '1');
});

// Source: the captain's goal of installing every skill workflow 6.0.b maps, pinned, with
// distinct names for the prototype, tdd, teach and code-review clashes.
test('a dry run lists every skill the 6.0.b playbook maps, under names that do not clash', () => {
  const { code, out } = skillsDryRun();
  assert.equal(code, 0, out);
  const listed = [...out.matchAll(/would install skill (\S+) from (\S+) at [0-9a-f]{7}$/gm)].map((m) => `${m[2]} ${m[1]}`).sort();
  const from = (repo, names) => names.split(' ').map((name) => `${repo} ${name}`);
  const principles = 'attack-the-premise boundary-discipline build-the-lever encode-lessons-in-structure exhaust-the-design-space experience-first explain-the-number fix-root-causes foundational-thinking guard-the-context-window laziness-protocol make-operations-idempotent migrate-callers-then-delete-legacy-apis minimize-reader-load model-the-domain never-block-on-the-human outcome-oriented-execution prove-it-works redesign-from-first-principles separate-before-serializing-shared-state sequence-verifiable-units subtract-before-you-add test-behavior-not-implementation type-system-discipline';
  assert.deepEqual(listed, [
    ...from('mattpocock/skills', 'ask-matt matt-code-review improve-codebase-architecture implement pr wizard'),
    ...from('emilkowalski/skills', 'ask-emil ui-research emil-prototype emil-design-eng apple-design mobile-native animation-vocabulary pick-ui-library animate choreograph gestures animate-expo break-ui interrupt-ui fix-layout-shift review-animations animation-performance learn-taste remove-animations improve-animations find-animation-opportunities write-swift ask-sonner'),
    ...from('cursor/plugins', 'poteto-help poteto-mode how why architect arena interrogate blast-radius benchmark-checklist create-verification-skill maintain-verification-skill correct reflect no-prose no-comments in-your-own-words reframe unslop technical-writing typescript-best-practices figure-it-out show-me-your-work swarm pstack-tdd pstack-teach'),
    ...from('cursor/plugins', principles.split(' ').map((p) => `principle-${p}`).join(' ')),
  ].sort());
  assert.match(out, /would run: npx -y skills add ammfed\/infinitary-workflow --skill workflow-playbook-6-0-b /);
});

// Source: the same goal, and the captain's ruling that every skill can be started by the model.
// The quoted lines are from Emil Kowalski's prototype and ask-emil skills at the pinned commit.
test('a pack skill is installed under its new name, open to the model, and a rerun leaves it alone', async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  const skills = path.join(home, '.claude', 'skills');
  const pack = { repo: 'emilkowalski/skills', ref: 'a'.repeat(40), dir: 'skills', rename: { prototype: 'emil-prototype' } };
  const upstream = () => {
    const dir = tempHome();
    const write = (name, text) => {
      fs.mkdirSync(path.join(dir, 'skills', name), { recursive: true });
      fs.writeFileSync(path.join(dir, 'skills', name, 'SKILL.md'), text);
    };
    write('prototype', '---\nname: prototype\ndisable-model-invocation: true\n---\n\nBefore/after examples and docs for this skill: https://aiforui.dev/skills/prototype\n');
    write('ask-emil', '---\nname: ask-emil\ndisable-model-invocation: true\n---\n\n| "Give me a few options" | `/prototype` |\n');
    return dir;
  };
  const read = (name) => fs.readFileSync(path.join(skills, name, 'SKILL.md'), 'utf8');
  try {
    // Matt Pocock's prototype is already there, and the person has their own ask-emil.
    for (const name of ['prototype', 'ask-emil']) {
      fs.mkdirSync(path.join(skills, name), { recursive: true });
      fs.writeFileSync(path.join(skills, name, 'SKILL.md'), `---\nname: ${name}\n---\nmine\n`);
    }
    await capture(() => installPack(context(home), pack, ['prototype', 'ask-emil'], { fetch: upstream }));
    assert.equal(read('prototype'), '---\nname: prototype\n---\nmine\n');
    assert.equal(read('emil-prototype'), '---\nname: emil-prototype\n---\n\nBefore/after examples and docs for this skill: https://aiforui.dev/skills/prototype\n');
    assert.equal(read('ask-emil'), '---\nname: ask-emil\n---\n\n| "Give me a few options" | `/emil-prototype` |\n');
    const kept = backupsOf(home, path.join(skills, 'ask-emil', 'SKILL.md'));
    assert.equal(kept.length, 1, 'the replaced skill is backed up');
    fs.appendFileSync(path.join(skills, 'ask-emil', 'SKILL.md'), 'A local rule.\n');
    const again = await capture(() => installPack(context(home), pack, ['prototype', 'ask-emil'], { fetch: () => assert.fail('nothing to fetch at the same pin') }));
    assert.match(again, /skill ask-emil already installed at a{40}/);
    assert.match(read('ask-emil'), /A local rule\./);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

// Source: the captain's goal to accept playbook major 6.
test('a 6.0 playbook is accepted and gets the checker, and a 7.x playbook is refused', async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const name = 'workflow-playbook-6-0-b';
    const choice = skills.questions.find((q) => q.key === 'SKILLS').choices.find((c) => c.value === name);
    const dir = path.join(home, '.claude', 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '# Workflow playbook 6.0.b\n');
    await capture(() => choice.after(context(home)));
    assert.ok(fs.existsSync(path.join(dir, 'principles', 'bin', 'principle-check.mjs')), `${name} gets the checker`);
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '# Workflow playbook 7.0\n');
    await assert.rejects(async () => choice.after(context(home)), /serves playbook 7, and this setup is written for 6\.x/);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

// Source: workflow 6.0.b has poteto-mode run with its models set to inherit-parent.
// The roles are those of pstack's setup-pstack rule at the pinned commit.
test("the pstack pack sets every helper role to the session's model and keeps a person's own rule", async () => {
  const home = tempHome();
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  const rule = path.join(home, '.claude', 'rules', 'pstack-models.md');
  const install = () => capture(() => installPack(context(home), PACKS.pstack, [], { fetch: () => tempHome() }));
  try {
    // The pack's docs and agents are already at this pin, so only the rule is left to write.
    fs.mkdirSync(path.join(home, '.config', 'ai-workstation-setup'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'ai-workstation-setup', 'skill-pins.json'), JSON.stringify({ 'cursor/plugins support files': PACKS.pstack.ref, 'copied byte for byte': ['cursor/plugins support files'] }));
    await install();
    const roles = fs.readFileSync(rule, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(': '));
    assert.deepEqual(roles.map(([role]) => role), ['feature, refactoring', 'bug-fix', 'perf-issue', 'hillclimb', 'judgment and prose', 'arena runners', 'arena cross-judge pool', 'swarm workers', 'interrogate reviewers']);
    for (const [role, value] of roles) assert.deepEqual([...new Set(value.split(', '))], ['inherit-parent'], role);
    fs.writeFileSync(rule, 'swarm workers: opus high\n');
    await install();
    assert.equal(fs.readFileSync(rule, 'utf8'), 'swarm workers: opus high\n');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});
