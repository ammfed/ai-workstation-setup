// Tests for the first screen shown before anything is installed: the recommended picks are
// selected by default, the screen lists what you get in plain words before any install step,
// Enter goes ahead (every question takes its recommended answer), "c" opens the picker of parts
// and the second gate (Enter keeps the recommended settings, "d" asks each), and saved answers win.
// Run: node --test test/plan.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Context, detectPlatform } from '../lib/context.mjs';
import { GROUPS, KEEP_LINES, PICKER_LINE, START_LINE, UPDATE_LINE, confirmKeep, confirmPlan, newSettings, pickerParts, planLines, recordedSelection, savedSelection, selectModules, youGetLines } from '../lib/plan.mjs';
import { pickerLines, pickerStart } from '../lib/prompt.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The modules as the installer loads them, with the same fallbacks.
const modules = [];
for (const name of fs.readdirSync(path.join(repoRoot, 'modules')).sort()) {
  const file = path.join(repoRoot, 'modules', name, 'module.mjs');
  if (!fs.existsSync(file)) continue;
  const m = (await import(pathToFileURL(file).href)).default;
  modules.push({ requires: [], default: false, unsupported: {}, questions: [], ...m });
}
modules.sort((a, b) => a.order - b.order);
const recommended = modules.filter((m) => m.default && m.platforms.includes('linux')).map((m) => m.name);

// A terminal that answers each prompt from a list and records what it was asked.
function fakePrompter(replies, picked) {
  const asked = [];
  return {
    asked,
    question: async (text) => {
      asked.push(text);
      return replies.shift() ?? '';
    },
    multi: async (message, choices, ticked) => {
      asked.push({ message, choices, ticked });
      return picked ?? ticked;
    },
    ask: async (q) => {
      asked.push(q.key);
      return q.type === 'multi' ? [] : 'asked';
    },
  };
}

// `installed`, when given, is the only set of commands this machine counts as having, so a test
// does not depend on which tools the machine running it happens to carry.
function ctxFor({ interactive = true, answers = {}, replies = [], picked, os: system = 'linux', installed } = {}) {
  const prompter = fakePrompter(replies, picked);
  const ctx = new Context({
    platform: detectPlatform(system),
    dryRun: true,
    interactive,
    answers: new Map(Object.entries(answers)),
    prompter,
    repoRoot,
  });
  if (installed) ctx.has = (bin) => installed.includes(bin);
  return { ctx, prompter };
}

async function quietly(fn) {
  const log = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  try {
    return { value: await fn(), out: lines.join('\n') };
  } finally {
    console.log = log;
  }
}

test('every module has a plan group and a short plain summary', () => {
  for (const m of modules) {
    assert.ok(Object.hasOwn(GROUPS, m.group), `${m.name}: group ${m.group}`);
    assert.ok(typeof m.summary === 'string' && m.summary.length > 0 && m.summary.length <= 60, `${m.name}: summary`);
    // Plain words only: no flag names, answer keys or module ids.
    assert.doesNotMatch(m.summary, /--|[A-Z]{2,}_[A-Z]|\bmodule\b/, m.name);
  }
});

// The first screen's words, as the design has them (Linux and Mac).
const HELLO = `  Hi! This sets up an AI assistant on your computer.

  You get:
    ✓ Claude, an AI assistant you talk to in plain words
    ✓ The tools it needs to do real work for you
    ✓ Skills that help it plan with you and check its own work
    ✓ Good habits: plain words, and it checks with you before big steps
    ✓ A notes folder it can read and keep tidy, with the Obsidian app
    ✓ A helper that runs several AI workers for you

  Your computer asks for your password once. You sign in at the end.
  After that you can leave it running.`;

