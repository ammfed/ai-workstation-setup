// Tests for the model defaults the template writes: the per-model effort in Claude Code
// settings, the read-only reader subagent, the no-mistakes review model, the example
// Firstmate dispatch profiles and second mates, backpass, and the research model in the
// working preferences.
// Invented values only; a temporary folder stands in for the home.
// Run: node --test test/models.test.mjs

import assert from 'node:assert/strict';
import { backupsOf } from './backups-helper.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context, detectPlatform } from '../lib/context.mjs';
import agentClis, { NO_MISTAKES_REVIEW, REVIEW_RULE_PATHS, REVIEW_RULES, REVIEW_RULES_SINCE, noMistakesConfigPath, noMistakesVersion, parseReviewModel, readsGlobalReview, reviewRulesBlock, withClaudeReviewModel, withReviewRules, writeReviewRules } from '../modules/agent-clis/module.mjs';
import claudeCode, { DEFAULT_SUBAGENT_MODEL, installReaderAgent, setDefaultSubagentModel, parseModelEfforts } from '../modules/claude-code/module.mjs';
import backpass, { claudeModelId } from '../modules/backpass/module.mjs';
import firstmate, { dispatchProfiles, secondmateDefault } from '../modules/firstmate/module.mjs';
import preferences from '../modules/preferences/module.mjs';
import { renderPreferenceSkills } from '../modules/preferences/render.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function context(home, { answers = {}, dryRun = false } = {}) {
  const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun, interactive: false, answers: new Map(Object.entries(answers)), prompter: null, repoRoot });
  ctx.beginModule('test');
  return ctx;
}

const question = (mod, key) => mod.questions.find((q) => q.key === key);

// A context whose `no-mistakes --version` prints `version`, or fails when it is null (not installed).
function withNoMistakes(ctx, version) {
  ctx.capture = (cmd) => (cmd === 'no-mistakes --version' && version ? `no-mistakes version ${version} (4822244) 2026-09-26T08:30:42Z` : null);
  return ctx;
}

test('the settings step names Sonnet 5.5 as the default helper model and keeps one the person set', () => {
  const s = { env: { KEEP: '1' } };
  setDefaultSubagentModel(s);
  assert.deepEqual(s.env, { KEEP: '1', CLAUDE_CODE_SUBAGENT_MODEL: 'claude-sonnet-5-5' });
  const none = {};
  setDefaultSubagentModel(none);
  assert.equal(none.env.CLAUDE_CODE_SUBAGENT_MODEL, DEFAULT_SUBAGENT_MODEL);
  const mine = { env: { CLAUDE_CODE_SUBAGENT_MODEL: 'haiku' } };
  setDefaultSubagentModel(mine);
  assert.equal(mine.env.CLAUDE_CODE_SUBAGENT_MODEL, 'haiku');
});

test('Claude Code sessions start Opus 5.5 at medium effort, pin no Fable level, and the question stays', () => {
  const q = question(claudeCode, 'CLAUDE_MODEL_EFFORTS');
  assert.equal(q.default, 'claude-opus-5-5=medium');
  assert.deepEqual(parseModelEfforts(q.default), { 'claude-opus-5-5': 'medium' });
  assert.doesNotMatch(q.default, /fable/, 'Fable runs only when the user names it');
  assert.deepEqual(parseModelEfforts(''), {});
});

test('Claude Code starts on Opus at medium effort, and a saved keep still wins', async () => {
  const ask = async (answers) => {
    const ctx = context(os.tmpdir(), { answers, dryRun: true });
    for (const key of ['CLAUDE_MODEL', 'CLAUDE_EFFORT', 'CLAUDE_MODEL_EFFORTS']) await ctx.ask(question(claudeCode, key));
    return ['CLAUDE_MODEL', 'CLAUDE_EFFORT', 'CLAUDE_MODEL_EFFORTS'].map((key) => ctx.get(key));
  };
  assert.deepEqual(await ask({}), ['opus', 'medium', 'claude-opus-5-5=medium']);
  assert.deepEqual(await ask({ CLAUDE_MODEL: 'keep', CLAUDE_EFFORT: 'keep', CLAUDE_MODEL_EFFORTS: '' }), ['keep', 'keep', '']);
  assert.match(question(claudeCode, 'CLAUDE_EFFORT').message, /older models; Opus 5\.5 has its own level/);
});

