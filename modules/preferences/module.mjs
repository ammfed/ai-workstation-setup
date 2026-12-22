import fs from 'node:fs';
import path from 'node:path';
import { OVERLAY_DEFAULT } from '../../lib/overlay.mjs';
import { Skip } from '../../lib/context.mjs';
import { claudeDir, placeMarker, setHook } from '../../lib/claude.mjs';
import { scheduleEvery } from '../../lib/schedule.mjs';
import { PRIVATE_HEADINGS, PRIVATE_RULES_DEFAULT, parsePrivateRules } from './private-rules.mjs';
import { pickHomes, registeredHomes } from '../../lib/firstmate-homes.mjs';
import { setupHomeRepo } from './home-repo.mjs';
import { kunDir } from '../skills/module.mjs';
import { briefCopies, mergeBriefBlock, renderBriefInclude, renderCaptain, renderCaptainShared, renderPreferenceSkills, renderPreferences } from './render.mjs';

// Writes how you want your agents to work (status format, tone, decisions, review
// pages, building, ideas, away mode, merges, research, quota) as a short rules file every session
// loads, plus five skills with the rules that only some kinds of work need.
// Every rule is a generic default you answer for; nothing here is anyone's record.
// docs/working-preferences.md describes each question and the rule it writes.

const yes = (key, message, extra = {}) => ({ key, type: 'confirm', message, default: true, ...extra });

const cardsOn = (ctx) => ['cards', 'both'].includes(ctx.get('PREFS_DECISIONS'));

// PREFS_GRILL replaced the yes-or-no PREFS_GRILL_ON_GAPS; an earlier answer to that carries over.
function grillDefault(ctx) {
  const old = ctx.answers.get('PREFS_GRILL_ON_GAPS');
  if (old === undefined) return 'every';
  return /^(y|yes|true|1)$/i.test(String(old)) ? 'gaps' : 'off';
}

// Every question after the first three takes its recommended answer (its default, or a saved
// answer) unless the person chose to go through them one by one. PREFS_PAGE_PREPARE_NEXT is
// recommended no (a review page waits for your answer) and asked only when you choose for yourself.
const GATE = ['PREFS_TARGETS', 'PREFS_REVIEW_EACH', 'PREFS_PAGE_PREPARE_NEXT'];
function withRecommended(questions) {
  return questions.map((q) => (GATE.includes(q.key) ? q : { ...q, useDefault: (ctx) => !ctx.get('PREFS_REVIEW_EACH') }));
}

// Your own extra rules, kept outside the clone (PREFS_PRIVATE_RULES). Null when there is no file.
function readPrivateRules(ctx) {
  const file = ctx.get('PREFS_PRIVATE_RULES');
  if (!file) return null;
  if (!fs.existsSync(file)) {
    ctx.info(`no private rules file at ${file}; nothing extra written`);
    return null;
  }
  const { rules, unknown } = parsePrivateRules(fs.readFileSync(file, 'utf8'));
  for (const h of unknown) ctx.warn(`${file}: unknown heading "${h}"; its lines are not used (headings: ${Object.values(PRIVATE_HEADINGS).join(', ')})`);
  ctx.info(`private rules from ${file}: ${Object.entries(rules).map(([k, l]) => `${PRIVATE_HEADINGS[k]} ${l.length}`).join(', ')}`);
  return rules;
}

// The taste preset's lines when PREFS_TASTE_PRESET is on, in the private rules format. Null when off.
function readTastePreset(ctx) {
  if (!ctx.get('PREFS_TASTE_PRESET')) return null;
  const { rules } = parsePrivateRules(ctx.template('preferences/taste-preset.md'));
  ctx.info(`taste preset: ${rules.everywhere.length + rules.sessions.length} rules added`);
  return rules;
}

// The principle checker the workflow-playbook-6-0-b skill installs, when it is chosen now or already there.
function checkerPath(ctx) {
  const file = path.join(claudeDir(ctx), 'skills', 'workflow-playbook-6-0-b', 'principles', 'bin', 'principle-check.mjs');
  return (ctx.values.SKILLS || []).includes('workflow-playbook-6-0-b') || fs.existsSync(file) ? file : null;
}