test('the first screen lists what you get in plain words, one line per part', () => {
  const { ctx } = ctxFor();
  const lines = planLines(modules.filter((m) => recommended.includes(m.name)), 'recommended', ctx);
  assert.equal(lines.join('\n'), HELLO);
  assert.ok(lines.every((l) => l.length <= 72), 'fits a 72-column terminal');
  assert.doesNotMatch(lines.join('\n'), /platform:|package manager|Not available|outside connections/);
});

test('the first screen names the Obsidian app only when it is set up, and Windows gets its own lines', () => {
  const picked = modules.filter((m) => recommended.includes(m.name));
  const yes = ctxFor({ answers: { VAULT_APP: 'yes' } }).ctx;
  assert.ok(youGetLines(picked, yes).includes('A notes folder it can read and keep tidy, with the Obsidian app'));
  const no = ctxFor({ answers: { VAULT_APP: 'no' } }).ctx;
  assert.ok(youGetLines(picked, no).includes('A notes folder it can read and keep tidy'));

  const win = ctxFor({ os: 'windows' }).ctx;
  const onWindows = modules.filter((m) => m.default && m.platforms.includes('windows'));
  const text = planLines(onWindows, 'recommended', win).join('\n');
  assert.match(text, /Claude, an AI assistant you talk to in plain words, with its app/);
  assert.match(text, /Windows may ask you to allow changes\. Click Yes\./);
  assert.doesNotMatch(text, /password|several AI workers/);
});

test('a part outside the recommended set shows its own plain summary', () => {
  const picked = modules.filter((m) => ['claude-code', 'voice-mode'].includes(m.name));
  assert.deepEqual(youGetLines(picked, ctxFor().ctx), ['Claude, an AI assistant you talk to in plain words', 'Talking with it by voice']);
});

test('the recommended picks are selected by default', async () => {
  const { ctx } = ctxFor({ interactive: false });
  const { value, out } = await quietly(() => selectModules(ctx, modules));
  assert.deepEqual(value.map((m) => m.name), recommended);
  assert.match(out, /Hi! This sets up an AI assistant on your computer\./);
  assert.equal(ctx.acceptPlan, false);
});

test('Enter goes ahead: no module picker, and questions take their recommended answer', async () => {
  const { ctx, prompter } = ctxFor({ replies: [''] });
  const { value } = await quietly(() => selectModules(ctx, modules));
  assert.deepEqual(value.map((m) => m.name), recommended);
  assert.equal(ctx.acceptPlan, true);
  assert.equal(prompter.asked.length, 1, 'only the go-ahead prompt');
  assert.equal(prompter.asked[0].trim(), START_LINE);
  assert.equal(START_LINE, 'Press Enter to start, or type c to choose for yourself.');

  assert.equal(await ctx.ask({ key: 'Q_PLAIN', type: 'text', message: 'q', default: 'recommended' }), 'recommended');
  assert.equal(await ctx.ask({ key: 'Q_NONE', type: 'text', message: 'q', default: '', alwaysAsk: true }), 'asked');
  assert.deepEqual(prompter.asked.slice(1), ['Q_NONE'], 'only the question with no recommended answer is asked');
});

test('typing c opens the picker of parts in plain words, ticked with the recommended ones', async () => {
  const { ctx, prompter } = ctxFor({ replies: ['c', ''] });
  const { value } = await quietly(() => selectModules(ctx, modules));
  const picker = prompter.asked[1];
  assert.equal(picker.message, PICKER_LINE);
  assert.equal(PICKER_LINE, 'Choose what to set up. Space ticks or unticks. Enter goes on.');
  assert.deepEqual(picker.ticked, ['claude', 'tools', 'skills', 'habits', 'notes', 'helper']);
  assert.deepEqual(value.map((m) => m.name), recommended, 'keeping the ticks keeps the recommended set');
});

