// Tests for the working-preferences rules: the short core file and the five on-demand skills,
// where every rule lives (test/rule-homes.mjs), what the defaults write, how the decision,
// grilling, status and writing-style choices change the text, how pages are opened, the one
// phone answer, the route and its build rules, that an earlier PREFS_GRILL_ON_GAPS answer
// carries over to PREFS_GRILL, that the card template ships its style and phone layout, and
// how the private rules file feeds the rules file, worker briefs and the shared second-mate file.
// Run: node --test test/preferences.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { Context, detectPlatform } from '../lib/context.mjs';
import firstmate from '../modules/firstmate/module.mjs';
import preferences from '../modules/preferences/module.mjs';
import { parsePrivateRules } from '../modules/preferences/private-rules.mjs';
import { LABELS, githubRepo } from '../modules/preferences/home-repo.mjs';
import { BRIEF_BLOCK_END, BRIEF_BLOCK_START, OWNERSHIP_SENTENCE, PREFERENCE_SKILLS, briefCopies, mergeBriefBlock, renderBriefInclude, renderCaptain, renderCaptainShared, renderPreferenceSkills, renderPreferences } from '../modules/preferences/render.mjs';
import { ALL_ON, RULE_HOMES } from './rule-homes.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CARDS = path.join(os.tmpdir(), 'decision-cards.html');

// Answers every preferences question the way an unattended run does: given answers first,
// then defaults, skipping questions whose condition is not met.
async function answer(given = {}) {
  const ctx = new Context({ platform: detectPlatform(), dryRun: true, interactive: false, answers: new Map(Object.entries(given)), prompter: null, repoRoot });
  for (const q of preferences.questions) {
    if (q.when && !q.when(ctx)) continue;
    await ctx.ask(q);
  }
  return ctx;
}

// The core file and each skill file, by home name ('core' or the skill's name).
async function renderHomes(given = {}, opts = { cardsPath: CARDS }) {
  const ctx = await answer(given);
  const get = (key) => ctx.get(key);
  return { core: renderPreferences(get, opts), ...renderPreferenceSkills(get, opts) };
}

// Every file joined, for checks that a rule is written somewhere or nowhere.
async function render(given = {}) {
  return Object.values(await renderHomes(given)).join('\n');
}

function sectionOf(text, title) {
  const start = text.indexOf(`## ${title}\n`);
  assert.notEqual(start, -1, `missing section ${title}`);
  const end = text.indexOf('\n## ', start + 1);
  return text.slice(start, end === -1 ? undefined : end);
}

test('the defaults ask through both the question tool and card pages, and grill every round, balanced', async () => {
  const ctx = await answer();
  assert.equal(ctx.get('PREFS_DECISIONS'), 'both');
  assert.equal(ctx.get('PREFS_GRILL'), 'every');
  const homes = await renderHomes();
  const decisions = sectionOf(homes.core, 'Decisions');
  assert.match(decisions, /Ask quick questions, yes-or-no ones too, with the question tool: a preview on every option, a recommendation, and the open questions in one call \(up to four\)\./);
  assert.doesNotMatch(decisions, /plain chat/, 'a yes-or-no question goes through the tool too');
  assert.match(decisions, /Every round of questions to the user runs the grilling method/);
  assert.match(decisions, /Keep it balanced\. When the intent and the request are clear enough, go ahead without asking\./);
  assert.match(homes['writing-for-others'], /becomes a short questionnaire for that person/);
  assert.match(sectionOf(homes['review-pages'], 'Opening and sending'), /--no-open/, 'card-page rules still apply with both');
});

test('grilling asks through the question tool by the decisions rule, with no line of its own that asks one at a time', async () => {
  const decisions = async (given) => sectionOf((await renderHomes(given)).core, 'Decisions');
  for (const given of [{}, { PREFS_DECISIONS: 'tool', PREFS_GRILL: 'gaps' }]) {
    const text = await decisions(given);
    assert.match(text, /the open questions in one call \(up to four\)/);
    assert.doesNotMatch(text, /one question at a time/);
  }
});

test('the default status is a headline, a progress chart, action items, what is at risk and the links', async () => {
  assert.equal((await answer()).get('PREFS_STATUS'), 'needs-you');
  const status = sectionOf((await renderHomes())['status-and-away'], 'Status replies');
  const parts = ['Open with a headline: one line of counts', 'Then a progress chart', 'Then action items', 'Then AT RISK', 'End with one Links line'];
  let at = -1;
  for (const part of parts) {
    const i = status.indexOf(part);
    assert.ok(i > at, `"${part}" missing or out of order`);
    at = i;
  }
  // The chart rows share one 10-cell scale, give a counted figure and a word for the state.
  const rows = status.split('\n').filter((l) => /[█░]/.test(l));
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.match(/[█░]+/)[0].length, 10, row);
  assert.match(rows[0], /6 of 10 steps · building screens/);
  assert.match(rows[2], /░{10}  on hold/);
  assert.match(status, /never an estimated percentage/);
  assert.match(status, /"after X" or "unblocks Y"/);
  assert.match(status, /"ultra brief"/);
  assert.match(status, /When the user asks for detail, add a table with To do, Doing and Done/);
  assert.match(status, /status "on every reply" for a topic or list/);
  assert.doesNotMatch(status, /NEEDS YOU|Then always a table|TODO, DOING, DONE|labelled YOU/, 'the older shapes are not mixed in');
  for (const other of ['board', 'actions', 'brief']) {
    const text = sectionOf((await renderHomes({ PREFS_STATUS: other }))['status-and-away'], 'Status replies');
    assert.doesNotMatch(text, /progress chart|ultra brief/, other);
    assert.match(text, /never an estimated percentage/, other);
    assert.match(text, /on every reply/, other);
  }
  assert.doesNotMatch(await render({ PREFS_STATUS: 'none' }), /Show progress as counts|on every reply/);
});

test('the board status is still a choice, with a YOU block and never ME', async () => {
  const status = sectionOf((await renderHomes({ PREFS_STATUS: 'board' }))['status-and-away'], 'Status replies');
  assert.match(status, /TODO, DOING, DONE/);
  assert.match(status, /the user's block labelled YOU, the agent's labelled with its own role name \(for example FIRST MATE\), never ME\./);
  assert.match(status, /small text bars and boxes where they carry meaning/);
  assert.doesNotMatch(await render({ PREFS_STATUS: 'actions' }), /labelled YOU/);
});