// The vault and what second-brain installs in it, from this run's answers, else from saved
// answers whose folder exists on disk; null without a vault or when agents are kept out of it.
function vaultSetup(ctx) {
  const now = 'VAULT_PATH' in ctx.values;
  const answer = (key) => (now ? ctx.values[key] : ctx.answers.get(key));
  const dir = answer('VAULT_PATH') && ctx.path(answer('VAULT_PATH'));
  const on = (key) => /^(y|yes|true|1)$/i.test(String(answer(key) ?? true));
  if (!dir || (!now && !fs.existsSync(dir)) || !on('VAULT_AGENT_ACCESS')) return null;
  const scripts = on('VAULT_SCRIPTS');
  const tools = scripts ? String(answer('VAULT_TOOLS') ?? '').split(',').map((s) => s.trim()) : [];
  return { path: dir, scripts, search: tools.includes('search') };
}

// Kun's pinned copy, which the skills module keeps when kun is chosen now, or is already there.
function kunPath(ctx) {
  const dir = kunDir(ctx);
  const chosen = (ctx.values.SKILLS || []).includes('kun');
  return chosen || fs.existsSync(path.join(dir, 'ENTRY.md')) ? dir : null;
}

function cardsPath(ctx) {
  return path.join(ctx.home, '.config', 'ai-workstation-setup', 'decision-cards.html');
}

// The comment-card template for pages meant for invited colleagues, next to the card template.
function commentCardsPath(ctx) {
  return path.join(ctx.home, '.config', 'ai-workstation-setup', 'comment-cards.html');
}

// The hide tray script, written next to the card template for prototype, slide and doc pages.
function hideKitPath(ctx) {
  return path.join(ctx.home, '.config', 'ai-workstation-setup', 'hide-kit.js');
}

// The answered-pages check, next to the card template: it reads Lavish's own state file and
// says which review pages the user answered, without collecting any answer.
function reviewCheckPath(ctx) {
  return path.join(ctx.home, '.config', 'ai-workstation-setup', 'review-pages.mjs');
}
// Its place under any home, as setHook's marker: a hook running another review-pages.mjs is kept.
const reviewCheckPlace = placeMarker('.config', 'ai-workstation-setup', 'review-pages.mjs');

// The page pickup (PREFS_PAGE_PICKUP), next to the answered-pages check it imports: every few
// minutes it wakes the Firstmate home that made a review page the user answered.
function pagePickupPath(ctx) {
  return path.join(ctx.home, '.config', 'ai-workstation-setup', 'page-pickup.mjs');
}

// The rules check (workflow-playbook-6-0-b rule N2), next to the card template: correction notes no
// rule file holds yet, the size of each rule file, and whether the pinned Kun copy is behind.
function rulesCheckPath(ctx) {
  return path.join(ctx.home, '.config', 'ai-workstation-setup', 'rules-check.mjs');
}

// The GitHub check (PREFS_ISSUES), in a folder of its own with its config: is each project's
// newest work on GitHub, or only on this computer?
function githubCheckPath(ctx) {
  return path.join(ctx.home, '.config', 'ai-workstation-setup', 'github-current', 'github-current.mjs');
}

const otherRepos = (ctx) => String(ctx.get('PREFS_OTHER_REPOS') ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => ctx.path(s));

// The config holds what the answers know. Which project has which repo or label is the person's
// own map: they edit the file, or keep the map in their private overlay.
async function installGithubCheck(ctx, firstmate) {
  const home = firstmate ? firstmateHome(ctx) : '';
  const config = {
    firstmateHome: home,
    homeRepo: ctx.get('PREFS_HOME_REPO') || '',
    clones: [...(home ? [path.join(home, 'projects')] : []), ...otherRepos(ctx)],
    projects: {},
    localOnly: {},
  };
  const script = githubCheckPath(ctx);
  await ctx.writeFile(script, ctx.template('preferences/bin/github-current.mjs'), { onConflict: 'ask' });
  await ctx.writeFile(path.join(path.dirname(script), 'config.json'), `${JSON.stringify(config, null, 2)}\n`, { onConflict: 'ask' });
}

// The Firstmate home: this run's answer when the firstmate module runs too, else the saved one,
// so `--modules preferences` alone still writes into the home Firstmate reads, not ~/firstmate.
const firstmateHome = (ctx) =>
  ctx.path(['FIRSTMATE_HOME', 'FIRSTMATE_DIR'].map((key) => ctx.get(key) ?? ctx.answers.get(key)).find(Boolean) || '~/firstmate');

const PICKUP_MINUTES = 5;