test('the picker shows the design parts, recommended first, each heading once', () => {
  const supported = modules.filter((m) => m.platforms.includes('linux'));
  const parts = pickerParts(supported, 'linux');
  const lines = pickerLines(PICKER_LINE, parts, pickerStart(parts, parts.filter((p) => p.recommended).map((p) => p.value)), { friend: true });
  assert.deepEqual(lines.map((l) => l.replace(/^ >/, '  ')), [
    '  Choose what to set up. Space ticks or unticks. Enter goes on.',
    '',
    '  Recommended',
    '   [x] Claude and its settings',
    '   [x] The tools it works with',
    '   [x] Skills',
    '   [x] Good habits',
    '   [x] A notes folder',
    '   [x] The helper for several workers',
    '  More you can add',
    '   [ ] Talk to it by voice',
    '   [ ] ClickUp tasks',
    '   [ ] A daily check of your work',
    '   [ ] A running record with a live page',
    '   [ ] A news digest every few hours',
    '   [ ] The WezTerm terminal',
    '   [ ] Extra desktop tools',
    '   [ ] Learning from past sessions',
    '   [ ] One OpenRouter key for the tools that use it',
    '   [ ] Your own config files, from your dotfiles repo',
    '   [ ] Outside connections for Claude',
  ]);
  const covered = new Set(parts.flatMap((p) => p.modules));
  for (const m of supported) assert.ok(covered.has(m.name), `${m.name} is reachable from the picker`);
  // On Windows the helper is not offered, and Linux inside Windows shows its own summary.
  const win = pickerParts(modules.filter((m) => m.platforms.includes('windows')), 'windows');
  assert.ok(!win.some((p) => p.value === 'helper'));
  assert.ok(win.some((p) => p.label === 'Linux inside Windows with all of this inside it' && !p.recommended));
});

test('customise, then Enter at the second gate: the picked parts take their recommended settings', async () => {
  const { ctx, prompter } = ctxFor({ replies: ['c', ''], picked: ['claude', 'tools', 'voice'] });
  const { value, out } = await quietly(() => selectModules(ctx, modules));
  assert.deepEqual(value.map((m) => m.name), ['core', 'claude-code', 'agent-clis', 'mcp-servers', 'voice-mode']);
  assert.match(out, /^  Keep the recommended settings for what you picked\?$/m);
  assert.equal(prompter.asked[2].trim(), KEEP_LINES[1]);
  assert.equal(KEEP_LINES[1], 'Press Enter to keep them, or type d to go through each one.');
  assert.equal(ctx.acceptPlan, true);
  assert.equal(await ctx.ask({ key: 'Q_PLAIN', type: 'text', message: 'q', default: 'recommended' }), 'recommended');
  assert.equal(prompter.asked.length, 3, 'Enter, the picker and the gate: nothing else');
});

test('customise, then d: every question of the picked parts is asked', async () => {
  const { ctx, prompter } = ctxFor({ replies: ['c', 'd'], picked: ['tools', 'skills'] });
  const { value } = await quietly(() => selectModules(ctx, modules));
  assert.deepEqual(value.map((m) => m.name), ['core', 'claude-code', 'agent-clis', 'mcp-servers', 'skills'], 'Claude comes along: the others need it');
  assert.deepEqual(ctx.values.MODULES, value.map((m) => m.name));
  assert.equal(ctx.acceptPlan, false);
  assert.equal(await ctx.ask({ key: 'Q_PLAIN', type: 'text', message: 'q', default: 'recommended' }), 'asked');
});

test('ticking outside connections asks which ones, even with the recommended settings kept', async () => {
  const { ctx, prompter } = ctxFor({ replies: ['c', ''], picked: ['claude', 'connections'] });
  const { value } = await quietly(() => selectModules(ctx, modules));
  assert.deepEqual(value.map((m) => m.name), ['core', 'claude-code', 'mcp-servers']);
  assert.equal(ctx.acceptPlan, true);
  const mcp = modules.find((m) => m.name === 'mcp-servers').questions[0];
  await ctx.ask(mcp);
  assert.deepEqual(prompter.asked.slice(3), ['MCP_SERVERS']);
  // Not ticked: the tools part still brings the connections part along, silently with none.
  const plain = ctxFor({ replies: ['c', ''], picked: ['claude', 'tools'] }).ctx;
  await quietly(() => selectModules(plain, modules));
  await plain.ask(mcp);
  assert.equal(plain.prompter.asked.length, 3, 'which connections is not asked');
});