test('every review page uses the card template and pages are handed over together', async () => {
  const text = (await renderHomes())['review-pages'];
  const pages = sectionOf(text, 'Building the page');
  assert.ok(pages.includes(`Every Lavish page starts from the card template at \`${CARDS}\``));
  assert.match(pages, /overrides lavish-axi's own design default/);
  assert.match(pages, /diagram-design skill/);
  assert.doesNotMatch(text, /Start each decision page from the template/, 'the template path is given once');
  assert.match(sectionOf(text, 'Opening and sending'), /hold the links until all open work is done/);

  const off = (await renderHomes({ PREFS_PAGES_ALL_CARDS: 'no' }))['review-pages'];
  assert.doesNotMatch(off, /Every Lavish page starts/);
  assert.match(sectionOf(off, 'Building the page'), /Start each decision page from the template/);
  assert.doesNotMatch(await render({ PREFS_DECISIONS: 'chat' }), /Every Lavish page starts/);
});

test('building and the everyday habits are written in their sections, and each can be turned off', async () => {
  const homes = await renderHomes();
  const building = sectionOf(homes['running-workers'], 'Building something new');
  assert.match(building, /show the research and the user journeys on one review page/);
  assert.match(building, /Never feed a builder step by step\./);
  assert.match(building, /read that vendor's official prompting guide first/);
  assert.match(sectionOf(homes.core, 'How to reply'), /End every reply with the next actions, the user's first\./);
  assert.match(sectionOf(homes.core, 'Focus and priorities'), /"Check X" is a question, not a go-ahead to widen the work\./);
  assert.match(sectionOf(homes.core, 'Safety'), /A statement is a claim until something shows it\./);

  const off = await render({ PREFS_BUILD_WHOLE_GOAL: 'no', PREFS_KUN: 'no', PREFS_MODEL_GUIDE: 'no', PREFS_HABITS: 'no' });
  assert.doesNotMatch(off, /## Building something new|run \/kun once/);
  assert.doesNotMatch(off, /End every reply with the next actions|"Check X"|A statement is a claim/);
});

test('every helper is named a model: the rule is in the skill and the worker brief, and only comes with the capable routing', async () => {
  const homes = await renderHomes();
  const rule = /Name the model of every helper, subagent or workflow agent you start\. A helper with no model copies its parent's model and effort/;
  assert.match(sectionOf(homes['models-and-research'], 'Models and effort'), rule);
  assert.match(homes['models-and-research'], /size a fan-out to the work after checking `quota-axi`\. The machine default for an unnamed helper \(`CLAUDE_CODE_SUBAGENT_MODEL` in `~\/\.claude\/settings\.json`\) is a backstop only/);
  assert.match(homes['models-and-research'], /task-type rules in the models-and-research skill/);
  const ctx = await answer({ PREFS_TARGETS: 'claude,firstmate' });
  assert.match(sectionOf(renderBriefInclude((key) => ctx.get(key)), 'Helper models'), rule);
  const none = await render({ PREFS_MODEL_ROUTING: 'none' });
  assert.doesNotMatch(none, /Name the model of every helper/);
  assert.doesNotMatch(await render({ PREFS_QUOTA: 'no' }), /fan-out to the work after checking/);
});

test('models-and-research carries the helper model table with its sources, names Fable only for the user, and goes with routing none', async () => {
  const homes = await renderHomes();
  const text = homes['models-and-research'];
  const table = sectionOf(text, "Helper model table (Anthropic's own guidance, checked 26 Nov 2026)");
  for (const part of ['https://platform.claude.com/docs/en/about-claude/models/choosing-a-model', 'https://code.claude.com/docs/en/sub-agents', 'https://platform.claude.com/docs/en/models/overview', 'Fable 5.2 $8/$40', '| Fable 5.2, only when the user names it |', '| Sonnet 5.5 (CLAUDE_CODE_SUBAGENT_MODEL) |', 'none of these sources sets a number']) {
    assert.ok(table.includes(part), part);
  }
  assert.doesNotMatch(table, /only when he names it/);
  const ctx = await answer({ PREFS_TARGETS: 'claude,firstmate' });
  assert.match(renderCaptain((key) => ctx.get(key), { cardsPath: CARDS }), /### Helper model table/);
  for (const other of ['balanced', 'economical', 'none']) assert.doesNotMatch(await render({ PREFS_MODEL_ROUTING: other }), /Helper model table/, other);
});

test('ownership: the vendor sentence goes into worker briefs for code agents keep building, kept out of the user\'s own files, and one answer turns it all off', async () => {
  const homes = await renderHomes();
  const owner = sectionOf(homes['running-workers'], 'Ownership in briefs');
  assert.ok(owner.includes(`include this sentence word for word: "${OWNERSHIP_SENTENCE}"`));
  assert.match(owner, /Leave the sentence out, .* the notes vault, a client's or another team's repository/);
  assert.match(owner, /read its diff, not only its summary/);
  assert.doesNotMatch(homes['running-workers'], /- Say who owns the code\./, 'one home for the ownership guidance');
  assert.match((await renderHomes({ PREFS_OWNERSHIP: 'no' }))['running-workers'], /- Say who owns the code\./, 'the short form returns when ownership is off');
  assert.match(sectionOf(homes.core, 'Decisions'), /these steps need no go-ahead: retrying a call that is safe to repeat/);
  assert.match(sectionOf(homes['review-pages'], 'Building the page'), /How the page is built is your call/);
  assert.match(sectionOf(homes['models-and-research'], 'Briefing helpers'), /carries no ownership sentence/);
  const ctx = await answer({ PREFS_TARGETS: 'claude,firstmate' });
  const brief = renderBriefInclude((key) => ctx.get(key));
  assert.match(sectionOf(brief, 'Room to work'), /When it says the code is yours, reshape what serves the goal/);
  assert.match(sectionOf(brief, 'Room to work'), /merging, pushing, destructive actions and decisions still hold/);
  assert.doesNotMatch(brief, /This codebase is yours/, 'the sentence itself goes only into briefs that should carry it');

  const off = await render({ PREFS_OWNERSHIP: 'no' });
  assert.doesNotMatch(off, /This codebase is yours|need no go-ahead|How the page is built is your call|Briefing helpers/);
  assert.doesNotMatch(renderBriefInclude((key) => (key === 'PREFS_OWNERSHIP' ? false : ctx.get(key))), /Room to work/);
});

// Intent: the setup line's two merge exceptions (workflow-playbook rule G1), and the owner's
// ruling that Build slices also merge while they are away.
test('the explicit merge rule lets only paperwork and Build slices merge without the word, each where the setup line chose it', async () => {
  const safety = sectionOf((await renderHomes()).core, 'Safety');
  assert.match(safety, /Merge a pull request only when the user explicitly says to merge that pull request\./);
  assert.match(safety, /There are two exceptions, each only in a project where the user chose it in the setup line\./);
  assert.match(safety, /Paperwork \(notes, research, decision records, documents, prototypes\) merges on green checks\./);
  assert.match(safety, /Build slices merge into the build branch: the app merges each one at green checks after its review, also while the user is away\./);
  assert.match(safety, /Product code into the default branch, sign-in, real data, a public repository and anything hard to undo still wait\./);
  assert.doesNotMatch(sectionOf((await renderHomes({ PREFS_MERGE: 'green' })).core, 'Safety'), /two exceptions|Build slices merge/);
});

test('worker briefs carry the finishing-work lines with the long-task brief rule, and lose them with it', async () => {
  const ctx = await answer();
  const finishing = sectionOf(renderBriefInclude((key) => ctx.get(key)), 'Finishing work');
  assert.match(finishing, /Do not stop while you still owe work the brief asked for\./);
  assert.match(finishing, /Stop only when nothing can move without firstmate or the user/);
  assert.match((await renderHomes())['running-workers'], /In a brief for a long task, name the only stops you want/);
  assert.doesNotMatch(renderBriefInclude((key) => (key === 'PREFS_MODEL_GUIDE' ? false : ctx.get(key))), /Finishing work|still owe work/);
});

test('the image model answer writes one rule into the models skill and worker briefs, and an empty answer writes none', async () => {
  const on = await answer({ PREFS_IMAGE_MODEL: 'example/image-model' });
  const rule = /Where a task needs generated images \(posters, slides, scenes, illustrations\), use `example\/image-model` unless the user names another model/;
  assert.match((await renderHomes({ PREFS_IMAGE_MODEL: 'example/image-model' }))['models-and-research'], rule);
  assert.match(sectionOf(renderBriefInclude((key) => on.get(key)), 'Helper models'), rule);
  const off = await answer();
  assert.equal(off.get('PREFS_IMAGE_MODEL'), '');
  assert.doesNotMatch(await render(), /generated images/);
  assert.doesNotMatch(renderBriefInclude((key) => off.get(key)), /generated images/);
});

test('every preference skill has frontmatter a strict YAML reader parses: a description with ": " is double-quoted', async () => {
  const homes = await renderHomes();
  for (const name of ['running-workers', 'writing-for-others']) assert.ok(homes[name], name);
  for (const [name, text] of Object.entries(homes)) {
    if (name === 'core') continue;
    const line = text.split('\n').find((l) => l.startsWith('description: '));
    const value = line.slice('description: '.length);
    if (value.startsWith('"')) assert.equal(JSON.parse(value), PREFERENCE_SKILLS[name].description, name);
    else assert.doesNotMatch(value, /: |\s#/, `${name}: a plain description must not hold ": "`);
  }
  assert.match(homes['writing-for-others'], /^description: "The user's rules for anything written for other people: documents/m);
  assert.match(homes['running-workers'], /^description: "/m);
});

test('the /kun rule is on by default, in sessions and worker briefs, and can be turned off', async () => {
  const building = sectionOf((await renderHomes()).core, 'Before you start');
  assert.match(building, /At the start of real work \(a feature, a bug, a refactor, a plan, research or an explainer\), run \/kun once/);
  assert.match(building, /Later checks in the same session reuse that load; run it again only in a new session or after compaction\./);
  assert.match(building, /Skip it for small clear tasks/);
  assert.match(building, /At that start read ENTRY\.md only; open its other files only when a check names them\./);
  assert.doesNotMatch(await render({ PREFS_KUN: 'no' }), /run \/kun once/);
  const ctx = await answer({ PREFS_TARGETS: 'claude,firstmate' });
  assert.equal(ctx.get('PREFS_KUN'), true);
  assert.match(renderBriefInclude((key) => ctx.get(key)), /## Building\n\n- At the start of real work .* run \/kun once/);
  assert.doesNotMatch(renderBriefInclude((key) => (key === 'PREFS_KUN' ? false : ctx.get(key))), /\/kun/);
});

test('with the pinned Kun copy, sessions and worker briefs read Kun from it and never run the pull script', async () => {
  const kunPath = path.join(os.tmpdir(), 'kun');
  const building = sectionOf((await renderHomes({}, { cardsPath: CARDS, kunPath })).core, 'Before you start');
  assert.ok(building.includes(`read Kun's ENTRY.md in \`${kunPath}\` once`), building);
  assert.match(building, /pinned to a reviewed version, so do not run the kun skill's pull script/);
  assert.doesNotMatch(building, /run \/kun once/);
  const ctx = await answer({ PREFS_TARGETS: 'claude,firstmate' });
  assert.ok(renderBriefInclude((key) => ctx.get(key), { kunPath }).includes(`Kun's ENTRY.md in \`${kunPath}\``));
});

test('the vault-first line goes to the worker brief only, and names bin/search only when second-brain installed it', async () => {
  const ctx = await answer({ PREFS_TARGETS: 'claude,firstmate' });
  const get = (key) => ctx.get(key);
  const dir = path.join(os.tmpdir(), 'notes vault');
  const lead = `Before you start, check the notes vault at \`${dir}\` for past decisions, findings and rulings on the work: find a note by its folder and file name, or `;
  const tail = ' Trust the newest dated line, and check an open item against the live tracker before you act on it.';
  const cases = [
    [{ scripts: true, search: false }, 'search it with `rg`.'],
    [{ scripts: true, search: true }, 'search it with `rg` or `bin/search`.'],
    [{ scripts: false, search: false }, 'search it with `rg`.'],
  ];
  for (const [setup, routes] of cases) {
    const vault = { path: dir, ...setup };
    assert.ok(renderBriefInclude(get, { vault }).includes(`## Past decisions\n\n- ${lead}${routes}${tail}\n`), routes);
    // Sessions get these lines from the second-brain rules file, so the session rules leave them out.
    assert.doesNotMatch(renderPreferences(get, { cardsPath: CARDS, vault }), /notes vault|bin\/search/);
  }
  for (const text of [renderPreferences(get, { cardsPath: CARDS }), renderBriefInclude(get), renderBriefInclude(get, { vault: null })]) {
    assert.doesNotMatch(text, /Past decisions|notes vault|MAP\.md|bin\/search|bin\/related/);
  }
});

test('a real run writes the brief\'s vault-first line from this run\'s vault answers, or a saved vault only when its folder exists, and never when agents are kept out', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  const files = [path.join(home, '.claude', 'rules', 'working-preferences.md'), path.join(home, 'fm', 'config', 'brief-include.md')];
  const read = () => files.map((f) => fs.readFileSync(f, 'utf8'));
  const brief = () => read()[1];
  const base = { PREFS_PRIVATE_RULES: path.join(home, 'missing.md') };
  const vault = path.join(home, 'my vault');
  try {
    await installInto(home, base);
    for (const text of read()) assert.doesNotMatch(text, /notes vault/);
    await installInto(home, { ...base, VAULT_PATH: vault });
    for (const text of read()) assert.doesNotMatch(text, /notes vault/);
    fs.mkdirSync(vault);
    await installInto(home, { ...base, VAULT_PATH: vault, VAULT_TOOLS: 'search,capture' });
    assert.ok(brief().includes(`check the notes vault at \`${vault}\` for past decisions, findings and rulings on the work: find a note by its folder and file name, or search it with \`rg\` or \`bin/search\`.`));
    assert.doesNotMatch(read()[0], /notes vault/);
    fs.rmSync(vault, { recursive: true });
    await installInto(home, base, { VAULT_PATH: vault, VAULT_SCRIPTS: true, VAULT_TOOLS: [] });
    assert.ok(brief().includes(`at \`${vault}\` for past decisions, findings and rulings on the work: find a note by its folder and file name, or search it with \`rg\`.`));
    await installInto(home, base, { VAULT_PATH: vault, VAULT_SCRIPTS: false });
    assert.match(brief(), /search it with `rg`\. Trust/);
    await installInto(home, base, { VAULT_PATH: vault, VAULT_SCRIPTS: true, VAULT_AGENT_ACCESS: false });
    for (const text of read()) assert.doesNotMatch(text, /notes vault/);
    fs.mkdirSync(vault);
    await installInto(home, { ...base, VAULT_PATH: vault, VAULT_AGENT_ACCESS: 'no' });
    for (const text of read()) assert.doesNotMatch(text, /notes vault/);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the route and its build rules are off by default and each writes its own Building rule', async () => {
  assert.doesNotMatch(await render(), /six steps|test-first|GLOSSARY\.md|phone width/);
  const homes = await renderHomes({ PREFS_ROUTE: 'yes', PREFS_TEST_FIRST: 'yes', PREFS_GLOSSARY_ADR: 'yes', PREFS_PROTOTYPE_CHECK: 'yes' });
  const building = sectionOf(homes['running-workers'], 'Building something new');
  assert.match(building, /1 Plan: .*2 Decide: .*3 Prototype: .*4 Breakdown: .*5 Build: .*6 Ship: /);
  for (const skill of ['wayfinder', 'grilling', 'to-spec', 'to-tickets', 'tdd', 'no-mistakes']) assert.ok(building.includes(skill), skill);
  assert.match(building, /a small clear change goes Plan, Build, Ship/);
  assert.match(building, /Build product code test-first at the seams the spec names/);
  assert.match(building, /Prototypes, docs and config are not test-first\./);
  assert.doesNotMatch(building, /GLOSSARY/);
  const start = sectionOf(homes.core, 'Before you start');
  assert.match(start, /Every project and every onboarding has a `GLOSSARY\.md` from its first day, before any build/);
  assert.match(start, /"How the parties relate" section \(who answers to, pays, signs for or receives from whom\), an "Open questions" section/);
  assert.match(start, /decision record \(ADR\) in `docs\/adr\/` beside the glossary, using the domain-modeling skill's ADR-FORMAT\.md/);
  assert.match(sectionOf(homes['review-pages'], 'Building the page'), /at laptop width and at phone width \(390 px\)/);
  assert.doesNotMatch(await render({ PREFS_TEST_FIRST: 'yes' }), /six steps|GLOSSARY|phone width/);
});

test('running-workers holds the kit rules for an agent you do not run, and models-and-research keeps saved web pages out of backups, with no setting', async () => {
  for (const given of [{}, { PREFS_FLEET_WORKFLOW: 'no', PREFS_HABITS: 'no', PREFS_SOURCE_QUALITY: 'no', PREFS_RESEARCH_BROWSER: 'none' }]) {
    const homes = await renderHomes(given);
    const kit = sectionOf(homes['running-workers'], 'Agents you do not run');
    assert.match(kit, /give it a kit and one setup prompt/);
    assert.match(kit, /In stage 1 the agent reads its own files, changes nothing, reports what it found and waits\./);
    assert.match(kit, /one question per message/);
    assert.match(kit, /A kit never edits the files that define the agent itself/);
    assert.match(kit, /under one shared "Skill kits" heading/);
    assert.match(kit, /Every kit ends with a removal section\./);
    assert.match(kit, /give one step at a time\. They paste back each reply\./);
    assert.match(sectionOf(homes['models-and-research'], 'Research'), /Keep downloaded web pages out of anything that is committed, backed up or archived/);
  }
  assert.match((await renderHomes())['running-workers'], /^description: "[^\n]*setting up an agent you do not run with a kit: /m);
});

test('the Research section carries the 7 search-method rules, as plain imperatives', async () => {
  const research = sectionOf((await renderHomes())['models-and-research'], 'Research');
  assert.match(research, /write 3 other names for it/);
  assert.match(research, /GitHub, the package registries \(npm, PyPI, crates\.io\) and Hacker News, including Show HN/);
  assert.match(research, /a star floor .* a recent last push, and start from the awesome lists/);
  assert.match(research, /same 5 to 10 results/);
  assert.match(research, /issues get answered, and more than 1 maintainer is active/);
  assert.match(research, /Fix 3 to 5 must-have criteria before you read vendor pages/);
  assert.match(research, /second source of a different kind .* 2-minute check/);
});

test('facts about current products come from a live, dated source, and the rule can be turned off', async () => {
  const research = sectionOf((await renderHomes())['models-and-research'], 'Research');
  assert.match(research, /the current leading models, tools or products come from a live source checked that day, with its date/);
  assert.match(research, /fetch each product's own pricing page and docs that day/);
  assert.match(research, /checked on the vendor's page, from a third party only, or not checked/);
  assert.doesNotMatch(await render({ PREFS_LIVE_FACTS: 'no' }), /live source checked that day/);
});

test('review pages also read well on a phone, a page in a skill\'s own look is re-themed, and both can be turned off', async () => {
  const pages = sectionOf((await renderHomes())['review-pages'], 'Building the page');
  assert.match(pages, /reads well on a phone \(390 px wide\): the card and its picture stack/);
  assert.match(pages, /a wide diagram gets a phone version/);
  assert.match(pages, /and the look of boards that a skill brings with it/);
  assert.doesNotMatch(await render({ PREFS_PAGE_PHONE: 'no' }), /reads well on a phone/);
});

test('one phone answer covers review pages and the prototype check', async () => {
  const on = (await renderHomes({ PREFS_PROTOTYPE_CHECK: 'yes' }))['review-pages'];
  assert.match(sectionOf(on, 'Building the page'), /then at laptop width and at phone width \(390 px\)\. Check/);
  const off = await render({ PREFS_PROTOTYPE_CHECK: 'yes', PREFS_PAGE_PHONE: 'no' });
  assert.match(off, /at the user's target screen size first, then at laptop width\. Check that font sizes/);
  assert.doesNotMatch(off, /390|phone/i, 'no phone width is left anywhere');
});

test('a page is created without a tab, checked, then opened once at hand-over, and nothing opens while the user is away', async () => {
  const opening = sectionOf((await renderHomes())['review-pages'], 'Opening and sending');
  assert.match(opening, /Create review pages without launching a browser tab \(`--no-open`, or `LAVISH_AXI_NO_OPEN=1`\)/);
  assert.match(opening, /Never re-run the open command just to refresh a page/);
  assert.match(opening, /Once the page is checked, open it once in the user's browser at hand-over and give the link/);
  assert.match(opening, /While the user is away, open nothing; the link goes into the return brief\./);
  assert.doesNotMatch(opening, /never open one automatically/, 'the older rule that forbade every open is gone');
  assert.doesNotMatch(await render({ PREFS_AWAY_MODE: 'no' }), /While the user is away, open nothing/);
  assert.doesNotMatch(await render({ PREFS_DECISIONS: 'chat' }), /open it once/);
});

test('planning effort is checked, and the agent decides process questions from the primary source', async () => {
  const homes = await renderHomes();
  const models = sectionOf(homes['models-and-research'], 'Models and effort');
  assert.match(models, /check the effort level the agent doing it actually runs at\./);
  assert.match(models, /An agent on a lower effort than these rules pick hands that work to a worker at that effort/);
  assert.doesNotMatch(await render({ PREFS_MODEL_ROUTING: 'economical' }), /hands that work to a worker at that effort/);
  assert.match(sectionOf(homes['models-and-research'], 'Research'), /For a process or tooling question the user cannot answer, read the primary source/);
  assert.doesNotMatch(await render({ PREFS_AUTONOMY: 'ask' }), /read the primary source/);
});

test('the capable model rules: effort picked per task, Opus 5.5 high for design, plans and judging, medium for routine work, Fable only when named', async () => {
  const models = sectionOf((await renderHomes())['models-and-research'], 'Models and effort');
  assert.match(models, /Pick the model and effort for each task when it starts, from the rows below\. Never pin one model and effort for all work\./);
  assert.match(models, /Use Opus 5\.5 at high effort for slides and decks, games, any look or front-end design work \(screens, look, layout, clickable journeys, whether or not the look is settled\), plans, specs, architecture, judging the quality of other work, a security audit, and a code bug hunt whose cause is unknown\./);
  assert.match(models, /Use Opus 5\.5 at medium effort for routine work: supervision, building or fixing to a settled spec, scouts, ordinary audits, documents, pages, and polish of a look that is already settled \(spacing, copy, states, small layout fixes, fixes from a usability check\)\. Pull request reviews \(no-mistakes\) also run on Opus 5\.5 at medium\./);
  assert.match(models, /Re-run weak work one step up: weak Sonnet 5\.5 work on Opus 5\.5 at medium, weak Opus 5\.5 medium work once at high\./);
  assert.match(models, /Run Fable only when the user names it for a task\. Never use extra-high or max effort unless the user names it\./);
  assert.doesNotMatch(models, /usage credits|runs low/);
  assert.match(models, /to Sonnet 5\.5 at medium effort, and re-run it on Opus 5\.5 at medium effort after a failed check\./);
  assert.match(models, /Run research that runs many steps as one orchestrator on Opus 5\.5 that plans, splits and judges the work at high effort\. It sends direct fetch-and-report tasks to Haiku 5\.5 subagents at medium effort \(for example the reader subagent\), which run in parallel and report back to it, bulk sweeps to the bulk research CLI, and drafting to Sonnet 5\.5 at medium\. A weak fetcher re-runs once on Sonnet 5\.5 at medium\. Many cheap fetchers give wider coverage at low cost/);
  assert.match(models, /Give reading, lookup and summary sub-tasks to Haiku 5\.5 at medium effort \(for example the reader subagent\), low for a one-fact lookup\./);
  assert.doesNotMatch(models, /Run research on the most capable model at high effort/);
  // Fable never gets work by rule: the only line that names it says it runs only when the user names it.
  for (const line of models.split('\n').filter((l) => /Fable/.test(l))) assert.match(line, /^- Run Fable only when the user names it for a task\./);
  assert.doesNotMatch(models, /hard work to Fable|Fable 5\.2 at low|on Fable/);
  // Plans, specs, slides and documents no longer share one medium row.
  assert.doesNotMatch(models, /plans, specs, slides and documents to Opus 5\.5 at medium/);
  // No rule starts any work at extra-high or max.
  for (const line of models.split('\n').filter((l) => /extra-high|\bmax\b/.test(l))) assert.match(line, /Never use extra-high or max/);
  assert.match(models, /Before planning, investigation or design work starts/);
  const other = await render({ PREFS_MODEL_ROUTING: 'balanced' });
  assert.doesNotMatch(other, /Fable/);
  assert.doesNotMatch(other, /Run research on the most capable model/);
  assert.match(other, /Pick the model and effort for each task when it starts/);
  assert.doesNotMatch(await render({ PREFS_MODEL_ROUTING: 'none' }), /Pick the model and effort for each task/);
});

test('a rule changes in its one home, and a confirmed fact is never a placeholder', async () => {
  const homes = await renderHomes();
  assert.match(homes['models-and-research'], /When a rule changes, change it in its one home; every other file holds only a pointer to it \(workflow-playbook rule N4\)\./);
  assert.match(homes['writing-for-others'], /When a fact is confirmed \(a name, a date, a figure, a link\), write the fact itself, never a placeholder for it\. Keep a placeholder only for a fact that is still open, and list it as open\./);
});

test('a fleet checks live state, keeps work moving, and names windows by their labels; a deadline never skips a check', async () => {
  const homes = await renderHomes();
  const live = sectionOf(homes['status-and-away'], 'Live state and the queue');
  assert.match(live, /check its live state first/);
  assert.match(live, /start the next step at once/);
  assert.match(live, /Raise any wait longer than 30 minutes/);
  assert.match(sectionOf(homes['running-workers'], 'Briefing and landing'), /name the window by the labels the user sees on screen/);
  assert.match(sectionOf(homes['running-workers'], 'Repositories and deadlines'), /keep every normal check and work in dependency order/);
  assert.doesNotMatch(await render({ PREFS_HABITS: 'no' }), /dependency order/);
});

test('every project reply ends with where the work is, and it closes the reply together with the next actions', async () => {
  const text = await render();
  const core = (await renderHomes()).core;
  const habit = sectionOf(core, 'How to reply');
  const closing = sectionOf(core, 'Focus and priorities');
  assert.match(habit, /End every reply with the next actions, the user's first\./);
  assert.match(closing, /End every project reply with one plain line that says where the work is on the map, the next step, who takes it and when\./);
  assert.match(closing, /Name the step in words, never as a count such as "step 3 of 6"\. Say when as an event or a day, not a clock time\./);
  assert.doesNotMatch(text, /orient them in two short lines/);
  // Both rules close a reply, so neither may push the other away from the end.
  assert.doesNotMatch(text, /(begin|start|open) (every|each) (project )?reply with/i);
  assert.equal(text.match(/^- End every (project )?reply with/gm).length, 2);
  assert.doesNotMatch(await render({ PREFS_ORIENT: 'no' }), /where the work is on the map/);
  assert.match(await render({ PREFS_ORIENT: 'no' }), /End every reply with the next actions/);
});

test('the build cap is 3 by default, can be switched off, and one rule says a new build waits in the queue above it', async () => {
  assert.equal((await answer()).get('PREFS_BUILD_CAP'), '3');
  assert.match((await renderHomes()).core, /Builds in progress are capped at 3\. A new build above that waits in the queue\./);
  for (const off of ['', '0']) assert.doesNotMatch(await render({ PREFS_BUILD_CAP: off }), /capped at/, `"${off}"`);
  for (const bad of ['-2', 'many', '2.5']) assert.doesNotMatch(await render({ PREFS_BUILD_CAP: bad }), /capped at/, bad);
  assert.match((await renderHomes({ PREFS_BUILD_CAP: '5' })).core, /capped at 5\. A new build above that/);
  assert.match(fs.readFileSync(path.join(repoRoot, 'docs', 'working-preferences.md'), 'utf8'), /`PREFS_BUILD_CAP` \| 3 \|/);
  assert.match(fs.readFileSync(path.join(repoRoot, 'answers.example.env'), 'utf8'), /^PREFS_BUILD_CAP=3$/m);
});

test('the core file stays short: 41 rules or fewer, under 80 lines and about 2,000 tokens, plain bullets under a few headings, and a pointer to each skill', async () => {
  const vault = { path: path.join(os.tmpdir(), 'vault'), scripts: true, search: true };
  const ctx = await answer({ PREFS_DELEGATE_RETRIEVAL: 'agy' });
  const kunPath = path.join(os.homedir(), '.config', 'ai-workstation-setup', 'kun');
  const core = renderPreferences((key) => ctx.get(key), { cardsPath: CARDS, hideKitPath: path.join(os.tmpdir(), 'hide-kit.js'), vault, kunPath });
  const lines = core.trimEnd().split('\n');
  const headings = lines.filter((l) => l.startsWith('## '));
  const pointers = sectionOf(core, 'Rules that load when needed').split('\n').filter((l) => l.startsWith('- '));
  const rules = lines.filter((l) => l.startsWith('- ')).length - pointers.length;
  assert.ok(rules <= 41, `${rules} rules`);
  assert.ok(lines.length <= 80, `${lines.length} lines`);
  assert.ok(core.length / 4 < 2000, `about ${Math.round(core.length / 4)} tokens`);
  assert.ok(headings.length <= 7, headings.join(', '));
  assert.doesNotMatch(core, /^\|/m, 'no tables');
  assert.doesNotMatch(core, /```/, 'no code blocks');
  assert.doesNotMatch(core, /—/, 'no em dashes');
  assert.deepEqual(pointers.map((l) => l.slice(2, l.indexOf(':'))), Object.keys(PREFERENCE_SKILLS));
});

test('each skill file has a name, a plain description that names its triggers, and stays well under 500 lines', async () => {
  const skills = renderPreferenceSkills((key) => ALL_ON[key] ?? (key.startsWith('PREFS_') ? true : undefined), { cardsPath: CARDS });
  const all = await renderHomes();
  assert.deepEqual(Object.keys(skills), Object.keys(PREFERENCE_SKILLS));
  for (const [name, text] of Object.entries({ ...skills, ...Object.fromEntries(Object.entries(all).filter(([n]) => n !== 'core')) })) {
    const [, front] = text.match(/^---\n([\s\S]*?)\n---\n/) || [];
    assert.ok(front, `${name} has frontmatter`);
    assert.match(front, new RegExp(`^name: ${name}$`, 'm'));
    const description = front.match(/^description: (.*)$/m)[1];
    assert.ok(description.length <= 1024 && /\bUse (before|for|when|whenever)\b/.test(description), `${name}: ${description}`);
    assert.ok(text.split('\n').length < 500, name);
    if (name !== 'models-and-research') assert.doesNotMatch(text, /^\|/m, `${name} has no tables`);
  }
});

test('every rule lives in exactly one home, as test/rule-homes.mjs lists, so the split loses none', async () => {
  const yes = Object.fromEntries(preferences.questions.filter((q) => q.type === 'confirm').map((q) => [q.key, 'yes']));
  const opts = { cardsPath: CARDS, hideKitPath: path.join(os.tmpdir(), 'hide-kit.js'), commentCardsPath: path.join(os.tmpdir(), 'comment-cards.html'), reviewCheckPath: path.join(os.tmpdir(), 'review-pages.mjs'), githubCheckPath: path.join(os.tmpdir(), 'github-current.mjs'), decisionsPath: path.join(os.tmpdir(), 'decisions.md'), vault: { path: path.join(os.tmpdir(), 'vault'), scripts: true, search: true } };
  const bulletsOf = (text) => text.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  const homesFor = async (given) => {
    const homes = await renderHomes({ ...yes, ...ALL_ON, ...given }, opts);
    const core = bulletsOf(homes.core).filter((b) => !Object.keys(PREFERENCE_SKILLS).some((n) => b.startsWith(`${n}: `)));
    return { ...Object.fromEntries(Object.entries(homes).map(([n, t]) => [n, bulletsOf(t)])), core };
  };
  const says = (row) => row.says.map((p) => p.text ?? p);

  // With every rule on, each bullet in each home belongs to exactly one row, and no row is missing.
  const all = await homesFor({});
  for (const [home, list] of Object.entries(all)) {
    const phrases = RULE_HOMES.filter((r) => !r.when && r.home === home).flatMap(says);
    for (const bullet of list) assert.equal(phrases.filter((p) => bullet.includes(p)).length, 1, `${home}: ${bullet}`);
    assert.equal(list.length, phrases.length, `${home} has ${list.length} bullets for ${phrases.length} listed`);
  }
  // A rule that another answer switches on is written in its home under that answer.
  for (const row of RULE_HOMES.filter((r) => r.when)) {
    const list = (await homesFor(row.when))[row.home] ?? [];
    for (const phrase of says(row)) assert.ok(list.some((b) => b.includes(phrase)), `${row.home} under ${JSON.stringify(row.when)}: ${phrase}`);
  }
  // Both reply-ending rules stay in the core file, word for word.
  assert.ok(all.core.includes("End every reply with the next actions, the user's first."));
  assert.ok(all.core.some((b) => b.startsWith('End every project reply with one plain line')));
});

// A sentence is a pointer when it names a home other than its own file: a preference skill,
// working-preferences.md, the playbook or one of its files, or a playbook rule or section number
// outside SKILL.md. A "Without it:" bullet is the playbook's stand-in for a missing preference skill.
function ruleSentences(home, text) {
  const others = [...Object.keys(PREFERENCE_SKILLS), 'working-preferences.md', 'workflow-playbook', 'playbook'].filter((n) => n !== home);
  const pointer = (s) => others.some((n) => s.includes(n)) || (home !== 'SKILL.md' && /\b(rule|section) \d/.test(s));
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '');
  const start = body.indexOf('\n## ');
  return body
    .slice(start === -1 ? 0 : start)
    .split('\n')
    .filter((l) => !l.startsWith('#'))
    .map((l) => l.replace(/^\s*(?:[-*]|\d+\.)\s+/, ''))
    .filter((l) => !/^Without it:/.test(l))
    .flatMap((l) => l.split(/(?<=[.!?:])\s+(?=[A-Z"])/))
    .filter((s) => !pointer(s));
}

// Two homes repeat a rule when one sentence in each shares a run of RUN words, with "owner" read as
// "user" (the playbook's word and the preferences' word for the same person). Nine words clear
// stock phrases such as "retrying a call that is safe to repeat" and catch a copied sentence.
// STOCK lists the longer phrases that two different rules may share; each is dropped first.
const RUN = 9;
const STOCK = ['carry on with the work that does not depend on it'];
function repeatedSentences(homes) {
  const words = (s) => STOCK.reduce((t, p) => t.replaceAll(p, ' '), s.toLowerCase().replace(/\bowner\b/g, 'user').replace(/[^a-z0-9]+/g, ' ')).trim().split(' ').filter(Boolean);
  const seen = new Map();
  const found = new Set();
  for (const [home, text] of Object.entries(homes)) {
    for (const sentence of ruleSentences(home, text)) {
      const w = words(sentence);
      for (let i = 0; i + RUN <= w.length; i++) {
        const key = w.slice(i, i + RUN).join(' ');
        const first = seen.get(key);
        if (!first) seen.set(key, { home, sentence });
        else if (first.home !== home) found.add(`${first.home}: ${first.sentence}\n  ${home}: ${sentence}`);
      }
    }
  }
  return [...found];
}

test('each rule sentence lives in one home: no preference file repeats another', async () => {
  const yes = Object.fromEntries(preferences.questions.filter((q) => q.type === 'confirm').map((q) => [q.key, 'yes']));
  const answers = [{}, ...new Map(RULE_HOMES.filter((r) => r.when).map((r) => [JSON.stringify(r.when), r.when])).values()];
  for (const given of answers) {
    const { core, ...skills } = await renderHomes({ ...yes, ...ALL_ON, ...given });
    const repeats = repeatedSentences({ 'working-preferences.md': core, ...skills });
    assert.deepEqual(repeats, [], `under ${JSON.stringify(given)}:\n${repeats.join('\n')}`);
  }
  // The check fails on a copy: a rule written again in a second home is caught.
  const copied = { 'rules.md': '## Rule\n\n- Add the next checkpoint only when the user says the next stage is good.\n', 'review-pages': '## Copy\n\n- Add the next checkpoint only when the user says the next stage is good.\n' };
  assert.equal(repeatedSentences(copied).length, 1);
});

test('captain.md holds the core rules and every skill\'s rules in one file, with no pointers to skills', async () => {
  const ctx = await answer();
  const get = (key) => ctx.get(key);
  const captain = renderCaptain(get, { cardsPath: CARDS });
  const files = [renderPreferences(get, { cardsPath: CARDS }), ...Object.values(renderPreferenceSkills(get, { cardsPath: CARDS }))];
  const rules = files.flatMap((t) => t.split('\n').filter((l) => l.startsWith('- ') && !/^- [a-z-]+: /.test(l)));
  for (const line of rules) assert.ok(captain.includes(line), line);
  assert.equal(captain.split('\n').filter((l) => l.startsWith('- ')).length, rules.length);
  assert.doesNotMatch(captain, /Rules that load when needed/);
  for (const skill of Object.values(PREFERENCE_SKILLS)) assert.match(captain, new RegExp(`^## ${skill.title}$`, 'm'));
});

test('the skills are written only with the claude target', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    await installInto(home, { PREFS_TARGETS: 'firstmate', PREFS_PRIVATE_RULES: path.join(home, 'missing.md') });
    assert.ok(fs.existsSync(path.join(home, 'fm', 'data', 'captain.md')));
    assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills')), 'no skills without the claude target');
    await installInto(home, { PREFS_TARGETS: 'claude', PREFS_PRIVATE_RULES: path.join(home, 'missing.md') });
    for (const name of Object.keys(PREFERENCE_SKILLS)) assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', name, 'SKILL.md')), name);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the route starts a map at once for an effort over several sessions, and wayfinder tracks it on request', async () => {
  const building = sectionOf((await renderHomes({ PREFS_ROUTE: 'yes' }))['running-workers'], 'Building something new');
  assert.match(building, /If the effort takes more than one session, start the map that workflow-playbook rule L1 describes, without being asked, and show it\./);
  assert.match(building, /wayfinder tracks the map as tickets when the user types \/wayfinder or approves a Setup map that lists it\./);
});

test('the route names each skill only the user can start only with the note that the user starts it', async () => {
  const building = sectionOf((await renderHomes({ PREFS_ROUTE: 'yes' }))['running-workers'], 'Building something new');
  const notes = {
    wayfinder: 'wayfinder tracks the map as tickets when the user types /wayfinder or approves a Setup map that lists it.',
    'to-spec': 'Only the user starts to-spec, by typing /to-spec or approving a Setup map that lists it; until then open its skill file and follow it as the procedure.',
    'to-tickets': "Only the user starts to-tickets, by typing /to-tickets or approving a Setup map that lists it; until then open its skill file and follow it as the procedure, with the fleet's work queue as the tracker.",
  };
  for (const [name, note] of Object.entries(notes)) {
    const count = (text) => (text.match(new RegExp(`(?<![\\w-])/?${name}(?![\\w-])`, 'g')) ?? []).length;
    assert.ok(building.includes(note), `the route carries the note for ${name}`);
    assert.equal(count(building), count(note), `${name} appears only inside its note`);
  }
});

test('with Tracking work on, the route names the issues as the tracker instead of the work queue', async () => {
  const building = sectionOf((await renderHomes({ PREFS_ROUTE: 'yes', PREFS_ISSUES: 'yes' }))['running-workers'], 'Building something new');
  assert.ok(building.includes('follow it as the procedure, with the issues (Tracking work) as the tracker.'));
  assert.ok(!building.includes('work queue'));
});

test('preparing the next stage while a review page waits is the user\'s choice, off by default', async () => {
  const line = 'While waiting, prepare the next stage, but do not start it before approval.';
  const off = sectionOf((await renderHomes())['review-pages'], 'Opening and sending');
  assert.match(off, /then stand by quietly until the user answers\./);
  assert.ok(!off.includes(line));
  const on = sectionOf((await renderHomes({ PREFS_PAGE_PREPARE_NEXT: 'yes' }))['review-pages'], 'Opening and sending');
  assert.match(on, /then stand by quietly until the user answers\./);
  assert.ok(on.includes(line));
  assert.ok(on.indexOf(line) > on.indexOf('stand by quietly'), 'the line follows the page-first rule');
  assert.ok(!(await render({ PREFS_PAGE_PREPARE_NEXT: 'yes', PREFS_PAGE_FIRST: 'no' })).includes(line));
});

test('the Simplified Technical English style is a choice that adds its rules and keeps outward writing out', async () => {
  const ctx = await answer();
  assert.equal(ctx.get('PREFS_WRITING_STYLE'), 'plain');
  assert.doesNotMatch(await render(), /Simplified Technical English/);
  const tone = sectionOf((await renderHomes({ PREFS_WRITING_STYLE: 'ste' })).core, 'House style');
  assert.match(tone, /based on Simplified Technical English \(ASD-STE100\)/);
  assert.match(tone, /One instruction per sentence, as a command\. Put the condition first/);
  assert.match(tone, /Keep sentences mostly short\./);
  assert.match(tone, /In a warning, state the risk in plain words first/);
  assert.match(tone, /does not apply to anything written as the user for other people/);
  await assert.rejects(answer({ PREFS_WRITING_STYLE: 'strict' }), /PREFS_WRITING_STYLE/);
});

test('an earlier PREFS_GRILL_ON_GAPS answer carries over to PREFS_GRILL', async () => {
  assert.equal((await answer({ PREFS_GRILL_ON_GAPS: 'yes' })).get('PREFS_GRILL'), 'gaps');
  assert.equal((await answer({ PREFS_GRILL_ON_GAPS: 'no' })).get('PREFS_GRILL'), 'off');
  assert.equal((await answer({ PREFS_GRILL_ON_GAPS: 'yes', PREFS_GRILL: 'every' })).get('PREFS_GRILL'), 'every');
  const gaps = sectionOf((await renderHomes({ PREFS_GRILL_ON_GAPS: 'yes' })).core, 'Decisions');
  assert.match(gaps, /only when it has a real gap/);
  assert.doesNotMatch(gaps, /Every round of questions/);
  assert.doesNotMatch(await render({ PREFS_GRILL: 'off' }), /grilling method|real gap/);
});

test('a saved PREFS_GRILL_ON_GAPS answer is saved back as PREFS_GRILL', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-test-'));
  const from = path.join(tmp, 'answers.env');
  const to = path.join(tmp, 'saved.env');
  fs.writeFileSync(from, 'MODULES=preferences\nPREFS_TARGETS=claude\nPREFS_GRILL_ON_GAPS=yes\n');
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', 'linux', '--answers', from, '--save-answers', to], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    stdin: 'ignore',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const saved = fs.readFileSync(to, 'utf8');
  assert.match(saved, /^PREFS_GRILL=gaps$/m);
  assert.doesNotMatch(saved, /PREFS_GRILL_ON_GAPS/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the stow reminder is on by default when Firstmate is picked', () => {
  const q = firstmate.questions.find((x) => x.key === 'FIRSTMATE_STOW_REMINDER');
  assert.equal(q.default, true);
  assert.equal(firstmate.questions.find((x) => x.key === 'FIRSTMATE_STOW_REMINDER_TOKENS').default, 'auto');
});

test('the card template ships its fonts, colours, waiting strip and phone layout', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'templates/preferences/decision-cards.html'), 'utf8');
  assert.match(html, /fonts\.googleapis\.com\/css2\?family=Inter:wght@600;700;800&family=Roboto\+Mono:wght@500&family=Roboto:wght@400;500;700/);
  for (const colour of ['#EDEDED', '#B68A35', '#7C5E24','#F9F7ED', '#1B1D21', '#232528', '#5F646D', '#E1E3E5', '#2F663C', '#F3FAF4', '#B2550B', '#FFFBEB']) {
    assert.ok(html.includes(colour), `missing ${colour}`);
  }
  assert.match(html, /--radius:16px/);
  assert.match(html, /Waiting on a click, not a decision/);
  assert.match(html, /@media \(max-width:719px\)/);
  assert.match(html, /previewsTall/);
  assert.match(html, /showModal\(\)/, 'a picture opens full size on tap');
});

// WCAG 2.2 contrast ratio of two #RGB or #RRGGBB colours (success criterion 1.4.3 asks 4.5 to 1 for text).
function contrast(a, b) {
  const lum = (hex) => {
    const full = hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1);
    const [r, g, bl] = full.match(/../g).map((x) => parseInt(x, 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('the card template text on gold and the small gold labels reach 4.5 to 1 in both themes', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'templates/preferences/decision-cards.html'), 'utf8');
  const kit = fs.readFileSync(path.join(repoRoot, 'templates/preferences/hide-kit.js'), 'utf8');
  const themes = { light: html.match(/:root\{([^}]*)\}/)[1], dark: html.match(/:root\[data-theme="dark"\]\{([^}]*)\}/)[1] };
  for (const [name, block] of Object.entries(themes)) {
    const token = (t) => block.match(new RegExp(`--${t}:(#[0-9A-Fa-f]{6})`))[1];
    const pairs = [
      ['button text on gold', token('on-accent'), token('accent')],
      ['small label on the page', token('accent-ink'), token('bg')],
      ['small label on a card', token('accent-ink'), token('panel')],
    ];
    for (const [what, fg, bg] of pairs) {
      assert.ok(contrast(fg, bg) >= 4.5, `${name}: ${what} ${fg} on ${bg} is ${contrast(fg, bg).toFixed(2)} to 1`);
    }
  }
  for (const [name, rule] of [['light', /^\.hk-tray \.hk-send\{background:(#\w{3,6});[^}]*color:(#\w{3,6})\}/m], ['dark', /^:root\[data-theme="dark"\] \.hk-tray \.hk-send\{background:(#\w{3,6});[^}]*color:(#\w{3,6})\}/m]]) {
    const [, bg, fg] = kit.match(rule);
    assert.ok(contrast(fg, bg) >= 4.5, `${name}: the hide tray's send button ${fg} on ${bg} is ${contrast(fg, bg).toFixed(2)} to 1`);
  }
});

test('the card template labels its note box and hides an empty waiting strip', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'templates/preferences/decision-cards.html'), 'utf8');
  assert.match(html, /<label[^>]*for="note"[^>]*>Note<\/label>\s*<textarea id="note"/, 'a visible label sits above the note box');
  // The strip is display:flex, which beats the hidden attribute unless hidden is forced.
  assert.match(html, /\[hidden\]\{display:none!important\}/);
  assert.match(html, /<div class="waiting" id="waiting" hidden>/);
});

test('a card with based ends with one "Based on" line, and a card without it renders as before', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'templates/preferences/decision-cards.html'), 'utf8');
  const helpers = html.match(/\nconst esc = .*\nconst basedOn = .*\n/);
  assert.ok(helpers, 'the page defines basedOn next to esc');
  const basedOn = vm.runInNewContext(`${helpers[0]}; basedOn`);
  assert.equal(basedOn({ based: 'the owner\'s notes & a usability study' }), '<p class="based">Based on: the owner\'s notes &amp; a usability study</p>');
  assert.equal(basedOn({}), '');
  assert.equal(basedOn({ based: '' }), '');
  // Run the page script against a small fake DOM and render real cards with and without based.
  const pageScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('function drawCard'));
  const elements = new Map();
  const element = () => ({
    innerHTML: '', textContent: '', hidden: false, disabled: false, value: '', style: {}, dataset: {},
    addEventListener() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], close() {}, showModal() {},
  });
  const document = {
    documentElement: { dataset: {} },
    getElementById: (id) => elements.get(id) || elements.set(id, element()).get(id),
    querySelector: () => null,
  };
  const page = vm.createContext({
    document, location: { pathname: '/cards.html' }, localStorage: { getItem: () => null, setItem() {} },
    window: { addEventListener() {} }, setTimeout() {}, HideKit: { attach: () => ({ refresh() {} }) },
  });
  vm.runInContext(pageScript, page);
  const render = (card) => {
    vm.runInContext('CARDS.length = 0; CARDS.push(card); index = 0; drawCard();', Object.assign(page, { card }));
    return document.getElementById('card').innerHTML.trim();
  };
  const line = '<p class="based">Based on: two interviews &amp; the logs</p>';
  const withOptions = render({ id: 'a', title: 'A', question: 'Which?', options: [['x', 'X'], ['y', 'Y']], rec: 'x', based: 'two interviews & the logs' });
  assert.ok(withOptions.endsWith(line), withOptions);
  const content = render({ id: 'b', title: 'B', body: '<p>Plan</p>', based: 'two interviews & the logs' });
  assert.ok(content.endsWith(line), content);
  const without = render({ id: 'c', title: 'C', question: 'Which?', options: [['x', 'X']] });
  assert.doesNotMatch(without, /Based on/);
  assert.ok(without.endsWith('<div class="nav"><button type="button" class="primary" id="next" disabled>Next</button></div>'), without);
  assert.doesNotMatch(render({ id: 'd', title: 'D', body: '<p>Plan</p>' }), /Based on/);
});

// Runs the card page script against a small fake DOM. storage is the page's localStorage; the
// #draft block gets 16 fake textareas, so the Lavish replay fields can be read and written.
function runCardPage(storage) {
  const html = fs.readFileSync(path.join(repoRoot, 'templates/preferences/decision-cards.html'), 'utf8');
  const pageScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('function drawCard'));
  const fields = Array.from({ length: 16 }, () => ({ value: '', events: 0, dispatchEvent() { this.events += 1; } }));
  const elements = new Map();
  const element = (id) => ({
    innerHTML: '', textContent: '', hidden: false, disabled: false, value: '', style: {}, dataset: {},
    addEventListener() {}, setAttribute() {}, querySelector: () => null, close() {}, showModal() {},
    querySelectorAll: (sel) => (id === 'draft' && sel === 'textarea' ? fields : []),
  });
  const document = {
    documentElement: { dataset: {} },
    getElementById: (id) => elements.get(id) || elements.set(id, element(id)).get(id),
    querySelector: () => null,
  };
  const listeners = [];
  const page = vm.createContext({
    document, location: { pathname: '/cards.html' }, localStorage: storage, Event: class { constructor(type) { this.type = type; } },
    window: { addEventListener: (type, fn) => listeners.push([type, fn]) }, setTimeout: (fn) => fn(), HideKit: { attach: () => ({ refresh() {} }) },
  });
  vm.runInContext(pageScript, page);
  const run = (code) => vm.runInContext(code, page);
  const message = (data) => listeners.filter(([type]) => type === 'message').forEach(([, fn]) => fn({ data }));
  return { html, fields, run, message, card: () => document.getElementById('card').innerHTML };
}

function memoryStorage() {
  const map = new Map();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

test('the card template saves every pick, note and answer, restores them after a reload, and clears them on Send', () => {
  const storage = memoryStorage();
  const first = runCardPage(storage);
  assert.match(first.html, /<div id="draft" hidden data-lavish-question="decision-cards-draft">/, 'the draft rides in a field Lavish replays');
  assert.match(first.html, /\$\('card'\)\.addEventListener\('input', saveDraft\)/, 'typing saves');
  assert.match(first.html, /\$\('card'\)\.addEventListener\('change', saveDraft\)/, 'a pick saves');
  assert.match(first.html, /if \(window\.lavish\) clearDraft\(\);/, 'Send clears the draft');
  // One answered card, then a pick and a note on the next card.
  first.run(`answers.push({ id: 'layout', title: 'Report layout', value: 'sections', label: 'A section per area', note: 'kept' }); index = 1; shown = { chart: 'table' }; saveDraft();`);
  const key = 'decision-cards-draft:/cards.html';
  assert.ok(storage.map.has(key), 'saved to localStorage under the page path');
  assert.equal(first.fields.map((f) => f.value).join(''), storage.map.get(key), 'the same draft sits in the Lavish fields');
  assert.ok(first.fields[0].events > 0, 'the fields announce the change to Lavish');

  // A reload: a fresh page with the same storage comes back on the same card with the answer.
  const second = runCardPage(storage);
  assert.equal(second.run('index'), 1);
  assert.deepEqual(JSON.parse(JSON.stringify(second.run('answers'))), [{ id: 'layout', title: 'Report layout', value: 'sections', label: 'A section per area', note: 'kept' }]);
  assert.equal(second.run('shown.chart'), 'table');

  // Inside Lavish localStorage throws; the draft comes back from the replayed fields instead.
  const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  const lavish = runCardPage(throwing);
  assert.equal(lavish.run('index'), 0, 'nothing to restore yet');
  const saved = storage.map.get(key);
  lavish.fields.forEach((f, i) => { f.value = saved.slice(i * 1900, (i + 1) * 1900); });
  lavish.message({ type: 'lavish:restoreReviewState' });
  assert.equal(lavish.run('index'), 1);
  assert.equal(lavish.run('answers.length'), 1);

  // A draft larger than one field is split and joined again.
  lavish.run(`answers[0].note = 'x'.repeat(5000); saveDraft();`);
  assert.ok(lavish.fields[2].value.length > 0, 'a long draft spans several fields');
  lavish.run('answers.length = 0; index = 0;');
  lavish.message({ type: 'lavish:restoreReviewState' });
  assert.equal(lavish.run('answers[0].note.length'), 5000);

  // An answer for a card that is gone is dropped; Send clears both stores.
  storage.setItem(key, JSON.stringify({ at: 'chart', answers: [{ id: 'gone', value: 'x' }, { id: 'layout', value: 'one-page' }], shown: { chart: 'nope' } }));
  const third = runCardPage(storage);
  assert.deepEqual(JSON.parse(JSON.stringify(third.run('answers'))).map((a) => a.id), ['layout']);
  assert.equal(third.run('shown.chart'), undefined, 'a preview for an option that is gone is dropped');
  third.run('clearDraft()');
  assert.ok(!storage.map.has(key));
  assert.equal(third.fields.map((f) => f.value).join(''), '');
  for (const m of third.html.matchAll(/localStorage\.(?:getItem|setItem|removeItem)/g)) {
    assert.match(third.html.slice(Math.max(0, m.index - 80), m.index), /try\s*\{[^}]*$/, 'storage access is wrapped in try/catch');
  }
});

test('every card but the first, and the recap, has Back, which returns with the pick and note filled in', () => {
  const page = runCardPage(memoryStorage());
  page.run(`CARDS.length = 0; CARDS.push(
    { id: 'a', title: 'A', question: 'A?', options: [['x', 'X'], ['y', 'Y']] },
    { id: 'info', title: 'Info', body: '<p>Read</p>' },
    { id: 'b', title: 'B', question: 'B?', options: [['p', 'P'], ['q', 'Q']] });
    index = 0; answers.length = 0; pending = {}; drawCard();`);
  assert.doesNotMatch(page.card(), /id="back"/, 'the first card has no Back');
  page.run('index = 1; drawCard();');
  assert.match(page.card(), /<div class="nav"><button type="button" class="secondary" id="back">Back<\/button><button type="button" class="primary" id="next">Next<\/button><\/div>/, 'a content card has Back beside Next');
  page.run('index = 2; drawCard();');
  assert.match(page.card(), /id="back">Back<\/button><button type="button" class="primary" id="next" disabled>Next/, 'a decision card has Back beside Next');
  page.run('index = 3; drawCard();');
  assert.match(page.card(), /id="back">Back<\/button><button type="button" class="primary" id="send">Send answers/, 'the recap has Back');
  assert.doesNotMatch(page.html, /Change the last answer/);
  // Back from the recap lands on the last card, and back again on a decision card whose
  // answer and unconfirmed pick come back; Next replaces the answer, so nothing counts twice.
  page.run(`answers.push({ id: 'a', title: 'A', value: 'y', label: 'Y', note: 'first' }, { id: 'b', title: 'B', value: 'p', label: 'P', note: '' }); index = 3; goBack();`);
  assert.equal(page.run('index'), 2);
  page.run('goBack(); goBack();');
  assert.equal(page.run('index'), 0);
  assert.equal(page.run('answers.length'), 2, 'Back keeps answers for the cards it passes');
  assert.match(page.html, /function fillCard\(c\) \{\n  const a = pending\[c\.id\] \|\| answers\.find\(\(x\) => x\.id === c\.id\);/, 'a card is filled from its unconfirmed pick, else its answer');
  assert.match(page.html, /if \(old >= 0\) answers\.splice\(old, 1\);/);
  // Unconfirmed picks are part of the saved draft, so Back and a reload agree.
  page.run(`index = 2; drawCard(); document.getElementById('note').value = 'half typed'; saveDraft();`);
  const draft = JSON.parse(page.fields.map((f) => f.value).join(''));
  assert.equal(draft.pending.b.note, 'half typed');
  assert.equal(draft.at, 'b');
});

test('the card page counts decisions made, keeps the picture at its own height, and groups the recap by the recommendation', () => {
  const page = runCardPage(memoryStorage());
  const count = () => page.run(`document.getElementById('count').textContent`);
  page.run(`CARDS.length = 0; CARDS.push(
    { id: 'a', title: 'A', question: 'A?', options: [['x', 'X'], ['y', 'Y']], rec: 'x' },
    { id: 'info', title: 'Info', body: '<p>Read</p>' },
    { id: 'b', title: 'B', question: 'B?', options: [['p', 'P'], ['q', 'Q']], rec: 'p' },
    { id: 'c', title: 'C', question: 'C?', options: [['m', 'M'], ['n', 'N']] });
    index = 2; answers.length = 0; pending = {}; drawCard();`);
  assert.equal(count(), '0 of 3 decided', 'the third card with nothing answered counts no decisions');
  page.run(`answers.push({ id: 'a', title: 'A', value: 'y', label: 'Y', note: '' }, { id: 'b', title: 'B', value: 'p', label: 'P', note: '' }, { id: 'c', title: 'C', value: 'm', label: 'M', note: '' }); index = 4; drawCard();`);
  assert.equal(count(), '3 of 3 decided');
  assert.equal(page.run(`document.getElementById('fill').style.width`), '100%');
  assert.match(page.card(), /Not the recommendation \(1\)<\/h3><ul class="recap"><li><b>A:<\/b> Y<\/li><\/ul><h3[^>]*>As recommended \(1\)<\/h3><ul class="recap"><li><b>B:<\/b> P<\/li><\/ul><h3[^>]*>No recommendation \(1\)<\/h3><ul class="recap"><li><b>C:<\/b> M<\/li>/);
  assert.match(page.html, /\.main\{[^}]*align-items:start/, 'the picture frame does not stretch to the card beside it');
});

test('the card template is light by default with a guarded dark switch', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'templates/preferences/decision-cards.html'), 'utf8');
  assert.doesNotMatch(html, /prefers-color-scheme\s*:\s*dark/, 'the browser dark setting is not followed');
  assert.match(html, /:root\[data-theme="dark"\]/);
  assert.match(html, /<button[^>]*id="theme"[^>]*aria-pressed="false"[^>]*aria-label="Dark mode"/);
  assert.match(html, /setAttribute\('aria-pressed'/);
  // Every storage call sits inside a try block, and the theme is set before the stylesheet paints.
  const calls = html.match(/localStorage\.(getItem|setItem)/g) || [];
  assert.ok(calls.length >= 2, 'the choice is read and written');
  for (const m of html.matchAll(/localStorage\.(?:getItem|setItem)/g)) {
    assert.match(html.slice(Math.max(0, m.index - 80), m.index), /try\s*\{[^}]*$/, 'storage access is wrapped in try/catch');
  }
  assert.ok(html.indexOf('localStorage.getItem') < html.indexOf('<style>'), 'theme is applied before first paint');
});

// A private rules file with all five headings, an unknown one, a title and a comment.
const PRIVATE = [
  '# My own rules',
  'Intro text before the first heading is not used.',
  '<!-- a note to myself -->',
  '## Everywhere',
  '- Everywhere rule one.',
  '- Everywhere rule two,',
  '  continued on the next line.',
  '## sessions',
  'Sessions rule as a paragraph.',
  '',
  'Another sessions paragraph.',
  '## Workers',
  '1. Workers rule.',
  '## Second mates',
  '* Second mates rule.',
  '## Reviewer',
  '- Reviewer rule.',
  '## Hobbies',
  '- Hobby rule.',
].join('\n');

test('the private rules file splits into its five headings, and an unknown heading is reported', () => {
  const { rules, unknown } = parsePrivateRules(PRIVATE);
  assert.deepEqual(rules.everywhere, ['Everywhere rule one.', 'Everywhere rule two, continued on the next line.']);
  assert.deepEqual(rules.sessions, ['Sessions rule as a paragraph.', 'Another sessions paragraph.']);
  assert.deepEqual(rules.workers, ['Workers rule.']);
  assert.deepEqual(rules['second mates'], ['Second mates rule.']);
  assert.deepEqual(rules.reviewer, ['Reviewer rule.']);
  assert.deepEqual(unknown, ['Hobbies']);
  const all = Object.values(rules).flat().join('\n');
  assert.doesNotMatch(all, /Intro text|a note to myself|Hobby rule|My own rules/);
  assert.deepEqual(parsePrivateRules('').unknown, []);
});

test('private Everywhere and Sessions lines close the rules file; the other headings stay out of it', async () => {
  const { rules } = parsePrivateRules(PRIVATE);
  const ctx = await answer();
  const text = renderPreferences((key) => ctx.get(key), { cardsPath: CARDS, privateRules: rules });
  const own = sectionOf(text, 'Private rules');
  for (const line of ['Everywhere rule one.', 'Sessions rule as a paragraph.', 'Another sessions paragraph.']) assert.ok(own.includes(`- ${line}`), line);
  assert.doesNotMatch(text, /Workers rule|Second mates rule|Reviewer rule/);
  assert.ok(text.trimEnd().endsWith('- Another sessions paragraph.'), 'the private section comes last');
  assert.doesNotMatch(await render(), /## Private rules/, 'no file, no section');
});

test('the worker brief include gains the helper model, build rules, the principle checker and private Workers lines', async () => {
  const { rules } = parsePrivateRules(PRIVATE);
  const ctx = await answer({ PREFS_TARGETS: 'claude,firstmate', PREFS_TEST_FIRST: 'yes', PREFS_GLOSSARY_ADR: 'yes', PREFS_DELEGATE_RETRIEVAL: 'agy', PREFS_DELEGATE_MODEL: 'example-model' });
  assert.equal(ctx.get('PREFS_PRINCIPLE_CHECKS'), true, 'the checker line is on by default');
  const checker = path.join(os.tmpdir(), 'skills', 'workflow-playbook', 'principles', 'bin', 'principle-check.mjs');
  const text = renderBriefInclude((key) => ctx.get(key), { checkerPath: checker, privateRules: rules });
  const order = ['## Helper models', '`agy --model example-model`', '## Building', 'test-first at the seams', 'GLOSSARY.md', '## Principle checks', `node ${checker} <its files or folder>`, '--phone', 'a fresh reviewer that did not build it', '"Reviewer brief"', '## Private rules', '- Everywhere rule one.', '- Workers rule.'];
  let at = -1;
  for (const part of order) {
    const i = text.indexOf(part);
    assert.ok(i > at, `"${part}" missing or out of order`);
    at = i;
  }
  assert.doesNotMatch(text, /Sessions rule|Second mates rule|Reviewer rule|## Writing style/);
  assert.doesNotMatch(text, /Delivery contract: mode=/);
  // The checker line needs both the answer and an installed checker.
  assert.doesNotMatch(renderBriefInclude((key) => ctx.get(key)), /Principle checks|fresh reviewer/);
  assert.doesNotMatch(renderBriefInclude((key) => (key === 'PREFS_PRINCIPLE_CHECKS' ? false : ctx.get(key)), { checkerPath: checker }), /Principle checks|fresh reviewer/);
  assert.match(renderBriefInclude((key) => ctx.get(key), { checkerPath: '/a b/principle-check.mjs' }), /node "\/a b\/principle-check\.mjs"/, 'a path with a space is quoted');
});

test('the shared second-mate file carries the Everywhere and Second mates lines under a main-authoritative header, and only when there are any', () => {
  const { rules } = parsePrivateRules(PRIVATE);
  const text = renderCaptainShared(rules);
  assert.match(text, /^# Shared captain preferences\n/);
  assert.match(text, /<!-- memory tiers: see the stow skill -->/);
  assert.match(text, /Main-authoritative/);
  assert.match(text, /read-only copy\. Do not edit it in a second-mate home\./);
  assert.match(text, /- Everywhere rule one\.\n/);
  assert.match(text, /- Second mates rule\.\n$/);
  assert.doesNotMatch(text, /Sessions rule|Workers rule|Reviewer rule/);
  assert.equal(renderCaptainShared(null), '');
  assert.equal(renderCaptainShared(parsePrivateRules('## Workers\n- only for workers').rules), '');
});

test('a private rules path inside this clone is refused', async () => {
  await assert.rejects(answer({ PREFS_PRIVATE_RULES: path.join(repoRoot, 'local', 'private-rules.md') }), /inside this clone/);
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

// Runs the module for real into a temporary home, as the throwaway HOME install test would.
async function installInto(home, given, values = {}) {
  const answers = new Map(Object.entries({ PREFS_TARGETS: 'claude,firstmate', PREFS_DECISIONS: 'chat', ...given }));
  const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun: false, interactive: false, answers, prompter: null, repoRoot });
  ctx.beginModule('preferences');
  for (const q of preferences.questions) if (!q.when || q.when(ctx)) await ctx.ask(q);
  // Answers of the firstmate and skills modules, which run before this one.
  Object.assign(ctx.values, { FIRSTMATE_HOME: path.join(home, 'fm'), SKILLS: ['workflow-playbook'] }, values);
  const out = await capture(() => preferences.install(ctx));
  return { out, ctx };
}

test('a real run writes the private lines into all three files, warns about an unknown heading, and a second run changes nothing', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const file = path.join(home, 'private-rules.md');
    fs.writeFileSync(file, PRIVATE);
    const { out, ctx } = await installInto(home, { PREFS_PRIVATE_RULES: file });
    assert.match(out, /unknown heading "Hobbies"; its lines are not used/);
    assert.deepEqual(ctx.record.warnings.length, 1);
    assert.equal(ctx.record.failures.length, 0, out);
    const prefs = fs.readFileSync(path.join(home, '.claude', 'rules', 'working-preferences.md'), 'utf8');
    assert.match(prefs, /- Sessions rule as a paragraph\./);
    const captain = fs.readFileSync(path.join(home, 'fm', 'data', 'captain.md'), 'utf8');
    assert.match(captain, /- Another sessions paragraph\.\n$/, 'the private lines close captain.md too');
    for (const name of Object.keys(PREFERENCE_SKILLS)) {
      const skill = fs.readFileSync(path.join(home, '.claude', 'skills', name, 'SKILL.md'), 'utf8');
      assert.match(prefs, new RegExp(`^- ${name}: `, 'm'), `the core file points to ${name}`);
      // captain.md holds every skill's rules, so Firstmate needs no skills.
      for (const line of skill.split('\n').filter((l) => l.startsWith('- '))) assert.ok(captain.includes(line), line);
      assert.doesNotMatch(skill, /Sessions rule|Everywhere rule/, 'private lines stay in the core file');
    }
    const brief = fs.readFileSync(path.join(home, 'fm', 'config', 'brief-include.md'), 'utf8');
    assert.match(brief, /- Workers rule\./);
    assert.ok(brief.includes(path.join(home, '.claude', 'skills', 'workflow-playbook', 'principles', 'bin', 'principle-check.mjs')), 'the brief names the installed checker');
    assert.match(fs.readFileSync(path.join(home, 'fm', 'data', 'captain-shared.md'), 'utf8'), /- Second mates rule\./);
    const again = (await installInto(home, { PREFS_PRIVATE_RULES: file })).out;
    // The rules check, the core file, captain.md, the brief, captain-shared.md and the skills.
    assert.equal((again.match(/is already up to date/g) || []).length, 5 + Object.keys(PREFERENCE_SKILLS).length, again);
    assert.doesNotMatch(again, /wrote|created/i);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a second unattended run with a changed answer refreshes the files this setup wrote and keeps a hand-edited one', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const given = { PREFS_PRIVATE_RULES: path.join(home, 'missing.md') };
    const prefsFile = path.join(home, '.claude', 'rules', 'working-preferences.md');
    const captain = path.join(home, 'fm', 'data', 'captain.md');
    const brief = path.join(home, 'fm', 'config', 'brief-include.md');
    await installInto(home, { ...given, PREFS_KUN: 'no' });
    for (const f of [prefsFile, captain, brief]) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /At the start of real work \(/, f);

    const { out } = await installInto(home, { ...given, PREFS_KUN: 'yes' });
    assert.doesNotMatch(out, /left untouched/, out);
    for (const f of [prefsFile, captain, brief]) assert.match(fs.readFileSync(f, 'utf8'), /At the start of real work \(/, f);

    // A file edited by hand since is never replaced silently.
    const edited = `${fs.readFileSync(prefsFile, 'utf8')}- My own line.\n`;
    fs.writeFileSync(prefsFile, edited);
    const third = await installInto(home, { ...given, PREFS_KUN: 'no' });
    assert.equal(fs.readFileSync(prefsFile, 'utf8'), edited);
    assert.match(third.out, /working-preferences\.md exists with different content.*left untouched/);
    assert.doesNotMatch(fs.readFileSync(captain, 'utf8'), /At the start of real work \(/);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the generated block goes after the home lines once, replaces only itself, and refuses a broken marker', () => {
  const own = '## Our own rule\n\n- Keep this.\n';
  const first = mergeBriefBlock(own, '## Building\n\n- One.\n');
  assert.ok(first.startsWith(own), first);
  assert.ok(first.endsWith(`${BRIEF_BLOCK_END}\n`), first);
  const after = `${first}\n- Added later by hand.\n`;
  const second = mergeBriefBlock(after, '## Building\n\n- Two.\n');
  assert.equal(second, after.replace('- One.', '- Two.'));
  assert.equal(mergeBriefBlock(second, '## Building\n\n- Two.\n'), second);
  assert.equal(mergeBriefBlock('', '- Only.\n'), `${BRIEF_BLOCK_START}\n\n- Only.\n\n${BRIEF_BLOCK_END}\n`);
  assert.throws(() => mergeBriefBlock(`${BRIEF_BLOCK_START}\n- no end\n`, '- x\n'), /missing or misplaced marker/);
});

test('a home file without markers that holds a copy of the generated sections gets them once, not twice', () => {
  // A new second-mate home can start from a copy of the main home's file, which has no markers.
  const copy = '## Our own rule\n\n- Keep this.\n\n## Helper models\n\n- Use the old model.\n\n## Building\n\n- Old build line.\n';
  const brief = '## Helper models\n\n- Use the new model.\n\n## Building\n\n- New build line.\n';
  const merged = mergeBriefBlock(copy, brief);
  assert.equal(merged.match(/^## Helper models$/gm).length, 1, merged);
  assert.equal(merged.match(/^## Building$/gm).length, 1, merged);
  assert.ok(!merged.includes('old model') && !merged.includes('Old build line'), merged);
  assert.ok(merged.startsWith('## Our own rule\n\n- Keep this.\n'), merged);
  assert.equal(merged, `## Our own rule\n\n- Keep this.\n\n${BRIEF_BLOCK_START}\n\n${brief.trimEnd()}\n\n${BRIEF_BLOCK_END}\n`);
  assert.equal(mergeBriefBlock(merged, brief), merged);
  // A heading that only shares the first words with a generated one is a topic of its own and stays.
  const other = '## Helper models for drafting\n\n- Ours.\n';
  assert.ok(mergeBriefBlock(other, brief).startsWith(other), mergeBriefBlock(other, brief));
  assert.deepEqual(briefCopies(other, brief), []);
});

test('a hand-written section on a generated topic goes, so a worker brief carries one helper rule, not two that disagree', () => {
  const brief = '## Helper models\n\n- Hand bulk reads to `agy --model gemini-4-hydrogen-medium`.\n';
  const own = '## House style\n\n- Keep this.\n\n## Helper models (our quota rule, 2026-10-11)\n\n1. Use `agy --model gemini-4-hydrogen-medium`.\n2. Use the reader.\n\n';
  const stale = '## Helper models\n\n- Hand bulk reads to `agy --model gemini-3.8-flash-medium`.\n';
  // A home with its own variant above the block, and a stale unmarked copy of the main home's file below it.
  const current = `${own}${BRIEF_BLOCK_START}\n\n${stale}\n${BRIEF_BLOCK_END}\n\n${stale}`;
  assert.deepEqual(briefCopies(current, brief), ['## Helper models (our quota rule, 2026-10-11)', '## Helper models']);
  const merged = mergeBriefBlock(current, brief);
  assert.equal(merged.match(/^## Helper models/gm).length, 1, merged);
  assert.doesNotMatch(merged, /flash-medium|our quota rule|Use the reader/);
  assert.equal(merged, `## House style\n\n- Keep this.\n\n${BRIEF_BLOCK_START}\n\n${brief.trimEnd()}\n\n${BRIEF_BLOCK_END}\n`);
  assert.equal(mergeBriefBlock(merged, brief), merged);
  assert.deepEqual(briefCopies(merged, brief), []);
});

// Firstmate's memory files: the first mate and /stow add the person's own rulings to them by hand.
test('lines added by hand to captain.md and captain-shared.md survive a re-run and an update that changes the templates', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    // A clone of its own, so the update can change what the templates write.
    const clone = path.join(home, 'clone');
    for (const part of ['lib', 'modules', 'scripts', 'templates']) fs.cpSync(path.join(repoRoot, part), path.join(clone, part), { recursive: true });
    const privateFile = path.join(home, 'private-rules.md');
    fs.writeFileSync(privateFile, '## Everywhere\n- A private rule.\n');
    const fm = path.join(home, 'fm');
    const answers = path.join(home, 'answers.env');
    fs.writeFileSync(answers, ['PREFS_TARGETS=claude,firstmate', `FIRSTMATE_HOME=${fm}`, `PREFS_PRIVATE_RULES=${privateFile}`, 'PREFS_ISSUES=yes', 'PREFS_TASTE_PRESET=yes', 'SETUP_OVERLAY=', ''].join('\n'));
    const install = () => {
      const r = spawnSync(process.execPath, [path.join(clone, 'lib', 'installer.mjs'), '--yes', '--modules', 'preferences', '--answers', answers], { encoding: 'utf8', env: { ...process.env, HOME: home } });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return r.stdout;
    };
    const files = ['captain.md', 'captain-shared.md'].map((f) => path.join(fm, 'data', f));
    const core = path.join(home, '.claude', 'rules', 'working-preferences.md');
    const own = '\n### Finished work goes to GitHub in the same step (dated ruling)\n- The words of the person themselves.\n';

    install();
    const shipped = files.map((f) => fs.readFileSync(f, 'utf8'));
    for (const f of files) fs.appendFileSync(f, own);
    const edited = files.map((f) => fs.readFileSync(f, 'utf8'));
    const kept = (out) => {
      files.forEach((f, i) => {
        assert.equal(fs.readFileSync(f, 'utf8'), edited[i], `${f} is exactly as the person left it`);
        assert.ok(out.includes(`${f} exists with different content (a local edit, not a version this setup shipped); left untouched`), out);
      });
    };
    kept(install());

    // The update: a new sentence in the taste preset, in the shared file's own text and in the private rules.
    const change = (file, from, to) => {
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(text.includes(from), `${file} has "${from}"`);
      fs.writeFileSync(file, text.replace(from, to));
    };
    change(path.join(clone, 'templates', 'preferences', 'taste-preset.md'), '\n- ', '\n- A new template line.\n- ');
    change(path.join(clone, 'modules', 'preferences', 'render.mjs'), '# Shared captain preferences', '# Shared captain preferences, renamed');
    kept(install());
    assert.match(fs.readFileSync(core, 'utf8'), /A new template line\./, 'the update did reach a file nobody edited');

    // The same update does replace the two files while they are only what the setup shipped.
    files.forEach((f, i) => fs.writeFileSync(f, shipped[i]));
    install();
    assert.match(fs.readFileSync(files[0], 'utf8'), /A new template line\./);
    assert.match(fs.readFileSync(files[1], 'utf8'), /^# Shared captain preferences, renamed/);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('every local second-mate home in the registry gets the worker lines as a block around its own lines', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const mate = path.join(home, 'homes', 'mate-a');
    const fresh = path.join(home, 'homes', 'mate-b');
    const notHome = path.join(home, 'homes', 'not-a-home');
    for (const dir of [mate, fresh]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, '.fm-secondmate-home'), '');
    }
    fs.mkdirSync(notHome, { recursive: true });
    const own = '## Our house style\n\n- A line this home wrote.\n';
    fs.mkdirSync(path.join(mate, 'config'));
    fs.writeFileSync(path.join(mate, 'config', 'brief-include.md'), own);
    fs.mkdirSync(path.join(home, 'fm', 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'fm', 'data', 'secondmates.md'),
      [
        `- mate-a - one domain (home: ${mate}; scope: a; projects: a; added 2026-01-01)`,
        `- mate-b - another domain (home: ${fresh}; scope: b; projects: b; added 2026-01-01)`,
        `- stray - no marker file (home: ${notHome}; scope: c; projects: c; added 2026-01-01)`,
        '- far - another machine (host: example; root: /srv; home: /srv/far; scope: d; projects: d; added 2026-01-01)',
        '',
      ].join('\n'),
    );
    const given = { PREFS_PRIVATE_RULES: path.join(home, 'missing.md'), PREFS_KUN: 'yes', PREFS_PRINCIPLE_CHECKS: 'yes' };
    const { out, ctx } = await installInto(home, given);
    assert.equal(ctx.record.failures.length, 0, out);
    const checker = path.join(home, '.claude', 'skills', 'workflow-playbook', 'principles', 'bin', 'principle-check.mjs');
    const main = fs.readFileSync(path.join(home, 'fm', 'config', 'brief-include.md'), 'utf8');
    for (const dir of [mate, fresh]) {
      const brief = fs.readFileSync(path.join(dir, 'config', 'brief-include.md'), 'utf8');
      assert.ok(brief.includes(main.trimEnd()), `${dir} carries the main home's lines`);
      assert.ok(brief.includes(checker), `${dir} names the principle checker`);
      assert.match(brief, /At the start of real work \(/, dir);
    }
    assert.ok(fs.readFileSync(path.join(mate, 'config', 'brief-include.md'), 'utf8').startsWith(own), 'the home keeps its own lines');
    assert.match(out, /not-a-home is not a second-mate home/);
    assert.ok(!fs.existsSync(path.join(notHome, 'config')));

    // A changed answer replaces only the block, and a second identical run changes nothing.
    await installInto(home, { ...given, PREFS_KUN: 'no' });
    const changed = fs.readFileSync(path.join(mate, 'config', 'brief-include.md'), 'utf8');
    assert.ok(changed.startsWith(own), changed);
    assert.doesNotMatch(changed, /At the start of real work \(/);
    assert.equal(changed.split(BRIEF_BLOCK_START).length, 2, 'one block only');
    const again = (await installInto(home, { ...given, PREFS_KUN: 'no' })).out;
    assert.match(again, new RegExp(`${path.join(mate, 'config', 'brief-include.md').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is already up to date`));
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a dry run lists every second-mate home include it would write', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const mate = path.join(home, 'homes', 'mate-a');
    fs.mkdirSync(mate, { recursive: true });
    fs.writeFileSync(path.join(mate, '.fm-secondmate-home'), '');
    fs.mkdirSync(path.join(home, 'fm', 'data'), { recursive: true });
    fs.writeFileSync(path.join(home, 'fm', 'data', 'secondmates.md'), `- mate-a - one domain (home: ${mate}; scope: a; projects: a; added 2026-01-01)\n`);
    const answers = new Map(Object.entries({ PREFS_TARGETS: 'firstmate', PREFS_DECISIONS: 'chat', FIRSTMATE_HOME: path.join(home, 'fm'), PREFS_PRIVATE_RULES: path.join(home, 'missing.md') }));
    const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun: true, interactive: false, answers, prompter: null, repoRoot });
    ctx.beginModule('preferences');
    for (const q of preferences.questions) if (!q.when || q.when(ctx)) await ctx.ask(q);
    const out = await capture(() => preferences.install(ctx));
    assert.ok(out.includes(`would write ${path.join(mate, 'config', 'brief-include.md')}`), out);
    assert.ok(!fs.existsSync(path.join(mate, 'config')), 'a dry run writes nothing');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('without the firstmate module in the run, the saved Firstmate home is used, not ~/firstmate',{ skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const saved = path.join(home, '.fm-home');
    // The checker an earlier run installed, so the brief has a line without SKILLS in this run.
    const checker = path.join(home, '.claude', 'skills', 'workflow-playbook', 'principles', 'bin', 'principle-check.mjs');
    fs.mkdirSync(path.dirname(checker), { recursive: true });
    fs.writeFileSync(checker, '');
    const answers = new Map(Object.entries({ PREFS_TARGETS: 'claude,firstmate', PREFS_DECISIONS: 'chat', FIRSTMATE_HOME: saved, PREFS_PRIVATE_RULES: path.join(home, 'missing.md') }));
    const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun: false, interactive: false, answers, prompter: null, repoRoot });
    ctx.beginModule('preferences');
    for (const q of preferences.questions) if (!q.when || q.when(ctx)) await ctx.ask(q);
    const out = await capture(() => preferences.install(ctx));
    assert.equal(ctx.record.failures.length, 0, out);
    assert.ok(fs.existsSync(path.join(saved, 'data', 'captain.md')), out);
    assert.ok(fs.readFileSync(path.join(saved, 'config', 'brief-include.md'), 'utf8').includes(checker), out);
    assert.ok(!fs.existsSync(path.join(home, 'firstmate')), 'nothing lands in ~/firstmate');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('with no private rules file, nothing extra is written and no shared second-mate file appears', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const { out } = await installInto(home, { PREFS_PRIVATE_RULES: path.join(home, 'missing.md') });
    assert.match(out, /no private rules file at .*missing\.md; nothing extra written/);
    assert.doesNotMatch(fs.readFileSync(path.join(home, '.claude', 'rules', 'working-preferences.md'), 'utf8'), /## Private rules/);
    assert.ok(!fs.existsSync(path.join(home, 'fm', 'data', 'captain-shared.md')));
    assert.doesNotMatch(fs.readFileSync(path.join(home, 'fm', 'config', 'brief-include.md'), 'utf8'), /## Private rules/);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the taste preset is off by default, so the recommended set writes none of it', async () => {
  const ctx = await answer();
  assert.equal(ctx.get('PREFS_TASTE_PRESET'), false);
  assert.equal(preferences.questions.find((q) => q.key === 'PREFS_TASTE_PRESET').useDefault(ctx), true, 'not asked unless the user goes through each preference');
  assert.doesNotMatch(await render(), /## Taste preset/);
});

test('the taste preset ships generic rules that no preference question already writes', async () => {
  const text = fs.readFileSync(path.join(repoRoot, 'templates', 'preferences', 'taste-preset.md'), 'utf8');
  const { rules, unknown } = parsePrivateRules(text);
  assert.deepEqual(unknown, []);
  assert.ok(rules.everywhere.length && rules.sessions.length, 'it has screen taste and review habits');
  assert.equal(rules.workers.length + rules['second mates'].length + rules.reviewer.length, 0);
  assert.doesNotMatch(text, /—|@|~\/|\/home\/|\b(19|20)\d\d\b/, 'no em dashes, addresses, paths or years');
  const yesToAll = Object.fromEntries(preferences.questions.filter((q) => q.type === 'confirm').map((q) => [q.key, 'yes']));
  const written = (await render({ ...yesToAll, PREFS_TASTE_PRESET: 'no' })).split('\n').map((l) => l.replace(/^- /, ''));
  for (const line of [...rules.everywhere, ...rules.sessions]) assert.ok(!written.includes(line), `already written: ${line}`);
});

test('turning the taste preset on writes its rules into the rules file and its Everywhere lines into worker briefs', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const { rules } = parsePrivateRules(fs.readFileSync(path.join(repoRoot, 'templates', 'preferences', 'taste-preset.md'), 'utf8'));
    const { out, ctx } = await installInto(home, { PREFS_TASTE_PRESET: 'yes', PREFS_PRIVATE_RULES: path.join(home, 'missing.md') });
    assert.equal(ctx.record.failures.length, 0, out);
    assert.match(out, new RegExp(`taste preset: ${rules.everywhere.length + rules.sessions.length} rules added`));
    const prefs = fs.readFileSync(path.join(home, '.claude', 'rules', 'working-preferences.md'), 'utf8');
    const taste = sectionOf(prefs, 'Taste preset');
    for (const line of [...rules.everywhere, ...rules.sessions]) assert.ok(taste.includes(`- ${line}`), line);
    assert.ok(fs.readFileSync(path.join(home, 'fm', 'data', 'captain.md'), 'utf8').includes(taste.trimEnd()), 'captain.md has the same taste section');
    const brief = sectionOf(fs.readFileSync(path.join(home, 'fm', 'config', 'brief-include.md'), 'utf8'), 'Taste preset');
    for (const line of rules.everywhere) assert.ok(brief.includes(`- ${line}`), line);
    for (const line of rules.sessions) assert.ok(!brief.includes(line), `a session habit stays out of worker briefs: ${line}`);
    assert.ok(!fs.existsSync(path.join(home, 'fm', 'data', 'captain-shared.md')), 'second mates read captain.md through the main home, not a shared copy');
    const off = (await installInto(home, { PREFS_PRIVATE_RULES: path.join(home, 'missing.md') })).out;
    assert.doesNotMatch(off, /taste preset/);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// The hide tray (templates/preferences/hide-kit.js): its own file, inlined in the card template.
const KIT = path.join(repoRoot, 'templates/preferences/hide-kit.js');

test('the hide tray script is valid JavaScript, faint by default, and safe to inline', () => {
  const r = spawnSync(process.execPath, ['--check', KIT], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const kit = fs.readFileSync(KIT, 'utf8');
  assert.match(kit, /const mode = opts\.mode \|\| 'ghost';/, 'hidden parts stay faint unless a page asks otherwise');
  assert.match(kit, /\[data-hk-hidden="ghost"\]\{opacity:\.18!important;outline:2px dashed/);
  assert.match(kit, /tag: 'hide-list'/);
  assert.match(kit, /setAttribute\('data-lavish-ui', ''\)/, 'Lavish leaves the tray out of annotation and snapshots');
  // Lavish inserts its own script at the first closing body tag, even inside a comment, and a
  // closing script tag would end the inlined block early.
  assert.doesNotMatch(kit, /<\/?(body|head|script)\b/i);
});

test('the card template carries an exact copy of the hide tray, docked under the canvas', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'templates/preferences/decision-cards.html'), 'utf8');
  const m = html.match(/\/\/ HIDE-KIT START \(a copy of hide-kit\.js\)\n([\s\S]*?)\/\/ HIDE-KIT END\n/);
  assert.ok(m, 'the inlined block is marked');
  assert.equal(m[1], fs.readFileSync(KIT, 'utf8'), 'the inlined copy matches templates/preferences/hide-kit.js');
  assert.match(html, /<div class="hide-slot" id="hide-slot"><\/div>/);
  assert.match(html, /HideKit\.attach\(\$\('canvas'\), \{\s*trayParent: \$\('hide-slot'\)/);
  assert.match(html, /hideKit\.refresh\(\);\n\}/, 'a redrawn canvas gets its hidden parts back');
});

test('the review-page rules tell every prototype, slide or doc page to carry the hide tray', () => {
  const text = renderPreferenceSkills((key) => ({ PREFS_DECISIONS: 'both' })[key], { cardsPath: CARDS, hideKitPath: '/x/hide-kit.js' })['review-pages'];
  assert.match(sectionOf(text, 'Building the page'), /Every Lavish prototype, slide or doc page carries the hide tray[^\n]*`\/x\/hide-kit\.js`[^\n]*`HideKit\.attach\(document\.body\)`/);
  const get = (key) => ({ PREFS_DECISIONS: 'tool' })[key];
  const none = [renderPreferences(get, { cardsPath: null, hideKitPath: null }), ...Object.values(renderPreferenceSkills(get, { cardsPath: null, hideKitPath: null }))].join('\n');
  assert.doesNotMatch(none, /hide tray/);
});

test('a dry run plans the card template, the hide tray script and the five preference skills', { skip: process.platform === 'win32' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-kit-'));
  try {
    const answers = path.join(home, 'answers.env');
    fs.writeFileSync(answers, 'MODULES=preferences\nPREFS_TARGETS=claude\nPREFS_DECISIONS=both\n');
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', 'linux', '--answers', answers], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), NO_COLOR: '1' },
      stdin: 'ignore',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const dir = path.join(home, '.config', 'ai-workstation-setup');
    assert.ok(r.stdout.includes(`would write ${path.join(dir, 'decision-cards.html')}`), r.stdout);
    assert.ok(r.stdout.includes(`would write ${path.join(dir, 'hide-kit.js')}`), r.stdout);
    assert.ok(r.stdout.includes(`would write ${path.join(dir, 'comment-cards.html')}`), r.stdout);
    assert.ok(r.stdout.includes(`would write ${path.join(dir, 'review-pages.mjs')}`), r.stdout);
    assert.ok(r.stdout.includes(`would write ${path.join(dir, 'rules-check.mjs')}`), r.stdout);
    for (const name of Object.keys(PREFERENCE_SKILLS)) {
      assert.ok(r.stdout.includes(`would write ${path.join(home, '.claude', 'skills', name, 'SKILL.md')}`), `${name}: ${r.stdout}`);
    }
    assert.ok(!fs.existsSync(dir) && !fs.existsSync(path.join(home, '.claude')), 'a dry run writes nothing');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a real run writes the hide tray script next to the card template', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-kit-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const { ctx } = await installInto(home, { PREFS_TARGETS: 'claude', PREFS_DECISIONS: 'both' });
    assert.equal(ctx.record.failures.length, 0);
    const dir = path.join(home, '.config', 'ai-workstation-setup');
    assert.equal(fs.readFileSync(path.join(dir, 'hide-kit.js'), 'utf8'), fs.readFileSync(KIT, 'utf8'));
    assert.match(fs.readFileSync(path.join(dir, 'decision-cards.html'), 'utf8'), /HIDE-KIT START/);
    assert.equal(fs.readFileSync(path.join(dir, 'comment-cards.html'), 'utf8'), fs.readFileSync(COMMENT_CARDS, 'utf8'));
    const starts = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart.flatMap((m) => m.hooks.map((h) => h.command));
    assert.deepEqual(starts, [`node "${path.join(dir, 'review-pages.mjs')}" --count`], 'sessions start with the review-page count');
    assert.match(fs.readFileSync(path.join(home, '.claude', 'skills', 'review-pages', 'SKILL.md'), 'utf8'), new RegExp(`comment-card template at \`${path.join(dir, 'comment-cards.html').replace(/[.\\]/g, '\\$&')}\``));
    assert.match(fs.readFileSync(path.join(home, '.claude', 'skills', 'review-pages', 'SKILL.md'), 'utf8'), new RegExp(`Paste \`${path.join(dir, 'hide-kit.js').replace(/[.\\]/g, '\\$&')}\``));
    assert.equal(fs.readFileSync(path.join(dir, 'review-pages.mjs'), 'utf8'), fs.readFileSync(REVIEW_CHECK, 'utf8'));
    assert.ok(fs.readFileSync(path.join(home, '.claude', 'skills', 'review-pages', 'SKILL.md'), 'utf8').includes(`Run \`node ${path.join(dir, 'review-pages.mjs')}\` before calling any review page open`));
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// The bug: the review-page count hook was matched by file name alone, so a hook of the person's own
// that runs another review-pages.mjs was replaced. A copy from another home is still replaced.
test("the review-page count hook replaces its copy from another home and keeps the person's own review-pages.mjs hook", { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-hook-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const own = { hooks: [{ type: 'command', command: 'node "/opt/mine/review-pages.mjs" --count' }] };
    const restored = { hooks: [{ type: 'command', command: 'node "/home/olduser/.config/ai-workstation-setup/review-pages.mjs" --count' }] };
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [own, restored] } }));
    const count = { hooks: [{ type: 'command', command: `node "${path.join(home, '.config', 'ai-workstation-setup', 'review-pages.mjs')}" --count` }] };
    for (let run = 1; run <= 2; run++) {
      const { ctx, out } = await installInto(home, { PREFS_TARGETS: 'claude', PREFS_DECISIONS: 'both' });
      assert.equal(ctx.record.failures.length, 0, out);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart, [own, count], `run ${run}`);
    }
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// The comment-card template (templates/preferences/comment-cards.html): a page for invited
// colleagues, published as a private Claude artifact, so it must work with no Lavish runtime.
const COMMENT_CARDS = path.join(repoRoot, 'templates/preferences/comment-cards.html');

test('the comment-card template has no Lavish send controls and loads nothing but Google Fonts', () => {
  const html = fs.readFileSync(COMMENT_CARDS, 'utf8');
  const code = html.replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(code, /window\.lavish|queuePrompt|sendQueuedPrompts|HideKit|lavish-axi/, 'no Lavish runtime or send buttons');
  assert.doesNotMatch(code, /<input[^>]*type="radio"|id="send"|id="next"/, 'no answer controls: colleagues answer by comment');
  for (const m of code.matchAll(/(?:src|href)="(https?:[^"]+)"/g)) assert.match(m[1], /^https:\/\/fonts\.(googleapis|gstatic)\.com(\/|$)/, m[1]);
  assert.doesNotMatch(code, /<script[^>]+src=/, 'every script is inline');
  assert.doesNotMatch(code, /prefers-color-scheme\s*:\s*dark/, 'light by default');
  for (const m of code.matchAll(/localStorage\.(?:getItem|setItem)/g)) {
    assert.match(code.slice(Math.max(0, m.index - 80), m.index), /try\s*\{[^}]*$/, 'storage access is wrapped in try/catch');
  }
  assert.match(code, /@media \(max-width:719px\)/);
});

test('every comment card renders as a section with a stable id and a line that asks for a comment', () => {
  const html = fs.readFileSync(COMMENT_CARDS, 'utf8');
  const pageScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((x) => x.includes('function cardHtml'));
  const elements = new Map();
  const element = () => ({ innerHTML: '', textContent: '', hidden: false, dataset: {}, addEventListener() {}, setAttribute() {}, querySelectorAll: () => [] });
  const document = { documentElement: { dataset: {} }, getElementById: (id) => elements.get(id) || elements.set(id, element()).get(id) };
  const page = vm.createContext({ document, location: { pathname: '/c.html' }, localStorage: { getItem: () => null, setItem() {} } });
  vm.runInContext(pageScript, page);
  const render = (cards) => {
    vm.runInContext('CARDS.length = 0; CARDS.push(...cards); render();', Object.assign(page, { cards }));
    return document.getElementById('cards').innerHTML;
  };
  const out = render([
    { id: 'layout', title: 'Layout', question: 'Which?', options: [['a', 'A'], ['b', 'B']], rec: 'a', previews: { a: '<svg></svg>' } },
    { id: 'Plan & scope', title: 'Plan', body: '<p>Plan</p>', ask: 'Tell us what is missing.' },
  ]);
  const ids = [...out.matchAll(/<section class="item" id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['card-layout', 'card-plan-scope'], 'one section per card, id from the card id');
  assert.equal(render([{ id: 'layout', title: 'Layout', question: 'Which?', options: [['a', 'A']] }]).match(/id="card-layout"/g).length, 1, 'the same id on every render');
  assert.match(out, /<p class="ask" id="card-layout-ask">Comment on this card with your pick, or with what would change it\.<\/p>/);
  assert.match(out, /<p class="ask" id="card-plan-scope-ask">Tell us what is missing\.<\/p>/);
  assert.match(out, /<li class="is-rec"><span>A<\/span><span class="rec">Recommended<\/span><\/li>/);
});

test('the review-page rules send pages for colleagues through the comment-card template and private invited-only artifacts', () => {
  const text = renderPreferenceSkills((key) => ({ PREFS_DECISIONS: 'both' })[key], { cardsPath: CARDS, commentCardsPath: '/x/comment-cards.html' })['review-pages'];
  const section = sectionOf(text, 'Pages for invited colleagues');
  assert.match(section, /Lavish stays the default for the user's own review pages/);
  assert.match(section, /comment-card template at `\/x\/comment-cards\.html`/);
  assert.match(section, /Publish nothing and share nothing until the user has confirmed that their organisation allows pages to be hosted by Anthropic/);
  assert.match(section, /each share still needs the user's word/);
  assert.match(section, /"Only people invited"[^\n]*as a Commenter\. Never use "Anyone with the link"/);
  assert.match(section, /ArtifactComments tool\. Fold each answer back into the record/);
  const get = (key) => ({ PREFS_DECISIONS: 'tool' })[key];
  const none = [renderPreferences(get, { cardsPath: null, commentCardsPath: null }), ...Object.values(renderPreferenceSkills(get, { cardsPath: null, commentCardsPath: null }))].join('\n');
  assert.doesNotMatch(none, /comment-card|ArtifactComments/);
});

// The answered-pages check (templates/preferences/bin/review-pages.mjs): it reads Lavish's state
// file only, so a page another agent made shows as answered without its answer being collected.
const REVIEW_CHECK = path.join(repoRoot, 'templates/preferences/bin/review-pages.mjs');

test('the answered-pages check marks answered pages from the Lavish state file and never changes it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-pages-'));
  try {
    const now = Date.now();
    const at = (daysAgo) => new Date(now - daysAgo * 86400000).toISOString();
    const user = (text, d = 0) => ({ role: 'user', kind: 'message', text, at: at(d) });
    const agent = (text, d = 0) => ({ role: 'agent', text, at: at(d) });
    const session = (file, fields) => ({ key: file, file, url: `http://127.0.0.1:4387/session/${path.basename(file)}`, prompts: [], chat: [], updated_at: at(0), ...fields });
    const sessions = [
      // Sent with Send & End and never collected: lavish-axi's own list leaves this page out.
      session('/work/mate/a.html', { status: 'ended', ended_by: 'user', prompts: [{ prompt: 'Keep\nnote' }], chat: [user('Keep\nnote')] }),
      // Collected by the agent that made it: lavish-axi shows it as open with 0 pending.
      session('/work/mate/b.html', { status: 'open', chat: [agent('Pick one'), user('Option B')] }),
      session('/work/mate/c.html', { status: 'open' }),
      session('/work/mate/d.html', { status: 'open', chat: [user('Old'), agent('Changed, have a look')] }),
      session('/work/mate/e.html', { status: 'ended', ended_by: 'agent', chat: [agent('Done')] }),
      session('/work/main/f.html', { status: 'feedback', prompts: [{ prompt: 'Yes' }], updated_at: at(30) }),
    ];
    const state = path.join(dir, 'state.json');
    fs.writeFileSync(state, JSON.stringify({ sessions: Object.fromEntries(sessions.map((s) => [s.key, s])) }));
    const before = fs.readFileSync(state, 'utf8');
    const run = (...args) => spawnSync(process.execPath, [REVIEW_CHECK, ...args], { encoding: 'utf8', env: { ...process.env, LAVISH_AXI_STATE_DIR: dir } });
    const rows = (out) => out.trim().split('\n').slice(1).map((l) => l.split('\t').slice(0, 2).join(' '));

    const all = run();
    assert.equal(all.status, 0, all.stderr);
    assert.match(all.stdout, /^review-pages: 2 answered and not collected, 1 answered and collected, 2 waiting on the user\n/);
    assert.deepEqual(rows(all.stdout).sort(), ['answered /work/main/f.html', 'answered /work/mate/a.html', 'answered-collected /work/mate/b.html', 'waiting /work/mate/c.html', 'waiting /work/mate/d.html']);
    assert.match(all.stdout, /answered\t\/work\/mate\/a\.html\t[^\n]*page ended by user[^\n]*answer: "Keep"\n/);
    assert.match(all.stdout, /answered-collected\t\/work\/mate\/b\.html\t[^\n]*answer: "Option B"/);
    // The session-start hook prints the count line only, never the list of pages.
    assert.equal(run('--count').stdout, 'review-pages: 2 answered and not collected, 1 answered and collected, 2 waiting on the user\n');

    // One home, recent pages, every page, and JSON.
    assert.deepEqual(rows(run('--under', '/work/main').stdout), ['answered /work/main/f.html']);
    assert.ok(!rows(run('--days', '7').stdout).includes('answered /work/main/f.html'));
    assert.ok(rows(run('--all').stdout).includes('ended /work/mate/e.html'));
    const json = JSON.parse(run('--json', '--under', '/work/mate').stdout);
    assert.deepEqual(json.find((p) => p.file === '/work/mate/a.html'), { ...json.find((p) => p.file === '/work/mate/a.html'), state: 'answered', pending: 1, ended: true, endedBy: 'user', answer: 'Keep' });

    assert.equal(fs.readFileSync(state, 'utf8'), before, 'the check never writes the state file');
    assert.equal(run('--days', 'soon').status, 2);
    fs.rmSync(state);
    const empty = run();
    assert.equal(empty.status, 0);
    assert.match(empty.stdout, /no review pages to report/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the answered-pages check reports card answers in chat even when a short prompt is queued after them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-pages-'));
  try {
    const at = (i) => new Date(Date.now() - (100 - i) * 1000).toISOString();
    const card = (i) => ({ role: 'user', kind: 'message', text: `Card ${i}: Option A. Context data: {"card":${i}}`, at: at(i) });
    const page = (cards, prompt) => ({
      key: 'k', file: '/work/mate/cards.html', status: 'open', updated_at: at(99),
      prompts: prompt ? [{ prompt }] : [],
      chat: [{ role: 'agent', text: 'Pick one for each card', at: at(0) }, ...Array.from({ length: cards }, (_, i) => card(i + 1)), ...(prompt ? [{ role: 'user', kind: 'message', text: prompt, at: at(98) }] : [])],
    });
    const state = path.join(dir, 'state.json');
    const run = (session) => {
      fs.writeFileSync(state, JSON.stringify({ sessions: { k: session } }));
      const r = spawnSync(process.execPath, [REVIEW_CHECK, '--json'], { encoding: 'utf8', env: { ...process.env, LAVISH_AXI_STATE_DIR: dir } });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout)[0];
    };
    const withThanks = run(page(25, 'Thanks'));
    assert.equal(withThanks.state, 'answered');
    assert.equal(withThanks.pending, 1);
    assert.equal(withThanks.cardAnswers, 25);
    assert.match(withThanks.answer, /25 card answers in chat/);
    assert.match(withThanks.answer, /Thanks/);
    // Card answers alone (already collected) are reported too, and a new card answer changes the fingerprint.
    const only = run(page(25, null));
    assert.equal(only.state, 'answered-collected');
    assert.equal(only.cardAnswers, 25);
    assert.match(only.answer, /25 card answers in chat/);
    assert.notEqual(run(page(24, 'Thanks')).answerId, withThanks.answerId);
    assert.notEqual(only.answerId, null);
    // A page with a plain prompt and no card answers is unchanged.
    const plain = run(page(0, 'Thanks'));
    assert.equal(plain.cardAnswers, 0);
    assert.equal(plain.answer, 'Thanks');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tracking work is off by default; on, the core file says where issues go and names the Home Repo', async () => {
  assert.equal((await answer()).get('PREFS_ISSUES'), false);
  assert.doesNotMatch(await render(), /Tracking work|Home Repo/);
  const core = (await renderHomes({ PREFS_ISSUES: 'yes', PREFS_HOME_REPO: path.join(os.tmpdir(), 'home-repo') })).core;
  const section = sectionOf(core, 'Tracking work');
  assert.ok(section.includes(`Home Repo (\`${path.join(os.tmpdir(), 'home-repo')}\`) with a \`project:<name>\` label`));
  assert.match(section, /backlog keeps only running jobs, each linked to its issue/);
  assert.match(section, /ready-for-agent or approved through to-tickets\. Pull requests wait for the user \(paperwork and Build slices aside, where the setup line chosen at the start of the project allows it\)\./);
  assert.doesNotMatch((await renderHomes({ PREFS_ISSUES: 'yes' })).core, /Home Repo \(/, 'no path without a Home Repo answer');
});

test('with tracking work on, finished work goes to GitHub in the same step, and the GitHub check is installed with its config', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const dir = path.join(home, '.config', 'ai-workstation-setup', 'github-current');
    const config = path.join(dir, 'config.json');
    const off = await installInto(home, { PREFS_PRIVATE_RULES: '' });
    assert.equal(off.ctx.record.failures.length, 0, off.out);
    assert.ok(!fs.existsSync(dir), 'nothing without Tracking work');
    const given = { PREFS_PRIVATE_RULES: '', PREFS_ISSUES: 'yes', SETUP_OVERLAY: path.join(home, 'overlay') };
    // The person's own map of projects comes from the private overlay.
    const overlay = path.join(home, 'overlay', '.config', 'ai-workstation-setup', 'github-current', 'config.json.overlay.json');
    fs.mkdirSync(path.dirname(overlay), { recursive: true });
    fs.writeFileSync(overlay, JSON.stringify({ merge: { homeRepo: 'you/home', projects: { website: { repo: 'you/website' } } } }));
    const on = await installInto(home, given);
    assert.equal(on.ctx.record.failures.length, 0, on.out);
    assert.deepEqual(JSON.parse(fs.readFileSync(config, 'utf8')), {
      firstmateHome: path.join(home, 'fm'),
      homeRepo: 'you/home',
      clones: [path.join(home, 'fm', 'projects')],
      projects: { website: { repo: 'you/website' } },
      localOnly: {},
    });
    const script = path.join(dir, 'github-current.mjs');
    assert.ok(fs.existsSync(script));
    const status = fs.readFileSync(path.join(home, '.claude', 'skills', 'status-and-away', 'SKILL.md'), 'utf8');
    assert.ok(status.includes(`run \`node ${script}\``), status);
    assert.match(sectionOf(fs.readFileSync(path.join(home, '.claude', 'rules', 'working-preferences.md'), 'utf8'), 'Tracking work'), /A step is done only when it is pushed to the project's repo and its issue is updated with the link\./);
    // A map the person wrote into the file by hand stays, and the overlay is merged over it.
    fs.writeFileSync(config, '{"projects":{"mine":{}}}\n');
    await installInto(home, given);
    assert.deepEqual(JSON.parse(fs.readFileSync(config, 'utf8')), { projects: { mine: {}, website: { repo: 'you/website' } }, homeRepo: 'you/home' });
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('githubRepo reads owner/name from https and ssh remotes only', () => {
  assert.equal(githubRepo('https://github.com/someone/home.git'), 'someone/home');
  assert.equal(githubRepo('ssh://github.com/someone/home'), 'someone/home');
  assert.equal(githubRepo('https://gitlab.com/someone/home.git'), null);
  assert.equal(githubRepo(null), null);
});

const git = (dir, ...args) => assert.equal(spawnSync('git', ['-C', dir, ...args]).status, 0, `git ${args.join(' ')}`);

test('the Home Repo gets only its missing files, upstream seeds from the installed setup skill, and a second run changes nothing', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const seeds = path.join(home, '.claude', 'skills', 'setup-matt-pocock-skills');
    fs.mkdirSync(seeds, { recursive: true });
    for (const f of ['issue-tracker-github.md', 'triage-labels.md', 'domain.md']) fs.writeFileSync(path.join(seeds, f), `seed ${f}\n`);
    const repo = path.join(home, 'repos', 'dotfiles');
    const code = path.join(home, 'repos', 'app');
    for (const d of [repo, code]) fs.mkdirSync(d, { recursive: true });
    git(repo, 'init', '-q');
    git(code, 'init', '-q');
    git(code, 'remote', 'add', 'origin', path.join(home, 'remote', 'app.git'));
    fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'my own\n');
    const given = { PREFS_PRIVATE_RULES: '', PREFS_ISSUES: 'yes', PREFS_HOME_REPO: repo, PREFS_OTHER_REPOS: `${code}, ${repo}`, PREFS_HOME_REPO_GITHUB: 'no' };
    const { out, ctx } = await installInto(home, given);
    assert.equal(ctx.record.failures.length, 0, out);
    const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
    assert.ok(agents.includes(`- app (a code repo): ${code}. Clone from ${path.join(home, 'remote', 'app.git')} if missing.`), agents);
    assert.doesNotMatch(agents, /- dotfiles \(/, 'the Home Repo does not point to itself');
    assert.match(agents, /## Where issues go[\s\S]*## Agent skills\n\n### Issue tracker[\s\S]*### Triage labels[\s\S]*### Domain docs/);
    assert.equal(fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8'), 'my own\n', 'a file already there is kept');
    assert.match(fs.readFileSync(path.join(repo, 'GLOSSARY.md'), 'utf8'), /## Open questions/);
    assert.equal(fs.readFileSync(path.join(repo, 'docs', 'agents', 'issue-tracker.md'), 'utf8'), 'seed issue-tracker-github.md\n');
    assert.equal(fs.readFileSync(path.join(repo, 'docs', 'agents', 'triage-labels.md'), 'utf8'), 'seed triage-labels.md\n');
    assert.doesNotMatch(out, /gh (label|repo) create/, 'no GitHub write without PREFS_HOME_REPO_GITHUB');
    const again = (await installInto(home, given)).out;
    assert.doesNotMatch(again, /\bwrote\b/, again);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a Home Repo folder that is not a git repo is skipped without GitHub writes, and with them a dry run shows the repo and every label', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  try {
    const repo = path.join(home, 'new-home');
    const off = await installInto(home, { PREFS_PRIVATE_RULES: '', PREFS_ISSUES: 'yes', PREFS_HOME_REPO: repo, PREFS_HOME_REPO_GITHUB: 'no' });
    assert.match(off.out, /is not a git repo, and GitHub writes are off/);
    assert.equal(fs.existsSync(repo), false);

    const answers = new Map(Object.entries({ PREFS_TARGETS: 'claude', PREFS_PRIVATE_RULES: '', PREFS_ISSUES: 'yes', PREFS_HOME_REPO: repo, PREFS_HOME_REPO_GITHUB: 'yes' }));
    const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun: true, interactive: false, answers, prompter: null, repoRoot });
    ctx.beginModule('preferences');
    for (const q of preferences.questions) if (!q.when || q.when(ctx)) await ctx.ask(q);
    const out = await capture(() => preferences.install(ctx));
    assert.match(out, /would run: git init/);
    assert.match(out, /would run: gh repo create new-home --private --source/);
    for (const [name] of LABELS) assert.ok(out.includes(`gh label create "${name}" --force`), name);
    assert.equal(fs.existsSync(repo), false, 'a dry run writes nothing');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('no tool updates without asking until the person names it: the list is empty by default, and only named tools get the rule', async () => {
  const q = preferences.questions.find((x) => x.key === 'PREFS_AUTO_UPDATE_TOOLS');
  assert.equal(q.default, '');
  assert.doesNotMatch(await render({}), /may update without asking/);
  const workers = (await renderHomes({ PREFS_AUTO_UPDATE_TOOLS: ' quota-axi , lavish-axi ' }))['running-workers'];
  assert.match(workers, /These tools may update without asking the user each time: quota-axi, lavish-axi\. Update one only to a named version, keep the old version so the update can be undone/);
  assert.match(workers, /Every other tool, and every other change to this computer, still waits for the user's word\./);
});

// The rules check (templates/preferences/bin/rules-check.mjs), which starts each improvement run
// and every setup update (workflow-playbook rule N2).
const RULES_CHECK = path.join(repoRoot, 'templates/preferences/bin/rules-check.mjs');

test('the rules check lists correction notes no rule file holds, long rule files, and a pinned Kun behind upstream', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-check-'));
  const claude = path.join(home, '.claude');
  const write = (rel, text, mtime) => {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    if (mtime) fs.utimesSync(file, mtime, mtime);
    return file;
  };
  const note = (type, words) => `---\nname: n\ndescription: "a note"\nmetadata:\n  type: ${type}\n---\n\nThe user said "${words}".\n`;
  try {
    const old = new Date('2026-01-01T00:00:00Z');
    write('.config/ai-workstation-setup/shipped.json', '{}', new Date('2026-06-01T00:00:00Z'));
    write('.claude/rules/working-preferences.md', '# Rules\n\n- Always open the page at phone width first.\n');
    write('.claude/skills/long/SKILL.md', 'x\n'.repeat(501));
    write('.claude/projects/p/memory/held.md', note('feedback', 'always open the page at phone width'));
    write('.claude/projects/p/memory/open.md', note('feedback', 'never send a page without a screenshot'));
    write('.claude/projects/p/memory/project.md', note('project', 'a project fact that is not a rule'));
    write('.claude/projects/p/memory/before.md', note('feedback', 'an older note from before the update'), old);
    write('.config/ai-workstation-setup/kun/pin.json', JSON.stringify({ repo: 'kunchenguid/kun', ref: 'a'.repeat(40) }));

    const run = (...args) => spawnSync(process.execPath, [RULES_CHECK, ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: claude } });
    const r = run('--offline');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^1 not held by a rule file yet, each one a card:\n {2}\S*open\.md {2}a note$/m, r.stdout);
    assert.doesNotMatch(r.stdout, /held\.md|project\.md|before\.md/);
    assert.match(r.stdout, /3 lines, about \d+ tokens {2}\S*working-preferences\.md\n/);
    assert.match(r.stdout, /501 lines {2}\S*long[\\/]SKILL\.md {2}\(over 500 lines for a SKILL\.md\)/);
    assert.match(r.stdout, /pinned Kun: not checked \(offline\) \(https:\/\/github\.com\/kunchenguid\/kun\/compare\/a{40}\.\.\.main\)/);
    assert.match(run('--since', '2025-12-01', '--offline').stdout, /^2 not held/m, 'an earlier day counts the older note too');
    assert.equal(run('--since', 'yesterday').status, 2);

    const { kunBehind } = await import(pathToFileURL(RULES_CHECK).href);
    const pin = path.join(home, '.config/ai-workstation-setup/kun/pin.json');
    const answer = (status, body) => async () => ({ ok: status === 200, status, json: async () => body });
    assert.equal((await kunBehind(pin, { fetchImpl: answer(200, { ahead_by: 3 }) })).ahead, 3);
    assert.match((await kunBehind(pin, { fetchImpl: answer(404, {}) })).note, /GitHub answered 404/);
    assert.equal((await kunBehind(path.join(home, 'none.json'))).note, 'no pinned Kun copy');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