test('the reader subagent runs on Haiku, read-only, and lands in the Claude agents folder', async () => {
  const shipped = fs.readFileSync(path.join(repoRoot, 'templates', 'claude-code', 'agents', 'reader.md'), 'utf8');
  assert.match(shipped, /^---\nname: reader\n/);
  assert.match(shipped, /\nmodel: haiku\n/);
  assert.match(shipped, /\neffort: medium\n/);
  assert.match(shipped, /\ntools: Read, Bash, WebFetch, WebSearch\n/);
  assert.equal(question(claudeCode, 'CLAUDE_READER_AGENT').default, true);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'models-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    await installReaderAgent(context(home));
    assert.equal(fs.readFileSync(path.join(home, '.claude', 'agents', 'reader.md'), 'utf8'), shipped);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test('a reader subagent the person wrote is kept', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'models-'));
  const own = path.join(home, '.claude', 'agents', 'reader.md');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, '---\nname: reader\nmodel: sonnet\n---\nMy own reader.\n');
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    await installReaderAgent(context(home));
    assert.equal(fs.readFileSync(own, 'utf8'), '---\nname: reader\nmodel: sonnet\n---\nMy own reader.\n');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test('the review model defaults to Opus 5.5 at medium effort, and parses model and effort', () => {
  assert.equal(NO_MISTAKES_REVIEW, 'claude-opus-5-5 medium');
  assert.deepEqual(parseReviewModel('claude-opus-5-5 medium'), { model: 'claude-opus-5-5', effort: 'medium' });
  assert.deepEqual(parseReviewModel('  sonnet  '), { model: 'sonnet' });
  assert.equal(parseReviewModel(''), null);
  assert.equal(parseReviewModel('keep'), null);
  assert.throws(() => parseReviewModel('claude-opus-5-5 turbo'), /NO_MISTAKES_REVIEW_MODEL/);
  assert.throws(() => parseReviewModel('a b c'), /NO_MISTAKES_REVIEW_MODEL/);
});

test('the review model goes into agent_config.claude without touching the rest of the config', () => {
  const pin = { model: 'claude-opus-5-5', effort: 'medium' };
  const block = 'agent_config:\n  claude:\n    model: claude-opus-5-5\n    effort: medium\n';
  assert.equal(withClaudeReviewModel('', pin), block);
  assert.equal(withClaudeReviewModel('agent: auto\nlog_level: info', pin), `agent: auto\nlog_level: info\n\n${block}`);
  assert.equal(
    withClaudeReviewModel('agent: auto\nagent_config:  # per harness\n  codex:\n    model: sample-model\nlog_level: info\n', pin),
    'agent: auto\nagent_config:  # per harness\n  claude:\n    model: claude-opus-5-5\n    effort: medium\n  codex:\n    model: sample-model\nlog_level: info\n',
  );
  assert.equal(withClaudeReviewModel('agent_config:\n  codex:\n    model: m\n', { model: 'sonnet' }), 'agent_config:\n  claude:\n    model: sonnet\n  codex:\n    model: m\n');
});

test('an existing claude entry or an agent_config the template cannot edit is left alone', () => {
  const pin = { model: 'claude-opus-5-5', effort: 'medium' };
  assert.equal(withClaudeReviewModel('agent_config:\n  claude:\n    model: sonnet\n', pin), null);
  assert.equal(withClaudeReviewModel('agent_config:\n  codex: {}\n  "claude":\n    effort: high\n', pin), null);
  assert.equal(withClaudeReviewModel('agent_config: {}\n', pin), null);
  assert.equal(withClaudeReviewModel('agent_config: { claude: { model: sonnet } }\n', pin), null);
});