test('the second gate asks again on any other reply', async () => {
  const prompter = fakePrompter(['what', 'D']);
  assert.equal((await quietly(() => confirmKeep(prompter))).value, 'each');
  assert.equal(prompter.asked.length, 2);
});

test('a reply that is neither Enter nor c is asked again', async () => {
  const prompter = fakePrompter(['maybe', 'C']);
  assert.equal(await quietly(() => confirmPlan(prompter)).then((r) => r.value), 'change');
  assert.equal(prompter.asked.length, 2);
});

test('saved answers win over the recommended picks and answers', async () => {
  const { ctx } = ctxFor({ replies: [''], answers: { MODULES: 'core,second-brain', Q_SAVED: 'mine' } });
  const { value, out } = await quietly(() => selectModules(ctx, modules));
  assert.deepEqual(value.map((m) => m.name), ['core', 'second-brain']);
  assert.match(out, /Welcome back! Your earlier choices are kept\./);
  assert.equal(await ctx.ask({ key: 'Q_SAVED', type: 'text', message: 'q', default: 'recommended' }), 'mine');
});

// Every question a part asks, each answered as a first run would (saved answers are what a run keeps).
function firstRunAnswers(names, installed) {
  const ctx = ctxFor({ installed }).ctx;
  const answers = { MODULES: names.join(',') };
  for (const m of modules.filter((x) => names.includes(x.name))) {
    for (const q of typeof m.questions === 'function' ? m.questions(ctx) : m.questions) {
      if (q.type === 'secret') continue;
      const v = typeof q.default === 'function' ? q.default(ctx) : q.default;
      answers[q.key] = Array.isArray(v) ? v.join(',') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v ?? '');
    }
  }
  return answers;
}

test('running it again: welcome back, the count of new settings, and Enter to update', async () => {
  const answers = firstRunAnswers(recommended);
  delete answers.VAULT_APP;
  delete answers.SKILLS;
  const { ctx, prompter } = ctxFor({ replies: [''], answers });
  const { value, out } = await quietly(() => selectModules(ctx, modules));
  assert.deepEqual(value.map((m) => m.name), recommended);
  const screen = out.trim().split('\n').map((l) => l.trimEnd());
  assert.deepEqual(screen, ['Welcome back! Your earlier choices are kept.', '  2 new settings take their recommended answers.']);
  assert.equal(prompter.asked.length, 1);
  assert.equal(prompter.asked[0].trim(), UPDATE_LINE);
  assert.equal(UPDATE_LINE, 'Press Enter to update, or type c to change your choices.');
  assert.equal(ctx.acceptPlan, true);
  assert.doesNotMatch(out, /You get|password/);
});

test('running it again counts one new setting in the singular, and none at all without a line', async () => {
  const answers = firstRunAnswers(recommended);
  const none = await quietly(() => selectModules(ctxFor({ replies: [''], answers }).ctx, modules));
  assert.deepEqual(none.out.trim().split('\n'), ['Welcome back! Your earlier choices are kept.']);
  delete answers.VAULT_APP;
  const one = await quietly(() => selectModules(ctxFor({ replies: [''], answers }).ctx, modules));
  assert.match(one.out, /^  1 new setting takes its recommended answer\.$/m);
});