// The page pickup: its script, its config (which Firstmate inbox command and main home) and a
// timer. Firstmate runs only on Linux, macOS and WSL, and its inbox command must be there.
async function installPagePickup(ctx) {
  if (ctx.os === 'windows') throw new Skip('Firstmate runs in WSL; .\\install.ps1 --modules wsl sets the page pickup up there');
  const clone = ctx.path(ctx.get('FIRSTMATE_DIR') ?? ctx.answers.get('FIRSTMATE_DIR') ?? '~/firstmate');
  const inbox = path.join(clone, 'bin', 'fm-inbox.sh');
  if (!ctx.dryRun && !fs.existsSync(inbox)) throw new Skip(`no Firstmate inbox command at ${inbox}; install the firstmate module first`);
  const script = pagePickupPath(ctx);
  const config = { inbox, home: firstmateHome(ctx), days: 14 };
  await ctx.writeFile(script, ctx.template('preferences/bin/page-pickup.mjs'), { onConflict: 'ask' });
  await ctx.writeFile(path.join(ctx.home, '.config', 'ai-workstation-setup', 'page-pickup', 'config.json'), `${JSON.stringify(config, null, 2)}\n`, { onConflict: 'ask' });
  await scheduleEvery(ctx, {
    name: 'page-pickup',
    tag: 'ai-workstation-setup page-pickup',
    what: 'Wake the agent that made an answered review page',
    label: 'local.ai-workstation-setup.page-pickup',
    script,
    minutes: PICKUP_MINUTES,
  });
  ctx.info(`try it: node "${script}" --dry-run`);
}

const TARGETS = {
  claude: {
    label: 'claude - a Claude Code user rules file (~/.claude/rules/working-preferences.md), loaded in every session, and five skills loaded when needed',
    file: (ctx) => path.join(claudeDir(ctx), 'rules', 'working-preferences.md'),
    render: renderPreferences,
  },
  firstmate: {
    label: "firstmate - seed firstmate's local preferences file (data/captain.md in your Firstmate home)",
    file: (ctx) => path.join(firstmateHome(ctx), 'data', 'captain.md'),
    render: renderCaptain,
    unsupported: { windows: 'firstmate runs in WSL; .\\install.ps1 --modules wsl sets it up there with this target' },
  },
};

// Defaults PREFS_DELEGATE_MODEL shipped before; a saved one is moved to the current default.
const FORMER_DELEGATE_MODELS = ['gemini-3.8-flash-high', 'gemini-3.8-flash-medium'];