test('the design review rules go into an empty config and beside other keys, once per interface path', () => {
  const block = reviewRulesBlock(REVIEW_RULES);
  assert.equal(withReviewRules('', REVIEW_RULES), `${block}\n`);
  assert.equal(withReviewRules('agent: auto\nlog_level: info\n', REVIEW_RULES), `agent: auto\nlog_level: info\n\n${block}\n`);
  assert.match(block, /^review:\n  path_instructions:\n    - path: "\*\.html"\n      instructions: \|\n        Interface code:/m);
  assert.equal(block.match(/- path: /g).length, REVIEW_RULE_PATHS.length);
  for (const p of REVIEW_RULE_PATHS) assert.ok(!p.includes('/'), `${p} matches by file name at any depth`);
  for (const id of ['W4', 'L3', 'L9', 'N1', 'I1', 'I2', 'I3', 'I4', 'I5']) assert.match(block, new RegExp(`${id}: `));
  // no-mistakes takes at most 32 entries and 16,384 bytes of injected rules, shared with each repository's own.
  assert.ok(REVIEW_RULE_PATHS.length * (Buffer.byteLength(REVIEW_RULES.join('\n')) + 400) < 16384 / 2);
});

test('a config with its own review: key is left alone, and a second run gives the same file', () => {
  assert.equal(withReviewRules('review:\n  path_instructions:\n    - path: "*.go"\n      instructions: mine\n', REVIEW_RULES), null);
  assert.equal(withReviewRules('agent: auto\nreview: {}\n', REVIEW_RULES), null);
  const once = withReviewRules('agent: auto\n', REVIEW_RULES);
  assert.equal(withReviewRules(once, REVIEW_RULES), once);
  const more = withReviewRules(once, [...REVIEW_RULES, 'Dates are written as 22 Oct.']);
  assert.match(more, /^        Dates are written as 22 Oct\.$/m);
  assert.equal(more.match(/^review:/gm).length, 1);
  assert.equal(withReviewRules(more, []), 'agent: auto\n');
  assert.equal(withReviewRules('agent: auto\n', []), 'agent: auto\n');
});

test('the design review rules are asked with no-mistakes, default yes, and take your Reviewer lines', async () => {
  const q = question(agentClis, 'NO_MISTAKES_PRINCIPLES');
  assert.equal(q.type, 'confirm');
  assert.equal(q.default, true);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'models-'));
  const saved = process.env.NM_HOME;
  process.env.NM_HOME = path.join(home, '.nm');
  fs.mkdirSync(process.env.NM_HOME);
  const file = path.join(home, '.nm', 'config.yaml');
  fs.writeFileSync(file, 'agent: auto\n');
  const rules = path.join(home, 'private-rules.md');
  fs.writeFileSync(rules, '## Reviewer\n\n- Every chart has a plain title.\n\n## Sessions\n\n- Not for the reviewer.\n');
  const run = async (on) => {
    // PREFS_PRIVATE_RULES comes from the saved answers when preferences is not in this run.
    await writeReviewRules(withNoMistakes(context(home, { answers: { PREFS_PRIVATE_RULES: rules } }), 'v1.99.0'), on);
    return fs.readFileSync(file, 'utf8');
  };
  try {
    const first = await run(true);
    assert.match(first, /^agent: auto\n\n# >>> /);
    assert.match(first, /^        Every chart has a plain title\.$/m);
    assert.doesNotMatch(first, /Not for the reviewer/);
    assert.equal(await run(true), first);
    assert.equal(await run(false), 'agent: auto\n');
  } finally {
    if (saved === undefined) delete process.env.NM_HOME;
    else process.env.NM_HOME = saved;
  }
});

test('no-mistakes reads a global review: block from v1.89.0, the first release with it', () => {
  assert.deepEqual(REVIEW_RULES_SINCE, [1, 89, 0]);
  assert.deepEqual(noMistakesVersion(withNoMistakes(context(os.tmpdir()), 'v1.84.0')), [1, 84, 0]);
  assert.equal(noMistakesVersion(withNoMistakes(context(os.tmpdir()), null)), null);
  for (const v of [[1, 89, 0], [1, 89, 3], [1, 100, 1], [2, 0, 0]]) assert.equal(readsGlobalReview(v), true, v.join('.'));
  for (const v of [[1, 84, 0], [1, 88, 9], [0, 99, 0], null]) assert.equal(readsGlobalReview(v), false, String(v));
});