test('a follow-up question counts only when the saved answer it follows brings it up', () => {
  const picked = modules.filter((m) => m.name === 'agent-clis');
  const answers = firstRunAnswers(['agent-clis'], ['herdr']);
  assert.match(answers.AGENT_CLIS, /herdr/);
  assert.equal(newSettings(ctxFor({ answers, installed: ['herdr'] }).ctx, picked), 0, 'every saved answer kept: nothing new');
  // herdr left out of the saved tools: its two follow-ups are not brought up, so not counted.
  const without = { ...answers, AGENT_CLIS: answers.AGENT_CLIS.split(',').filter((x) => x !== 'herdr').join(',') };
  delete without.HERDR_CLAUDE_INTEGRATION;
  delete without.HERDR_SETTINGS;
  assert.equal(newSettings(ctxFor({ answers: without, installed: ['herdr'] }).ctx, picked), 0);
  // The tool list itself new: its default brings herdr in, so it and both follow-ups count.
  const fresh = { ...answers };
  for (const k of ['AGENT_CLIS', 'HERDR_CLAUDE_INTEGRATION', 'HERDR_SETTINGS']) delete fresh[k];
  const ctx = ctxFor({ answers: fresh, installed: ['herdr'] }).ctx;
  assert.equal(newSettings(ctx, picked), 3);
  assert.deepEqual(ctx.values, {}, 'counting leaves no answers behind');
});

test('running it again under --yes still lists what you get, for an assistant reading', async () => {
  const answers = firstRunAnswers(recommended);
  delete answers.VAULT_APP;
  const { out } = await quietly(() => selectModules(ctxFor({ interactive: false, answers }).ctx, modules));
  assert.match(out, /Welcome back! Your earlier choices are kept\.\n  1 new setting takes its recommended answer\.\n\n  You get:/);
});

test('running it again, c opens the picker ticked with the saved picks, and a saved answer still wins', async () => {
  const { ctx, prompter } = ctxFor({ replies: ['c', 'd'], answers: { MODULES: 'core,skills', MCP_SERVERS: 'context7', Q_SAVED: 'mine' }, picked: ['tools'] });
  const { value } = await quietly(() => selectModules(ctx, modules));
  assert.deepEqual(prompter.asked[1].ticked, ['tools', 'skills']);
  assert.deepEqual(value.map((m) => m.name), ['core', 'claude-code', 'agent-clis', 'mcp-servers']);
  assert.equal(ctx.acceptPlan, false);
  assert.equal(await ctx.ask({ key: 'Q_SAVED', type: 'text', message: 'q', default: 'recommended' }), 'mine');
  const ticked = ctxFor({ replies: ['c', ''], answers: { MODULES: 'core,mcp-servers', MCP_SERVERS: 'context7' } });
  await quietly(() => selectModules(ticked.ctx, modules));
  assert.deepEqual(ticked.prompter.asked[1].ticked, ['claude', 'tools', 'connections'], 'saved connections start ticked');
});

test('the first screen hides the system line and the parts this system cannot run', async () => {
  const { ctx } = ctxFor({ replies: [''] });
  const { out } = await quietly(() => selectModules(ctx, modules));
  assert.doesNotMatch(out, /Not available on/);
  const unattended = ctxFor({ interactive: false }).ctx;
  assert.match((await quietly(() => selectModules(unattended, modules))).out, /Not available on linux:/, 'an assistant reading the output still sees them');
});

test('going ahead with the plan asks no other question in any recommended part', () => {
  const ctx = ctxFor().ctx;
  for (const m of modules.filter((x) => x.default)) {
    const qs = typeof m.questions === 'function' ? m.questions(ctx) : m.questions;
    for (const q of qs) assert.ok(!q.alwaysAsk, `${m.name}: ${q.key}`);
  }
});

test('a dry run prints the first screen before any install step, also under --yes', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-test-'));
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', 'linux', '--answers', path.join(repoRoot, 'answers.example.env')], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' },
    stdin: 'ignore',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const plan = r.stdout.indexOf('Hi! This sets up an AI assistant on your computer.');
  const firstStep = r.stdout.indexOf('\n[core]');
  assert.ok(plan > 0 && firstStep > plan, r.stdout.slice(0, 2000));
  for (const name of recommended) assert.match(r.stdout, new RegExp(`\\n\\[${name}\\]`), name);
});