export default {
  name: 'preferences',
  title: 'Working preferences',
  description: 'How your agents work: language and tone, reporting, decisions, review pages, building, ideas, model use, research, safety',
  // After firstmate, so its clone directory is known and exists.
  order: 65,
  group: 'assistant',
  summary: 'your working preferences in every session',
  platforms: ['linux', 'macos', 'wsl', 'windows'],
  default: true,
  questions: withRecommended([
    {
      key: 'PREFS_TARGETS',
      type: 'multi',
      message: 'Where to write your working preferences',
      default: (ctx) => ['claude', ...((ctx.values.MODULES || []).includes('firstmate') ? ['firstmate'] : [])],
      choices: Object.entries(TARGETS).map(([value, t]) => ({ value, label: t.label })),
    },
    {
      key: 'PREFS_REVIEW_EACH',
      type: 'confirm',
      message: 'Go through each working preference now (about 60 short questions)? No writes the recommended set, which you can edit any time',
      default: false,
    },
    yes('PREFS_PAGE_PREPARE_NEXT', 'Review pages: while a review page waits for your decision, should the agent prepare the next stage without starting it?', { default: false }),

    // Language and tone
    yes('PREFS_PLAIN_LANGUAGE', 'Tone: plain, natural, friendly language with no jargon?'),
    yes('PREFS_NO_NARRATION', 'Tone: give the result, not a commentary on the agent\'s own steps?'),
    yes('PREFS_NO_EM_DASHES', 'Tone: avoid em dashes in everything written for you?'),
    yes('PREFS_OUTWARD_AS_USER', 'Tone: write content for other people as you, with no agent or tooling labels?'),
    yes('PREFS_NATURAL_TRANSLATION', 'Tone: write other languages the way native speakers do, never as a literal translation?'),
    yes('PREFS_WRITING_PRINCIPLES', 'Tone: writing for other people leads with the point, backs claims with evidence, and agrees the point before building a deck or document?'),
    {
      key: 'PREFS_WRITING_STYLE',
      type: 'choice',
      message: 'Tone: a house style for what agents write to you',
      default: 'plain',
      choices: [
        { value: 'plain', label: 'plain - no extra style rule beyond the tone answers here' },
        {
          value: 'ste',
          label:
            'ste - plain English based on Simplified Technical English (ASD-STE100): one instruction per sentence, active voice, short sentences, one word for one thing; ' +
            'not for documents written as you for other people',
        },
      ],
    },
    yes('PREFS_ONE_DESIGN_SYSTEM', 'Tone: if you use several design systems, pick the one matching the artifact type and never mix them?', { default: false }),
    yes('PREFS_COPY_SECOND_OPINION', 'Tone: get a second AI model to refine copywriting and translations (only the text being polished is sent)?', { default: false }),
    yes('PREFS_HABITS', 'Habits: replies end in actions, stay on your current topic, and treat claims as unproven until shown?'),
    {
      key: 'PREFS_CALM_WORD',
      type: 'text',
      message: 'Tone: a word you can say to ask for a calmer, quieter mode (empty for none)',
      default: 'calm',
    },

    // Reporting and status
    {
      key: 'PREFS_STATUS',
      type: 'choice',
      message: 'Reporting: how status replies open',
      default: 'needs-you',
      choices: [
        { value: 'needs-you', label: 'needs-you - headline counts, a progress bar per project, action items (yours first), what is at risk, and one line of links' },
        { value: 'actions', label: 'actions - a very short list of action items, then where the full report is' },
        { value: 'board', label: 'board - one table with TODO, DOING and DONE as three side-by-side columns, then what is left grouped by who acts, your block labelled YOU' },
        { value: 'brief', label: 'brief - the answer in a sentence or two, then brief action items' },
        { value: 'none', label: 'none - no rule' },
      ],
    },
    yes('PREFS_HONEST_NUMBERS', 'Reporting: uncertain numbers as ranges or "not yet known", and charts as plain bars (never radar or gauges)?'),
    yes('PREFS_LINK_DELIVERABLES', 'Reporting: always link the finished deliverable (URL or file path)?'),
    yes('PREFS_DAILY_CHECK', 'Reporting: a daily nothing-forgotten check (uncollected answers, long waits, rules that never ran)?'),
    {
      key: 'PREFS_STALE_DAYS',
      type: 'text',
      message: 'Reporting: flag anything waiting on you for more than how many days',
      default: '2',
      when: (ctx) => ctx.get('PREFS_DAILY_CHECK'),
    },
    yes('PREFS_AWAY_MODE', 'Reporting: away mode, holding decisions while you are away and briefing you on return?'),

    // Decisions
    {
      key: 'PREFS_DECISIONS',
      type: 'choice',
      message: 'Decisions: how they are put to you',
      default: 'both',
      choices: [
        { value: 'both', label: "both - quick questions, yes-or-no too, through the agent's question tool with a preview on every option, grouped in one call; larger or visual decisions on a Lavish decision-card page" },
        { value: 'cards', label: 'cards - one at a time on a Lavish decision-card page, with a preview for every option (needs lavish-axi)' },
        { value: 'tool', label: "tool - the agent's question tool, a preview on every option, the open questions grouped in one call" },
        { value: 'chat', label: 'chat - in plain chat, one at a time, recommendation first' },
      ],
    },
    yes('PREFS_PREVIEW_BEFORE_BUILD', 'Decisions: show look-and-feel changes on a review page before they are built?'),
    yes('PREFS_CHECK_ANSWERS_FIRST', 'Decisions: check whether you already answered before calling a question open?'),
    yes('PREFS_ASK_BEFORE_CLOSING', 'Decisions: ask before closing finished agents, sessions and review pages?'),
    {
      key: 'PREFS_AUTONOMY',
      type: 'choice',
      message: 'Decisions: everyday judgment calls within a direction you already set',
      default: 'act',
      choices: [
        { value: 'act', label: 'act - the agent decides and reports the outcome; it still asks about credentials, anything destructive, and choices only you can make' },
        { value: 'ask', label: 'ask - the agent asks before each one' },
      ],
    },
    {
      key: 'PREFS_DECISIONS_LOG',
      type: 'text',
      path: true,
      message: 'Decisions: a file where the agent keeps your decisions, what you ruled out, and what waits for later (empty for none)',
      default: '',
    },
    {
      key: 'PREFS_GRILL',
      type: 'choice',
      message: 'Decisions: when questions to you run the grilling method',
      default: grillDefault,
      choices: [
        { value: 'every', label: 'every - every round of questions, kept balanced: no questions when the intent and the request are clear enough' },
        { value: 'gaps', label: 'gaps - only when a plan has a real gap, never as the default way to ask' },
        { value: 'off', label: 'off - no rule' },
      ],
    },

    // Review pages
    yes('PREFS_PAGES_ALL_CARDS', 'Review pages: use the card template for every page, not only decisions?', { when: cardsOn }),
    yes('PREFS_PAGE_SIDE_BY_SIDE', 'Review pages: decision card on one side and a canvas of the current decision on the other, never stacked?', { when: cardsOn }),
    yes('PREFS_PAGE_FLIP_PREVIEWS', "Review pages: let you flip between every option's preview, not only the recommended one?", { when: cardsOn }),
    yes('PREFS_PAGE_MINIMAL_TEXT', 'Review pages: minimal text, no fluff or helper text, visuals carry the meaning?'),
    yes('PREFS_PAGE_PHONE', 'Review pages: also read well on a phone (390 px wide), checked by a phone-size screenshot before the link is sent (the prototype check follows this answer)?'),
    yes('PREFS_PAGE_WIDE_HEADER', 'Review pages: a large title and intro spread across the full page width?'),
    yes('PREFS_PAGE_CHECK_BEFORE_SEND', 'Review pages: check the page by screenshot before its link is sent, and always send the link?'),
    yes('PREFS_PAGE_PICKUP', `Review pages: every ${PICKUP_MINUTES} minutes, wake the Firstmate home that made a review page you answered, so the answer is collected without you passing it on (needs Firstmate; adds a timer)?`, {
      default: false,
      when: cardsOn,
    }),
    yes('PREFS_PAGE_FIRST', 'Review pages: when a decision waits on a page, build and check the page first, send the link, then stand by until you answer?'),
    yes('PREFS_PAGES_TOGETHER', 'Review pages: hold page links until all open work is done, then send the checked set together?'),

    // Working with a fleet
    yes('PREFS_FLEET_WORKFLOW', 'Workflow: dispatch, supervise and land work the way a supervising agent should (briefs, status lines, pull requests, what gets a review page)?'),

    // Building
    yes('PREFS_BUILD_WHOLE_GOAL', 'Building: show research and user journeys first, then give one builder the whole goal?'),
    yes('PREFS_ROUTE', 'Building: take software projects through six steps (plan, decide, prototype, breakdown, build, ship), each with its skill (docs/route.md)?', { default: false }),
    yes('PREFS_KUN', 'Building: at the start of real work, run /kun once and follow its route for that kind of work (skipped for small clear tasks)?'),
    yes('PREFS_TEST_FIRST', 'Building: build product code test-first at the seams the spec names (not prototypes, docs or config)?', { default: false }),
    yes('PREFS_GLOSSARY_ADR', 'Building: give every project a GLOSSARY.md from its first day, and record hard-to-reverse decisions in docs/adr?', { default: false }),
    yes('PREFS_PROTOTYPE_CHECK', 'Building: check every prototype at your target screen size, then at laptop width (and phone width when review pages are checked on a phone), keep font sizes and column positions the same on every tab, and fix broken layout, unclear labels and dead ends before you see it?', { default: false }),
    yes('PREFS_PRINCIPLE_CHECKS', 'Building: tell every Firstmate worker to run the principle checker (installed with workflow-playbook-6-0-b) before reporting done on anything with a screen, and to have a fresh reviewer check a page before it reaches you?', {
      when: (ctx) => ctx.get('PREFS_TARGETS').includes('firstmate'),
    }),
    yes('PREFS_MODEL_GUIDE', 'Models: when a model is named for a task, read its vendor\'s prompting guide first?'),
    yes('PREFS_OWNERSHIP', 'Building: give agents ownership of the code they build and keep building (the vendor\'s ownership sentence in those briefs, the routine steps that need no go-ahead named), while your own files and other people\'s code stay changed as little as possible?'),

    // Ideas and priorities
    yes('PREFS_CAPTURE_IDEAS', 'Ideas: capture every idea you share, fold it in or park it, and say in one line where it landed?'),
    yes('PREFS_RESEQUENCE', 'Ideas: let the agent reorder queued work by what blocks what, then tell you the new order?'),
    yes('PREFS_ORIENT', 'Ideas: end every project reply with one line on where the work is, the next step, who takes it and when?'),
    yes('PREFS_FINISH_FIRST', 'Ideas: once something works, stop instead of proposing the next improvement, and raise a risk once, not repeatedly?'),
    {
      key: 'PREFS_BUILD_CAP',
      type: 'text',
      message: 'Ideas: the most builds in progress at once (a whole number; 0 or empty means no limit)',
      default: '3',
    },

    // AI and model use
    {
      key: 'PREFS_MODEL_ROUTING',
      type: 'choice',
      message: 'Models: effort and model routing',
      default: 'capable',
      choices: [
        { value: 'capable', label: 'capable - effort picked per task: Opus at high effort for slides, games, look and front-end design, plans, specs, architecture, judging and unknown-cause bug hunts, Opus at medium for routine work, a faster model at medium effort for small tasks, Fable only when you name it' },
        { value: 'economical', label: 'economical - low effort by default, more for planning, design and hard reasoning, the strongest model for building' },
        { value: 'balanced', label: 'balanced - medium effort by default, high for planning, design, hard reasoning and building' },
        { value: 'none', label: 'none - no rule' },
      ],
    },
    yes('PREFS_QUOTA', 'Models: check subscription limits before heavy work and take the cheapest path?'),
    {
      key: 'PREFS_DELEGATE_RETRIEVAL',
      type: 'text',
      message: 'Models: a secondary agent CLI to hand bulk reading and fetching to, such as agy (empty for none)',
      default: (ctx) => ((ctx.values.AGENT_CLIS || []).includes('agy') ? 'agy' : ''),
    },
    {
      key: 'PREFS_DELEGATE_MODEL',
      type: 'text',
      message: 'Models: the model that CLI uses for this work (empty: its own default)',
      default: (ctx) => (String(ctx.get('PREFS_DELEGATE_RETRIEVAL')).trim() === 'agy' ? 'gemini-4-hydrogen-medium' : ''),
      when: (ctx) => Boolean(String(ctx.get('PREFS_DELEGATE_RETRIEVAL') || '').trim()),
      // A saved answer that is only the old shipped default follows the current models rule
      // (docs/model-map.md); a model the person typed in themselves stays.
      refresh: (ctx, saved) => {
        if (!FORMER_DELEGATE_MODELS.includes(saved)) return saved;
        const now = 'gemini-4-hydrogen-medium';
        ctx.info(`PREFS_DELEGATE_MODEL: ${saved} was the old default; the models rule now uses ${now}`);
        return now;
      },
    },
    {
      key: 'PREFS_DELEGATE_FALLBACK_MODEL',
      type: 'text',
      message: 'Models: the model that CLI uses when the first one reports a quota error (empty: none)',
      default: (ctx) => (String(ctx.get('PREFS_DELEGATE_RETRIEVAL')).trim() === 'agy' ? 'claude-sonnet-4-6' : ''),
      when: (ctx) => Boolean(String(ctx.get('PREFS_DELEGATE_MODEL') || '').trim()),
    },
    {
      key: 'PREFS_IMAGE_MODEL',
      type: 'text',
      message: 'Models: the model agents use for generated images, such as posters or slides (empty for none)',
      default: '',
    },

    // Research
    {
      key: 'PREFS_RESEARCH_BROWSER',
      type: 'choice',
      message: 'Research: where agents browse the web',
      default: 'separate',
      choices: [
        { value: 'separate', label: "separate - a visible browser of the agent's own, never your browser (agent-clis offers a launcher)" },
        { value: 'none', label: 'none - no rule' },
      ],
    },
    yes('PREFS_SOURCE_QUALITY', 'Research: name each source\'s type and skip low-quality sources?'),
    yes('PREFS_VERIFY_USER_CLAIMS', 'Research: check tools and facts you mention before relying on them, and compare options before large installs?'),
    yes('PREFS_LIVE_FACTS', 'Research: examples of current products and buying advice come from sources checked that day, each claim marked checked or not?'),
    yes('PREFS_FINDINGS_TO_CHANGE', 'Research: findings must end in a visible change or a decision, not just a report?'),

    // Safety
    {
      key: 'PREFS_MERGE',
      type: 'choice',
      message: 'Safety: who merges pull requests',
      default: 'explicit',
      choices: [
        { value: 'explicit', label: 'explicit - only when you say to merge that pull request' },
        { value: 'green', label: 'green - the agent may merge its own pull requests once every check passes' },
      ],
    },
    yes('PREFS_VERIFY_CAUSE', 'Safety: never guess the cause of a failure; say "cause unknown" unless it was checked?'),
    {
      key: 'PREFS_PAUSE_WORD',
      type: 'text',
      message: 'Safety: a word that pauses every running agent until you say resume (empty for none)',
      default: 'pause',
    },
    yes('PREFS_STOP_DIGGING', 'Safety: confirm a problem is real before hunting its cause, stop after a couple of checks that find nothing, name what would make an approach a dead end before starting it, and stop repeating a command or approach that fails the same way twice?'),
    yes('PREFS_BLOCKED_COMMANDS', 'Safety: when a permission check blocks an install, schedule, service or push, never work around it; give you the exact command to run?'),
    yes('PREFS_PRIVATE_STAYS_LOCAL', 'Safety: private chats and anything captured from your own sessions never go to an outside model?'),
    {
      key: 'PREFS_AUTO_UPDATE_TOOLS',
      type: 'text',
      message:
        'Safety: agent tools your agents may update without asking you each time, comma-separated, such as quota-axi (each update is to a named version, checked, and can be undone; empty: every update waits for your word)',
      default: '',
    },
    yes('PREFS_PUBLIC_REPOS', 'Safety: in public repositories, a no-reply commit identity, no email trailers, pull request text naming nothing private, and a privacy scan before each push?'),

    // Tracking work in GitHub Issues with a private Home Repo (optional, off by default)
    yes('PREFS_ISSUES', 'Tracking work: keep work in GitHub Issues, code repos in their own and everything else in one private Home Repo (works with the triage and setup-matt-pocock-skills skills)?', {
      default: false,
    }),
    {
      key: 'PREFS_HOME_REPO',
      type: 'text',
      path: true,
      message: 'Tracking work: the local folder of your Home Repo, best an existing private repo such as your dotfiles or config repo (a new folder becomes a new private repo; empty: rules only)',
      default: '',
      when: (ctx) => ctx.get('PREFS_ISSUES'),
    },
    {
      key: 'PREFS_OTHER_REPOS',
      type: 'text',
      message: 'Tracking work: the local folders of your other repos, separated by commas, for one pointer line each in the Home Repo (empty for none)',
      default: '',
      when: (ctx) => Boolean(ctx.get('PREFS_HOME_REPO')),
    },
    yes('PREFS_HOME_REPO_GITHUB', 'Tracking work: write to GitHub for the Home Repo (create it as a private repo when it has none, and add the triage, type and priority labels)?', {
      when: (ctx) => Boolean(ctx.get('PREFS_HOME_REPO')),
    }),

    // The optional taste preset (templates/preferences/taste-preset.md), off unless you turn it on
    yes('PREFS_TASTE_PRESET', "Taste: add the template author's taste preset (screen taste, review and workflow habits, written as generic rules)?", { default: false }),

    // Your private layer
    {
      key: 'PREFS_PRIVATE_RULES',
      type: 'text',
      path: true,
      message:
        'Private rules: a Markdown file outside this clone with your own extra rules under the headings Everywhere, Sessions, Workers, Second mates and Reviewer, read when it exists (empty for none)',
      default: PRIVATE_RULES_DEFAULT,
    },
    {
      key: 'SETUP_OVERLAY',
      type: 'text',
      path: true,
      message:
        'Private overlay: a folder outside this clone with your own changes to files this setup writes, laid over them on every run (docs/full-workflow.md); used when it exists (empty for none)',
      default: OVERLAY_DEFAULT,
    },
  ]),

  async install(ctx) {
    const targets = ctx.get('PREFS_TARGETS');
    if (!targets.length) throw new Skip('no targets selected');

    const cards = cardsOn(ctx) ? cardsPath(ctx) : null;
    if (cards) {
      await ctx.step('decision-card template', () => ctx.writeFile(cards, ctx.template('preferences/decision-cards.html'), { onConflict: 'ask' }));
      await ctx.step('hide tray script', () => ctx.writeFile(hideKitPath(ctx), ctx.template('preferences/hide-kit.js'), { onConflict: 'ask' }));
      await ctx.step('comment-card template', () => ctx.writeFile(commentCardsPath(ctx), ctx.template('preferences/comment-cards.html'), { onConflict: 'ask' }));
      await ctx.step('answered-pages check', () => ctx.writeFile(reviewCheckPath(ctx), ctx.template('preferences/bin/review-pages.mjs'), { onConflict: 'ask' }));
      // Each Claude Code session starts with a count of the review pages, not the list of every page.
      if (targets.includes('claude')) {
        await ctx.step('review-pages count at session start', () => setHook(ctx, 'SessionStart', reviewCheckPlace, `node "${reviewCheckPath(ctx)}" --count`));
      }
      if (ctx.get('PREFS_PAGE_PICKUP')) await ctx.step('page pickup', () => installPagePickup(ctx));
    }

    if (targets.includes('claude')) {
      await ctx.step('rules check', () => ctx.writeFile(rulesCheckPath(ctx), ctx.template('preferences/bin/rules-check.mjs'), { onConflict: 'ask' }));
    }

    const issues = ctx.get('PREFS_ISSUES');
    if (issues) await ctx.step('GitHub check', () => installGithubCheck(ctx, targets.includes('firstmate') && !ctx.forOs(TARGETS.firstmate.unsupported)));

    const log = ctx.get('PREFS_DECISIONS_LOG');
    const privateRules = readPrivateRules(ctx);
    const tastePreset = readTastePreset(ctx);
    const get = (key) => ctx.get(key);
    const opts = { cardsPath: cards, hideKitPath: cards && hideKitPath(ctx), commentCardsPath: cards && commentCardsPath(ctx), reviewCheckPath: cards && reviewCheckPath(ctx), githubCheckPath: issues && githubCheckPath(ctx), decisionsPath: log ? ctx.path(log) : null, privateRules, tastePreset, kunPath: kunPath(ctx) };
    for (const name of targets) {
      const target = TARGETS[name];
      await ctx.step(name, () => {
        const reason = ctx.forOs(target.unsupported);
        if (reason) throw new Skip(reason);
        return ctx.writeFile(target.file(ctx), target.render(get, opts), { onConflict: 'ask' });
      });
    }
    if (targets.includes('claude')) {
      // The rules only some kinds of work need, as skills the agent loads when that work comes up.
      for (const [name, text] of Object.entries(renderPreferenceSkills(get, opts))) {
        await ctx.step(`skill ${name}`, () => ctx.writeFile(path.join(claudeDir(ctx), 'skills', name, 'SKILL.md'), text, { onConflict: 'ask' }));
      }
    }
    if (targets.includes('firstmate') && !ctx.forOs(TARGETS.firstmate.unsupported)) {
      const home = firstmateHome(ctx);
      // config/brief-include.md (Firstmate's docs/configuration.md "Home brief include") is appended
      // to every worker brief: house style, vault-first line, helper model, build rules, principle checker, taste preset, private lines.
      const brief = renderBriefInclude((key) => ctx.get(key), { checkerPath: checkerPath(ctx), privateRules, tastePreset, vault: vaultSetup(ctx), kunPath: opts.kunPath });
      if (brief) await ctx.step('firstmate worker briefs', () => ctx.writeFile(path.join(home, 'config', 'brief-include.md'), brief, { onConflict: 'ask' }));
      // Each second-mate home reads only its own include, so the same lines go there as a marked
      // block around which the home's own lines stay. Homes come from the main home's registry.
      // Only the homes the person chose in the firstmate module (FIRSTMATE_MATE_HOMES); the rest stay untouched.
      const { chosen: mates, left } = pickHomes(registeredHomes(home), ctx.get('FIRSTMATE_MATE_HOMES') ?? ctx.answers.get('FIRSTMATE_MATE_HOMES'));
      for (const mate of brief ? left : []) ctx.skip(`${mate} is not in FIRSTMATE_MATE_HOMES; its worker brief was left untouched`);
      for (const mate of brief ? mates : []) {
        await ctx.step(`firstmate worker briefs ${path.basename(mate)}`, () => {
          if (!fs.existsSync(path.join(mate, '.fm-secondmate-home'))) throw new Skip(`${mate} is not a second-mate home (no .fm-secondmate-home)`);
          const file = path.join(mate, 'config', 'brief-include.md');
          const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
          for (const heading of briefCopies(current, brief)) {
            ctx.info(`${file}: "${heading.slice(3)}" repeats a generated section, so the generated one replaces it (a backup is kept)`);
          }
          return ctx.writeFile(file, mergeBriefBlock(current, brief), { onConflict: 'replace' });
        });
      }
      // data/captain-shared.md in the main home is copied read-only into every second-mate home.
      const shared = renderCaptainShared(privateRules);
      if (shared) await ctx.step('firstmate second mates', () => ctx.writeFile(path.join(home, 'data', 'captain-shared.md'), shared, { onConflict: 'ask' }));
    }
    const home = issues && ctx.get('PREFS_HOME_REPO');
    if (home) {
      await setupHomeRepo(ctx, { dir: home, others: otherRepos(ctx), github: ctx.get('PREFS_HOME_REPO_GITHUB') });
    }
    ctx.info('edit the written file any time; re-running asks before replacing your edits (and keeps a backup)');
  },
};