test('the design review rules follow what the installed no-mistakes can read, and the config always parses', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'models-'));
  const saved = process.env.NM_HOME;
  process.env.NM_HOME = path.join(home, '.nm');
  fs.mkdirSync(process.env.NM_HOME);
  const file = path.join(home, '.nm', 'config.yaml');
  const run = async (version, start, { dryRun = false } = {}) => {
    if (start === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, start);
    const ctx = withNoMistakes(context(home, { dryRun }), version);
    const said = [];
    ctx.say = (line) => said.push(line);
    await writeReviewRules(ctx, true);
    return { text: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, said: said.join('\n') };
  };
  const block = reviewRulesBlock(REVIEW_RULES);
  const commented = block.split('\n').map((l) => `# ${l}`).join('\n');
  try {
    // A version that reads it gets the block; one that does not, and no install at all, get none.
    assert.equal((await run('v1.89.0', 'agent: auto\n')).text, `agent: auto\n\n${block}\n`);
    const old = await run('v1.84.0', 'agent: auto\n');
    assert.equal(old.text, 'agent: auto\n');
    assert.match(old.said, /v1\.84\.0 cannot read design review rules/);
    assert.match((await run(null, 'agent: auto\n')).said, /not installed yet/);
    assert.equal((await run(null, null)).text, null);
    // A dry run without no-mistakes writes nothing.
    assert.equal((await run(null, null, { dryRun: true })).text, null);

    // An active block written earlier comes out on an old version, and the rest stays; a backup is kept.
    const active = `agent: auto\n\n${block}\n\nlog_level: info\n`;
    assert.equal((await run('v1.84.0', active)).text, 'agent: auto\n\nlog_level: info\n');
    assert.ok(backupsOf(home, file).length > 0, 'a backup of the config is kept');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['config.yaml'], 'none beside it');
    // A block commented out by hand also comes out cleanly, and a version that reads it gets it back active.
    assert.equal((await run('v1.84.0', `agent: auto\n\n${commented}\n`)).text, 'agent: auto\n');
    const back = (await run('v1.99.0', `agent: auto\n\n${commented}\n\nlog_level: info\n`)).text;
    assert.equal(back, `agent: auto\n\nlog_level: info\n\n${block}\n`);
    assert.equal(back.match(/^review:/gm).length, 1);
    assert.doesNotMatch(back, /^# (#|review|  )/m);

    // Your own review: key is never touched, on an old version too, and no warning is given.
    const mine = 'review:\n  path_instructions:\n    - path: "*.go"\n      instructions: mine\n';
    const kept = await run('v1.84.0', mine);
    assert.equal(kept.text, mine);
    assert.match(kept.said, /has its own review rules; left untouched/);
    assert.doesNotMatch(kept.said, /^\s*(\x1b\[[0-9;]*m)?!/m);
  } finally {
    if (saved === undefined) delete process.env.NM_HOME;
    else process.env.NM_HOME = saved;
  }
});

test('the no-mistakes config lives in NM_HOME when set, else ~/.no-mistakes', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'models-'));
  const saved = process.env.NM_HOME;
  try {
    delete process.env.NM_HOME;
    assert.equal(noMistakesConfigPath(context(home)), path.join(home, '.no-mistakes', 'config.yaml'));
    process.env.NM_HOME = path.join(home, 'elsewhere');
    assert.equal(noMistakesConfigPath(context(home)), path.join(home, 'elsewhere', 'config.yaml'));
  } finally {
    if (saved === undefined) delete process.env.NM_HOME;
    else process.env.NM_HOME = saved;
  }
});