test('customise reaches every question: with every part ticked and d, nothing is settled for you', async () => {
  const supported = modules.filter((m) => m.platforms.includes('linux'));
  const all = pickerParts(supported, 'linux').map((p) => p.value);
  const asked = [];
  const prompter = {
    ...fakePrompter(['c', 'd'], all),
    // Answer with the default, but say yes to going through each preference.
    ask: async (q, def) => {
      asked.push(q.key);
      return q.key === 'PREFS_REVIEW_EACH' ? true : def;
    },
  };
  const ctx = new Context({ platform: detectPlatform('linux'), dryRun: true, interactive: true, answers: new Map(), prompter, repoRoot });
  const { value } = await quietly(() => selectModules(ctx, modules));
  assert.deepEqual(value.map((m) => m.name).sort(), supported.map((m) => m.name).sort(), 'every Linux part is picked');
  assert.equal(ctx.acceptPlan, false);
  const settled = [];
  for (const m of value) {
    const qs = typeof m.questions === 'function' ? m.questions(ctx) : m.questions;
    for (const q of qs) {
      if (q.type === 'secret' || (q.when && !q.when(ctx))) continue; // keys wait for the last screen
      const before = asked.length;
      await ctx.ask(q);
      if (asked.length === before) settled.push(q.key);
    }
  }
  // The one never asked is the installer's own record of which skills were on offer.
  assert.deepEqual(settled, ['SKILLS_OFFERED']);
  assert.ok(asked.length > 150, `${asked.length} questions asked`);
});

// After a restore: answers.env from a backup had DAILY_SYNC_* and no MODULES line, so the
// restore installed only the recommended set and daily sync stayed off.
test('answers with no MODULES line also select the module whose own answers they hold', async () => {
  const { ctx } = ctxFor({ interactive: false, answers: { DAILY_SYNC_BACKUP: 'yes', DAILY_SYNC_TIME: '07:30' } });
  const { value, out } = await quietly(() => selectModules(ctx, modules));
  const names = value.map((m) => m.name);
  for (const n of [...recommended, 'daily-sync']) assert.ok(names.includes(n), `${n} in ${names}`);
  assert.deepEqual(names.filter((n) => !recommended.includes(n) && n !== 'daily-sync' && !modules.find((m) => m.name === 'daily-sync').requires.includes(n)), []);
  assert.match(out, /Welcome back/);
});

test('MODULES=default stays the recommended set whatever other answers are saved', () => {
  const { ctx } = ctxFor({ interactive: false, answers: { MODULES: 'default', DAILY_SYNC_BACKUP: 'yes' } });
  assert.ok(!savedSelection(ctx, modules).includes('daily-sync'));
});

test('no saved answers still selects exactly the recommended set', () => {
  const { ctx } = ctxFor({ interactive: false });
  assert.deepEqual(savedSelection(ctx, modules), modules.filter((m) => recommended.includes(m.name)).map((m) => m.name));
});

test('a saved MODULES line is never widened by answers left from an earlier run', () => {
  const { ctx } = ctxFor({ interactive: false, answers: { MODULES: 'core', DAILY_SYNC_BACKUP: 'yes' } });
  assert.deepEqual(savedSelection(ctx, modules), ['core']);
});

test('a key two modules ask, and a secret, do not select a module', () => {
  const mod = (name, qs) => ({ name, requires: [], default: false, unsupported: {}, platforms: ['linux'], questions: qs });
  const text = (key) => ({ key, type: 'text', message: key, default: '' });
  const synthetic = [
    mod('owner-a', [text('SHARED_KEY'), text('A_OWN')]),
    mod('owner-b', [text('SHARED_KEY'), text('B_OWN')]),
    mod('reader', [{ key: 'READER_TOKEN', type: 'secret', message: 'token' }]),
  ];
  const { ctx } = ctxFor({ interactive: false, answers: { SHARED_KEY: 'x', READER_TOKEN: 'x' } });
  assert.deepEqual(savedSelection(ctx, synthetic), []);
  const own = ctxFor({ interactive: false, answers: { A_OWN: 'x' } }).ctx;
  assert.deepEqual(savedSelection(own, synthetic), ['owner-a']);
});

test('FIRSTMATE_HOME, which other modules read, adds only the module that asks it', () => {
  const { ctx } = ctxFor({ interactive: false, answers: { FIRSTMATE_HOME: '/x' } });
  const expected = new Set([...recommended, 'firstmate']);
  assert.deepEqual(savedSelection(ctx, modules), modules.filter((m) => expected.has(m.name)).map((m) => m.name));
});

test('a --modules run adds its modules to the saved selection; --save-answers records only its own', () => {
  const { ctx } = ctxFor({ interactive: false, answers: { MODULES: 'core,second-brain' } });
  const previous = new Map([['MODULES', 'core,second-brain']]);
  const opts = { named: true, saveAnswers: false };
  assert.deepEqual(recordedSelection(ctx, modules, previous, ['daily-sync', 'core'], opts), ['core', 'second-brain', 'daily-sync']);
  assert.deepEqual(recordedSelection(ctx, modules, previous, ['daily-sync'], { named: true, saveAnswers: true }), ['daily-sync']);
  assert.deepEqual(recordedSelection(ctx, modules, previous, ['core'], { named: false, saveAnswers: false }), ['core']);
  assert.equal(recordedSelection(ctx, modules, new Map([['MODULES', 'all']]), ['core'], opts), 'all');
});

test('a --modules run with no saved MODULES keeps the implied selection, daily sync included', () => {
  const { ctx } = ctxFor({ interactive: false });
  const previous = new Map([['DAILY_SYNC_BACKUP', 'yes']]);
  const got = recordedSelection(ctx, modules, previous, ['voice-mode'], { named: true, saveAnswers: false });
  for (const n of [...recommended, 'daily-sync', 'voice-mode']) assert.ok(got.includes(n), `${n} in ${got}`);
});

test('a dry run of a MODULES-less answers file with DAILY_SYNC_* sets up daily-sync', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-test-'));
  const file = path.join(home, 'answers.env');
  fs.writeFileSync(file, 'DAILY_SYNC_BACKUP=yes\nDAILY_SYNC_TIME=07:30\n');
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', 'linux', '--answers', file], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' },
    stdin: 'ignore',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\n\[daily-sync\]/);
  assert.match(r.stdout, /\n\[core\]/);
});

// The installer end to end in a scratch clone with two empty modules, so a real run saves its own
// answers.env without touching this repository's.
function scratchClone(saved) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-clone-'));
  for (const d of ['lib', 'scripts', 'templates']) fs.cpSync(path.join(repoRoot, d), path.join(dir, d), { recursive: true });
  for (const name of ['aa', 'bb']) {
    fs.mkdirSync(path.join(dir, 'modules', name), { recursive: true });
    fs.writeFileSync(path.join(dir, 'modules', name, 'module.mjs'), `export default { name: '${name}', title: '${name}', description: '${name}', order: ${name === 'aa' ? 1 : 2}, group: 'tools', summary: '${name}', platforms: ['linux'], default: ${name === 'aa'}, install() {} };\n`);
  }
  fs.writeFileSync(path.join(dir, 'answers.env'), saved);
  return dir;
}
const runClone = (dir, args) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-home-'));
  return spawnSync(process.execPath, [path.join(dir, 'lib/installer.mjs'), '--yes', ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' }, stdin: 'ignore' });
};

test('a --modules run saves the earlier selection plus its modules, and a later run reloads both', () => {
  const dir = scratchClone('MODULES=aa\n');
  const dry = runClone(dir, ['--dry-run', '--modules', 'bb']);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'answers.env'), 'utf8'), 'MODULES=aa\n');
  const r = runClone(dir, ['--modules', 'bb']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'answers.env'), 'utf8'), /^MODULES=aa,bb$/m);
  const again = runClone(dir, []);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /\n\[aa\]/);
  assert.match(again.stdout, /\n\[bb\]/);
});