test('the example dispatch profiles: Opus medium default and for routine work, Opus high for design and judgment work, Sonnet medium for small tasks, no Fable', () => {
  assert.equal(question(firstmate, 'FIRSTMATE_DISPATCH').default, 'capable');
  const capable = dispatchProfiles('capable', 'claude');
  assert.deepEqual(capable.default, [{ harness: 'claude', model: 'claude-opus-5-5', effort: 'medium' }]);
  assert.equal(capable.rules.length, 3);
  const rule = (re) => capable.rules.find((r) => re.test(r.when));
  const high = rule(/^Design and judgment work/);
  assert.deepEqual(high.use, [{ harness: 'claude', model: 'claude-opus-5-5', effort: 'high' }]);
  for (const re of [/slides or a deck/, /a game/, /any look or front-end design work/, /whether or not the look is settled/, /a plan, a spec, an architecture decision/, /judging the quality of other work/, /security audit/, /bug hunt whose cause is not yet known/, /research that runs many steps/]) assert.match(high.when, re);
  assert.match(high.why, /At medium effort this work comes out weaker/);
  assert.doesNotMatch(high.why, /usage credits|runs low/);
  assert.match(high.why, /one Opus 5\.5 orchestrator that plans, splits and judges the work at high effort/);
  assert.match(high.why, /Haiku 5\.5 subagents at medium effort run direct fetch-and-report tasks in parallel/);
  assert.match(high.why, /weak fetcher re-runs once on Sonnet 5\.5 at medium/);
  assert.match(high.why, /Fix or build on Opus 5\.5 at medium once the cause is proven/);
  assert.match(high.why, /agy with gemini-4-hydrogen-medium \(claude-sonnet-4-6 on a Gemini quota error\) runs bulk sweeps/);
  assert.match(high.why, /Sonnet 5\.5 at medium drafts/);
  const medium = rule(/^Routine work/);
  assert.deepEqual(medium.use, [{ harness: 'claude', model: 'claude-opus-5-5', effort: 'medium' }]);
  for (const re of [/supervision/, /building or fixing to a settled spec/, /a scout report, an ordinary audit, documents, pages/, /polish of a settled frontend look \(spacing, copy, states, small layout fixes, usability fixes\)/]) assert.match(medium.when, re);
  assert.doesNotMatch(medium.when, /slides|a plan|a spec,/);
  assert.match(medium.why, /A weak result re-runs once at high effort/);
  const small = rule(/small, well-defined task/);
  assert.deepEqual(small.use, [{ harness: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' }]);
  assert.match(small.why, /re-run on Opus 5\.5 at medium effort/);
  // No profile uses Fable, and none sets extra-high or max.
  assert.doesNotMatch(JSON.stringify(capable), /fable/i);
  assert.deepEqual([...new Set(capable.rules.flatMap((r) => r.use.map((u) => u.effort)))].sort(), ['high', 'medium']);
  assert.deepEqual(dispatchProfiles('capable', 'codex').default, [{ harness: 'codex', effort: 'medium' }]);
});

test('agy research runs on gemini-4-hydrogen-medium by default', async () => {
  const ctx = context(os.tmpdir(), { answers: { PREFS_DELEGATE_RETRIEVAL: 'agy' }, dryRun: true });
  for (const q of preferences.questions) {
    if (q.when && !q.when(ctx)) continue;
    await ctx.ask(q);
  }
  assert.equal(ctx.get('PREFS_DELEGATE_MODEL'), 'gemini-4-hydrogen-medium');
  assert.equal(ctx.get('PREFS_DELEGATE_FALLBACK_MODEL'), 'claude-sonnet-4-6');
  const models = (get) => renderPreferenceSkills(get, { cardsPath: path.join(os.tmpdir(), 'cards.html') })['models-and-research'];
  const text = models((key) => ctx.get(key));
  assert.match(text, /to `agy --model gemini-4-hydrogen-medium`/);
  assert.match(text, /If it reports a Gemini quota error, use `agy --model claude-sonnet-4-6` instead\./);

  const other = context(os.tmpdir(), { answers: { PREFS_DELEGATE_RETRIEVAL: 'other-cli' }, dryRun: true });
  for (const q of preferences.questions) {
    if (q.when && !q.when(other)) continue;
    await other.ask(q);
  }
  assert.equal(other.get('PREFS_DELEGATE_MODEL'), '');
  assert.equal(other.get('PREFS_DELEGATE_FALLBACK_MODEL'), undefined);
  assert.doesNotMatch(models((key) => other.get(key)), /quota error/);
  assert.match(models((key) => other.get(key)), /to `other-cli`/);
});

test('a saved gemini-3.8-flash-high or gemini-3.8-flash-medium, the old defaults, follows the models rule to gemini-4-hydrogen-medium; a model of your own stays', async () => {
  const ask = async (saved) => {
    const ctx = context(os.tmpdir(), { answers: { PREFS_DELEGATE_RETRIEVAL: 'agy', PREFS_DELEGATE_MODEL: saved }, dryRun: true });
    for (const q of preferences.questions) {
      if (q.when && !q.when(ctx)) continue;
      await ctx.ask(q);
    }
    return ctx.get('PREFS_DELEGATE_MODEL');
  };
  assert.equal(await ask('gemini-3.8-flash-high'), 'gemini-4-hydrogen-medium');
  assert.equal(await ask('gemini-3.8-flash-medium'), 'gemini-4-hydrogen-medium');
  assert.equal(await ask('gemini-4-hydrogen-medium'), 'gemini-4-hydrogen-medium');
  assert.equal(await ask('my-own-model'), 'my-own-model');
});

test('second mates run on Opus 5.5 at medium with the capable profiles on Claude, else the harness default', async () => {
  assert.equal(secondmateDefault('capable', 'claude'), 'claude claude-opus-5-5 medium');
  assert.equal(secondmateDefault('capable', 'codex'), 'default');
  assert.equal(secondmateDefault('starter', 'claude'), 'default');
  assert.equal(secondmateDefault('none', undefined), 'default');
  // Asked after the dispatch questions, so its default can follow them.
  const keys = firstmate.questions.map((q) => q.key);
  assert.ok(keys.indexOf('FIRSTMATE_SECONDMATE_HARNESS') > keys.indexOf('FIRSTMATE_DISPATCH_HARNESS'));
  const ask = async (answers) => {
    const ctx = context(os.tmpdir(), { answers, dryRun: true });
    for (const key of ['FIRSTMATE_DISPATCH', 'FIRSTMATE_DISPATCH_HARNESS', 'FIRSTMATE_SECONDMATE_HARNESS']) {
      const q = question(firstmate, key);
      if (!q.when || q.when(ctx)) await ctx.ask(q);
    }
    return ctx.get('FIRSTMATE_SECONDMATE_HARNESS');
  };
  assert.equal(await ask({}), 'claude claude-opus-5-5 medium');
  assert.equal(await ask({ FIRSTMATE_DISPATCH: 'none' }), 'default');
  assert.equal(await ask({ FIRSTMATE_SECONDMATE_HARNESS: 'default' }), 'default');
});

test('backpass defaults to Opus 5.5 and reads a dotted Claude id as the dashed one', async () => {
  const ask = async (answers) => {
    const ctx = context(os.tmpdir(), { answers, dryRun: true });
    for (const key of ['BACKPASS_AGENT', 'BACKPASS_MODEL']) await ctx.ask(question(backpass, key));
    return ctx.get('BACKPASS_MODEL');
  };
  assert.equal(await ask({}), 'claude-opus-5-5');
  assert.equal(await ask({ BACKPASS_AGENT: 'codex' }), 'gpt-5.5');
  assert.equal(claudeModelId('claude-opus-5.5'), 'claude-opus-5-5');
  assert.equal(claudeModelId(' claude-sonnet-4.6 '), 'claude-sonnet-4-6');
  assert.equal(claudeModelId('claude-opus-5-5'), 'claude-opus-5-5');
  assert.equal(claudeModelId('gpt-5.5'), 'gpt-5.5');
});

test('the model map lists the installer defaults and sends small tasks to Sonnet 5.5 at medium', () => {
  const map = fs.readFileSync(path.join(repoRoot, 'docs', 'model-map.md'), 'utf8');
  assert.match(map, /\| claude-code \| `CLAUDE_MODEL` \| `opus` \(Opus 5\.5\) \|/);
  assert.match(map, /\| claude-code \| `CLAUDE_EFFORT` \| `medium` \|/);
  assert.match(map, /\| firstmate \| `FIRSTMATE_SECONDMATE_HARNESS` \| `claude claude-opus-5-5 medium`/);
  assert.match(map, /\| backpass \| `BACKPASS_MODEL` \| `claude-opus-5-5`/);
  assert.match(map, /version bump, config value\) \| Sonnet 5\.5 \| medium \|/);
  assert.doesNotMatch(map, /\| (xhigh|max) \|/);
  assert.match(map, /\| claude-code \| `CLAUDE_MODEL_EFFORTS` \| `claude-opus-5-5=medium` \|/);
  assert.match(map, /\| Slides and decks \| Opus 5\.5 \| high \|/);
  assert.match(map, /\| Plans, specs and architecture \| Opus 5\.5 \| high \|/);
  assert.match(map, /\| A code bug hunt whose cause is unknown \| Opus 5\.5 \| high \|/);
  assert.match(map, /\| Code review \(no-mistakes\) \| Opus 5\.5 \| medium \|/);
  // Fable takes no work by rule: its only row is the one for a task the user names it for.
  for (const row of map.split('\n').filter((l) => /^\| /.test(l) && /\| Fable/.test(l))) assert.match(row, /^\| Any task you name Fable for \|/);
  assert.doesNotMatch(map, /Fable 5\.2 at low|Fable 5\.2 \| low/);
});

test('the workflow-playbook skill points to the model rules and waits at a review page the way the shipped preferences do', () => {
  const skill = fs.readFileSync(path.join(repoRoot, 'templates', 'skills', 'workflow-playbook', 'SKILL.md'), 'utf8');
  const routing = skill.slice(skill.indexOf('**Match the model to the job.**'), skill.indexOf('2. **One complete brief.**'));
  assert.match(routing, /Follow the models-and-research skill for the model and effort of each job\./);
  assert.doesNotMatch(routing, /Never pin one model/, 'the pick-per-job rule lives in the models-and-research skill only');
  assert.match(routing, /Without it: the default strong model at high effort for slides, games, any look or front-end design work, plans, specs, architecture, judging the quality of other work and a code bug hunt whose cause is unknown; the same model at medium effort for routine work/);
  assert.doesNotMatch(routing, /strongest model at low effort/);
  assert.doesNotMatch(routing, /\| Job \|/, 'the model table lives in the models-and-research skill only');
  assert.doesNotMatch(skill, /highest effort/);
  assert.match(routing, /above these only when the owner names it/);

  const rules = renderPreferenceSkills((k) => ({ PREFS_MODEL_ROUTING: 'capable' })[k])['models-and-research'];
  assert.match(rules, /Opus 5\.5 at medium effort for routine work[^\n]*polish of a look that is already settled/);
  assert.match(rules, /small, clear tasks[^\n]*Sonnet 5\.5 at medium effort, and re-run it on Opus 5\.5 at medium effort after a failed check/);
  assert.match(rules, /Opus 5\.5 at high effort[^\n]*any look or front-end design work/);
  assert.match(rules, /Opus 5\.5 at high effort[^\n]*code bug hunt whose cause is unknown/);
  assert.match(rules, /Never use extra-high or max effort unless the user names it/);
  assert.doesNotMatch(rules, /Give the hard work to Fable|Fable 5\.2 at low/);
  assert.match(skill, /Change the rule in its one home\.\*\*\n   - Each rule lives in one file\. Every other file holds a one-line pointer to it, by skill and rule number or section\.\n   - When a rule changes, change it in its one home\./);
  assert.doesNotMatch(skill, /every copy/);
  assert.match(skill, /Confirmed facts get no placeholders\.\*\*\n   - Follow the writing-for-others skill's rule on confirmed facts/);

  const wait = skill.slice(skill.indexOf('2. **Never leave the next step empty'), skill.indexOf('3. **End every reply'));
  assert.match(wait, /stands by quietly for that answer: it does not prepare the next stage/);
  assert.match(wait, /owner's preference[^.]*, and the recommended answer is no/);
  const prepare = preferences.questions.find((q) => q.key === 'PREFS_PAGE_PREPARE_NEXT');
  assert.equal(prepare.default, false, 'the setup also waits by default');
});

test('the workflow-playbook skill points to the rule skills for merges, status and the words check', () => {
  const skill = fs.readFileSync(path.join(repoRoot, 'templates', 'skills', 'workflow-playbook', 'SKILL.md'), 'utf8');
  assert.match(skill, /Merge follows the merge rule in working-preferences\.md\./);
  assert.doesNotMatch(skill, /if the owner has granted that/);
  const status = skill.slice(skill.indexOf('2. **Status the owner can act on.**'), skill.indexOf('## 9.'));
  assert.match(status, /Follow the status-and-away skill for status replies\./);
  assert.match(skill, /either ChatGPT in the browser or a strong model from another family through an agent CLI this setup installed/);
  assert.match(skill, /`docs\/route\.md` in the setup repository/);
  assert.match(skill, /Inside a stage, when a choice can be undone, go ahead/);
});