test('a --modules run with --save-answers records only its own modules', () => {
  const dir = scratchClone('MODULES=aa\n');
  const out = path.join(dir, 'mine.env');
  const r = runClone(dir, ['--modules', 'bb', '--save-answers', out]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(fs.readFileSync(out, 'utf8'), /^MODULES=bb$/m);
});

// Intent: a friend who uses Infinitary installs the recommended set
// without Firstmate and gets the four hooks the infinitary-workflow runbook's settings.md names.
test('the Infinitary preset is the recommended set without Firstmate, with the runbook\'s four hooks', () => {
  const file = path.join(repoRoot, 'answers.infinitary.env');
  const picked = fs.readFileSync(file, 'utf8').match(/^MODULES=(.*)$/m)[1].split(',');
  assert.deepEqual(picked.sort(), recommended.filter((n) => n !== 'firstmate').sort());
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'infinitary-preset-'));
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', 'linux', '--answers', file], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '', NO_COLOR: '1', VAULT_PATH: '', FM_HOME: '' },
    stdin: 'ignore',
  });
  fs.rmSync(home, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const [event, hook] of [['PreToolUse', 'git-guard'], ['PreToolUse', 'helper-model-gate'], ['PostToolUse', 'context-reminder'], ['PreToolUse', 'card-voice']]) {
    assert.match(r.stdout, new RegExp(`would update \\S+settings\\.json \\(${event} hook ${hook}\\.mjs\\)`), hook);
  }
  assert.doesNotMatch(r.stdout, /\[firstmate\]|FIRSTMATE_|ignoring/);
  // The to-do a friend follows in Infinitary names all four.
  assert.match(r.stdout, /press Turn on beside each of these[^:\n]*: git-guard\.mjs, helper-model-gate\.mjs, context-reminder\.mjs, card-voice\.mjs$/m);
});

// Intent: the installer spots a first run, so a friend who copied a preset
// into answers.env sees the new-person screen with its list, and a real rerun is welcomed back.
test('a preset copied to answers.env before any run shows the new-person screen; a run before it, welcome back', () => {
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'first-run-clone-'));
  for (const part of ['lib', 'modules', 'scripts', 'templates']) fs.cpSync(path.join(repoRoot, part), path.join(clone, part), { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'first-run-home-'));
  const preset = fs.readFileSync(path.join(repoRoot, 'answers.infinitary.env'), 'utf8');
  const firstScreen = (answers) => {
    fs.writeFileSync(path.join(clone, 'answers.env'), answers);
    const r = spawnSync(process.execPath, [path.join(clone, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', 'linux'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '', NO_COLOR: '1', VAULT_PATH: '', FM_HOME: '' },
      stdin: 'ignore',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout;
  };
  const fresh = firstScreen(preset);
  assert.match(fresh, /Hi! This sets up an AI assistant on your computer\.\n\n  You get:/);
  assert.doesNotMatch(fresh, /Welcome back/);
  // The first line the installer writes on a real run.
  assert.match(firstScreen(`# Answers saved by ai-workstation-setup. Secrets are never saved here.\n${preset}`), /Welcome back!/);
  const record = path.join(home, '.config', 'ai-workstation-setup', 'installed.json');
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, '{}\n');
  assert.match(firstScreen(preset), /Welcome back!/);
  for (const dir of [clone, home]) fs.rmSync(dir, { recursive: true, force: true });
});
