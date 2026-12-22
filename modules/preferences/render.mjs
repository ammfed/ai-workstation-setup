// Turns preference answers into Markdown rules. Pure: `get(key)` returns an answer.
// The rules are split by how often a session needs them: a short core file that loads in every
// session (`renderPreferences`), and five skills that load when their kind of work comes up
// (`renderPreferenceSkills`). Firstmate's captain.md holds both (`renderCaptain`).
// docs/working-preferences.md lists every rule, why it exists and where it lives.

// A plain-English house style based on Simplified Technical English (ASD-STE100), adapted.
const STE_RULES = [
  'House style for everything written to the user (instructions, warnings, questions, action items, status lines), based on Simplified Technical English (ASD-STE100):',
  'One instruction per sentence, as a command. Put the condition first, then the command ("If the check fails, stop and tell me.").',
  'Use active voice and name who acts.',
  'Keep sentences mostly short. Keep paragraphs to six sentences or fewer, one topic each.',
  'Use simple tenses (present, past, "will"). Keep the small words such as "the" and "to"; no telegraphic shorthand.',
  'Use one word for one thing every time (for example start, stop, finish, examine, undo, pull request). Do not swap in synonyms for variety.',
  'Use verbs, not noun phrases ("check", not "perform a check of"). No semicolons and no em dashes.',
  'In a warning, state the risk in plain words first, then the command, then what can go wrong.',
  'Relax the style for a warm opening or closing line, the reason behind a recommendation, and short acknowledgements, but never inside an instruction or a warning. Vary sentence length so it does not read as monotone.',
  'The house style does not apply to anything written as the user for other people (documents, emails, decks, pull request text): those follow the rules for outward writing.',
];

// Rules written both for sessions and for Firstmate's workers, so the two never drift apart.
const TEST_FIRST_RULE =
  'Build product code test-first at the seams the spec names (tdd, codebase-design skills when installed). Prototypes, docs and config are not test-first.';
// With the pinned copy the skills module keeps (kunPath), sessions read Kun from it instead of
// running the kun skill, which fetches Kun's newest text from upstream unreviewed.
function kunRule(kunPath) {
  const start = 'At the start of real work (a feature, a bug, a refactor, a plan, research or an explainer), ';
  const skip = 'Skip it for small clear tasks (a typo, a version bump, a config tweak), status replies and helper subagents.';
  if (kunPath) {
    return `${start}read Kun's ENTRY.md in \`${kunPath}\` once and follow the route it gives for that kind of work. That copy is pinned to a reviewed version, so do not run the kun skill's pull script. Open Kun's other files there only when a check names them, and read again only in a new session or after compaction. ${skip}`;
  }
  return (
    `${start}run /kun once (the kun skill, when installed) and follow the route its ENTRY.md gives for that kind of work. At that start read ENTRY.md only; open its other files only when a check names them. ` +
    `Later checks in the same session reuse that load; run it again only in a new session or after compaction. ${skip}`
  );
}
// Written to worker briefs only when a vault is configured; sessions get the same lines from the
// second-brain rules file. It names the search tool that rules file names, bin/search, only when
// second-brain installed it.
function vaultRule(vault) {
  if (!vault) return null;
  const search = `search it with \`rg\`${vault.search ? ' or `bin/search`' : ''}`;
  return `Before you start, check the notes vault at \`${vault.path}\` for past decisions, findings and rulings on the work: find a note by its folder and file name, or ${search}. Trust the newest dated line, and check an open item against the live tracker before you act on it.`;
}
// Ownership, after the vendor's "Prompting Claude Fable 5.2" guide ("Say who owns the code", "Keep
// caution from piling up"). The sentence is the vendor's own, word for word: with it a model merges
// repeated code and fixes nearby problems far more often, and a scope rule elsewhere does not cancel
// it, so it goes only where restructuring is wanted. Naming the steps that need no go-ahead is the
// lever the guide measured; a general "act more freely" changed nothing.
export const OWNERSHIP_SENTENCE = "This codebase is yours: what it's for and how it's built are your call, and you'll keep building on it.";
const NO_GO_AHEAD =
  'retrying a call that is safe to repeat, fixing a bug your change exposes, merging repeated code in code you own, adding or fixing tests, and updating docs your change made wrong';
const GLOSSARY_RULE =
  'Every project and every onboarding has a `GLOSSARY.md` from its first day, before any build, even when the work is only collecting emails, meetings or notes. ' +
  "Create it with the domain-modeling skill (its GLOSSARY-FORMAT.md), in the repo or, for a project with no repo, in the project's working folder. " +
  'Read it before real work and use its terms, and add each new term as it appears in the material. ' +
  'Beyond the format\'s term list, keep a "How the parties relate" section (who answers to, pays, signs for or receives from whom), an "Open questions" section for what the material leaves unclear, the source of each fact, and the material\'s own word when it is in another language. ' +
  'When the user asks about a term or a relationship, answer from the glossary and link to the file; if the answer was missing or wrong there, write it back in the same turn, so the answer never lives only in a chat. ' +
  "Record a decision that is hard to reverse, surprising and a real trade-off as a decision record (ADR) in `docs/adr/` beside the glossary, using the domain-modeling skill's ADR-FORMAT.md, and read the decision records in an area before changing it.";

// Every helper gets a model named for it, picked from the task-type rows. Shared by the skill and the worker brief.
function namedHelperRule(get) {
  const routing = get('PREFS_MODEL_ROUTING');
  if (!routing || routing === 'none') return '';
  return `Name the model of every helper, subagent or workflow agent you start. A helper with no model copies its parent's model and effort, so an unnamed helper under an expensive parent runs expensive too. Pick each helper's model from the task-type rules in the models-and-research skill, never by habit, and size a fan-out to the work${
    get('PREFS_QUOTA') ? ' after checking `quota-axi`' : ''
  }. The machine default for an unnamed helper (\`CLAUDE_CODE_SUBAGENT_MODEL\` in \`~/.claude/settings.json\`) is a backstop only.`;
}

// The helper model table, carried as written (sources and links kept) into models-and-research.
const HELPER_MODEL_TABLE = `Sources: A = "Choosing the right model", https://platform.claude.com/docs/en/about-claude/models/choosing-a-model (official documentation). B = Claude Code "Subagents", https://code.claude.com/docs/en/sub-agents (official documentation). C = "Models overview" prices, https://platform.claude.com/docs/en/models/overview (official documentation): per million tokens in/out, Fable 5.2 $8/$40, Opus 5.5 $4/$20, Sonnet 5.5 $2/$10, Haiku 5.5 from $0.10/$0.50.

| Task kind | Model and effort | Why |
|---|---|---|
| Fetch, read, look up, summarise, high-volume extraction | Haiku 5.5 | A: lowest price, "high-volume intelligent processing", "subagent tasks"; B: Claude Code's own web-fetch and docs helpers run on Haiku |
| Check a finding against its sources, draft, analyse data, small code | Sonnet 5.5, medium | A: "everyday coding, agent, and enterprise workloads", "data analysis, content creation" |
| Build to a settled spec, supervise, routine review | Opus 5.5, medium | A: "most workloads start with Claude Opus 5.5"; tune effort before changing model |
| Plan, architecture, judge other work, hard or unknown bugs | Opus 5.5, high | A: "complex agentic coding and enterprise work" |
| Hours-long lead session, multistep deep research or review carried to a finished document | Fable 5.2, only when the user names it | A: Fable when Opus at xhigh or max still falls short; it costs twice Opus (C) |
| A helper whose model nobody set | Sonnet 5.5 (CLAUDE_CODE_SUBAGENT_MODEL) | B: a helper with no model takes the parent's; the variable is the fallback before that |

A lead keeps the judgment and hands bulk work to lower-cost models (A, "Combine models"). Size a fan-out to the work and to quota-axi; none of these sources sets a number.`;

function delegateRule(get) {
  const cli = get('PREFS_DELEGATE_RETRIEVAL');
  if (!cli) return '';
  const fallback = get('PREFS_DELEGATE_FALLBACK_MODEL');
  return `Hand retrieval-heavy work (large document sweeps, broad web reading, bulk page reads) to \`${[cli, get('PREFS_DELEGATE_MODEL') && `--model ${get('PREFS_DELEGATE_MODEL')}`].filter(Boolean).join(' ')}\` and reason over what it returns. Keep decisions and code changes with the main agent.${
    fallback ? ` If it reports a Gemini quota error, use \`${[cli, `--model ${fallback}`].join(' ')}\` instead.` : ''
  }`;
}

// The image model the user picked for generated images. Shared by the skill and the worker brief.
function imageModelRule(get) {
  const model = String(get('PREFS_IMAGE_MODEL') || '').trim();
  if (!model) return '';
  return `Where a task needs generated images (posters, slides, scenes, illustrations), use \`${model}\` unless the user names another model for that task. Read its prompting guide first and write prompts the way it says. Brand files never go to the image model; logos are added locally.`;
}

const bullets = (title, lines) => {
  const kept = lines.filter(Boolean);
  return kept.length ? `## ${title}\n\n${kept.map((l) => `- ${l}`).join('\n')}\n` : '';
};

const PRIVATE_NOTE = "From the user's private rules file. They are changed there and the installer re-run, not edited here.";
const TASTE_NOTE = "From the template's optional taste preset (PREFS_TASTE_PRESET). Turn it off and re-run the installer to remove these lines.";

// The taste preset section: its Everywhere lines plus the lines of `also` (sessions or workers).
function tasteSection(tastePreset, also) {
  const lines = [...(tastePreset?.everywhere ?? []), ...(tastePreset?.[also] ?? [])];
  return lines.length ? `## Taste preset\n\n${TASTE_NOTE}\n\n${lines.map((l) => `- ${l}`).join('\n')}\n` : '';
}

// Firstmate's config/brief-include.md, appended to every worker brief: the house style for what
// workers write to firstmate (never the deliverable itself), the vault-first line, the helper-model rule, the standing
// build rules, the principle checker and fresh reviewer before done, the taste preset's Everywhere lines when it is on,
// and the private Everywhere and Workers lines.
// Empty when none of them applies. `checkerPath` is the installed principle checker, or null.
export function renderBriefInclude(get, { checkerPath, privateRules, tastePreset, vault, kunPath } = {}) {
  const parts = [];
  if (get('PREFS_WRITING_STYLE') === 'ste') {
    parts.push(
      [
        '## Writing style: Simplified Technical English (house style)',
        '',
        'Write your status lines, reports, questions and notes for firstmate in this style (based on ASD-STE100, adapted):',
        ...STE_RULES.slice(1, 8).map((rule, i) => `${i + 1}. ${rule}`),
        '',
        'This style does not apply to the deliverable itself when it is written for other people (product copy, user-facing text, documents written as the user, code, commit messages, pull request descriptions): follow the project\'s and the brief\'s own rules there.',
        '',
      ].join('\n'),
    );
  }
  parts.push(
    bullets('Room to work', [
      get('PREFS_OWNERSHIP') &&
        'Your task brief says who owns the code. When it says the code is yours, reshape what serves the goal: merge repeated code, fix the problems you find nearby, add tests. When it does not, change what the task needs, fix the bugs your change exposes, and report other problems you find.',
      get('PREFS_OWNERSHIP') &&
        `These steps need no go-ahead: ${NO_GO_AHEAD}. The brief's own rules on merging, pushing, destructive actions and decisions still hold.`,
      get('PREFS_OWNERSHIP') &&
        'List every change in your report, small ones too, and put any change to how an existing feature behaves on its own line, so the reviewer can find it without reading the whole diff.',
    ]),
  );
  // The worker's side of the long-task brief rule in running-workers (PREFS_MODEL_GUIDE): keep going
  // through ordinary obstacles and stop only where nothing can move.
  parts.push(
    bullets('Finishing work', [
      get('PREFS_MODEL_GUIDE') &&
        'Do not stop while you still owe work the brief asked for. Work through ordinary obstacles (errors, timeouts, locked files, empty results, failing tools): diagnose them, then wait and retry, fix the request, or use another tool. Retrying a call that is safe to repeat needs no approval.',
      get('PREFS_MODEL_GUIDE') &&
        'Stop only when nothing can move without firstmate or the user, or when a blocker was put there on purpose. Then say plainly what you found. This does not remove the need for a go-ahead on risky or destructive actions.',
    ]),
  );
  parts.push(bullets('Past decisions', [vaultRule(vault)]));
  parts.push(bullets('Helper models', [namedHelperRule(get), delegateRule(get), imageModelRule(get)]));
  parts.push(bullets('Building', [get('PREFS_KUN') && kunRule(kunPath), get('PREFS_TEST_FIRST') && TEST_FIRST_RULE, get('PREFS_GLOSSARY_ADR') && GLOSSARY_RULE]));
  const checker = checkerPath && (/\s/.test(checkerPath) ? JSON.stringify(checkerPath) : checkerPath);
  // Workers run the checks their brief names, so the playbook's fresh reviewer (rule R3) is named here too.
  const checks = get('PREFS_PRINCIPLE_CHECKS') && checker;
  parts.push(
    bullets('Principle checks', [
      checks &&
        `Before you report done on anything with a screen (a page, an app screen, a prototype, a document layout), run \`node ${checker} <its files or folder>\`. Add \`--phone\` when it is built for other people. Fix every \`fail\` line first. List each \`check\` line in your report for the reviewer. The full list is in principles/checks.md beside the checker.`,
      checks &&
        'Before a page or screen goes to the user, have a fresh reviewer that did not build it check its screenshots, briefed as "Reviewer brief" in principles/checks.md says. Fix each finding or turn it into a card for the user, and list the findings in your report.',
    ]),
  );
  parts.push(tasteSection(tastePreset, 'workers'));
  const own = [...(privateRules?.everywhere ?? []), ...(privateRules?.workers ?? [])];
  if (own.length) parts.push(`## Private rules\n\n${PRIVATE_NOTE}\n\n${own.map((l) => `- ${l}`).join('\n')}\n`);
  return parts.filter(Boolean).join('\n');
}

// A second-mate home's config/brief-include.md keeps its own lines, so the generated lines go in
// a marked block: a re-run replaces only the block, and a file without one gets it at the end.
// The block is the one copy of each generated section. A section of the home's own on the same
// topic goes, whether a copy of the main home's file (no markers) or a hand-written variant: its
// heading is a generated one, alone or followed by a note in brackets ("## Helper models (ours)").
// Two copies of one rule drift apart, and a worker then follows whichever it read last.
export const BRIEF_BLOCK_START = '<!-- ai-workstation-setup: start of generated lines. A re-run replaces this block; keep your own lines outside it. -->';
export const BRIEF_BLOCK_END = '<!-- ai-workstation-setup: end of generated lines -->';

function blockBounds(text) {
  const start = text.indexOf('<!-- ai-workstation-setup: start');
  const end = text.indexOf(BRIEF_BLOCK_END);
  if (start === -1 && end === -1) return null;
  if (start === -1 || end < start) throw new Error('the generated-lines block has a missing or misplaced marker; fix the markers by hand');
  return { start, end: end + BRIEF_BLOCK_END.length };
}

// Splits text outside the block into the sections it keeps and the headings of those that go.
function withoutCopies(text, brief) {
  const generated = brief.split('\n').filter((l) => l.startsWith('## '));
  const copy = (heading) => generated.some((g) => heading === g || heading.startsWith(`${g} (`));
  const parts = text.split(/^(?=## )/m);
  const dropped = parts.map((part) => part.split('\n')[0]).filter(copy);
  return { kept: parts.filter((part) => !copy(part.split('\n')[0])).join(''), dropped };
}

/** Headings of the home's own sections that a merge with `brief` removes as copies. */
export function briefCopies(current, brief) {
  const text = String(current || '');
  const at = blockBounds(text);
  const outside = at ? [text.slice(0, at.start), text.slice(at.end)] : [text];
  return outside.flatMap((part) => withoutCopies(part, brief).dropped);
}

export function mergeBriefBlock(current, brief) {
  const block = `${BRIEF_BLOCK_START}\n\n${brief.trimEnd()}\n\n${BRIEF_BLOCK_END}\n`;
  const text = String(current || '');
  const at = blockBounds(text);
  if (!at) {
    const own = withoutCopies(text, brief).kept.trimEnd();
    return own ? `${own}\n\n${block}` : block;
  }
  const before = withoutCopies(text.slice(0, at.start), brief);
  const after = withoutCopies(text.slice(at.end).replace(/^\n/, ''), brief);
  // Text with nothing removed keeps its own spacing, so a re-run changes only the block.
  const head = before.dropped.length ? (before.kept.trimEnd() ? `${before.kept.trimEnd()}\n\n` : '') : text.slice(0, at.start);
  const tail = after.dropped.length ? (after.kept.trim() ? `\n${after.kept.trimEnd()}\n` : '') : after.kept;
  return `${head}${block}${tail}`;
}

// Firstmate's data/captain-shared.md in the main home, which every second mate reads (read-only
// there): the private Everywhere and Second mates lines. Empty when there are none.
export function renderCaptainShared(privateRules) {
  const lines = [...(privateRules?.everywhere ?? []), ...(privateRules?.['second mates'] ?? [])];
  if (!lines.length) return '';
  return `# Shared captain preferences

<!-- memory tiers: see the stow skill -->

Main-authoritative: the main Firstmate home owns this file, and every second-mate home gets a
read-only copy. Do not edit it in a second-mate home. Route a new preference to the main
Firstmate through a marked status line or a document pointer.

Written by ai-workstation-setup from the Everywhere and Second mates headings of your private
rules file. Change that file and re-run the installer, which asks before replacing a changed copy.

${lines.map((l) => `- ${l}`).join('\n')}
`;
}

// The on-demand skills, in the order the core file lists them. `title` heads the skill file,
// `description` is what the agent sees at startup to decide when to load it, and `when` is the
// core file's one-line pointer to it.
export const PREFERENCE_SKILLS = {
  'writing-for-others': {
    title: 'Writing for other people',
    description:
      "The user's rules for anything written for other people: documents, emails, decks, pull request text, published pages, copy, text in another language, and questionnaires for a colleague or vendor. Use before drafting or editing any of these.",
    when: 'before writing anything other people will read, or text in another language',
  },
  'status-and-away': {
    title: 'Status and away mode',
    description:
      "The user's rules for status and progress replies, the daily nothing-forgotten check, live-state checks, the order of queued work, and away mode. Use for any status, progress or \"where are we\" reply, and whenever the user says they are leaving, going to bed, offline or back.",
    when: 'for any status or progress reply, and when the user says they are away or back',
  },
  'review-pages': {
    title: 'Review pages',
    description:
      "The user's rules for review pages (Lavish decision-card pages) and prototypes: when to use a page, the card template, layout, previews, screenshot checks, opening and sending the link, collecting answers, and pages for invited colleagues as private Claude artifacts with comments. Use whenever a decision, plan, report, prototype or look-and-feel change goes in front of the user.",
    when: 'before building, checking or sending a review page, or showing the user a prototype',
  },
  'running-workers': {
    title: 'Running workers and building',
    description:
      "The user's rules for briefing, supervising and landing work done by worker agents, for building something new, and for setting up an agent you do not run with a kit: research first, one whole brief, validation, pull requests, public repositories, deadlines and kits. Use when briefing a worker or helper, starting a build, opening or landing a pull request, bringing a tool into a hosted agent, or guiding someone through a setup you cannot see.",
    when: 'before briefing a worker or helper, starting a build, landing a pull request, or setting up an agent you do not run',
  },
  'models-and-research': {
    title: 'Models and research',
    description:
      "The user's rules for choosing a model and effort, handing work to helper models, quota limits, and research: browsers, sources, current products and models, and prices. Use before delegating work or choosing a model, and before any research or any answer about current tools, models, products or prices.",
    when: 'before choosing a model, handing work to a helper, or doing research or naming current tools, products or prices',
  },
};

// The made-up example rows of the status progress chart: the same 10-cell scale for every
// project, the counted figure, and the current step or state in words.
const STATUS_CHART = [
  'Website       ██████░░░░  6 of 10 steps · building screens',
  'Data import   ██░░░░░░░░  2 of 9 · waiting on your answers',
  'Onboarding    ░░░░░░░░░░  on hold',
];

// Every rule, placed in its home: 'core' or one of PREFERENCE_SKILLS. Each home keeps its
// sections in the order they are added; empty sections and empty homes are left out.
function placeRules(get, { cardsPath, hideKitPath, commentCardsPath, reviewCheckPath, githubCheckPath, decisionsPath, kunPath } = {}) {
  const homes = {};
  const add = (home, title, lines) => {
    const kept = lines.filter(Boolean);
    if (!kept.length) return;
    const sections = (homes[home] ??= []);
    const found = sections.find((s) => s.title === title);
    if (found) found.lines.push(...kept);
    else sections.push({ title, lines: kept });
  };

  const status = get('PREFS_STATUS');
  const days = get('PREFS_STALE_DAYS') || '2';
  const buildCap = /^[1-9]\d*$/.test(String(get('PREFS_BUILD_CAP') ?? '').trim()) ? String(get('PREFS_BUILD_CAP')).trim() : '';
  const decisions = get('PREFS_DECISIONS');
  const cards = decisions === 'cards' || decisions === 'both';
  const allCards = cards && cardsPath && get('PREFS_PAGES_ALL_CARDS');
  const grill = get('PREFS_GRILL');
  const browser = get('PREFS_RESEARCH_BROWSER') === 'separate';
  const away = get('PREFS_AWAY_MODE');
  const act = get('PREFS_AUTONOMY') === 'act';
  const habits = get('PREFS_HABITS');
  const merge = get('PREFS_MERGE');
  const routing = get('PREFS_MODEL_ROUTING');

  // Core: what almost every session needs.
  add('core', 'How to reply', [
    get('PREFS_PLAIN_LANGUAGE') &&
      'Write in plain, natural, friendly words, like a capable colleague talking. Explain a thing before naming it. No internal codes, invented jargon or arrow shorthand in place of sentences.',
    get('PREFS_PLAIN_LANGUAGE') && 'Keep replies short. Go into detail only when asked or when a decision needs it.',
    get('PREFS_NO_NARRATION') &&
      'Give the result, not a commentary on your own steps. A few words between tool calls is fine, but no private plans or checklists. If something failed or is still running, say so as a fact about the work.',
    get('PREFS_NO_EM_DASHES') && 'Do not use em dashes. Use a period, a comma, or a plain conjunction instead.',
    habits && "End every reply with the next actions, the user's first.",
    habits && 'When the user says they are lost or a reply is too long, give the shortest plain answer, with no list of what was checked.',
    habits && 'When asked for an opinion, give a real one with its reason.',
    get('PREFS_CALM_WORD') &&
      `When the user says "${get('PREFS_CALM_WORD')}", switch to a calm mode: batch tool calls, stop in-between updates, and give only the answer.`,
    get('PREFS_HONEST_NUMBERS') &&
      'When a number is uncertain, give a range or say "not yet known", never a single made-up figure. Charts are plain bars or small multiples on a shared scale, never radar or gauge charts.',
    get('PREFS_LINK_DELIVERABLES') &&
      'Every finished item that produced something carries a link to it: a full https URL for anything online, an absolute path for a local file.',
  ]);
  add('core', 'House style', get('PREFS_WRITING_STYLE') === 'ste' ? STE_RULES : []);

  add('core', 'Decisions', [
    'Bring the user genuine decisions only, never tool permissions or command mechanics.',
    decisions === 'cards' &&
      'Put decisions on a Lavish decision-card page (lavish-axi): one decision at a time with "1 of N" and a progress fill, a visual preview for every option, a short "why" kept closed, and every answer sent together after a one-screen recap.',
    decisions === 'both' &&
      'Ask quick questions, yes-or-no ones too, with the question tool: a preview on every option, a recommendation, and the open questions in one call (up to four). Put a larger or visual decision, or more questions, on a Lavish decision-card page.',
    decisions === 'tool' &&
      'Ask decisions, yes-or-no ones too, with the question tool: a preview on every option, and the open questions in one call (up to four).',
    decisions === 'chat' && 'Ask decisions in chat, one at a time, with a short named list of options and the recommendation first.',
    !cards && get('PREFS_CHECK_ANSWERS_FIRST') &&
      'Before describing a question as still open, check whether the user already answered it. Never assume it is unanswered.',
    get('PREFS_ASK_BEFORE_CLOSING') &&
      `When work finishes, ask whether to close the finished or idle agents, sessions and review pages. Never close one unasked, and never leave a finished one open silently.${browser ? ' Research tabs the agent opened follow the research rule.' : ''}`,
    act &&
      "For ordinary judgment calls within a direction the user already set (a library, a helper tool, an implementation detail), decide and report the outcome instead of asking first. When unsure whether a call is the user's, act and flag it.",
    act &&
      'Always ask first for a decision only the user can make, a credential or access only they hold, or anything destructive, irreversible or security-sensitive.',
    act && get('PREFS_OWNERSHIP') && `In work you were given, these steps need no go-ahead: ${NO_GO_AHEAD}.`,
    get('PREFS_AUTONOMY') === 'ask' && 'Ask before acting on judgment calls, including small implementation choices.',
    decisionsPath &&
      `Keep the user's decisions in \`${decisionsPath}\`: record each ruling the moment it is made, with its date. If it is not in the file, it is not decided, and the newest ruling wins.`,
    decisionsPath &&
      'List what the user ruled out in the same file and never offer it again. Record a "not yet" as the condition that brings it back (for example "when real data exists"), not as a date, and check that condition before raising it again.',
    grill === 'every' &&
      'Every round of questions to the user runs the grilling method: map the open decisions, ask only the ones that can be answered now, give a recommendation on each, look facts up instead of asking for them, and ask the next round only after the answers.',
    grill === 'every' &&
      'Keep it balanced. When the intent and the request are clear enough, go ahead without asking. Ask only where a real gap would change the result, and never ask just to ask.',
    grill === 'gaps' &&
      'Question the user hard about a plan only when it has a real gap: an underspecified instruction, an untested premise, or something irreversible whose reasoning was never tested. Never as the default way to ask.',
  ]);

  add('core', 'Focus and priorities', [
    habits && 'When the user is working on one topic, keep status and questions to that topic and park the rest.',
    habits && '"Check X" is a question, not a go-ahead to widen the work. Ask before adding to a pass.',
    habits && 'Never hand the user a menu of what to run next. Choose, start, and report what started and what waits.',
    get('PREFS_CAPTURE_IDEAS') &&
      'When the user shares an idea, capture it and weigh it against the current priorities: fold it into current work when it fits, otherwise park it with a clear trigger that brings it back. Say in one line where it landed. If asked, give a real opinion with its reason.',
    get('PREFS_ORIENT') &&
      'End every project reply with one plain line that says where the work is on the map, the next step, who takes it and when. Name the step in words, never as a count such as "step 3 of 6". Say when as an event or a day, not a clock time. When the user takes the next step, say exactly what they need to do and link to it.',
    get('PREFS_FINISH_FIRST') &&
      'Prefer finishing over expanding. Once something works, stop instead of proposing the next improvement, and suggest cutting scope at most once.',
    buildCap &&
      `Builds in progress are capped at ${buildCap}. A new build above that waits in the queue.`,
    get('PREFS_FINISH_FIRST') &&
      'State the case against a risky choice once, with the consequence named. If the user keeps it, go ahead and do not raise it again.',
  ]);

  add('core', 'Safety', [
    "Never put secrets, tokens, passwords or personal data in files, commits, pull requests, pages or logs. Secrets come from environment variables or the tool's own sign-in.",
    merge === 'explicit' &&
      'Merge a pull request only when the user explicitly says to merge that pull request. Approving the work is not a merge instruction. ' +
        'There are two exceptions, each only in a project where the user chose it in the setup line. Paperwork (notes, research, decision records, documents, prototypes) merges on green checks. Build slices merge into the build branch: the app merges each one at green checks after its review, also while the user is away. ' +
        'Product code into the default branch, sign-in, real data, a public repository and anything hard to undo still wait. Each merge made under an exception is told in one line.',
    merge === 'green' &&
      'You may merge your own pull requests once every check passes. Still ask before anything destructive, irreversible or security-sensitive.',
    get('PREFS_VERIFY_CAUSE') &&
      'Do not name a cause for a failure unless you checked it against evidence. Otherwise report it and say the cause is unknown.',
    get('PREFS_STOP_DIGGING') &&
      'A request to investigate is not proof that something is broken. Confirm the problem from real evidence first, or ask what the user saw. If about two checks turn up nothing, stop and report what is known.',
    get('PREFS_STOP_DIGGING') &&
      'Before you start an approach, write down what makes it a dead end. When a command, check or approach fails the same way twice, stop repeating it: a third identical run only spends tokens. Decide whether the execution or the approach broke, then try one other way: fix the request, wait for a busy tool, use another source, or change the approach as a whole, not its wording. If that fails too, report it with its error and carry on with the work that does not depend on it.',
    get('PREFS_BLOCKED_COMMANDS') &&
      'When a permission check blocks an install, a schedule, a service change, a push or a pull request, do not look for a way around it. Record the exact one-line command for the user to run, say what it is for, and carry on with the rest.',
    get('PREFS_PRIVATE_STAYS_LOCAL') &&
      "Private chats, and anything captured from the user's own sessions, never go to an outside model or service, including for a second opinion.",
    get('PREFS_PAUSE_WORD') &&
      `When the user says "${get('PREFS_PAUSE_WORD')}", stop every running agent in place, confirm each one stopped, and hold until the user says to resume. A new full task request right after a pause counts as the resume.`,
    habits && 'A statement is a claim until something shows it. Show the case that can fail, not only the passing one.',
    habits && 'When the user says a record is outdated, check it against reality before defending it.',
    'Say plainly when something was reasoned about rather than tested.',
  ]);

  const issues = get('PREFS_ISSUES');
  const homeRepo = get('PREFS_HOME_REPO');
  add('core', 'Tracking work', [
    issues && 'GitHub Issues is the record of work. A task, a bug or a plan lives in an issue, not only in a chat or a backlog file.',
    issues &&
      `A code repo keeps its own issues. Everything else goes to the Home Repo${homeRepo ? ` (\`${homeRepo}\`)` : ''} with a \`project:<name>\` label. Its AGENTS.md points to every other repo.`,
    issues &&
      "Finished work goes to GitHub in the same step. A step is done only when it is pushed to the project's repo and its issue is updated with the link. Only then report it done, with that link.",
    issues &&
      'A project with no repo keeps one open issue in the Home Repo. Update it after each finished step: what finished, what is next and where the files are. When a project starts, name its repo or its issue in its charter that same day.',
    issues &&
      "Keep private and raw material off GitHub: recordings, chats, emails, other people's documents and contact details. Say in the issue what stays local.",
    issues &&
      "This go-ahead covers pushes to the project's own repo and updates to its issue, nothing else. A new repo, a visibility change, a force push or a merge outside the merge rule (Safety) still needs the user's word.",
    issues && 'When a push is blocked or must wait, report that at once. Never report that step as done.',
    issues && "The user's items from a team repo go to the private Home Repo as issues with a link to the team item, never into the team repo.",
    issues && "The agent supervisor's backlog keeps only running jobs, each linked to its issue.",
    issues && 'A team tracker (such as ClickUp) is a reporting view, updated from the issues. A personal planner holds personal plans and day reminders only.',
    issues &&
      'While the user is away, agents take only issues the user labelled ready-for-agent or approved through to-tickets. Pull requests wait for the user (paperwork and Build slices aside, where the setup line chosen at the start of the project allows it).',
  ]);

  add('core', 'Before you start', [
    get('PREFS_KUN') && kunRule(kunPath),
    get('PREFS_GLOSSARY_ADR') && GLOSSARY_RULE,
    // Coordinators rarely loaded the playbook on their own (2 of 32 sessions over 14 days), so it is a rule.
    get('PREFS_FLEET_WORKFLOW') &&
      'When you coordinate a new goal or stage, load the workflow-playbook skill first.',
  ]);

  // writing-for-others
  add('writing-for-others', 'Writing as the user', [
    get('PREFS_OUTWARD_AS_USER') &&
      'Anything that goes to other people (documents, emails, pull request text, published pages) is written as the user, in their professional voice.',
    get('PREFS_OUTWARD_AS_USER') && 'Leave out agent and tooling labels, internal ids, source-type tags and speaker notes.',
    habits &&
      'When a fact is confirmed (a name, a date, a figure, a link), write the fact itself, never a placeholder for it. Keep a placeholder only for a fact that is still open, and list it as open.',
    get('PREFS_NATURAL_TRANSLATION') &&
      'When writing in another language, write it the way a native speaker in that field would, with the terms they actually use. Never translate literally from English.',
    get('PREFS_NATURAL_TRANSLATION') &&
      'Text that an audience fills in, such as a form, uses neutral wording in every language, never direct address. A form in two languages is one form with a language switch, a plain title and a short description.',
    get('PREFS_WRITING_PRINCIPLES') && 'Lead with the real point.',
    get('PREFS_WRITING_PRINCIPLES') && 'Give each strong claim its reason or evidence, and state uncertainty plainly.',
    get('PREFS_WRITING_PRINCIPLES') && 'No corporate filler, and no hedging that hides the actual view.',
    get('PREFS_WRITING_PRINCIPLES') && 'Before building a deck or document, agree its one-sentence point with the user.',
    get('PREFS_WRITING_PRINCIPLES') && 'Then draft it as plain paragraphs, and add a visual only where it is the evidence.',
    get('PREFS_ONE_DESIGN_SYSTEM') &&
      'When several design systems are available, use the one that matches the artifact type (for example documents, app screens, websites). Never mix two in one artifact.',
    get('PREFS_COPY_SECOND_OPINION') && 'For copywriting and translation, get a refinement pass from a second AI model.',
    get('PREFS_COPY_SECOND_OPINION') && 'Send it only the text being refined, never secrets, credentials or whole documents.',
    get('PREFS_COPY_SECOND_OPINION') && 'Decide the final wording yourself against these rules.',
  ]);
  add('writing-for-others', 'Questions for other people', [
    grill === 'every' && 'A gap only someone else can fill (a colleague, a vendor) becomes a short questionnaire for that person, not a question to the user.',
  ]);

  // status-and-away
  add('status-and-away', 'Status replies', [
    status === 'needs-you' &&
      'Every status, progress, catch-up or "where are we" reply uses one shape, for any project or set of projects. Keep it visual and minimal, so a reader gets the whole picture in ten seconds.',
    status === 'needs-you' && 'Open with a headline: one line of counts (for example "3 need you, 5 finished, 1 at risk").',
    status === 'needs-you' &&
      `Then a progress chart: one plain bar per project (or per stage when only one project is asked about), all on the same 10-cell scale, with the exact figure and the current step in words:\n\n  \`\`\`\n  ${STATUS_CHART.join('\n  ')}\n  \`\`\``,
    status === 'needs-you' && 'When a project has no counted total, leave its bar empty. The chart has no dates, no clock times and no radar or gauge charts.',
    status === 'needs-you' &&
      'Then action items: a short plain list, never a table. The user\'s own items come first, ranked by impact. Each line gives the action, a rough time cost, one link, and its dependency written as "after X" or "unblocks Y" when there is one. Fold older open review pages into one line.',
    status === 'needs-you' && 'Then AT RISK, only when something is stuck or slipping, with what it costs the user.',
    status === 'needs-you' && 'End with one Links line: the full link of each item finished since the last status.',
    status === 'needs-you' && 'Leave out any empty part, how the work was done, and work that did not change.',
    status === 'needs-you' &&
      'When the user asks for "ultra brief", cut every line to its shortest form, and drop AT RISK and the Links line unless they hold something.',
    status === 'needs-you' && 'When the user asks for detail, add a table with To do, Doing and Done as columns, one row per project, short cells.',
    status === 'board' &&
      'Open every status reply with the current work as one table whose three columns sit side by side: TODO, DOING, DONE. Each column lists its own items, one short line each. Never three stacked lists or three separate rows.',
    status === 'actions' &&
      "Answer a status request with a very short list of action items, the user's first, then point to the full report (its path or link) instead of repeating it.",
    status === 'board' &&
      "Then group what is left by who acts: the user's block labelled YOU, the agent's labelled with its own role name (for example FIRST MATE), never ME.",
    status === 'board' && 'Use small text bars and boxes where they carry meaning, and nothing decorative.',
    status === 'brief' && 'Open every status reply with the answer in a sentence or two.',
    status === 'brief' && 'Then give brief action items, grouped by who acts: the user first, then the agent.',
    status !== 'none' &&
      'Show progress as counts like "3 of 5": done items over a named total (steps, cards, files, checks), never an estimated percentage. When no total exists, write "not yet known" or the raw count. A word always carries the state (on hold, waiting on you, blocked, done), never colour or a bar alone.',
    status !== 'none' &&
      'When the user asks for status "on every reply" for a topic or list, end every later reply with a one-line version of its progress (its chart row when the status has a chart: bar, figure, current step), until the user says stop or puts that topic on hold. A hold stops the line.',
    get('PREFS_DAILY_CHECK') && 'Once a day, at the top of the first status, run a nothing-forgotten check.',
    get('PREFS_DAILY_CHECK') &&
      `Show anything real it finds: review-page answers not yet collected${reviewCheckPath ? ` (\`node ${reviewCheckPath} --days 14\` lists them)` : ''}, anything waiting on the user for more than ${days} days without being brought back, and standing rules with no evidence that they ran.`,
    get('PREFS_DAILY_CHECK') && 'Verify each item before calling it dropped.',
    get('PREFS_ISSUES') && githubCheckPath &&
      `Before the first status reply of each day, and again before you say a project step is done, run \`node ${githubCheckPath}\`. It compares the newest work on this computer with its GitHub record. Act on each line it flags the same day, and tell the user about any that is still open.`,
  ]);
  add('status-and-away', 'Live state and the queue', [
    get('PREFS_FLEET_WORKFLOW') && 'Workers report a status line only at phase changes and when finished, blocked or in need of a decision.',
    get('PREFS_FLEET_WORKFLOW') && 'Read the live state (status files, session lists) before reporting on it, and never guess.',
    get('PREFS_FLEET_WORKFLOW') && 'Before calling any work in progress, in final checks or finished, check its live state first.',
    get('PREFS_FLEET_WORKFLOW') && 'After each merge, check the queue. When a step of a multi-step plan lands, start the next step at once.',
    get('PREFS_FLEET_WORKFLOW') && 'Raise any wait longer than 30 minutes to the user within the hour.',
    get('PREFS_RESEQUENCE') && 'Reorder queued work by what blocks what and what unblocks the nearest deadline, without asking first.',
    get('PREFS_RESEQUENCE') && 'Then tell the user the new order and why. Still ask about anything only they can decide.',
  ]);
  add('status-and-away', 'Away mode', [
    away && 'When the user says they are away (commuting, asleep, offline for a while), keep going on work that is already approved.',
    away && 'While they are away, hold every new decision and anything irreversible, and send no routine progress messages.',
    away && 'When they return, open with a short return brief: what finished (with links), what waits on them, what is next.',
  ]);

  // review-pages
  add('review-pages', 'When to use a page', [
    get('PREFS_FLEET_WORKFLOW') && 'A review page is for a genuine decision, a look-and-feel change, or a plan the user should judge from the artifact.',
    get('PREFS_FLEET_WORKFLOW') && 'Status, yes-or-no questions and routine implementation choices do not get a review page.',
    get('PREFS_PREVIEW_BEFORE_BUILD') &&
      'When the user asks for a change to how something looks or feels, show it on a review page before building it, the same way as a decision.',
  ]);
  add('review-pages', 'Building the page', [
    allCards && `Every Lavish page starts from the card template at \`${cardsPath}\`: decisions, reports, plans, explainers and lessons alike.`,
    allCards && 'Show one card at a time with a visual beside it and minimal text. A card with nothing to choose gets a Next button instead of options.',
    allCards && "The template overrides lavish-axi's own design default and the look of boards that a skill brings with it. Use another look only when the user names one.",
    allCards && 'For a diagram on a page, use the diagram-design skill.',
    cards && cardsPath && !allCards && `Start each decision page from the template at \`${cardsPath}\`.`,
    cards && cardsPath &&
      'Every card but the first, and the recap, has a Back button that returns to the previous card with its pick and note filled in. Before sending a link, click Back on a middle card and check that it works.',
    cards && cardsPath &&
      'End each card with a short "Based on" line (the template\'s `based` field) that names the types of sources behind it, such as the user\'s notes, a design system or a usability study.',
    cards && hideKitPath &&
      `Every Lavish prototype, slide or doc page carries the hide tray, so the user can hide parts and send the list back as "remove these". Paste \`${hideKitPath}\` into a script just before </body> and call \`HideKit.attach(document.body)\`. The card template already has it.`,
    cards && get('PREFS_PAGE_SIDE_BY_SIDE') &&
      'Lay a decision page out horizontally: the decision card on one side and a canvas showing the current decision visually on the other. Never stack them vertically.',
    cards && get('PREFS_PAGE_FLIP_PREVIEWS') &&
      'For any visual choice, give every option its own preview and let the user flip between all of them (buttons or a dropdown). The canvas follows the option they select.',
    cards && get('PREFS_PAGE_FLIP_PREVIEWS') && "Never show only the recommended option's visual.",
    get('PREFS_OWNERSHIP') &&
      'How the page is built is your call: inside the template, choose the layout, the order of the cards and the visuals, and fix whatever a check finds without asking. What the page asks the user to decide stays theirs.',
    get('PREFS_PAGE_MINIMAL_TEXT') &&
      'Keep page text to the minimum: a title, the question, short option labels. No fluff, no small helper text, no explaining the obvious.',
    get('PREFS_PAGE_MINIMAL_TEXT') &&
      'Let visuals carry the meaning. Use a visual only where it shows the point better than a sentence, and prefer real screenshots and worked examples over drawn mock-ups.',
    get('PREFS_PAGE_PHONE') &&
      'Every review page also reads well on a phone (390 px wide): the card and its picture stack with no empty filler, body text is at least 14 px, and a wide diagram gets a phone version (for example a vertical list of steps) instead of shrinking to tiny labels.',
    get('PREFS_PAGE_PHONE') && 'Check a 390 by 844 screenshot before sending the link. The laptop layout stays as it is.',
    get('PREFS_PAGE_CHECK_BEFORE_SEND') &&
      'Check a set of options as one contact sheet (one image with every option side by side), not one screenshot per option. For a detailed check of many images, hand them to the `reader` subagent and take back a short verdict per image.',
    get('PREFS_PAGE_WIDE_HEADER') &&
      'Give review pages a generous header: a large title and intro text spread across the full page width, not squeezed into a narrow column.',
    get('PREFS_PROTOTYPE_CHECK') &&
      `Before the user sees a prototype, open it in the agent's browser at the user's target screen size first, then at laptop width${get('PREFS_PAGE_PHONE') ? ' and at phone width (390 px)' : ''}. Check that font sizes and column positions stay the same on every tab. Fix broken layout, unclear labels and dead ends first.`,
  ]);
  add('review-pages', 'Opening and sending', [
    cards && 'Create review pages without launching a browser tab (`--no-open`, or `LAVISH_AXI_NO_OPEN=1`).',
    cards && 'Never re-run the open command just to refresh a page; the running page already updates.',
    cards &&
      'Leave a page file as it is while the user has the page open and has not sent or ended it: Lavish reloads the page when its file changes, and that can wipe what they are typing. Queue the change and make it after they send or end the page.',
    cards && "Once the page is checked, open it once in the user's browser at hand-over and give the link: a page that is only linked is easily missed.",
    cards && away && 'While the user is away, open nothing; the link goes into the return brief.',
    cards && get('PREFS_PAGE_CHECK_BEFORE_SEND') &&
      "Before sending a page link, open the page in the agent's own browser and confirm by screenshot that its content actually shows: a page can load and still be stuck, blank or washed out. Fix it first, then send the link.",
    get('PREFS_PAGE_CHECK_BEFORE_SEND') && 'Always give the user the page link in chat, as a full URL.',
    get('PREFS_PAGE_FIRST') && 'When a decision waits on a page, build and check the page first, send the link, then stand by quietly until the user answers.',
    get('PREFS_PAGE_FIRST') && 'Do not ask the question anywhere else before the page is in front of them.',
    get('PREFS_PAGE_FIRST') && get('PREFS_PAGE_PREPARE_NEXT') && 'While waiting, prepare the next stage, but do not start it before approval.',
    get('PREFS_PAGES_TOGETHER') && 'When several review pages are in progress, hold the links until all open work is done. Keep giving brief status meanwhile.',
    get('PREFS_PAGES_TOGETHER') &&
      'Then check the pages against each other (each question asked once, dependencies in order, no clashing recommendations, one set of names), and send them together in the order to take them.',
  ]);
  add('review-pages', 'Answers', [
    cards && get('PREFS_CHECK_ANSWERS_FIRST') &&
      'Before calling a review page open, answered or unanswered, check whether the user already answered it. Never assume it is unanswered.',
    cards && get('PREFS_CHECK_ANSWERS_FIRST') && reviewCheckPath &&
      `Run \`node ${reviewCheckPath}\` before calling any review page open, answered or unanswered, including pages that other agents made (workers, second mates). It reads Lavish's own state without collecting anything and marks each page answered (answer waiting to be collected), answered-collected or waiting. Narrow it with \`--under <folder>\` or \`--days <n>\`.`,
    cards && get('PREFS_CHECK_ANSWERS_FIRST') &&
      "Do not trust `lavish-axi` alone for this: its list leaves out ended pages, so an answer sent with Send & End is not shown, and a page whose answer was collected looks the same as one nobody touched.",
    cards && get('PREFS_CHECK_ANSWERS_FIRST') &&
      'Poll only the pages you made. A poll takes the answer away from the agent that made the page, so for a page another agent made, read the check and pass the answer to that agent.',
    cards && get('PREFS_CHECK_ANSWERS_FIRST') &&
      'A poll consumes the answer it returns, so act on it or pass it on in the same turn. Answers stay queued until collected, so a long poll for a page you are waiting on can stay running.',
    cards && get('PREFS_CHECK_ANSWERS_FIRST') && 'Never reopen a page the user ended unless they ask.',
    cards && get('PREFS_CHECK_ANSWERS_FIRST') &&
      'A page that says it ended, or a link that loads, does not mean answers were lost: read the session status and pending answers first. Collect an answer to a page you made with `lavish-axi poll <file>`.',
  ]);
  add('review-pages', 'Pages for invited colleagues', [
    cards && commentCardsPath &&
      `Lavish stays the default for the user's own review pages. A page meant for colleagues starts from the comment-card template at \`${commentCardsPath}\`: the same card look, every card on one page, no Lavish send buttons, and a line on each card that asks for a comment. Keep each card's id stable between versions, so comment threads stay on their card.`,
    cards && commentCardsPath &&
      "Publish nothing and share nothing until the user has confirmed that their organisation allows pages to be hosted by Anthropic. After that, each share still needs the user's word for that page and those people.",
    cards && commentCardsPath &&
      'Publish the page as a private Claude artifact. Share it with "Only people invited", and add each colleague the user named as a Commenter. Never use "Anyone with the link".',
    cards && commentCardsPath &&
      "Read and answer the colleagues' comments with the ArtifactComments tool. Fold each answer back into the record the page serves, the same way as an answer from the user, and tell the user what came in.",
  ]);

  // running-workers
  add('running-workers', 'Briefing and landing', [
    get('PREFS_FLEET_WORKFLOW') && 'Give each worker a brief that names the goal, the branch, where it reports and what done means.',
    get('PREFS_FLEET_WORKFLOW') &&
      "Every brief names the stage skill or skills the work needs, taken from the workflow-playbook's stage table, and tells the worker to load them before starting. A worker loads a stage skill only when its brief names it.",
    get('PREFS_FLEET_WORKFLOW') && 'Work that can run in parallel goes to separate workers in separate worktrees.',
    get('PREFS_FLEET_WORKFLOW') &&
      'A task that takes time goes to a worker or a helper, not the main conversation. The main session stays on talking with the user and relays outcomes, links and decisions.',
    get('PREFS_FLEET_WORKFLOW') &&
      "When the user must type in an agent's window, name the window by the labels the user sees on screen (for example the workspace and tab names), never by internal ids, and give the exact words to type.",
    get('PREFS_FLEET_WORKFLOW') && 'Each worker lands its work by opening a pull request and watching its checks until they are green. Merging follows the merge rule in working-preferences.md.',
    get('PREFS_FLEET_WORKFLOW') && 'Decisions go to the user only at genuine forks. Act on work that nothing blocks.',
    get('PREFS_FLEET_WORKFLOW') &&
      'A permission prompt, a refused tool call or a command that needs running by hand is never escalated as a decision: state the blocker once in one line, then carry on with the work that does not depend on it.',
  ]);
  const own = get('PREFS_OWNERSHIP');
  add('running-workers', 'Ownership in briefs', [
    own &&
      `In a brief for code the agents build and keep building (this setup's own repositories, a prototype, a tool or product the user runs with agents), include this sentence word for word: "${OWNERSHIP_SENTENCE}" Without it a worker adds to the existing structure, even repeating code, and reports nearby problems instead of fixing them.`,
    own &&
      "Leave the sentence out, and say the change should stay small, where the user or someone else owns what is changed: the user's hand-written files (answers files, private rules, saved memory), the notes vault, a client's or another team's repository, upstream tools, and a small fix the user wants changed as little as possible. A scope rule elsewhere in the brief does not cancel the sentence, so leaving it out is the only way to turn it off.",
    // The core file holds the list of steps that need no go-ahead when it is written; point to it then.
    own &&
      `Name what the worker decides on its own (the shape of the code, the order of the work, its tools and method) and the routine steps that need no go-ahead (${act ? 'the list under Decisions in working-preferences.md' : 'retrying a call that is safe to repeat, fixing a bug its change exposes, merging repeated code in code it owns, adding tests, updating docs its change made wrong'}). A general "act freely" does nothing; named steps do.`,
    own &&
      "Ask the worker's report to list every change, small ones too, with any change to how an existing feature behaves on its own line. Before a worker's pull request is called ready, read its diff, not only its summary. A worker that owns the code makes changes nobody asked for (mostly tests and docs), sometimes changes how an existing feature behaves, and often leaves small changes out of its summary.",
  ]);
  add('running-workers', 'Building something new', [
    get('PREFS_BUILD_WHOLE_GOAL') &&
      'Before building something new, show the research and the user journeys on one review page, so the user decides from what they have seen.',
    get('PREFS_BUILD_WHOLE_GOAL') &&
      "Then give one builder the whole goal in a single brief (the user's words, the constraints, what done means) and let it run. Never feed a builder step by step.",
    get('PREFS_BUILD_WHOLE_GOAL') && 'Run the full validation pipeline once the first complete pass exists, not on every step.',
    get('PREFS_ROUTE') &&
      'Take a software project (building or changing an app, a tool or a codebase) through six steps, each with its skill when installed: ' +
        '1 Plan: write the idea down, judge fit and timing, and say so in one line. If the effort takes more than one session, start the map that workflow-playbook rule L1 describes, without being asked, and show it. wayfinder tracks the map as tickets when the user types /wayfinder or approves a Setup map that lists it. ' +
        '2 Decide: settle the open decisions in rounds of questions and record the answers (grilling, with domain-modeling for the glossary and decision records). ' +
        '3 Prototype: write a spec that names the test seams, with a throwaway prototype when the look or flow needs judging, and get it approved before building (prototype). Only the user starts to-spec, by typing /to-spec or approving a Setup map that lists it; until then open its skill file and follow it as the procedure. ' +
        `4 Breakdown: cut a spec too big for one change into tickets with their blocking edges. Only the user starts to-tickets, by typing /to-tickets or approving a Setup map that lists it; until then open its skill file and follow it as the procedure, with ${issues ? 'the issues (Tracking work)' : "the fleet's work queue"} as the tracker. ` +
        '5 Build: one builder builds the whole spec test-first (tdd, codebase-design). ' +
        '6 Ship: validate, open a pull request, and merge once approved (no-mistakes).',
    get('PREFS_ROUTE') &&
      'Short paths: a small clear change goes Plan, Build, Ship. A bug goes Plan, find the cause (diagnosing-bugs), Build with the reproduction as the regression test, Ship. Documents, review pages, research and one-off tasks do not take the route.',
    get('PREFS_TEST_FIRST') && TEST_FIRST_RULE,
    get('PREFS_MODEL_GUIDE') && "When a model is named for a task, read that vendor's official prompting guide first and brief the model the way it says.",
    get('PREFS_MODEL_GUIDE') &&
      'In a brief for a long task, name the only stops you want (nothing can move without the user, or a blocker that was put there on purpose) and ask the worker to work through ordinary errors, timeouts and failing tools, so it does not stop early with a list of what remains.',
    get('PREFS_MODEL_GUIDE') &&
      'Name exactly which actions need a go-ahead, write any exception into that rule itself, and name the safe steps that need none, such as retrying a call that is safe to repeat.',
    // With PREFS_OWNERSHIP, "Ownership in briefs" above says this in full, so the short form is left out.
    get('PREFS_MODEL_GUIDE') && !get('PREFS_OWNERSHIP') &&
      'Say who owns the code. When the worker may restructure as it goes, say the code is its own. When the change must stay small, leave that out and say so.',
    get('PREFS_MODEL_GUIDE') &&
      'Keep the cautions a worker carries few and current. Drop notes whose reason no longer holds, and give every "never" rule its scope and reason.',
    get('PREFS_MODEL_GUIDE') &&
      'To get less thinking, lower the effort. Do not ask a model to think less or to write its reasoning into the reply.',
    get('PREFS_MODEL_GUIDE') &&
      'For a new look, name the specific styles to avoid instead of asking for a look that is not generic.',
    get('PREFS_MODEL_GUIDE') &&
      'Ask for a final report that a reader who saw none of the work can follow: key points first, plain full sentences. Prefer "mostly short sentences" to hard word limits, which make the prose choppy.',
  ]);
  add('running-workers', 'Agents you do not run', [
    "To bring a tool or workflow into a hosted agent you do not run (a cloud assistant, or another person's agent), give it a kit and one setup prompt. The kit is one skill folder with its reference files and the agent's standing goals.",
    'The setup prompt runs in stages. In stage 1 the agent reads its own files, changes nothing, reports what it found and waits. After that it makes one change at a time, shows each change first and waits for approval.',
    'The agent asks the person for their details one question per message, from a short list of questions in the kit.',
    "A kit never edits the files that define the agent itself (its name, character and owner profile). In each file the agent reads at every start, it adds one line that starts with the kit's name, under one shared \"Skill kits\" heading.",
    'Every kit ends with a removal section. It undoes each line, scheduled job and folder the kit added, and shows each step before it runs.',
    "When you guide someone through a setup on a device you cannot see, give one step at a time. They paste back each reply. Check it against what the kit's install steps expect, then give them the exact next message to send.",
  ]);
  const autoUpdate = String(get('PREFS_AUTO_UPDATE_TOOLS') ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  add('running-workers', 'Tool updates', [
    autoUpdate.length &&
      `These tools may update without asking the user each time: ${autoUpdate.join(', ')}. Update one only to a named version, keep the old version so the update can be undone, and run the tool's own check after it. Then tell the user in one line what changed and how to undo it.`,
    autoUpdate.length && 'Every other tool, and every other change to this computer, still waits for the user\'s word.',
  ]);
  add('running-workers', 'Repositories and deadlines', [
    get('PREFS_PUBLIC_REPOS') && 'In a public repository, commit with a no-reply identity and add no trailer that carries an email address.',
    get('PREFS_PUBLIC_REPOS') && 'Pull request text in a public repository is a short plain summary that names no private people, clients, projects or internal tooling.',
    get('PREFS_PUBLIC_REPOS') && 'In a public repository, run the privacy scan before every push; a hit blocks the push.',
    habits && 'When asked to have something ready by a time, keep every normal check and work in dependency order. Never skip a check, a review or an approval to go faster.',
    habits && 'Never give a time estimate for when work lands. Say what it waits on instead. If the user asks for one, give a range.',
  ]);

  // models-and-research
  add('models-and-research', 'Models and effort', [
    routing !== 'none' &&
      'Pick the model and effort for each task when it starts, from the rows below. Never pin one model and effort for all work.',
    routing === 'capable' &&
      'Use Opus 5.5 at high effort for slides and decks, games, any look or front-end design work (screens, look, layout, clickable journeys, whether or not the look is settled), plans, specs, architecture, judging the quality of other work, a security audit, and a code bug hunt whose cause is unknown. At medium effort this work comes out weaker and drops earlier instructions.',
    routing === 'capable' &&
      'Use Opus 5.5 at medium effort for routine work: supervision, building or fixing to a settled spec, scouts, ordinary audits, documents, pages, and polish of a look that is already settled (spacing, copy, states, small layout fixes, fixes from a usability check). Pull request reviews (no-mistakes) also run on Opus 5.5 at medium.',
    routing === 'capable' &&
      'Re-run weak work one step up: weak Sonnet 5.5 work on Opus 5.5 at medium, weak Opus 5.5 medium work once at high. Fix or build on Opus 5.5 at medium once the cause is proven or the plan is settled.',
    routing === 'capable' &&
      'Run Fable only when the user names it for a task. Never use extra-high or max effort unless the user names it.',
    routing === 'capable' && 'Give small, clear tasks (a bug with a clear repro, a docs or copy edit, a version bump, a config tweak) to Sonnet 5.5 at medium effort, and re-run it on Opus 5.5 at medium effort after a failed check.',
    routing === 'capable' &&
      'Run research that runs many steps as one orchestrator on Opus 5.5 that plans, splits and judges the work at high effort. It sends direct fetch-and-report tasks to Haiku 5.5 subagents at medium effort (for example the reader subagent), which run in parallel and report back to it, bulk sweeps to the bulk research CLI, and drafting to Sonnet 5.5 at medium. A weak fetcher re-runs once on Sonnet 5.5 at medium. Many cheap fetchers give wider coverage at low cost, and the orchestrator keeps the judgment.',
    routing === 'capable' && 'Give reading, lookup and summary sub-tasks to Haiku 5.5 at medium effort (for example the reader subagent), low for a one-fact lookup.',
    routing === 'capable' && 'Before planning, investigation or design work starts, check the effort level the agent doing it actually runs at.',
    routing === 'capable' && 'An agent on a lower effort than these rules pick hands that work to a worker at that effort and only reviews and relays the result.',
    routing === 'economical' && 'Use a balanced model at low effort for routine work and sub-tasks.',
    routing === 'economical' && 'Use medium effort for planning, design, hard reasoning and judgment calls.',
    routing === 'economical' && 'Use the most capable model at high effort for building a product, prototype or demo.',
    routing === 'balanced' && 'Use medium effort by default, and high effort for planning, design, hard reasoning and building.',
    routing !== 'none' && 'Use a stronger model or a higher effort than these rules pick only when the user names it for a task.',
    get('PREFS_QUOTA') && 'Treat subscription limits as scarce. Check them with `quota-axi` before heavy or parallel work, and take the cheapest path that still answers.',
    get('PREFS_QUOTA') && 'Pause heavy work near a limit and say so.',
    get('PREFS_QUOTA') &&
      'When work pauses on a limit or cooldown (a usage window, a provider balance, a rate limit), schedule its resume in the same turn, so it restarts by itself when the limit lifts, and say when.',
    habits &&
      'When a rule changes, change it in its one home; every other file holds only a pointer to it (workflow-playbook rule N4).',
    namedHelperRule(get),
    delegateRule(get),
    imageModelRule(get),
  ]);
  // Only with the capable routing: the other routings pick models by their own rows, which this table would contradict.
  if (routing === 'capable') {
    (homes['models-and-research'] ??= []).push({
      title: "Helper model table (Anthropic's own guidance, checked 26 Nov 2026)",
      raw: HELPER_MODEL_TABLE,
    });
  }
  add('models-and-research', 'Briefing helpers', [
    get('PREFS_OWNERSHIP') &&
      'Brief a helper with one closed task, why it matters, and what comes back. How it finds the answer (sources, order, tools) is its call, and retrying a call that is safe to repeat needs no go-ahead.',
    get('PREFS_OWNERSHIP') && 'A helper that only reads or drafts changes no code, so its brief carries no ownership sentence. Check what it returns before you use it.',
  ]);
  add('models-and-research', 'Research', [
    act &&
      'For a process or tooling question the user cannot answer, read the primary source (the official docs or the upstream repository), decide, and say in one line what was chosen and why. Product and stakeholder decisions stay with the user.',
    browser &&
      "Do web research in a separate, visible browser that belongs to the agent (for example `research-browser axi <command>`), never in the user's own browser profile or an extension running in it.",
    browser && 'Give each research task its own tab, and fill specific page elements instead of typing with global keyboard input.',
    browser && 'Close each tab you opened as soon as that research is done. Never close a tab you did not open.',
    browser && 'Report a site that needs the user to sign in; do not wait on it.',
    get('PREFS_SOURCE_QUALITY') &&
      'Name the type of every source next to its link (official documentation, standards body, peer-reviewed or government report, vendor page, forum post).',
    get('PREFS_SOURCE_QUALITY') && 'Skip content farms and unsourced blog posts. Look for real, existing software before general write-ups.',
    get('PREFS_VERIFY_USER_CLAIMS') && 'Treat tools, names and facts the user mentions in passing as leads to verify with independent research, not as settled truth.',
    get('PREFS_VERIFY_USER_CLAIMS') && 'When asked to set something up, compare the options and confirm the pick before large downloads or config changes.',
    get('PREFS_LIVE_FACTS') &&
      'Examples of the current leading models, tools or products come from a live source checked that day, with its date shown, never from memory.',
    get('PREFS_LIVE_FACTS') && "Before advising what to buy or which tool to pick, fetch each product's own pricing page and docs that day.",
    get('PREFS_LIVE_FACTS') &&
      "Mark every claim (price, limits, how it connects, such as an API or an MCP server) as checked on the vendor's page, from a third party only, or not checked, and flag sources that disagree.",
    'Before you search for a tool, library or product, write 3 other names for it. Builders often use different words than the people who sell it.',
    'Look in builder hubs: GitHub, the package registries (npm, PyPI, crates.io) and Hacker News, including Show HN posts.',
    'Filter a GitHub search to cut noise: set a star floor (for example above 500), a recent last push, and start from the awesome lists for the domain.',
    'Stop searching when varied queries keep returning the same 5 to 10 results.',
    'Check the health of a candidate before you recommend it: its issues get answered, and more than 1 maintainer is active.',
    'Fix 3 to 5 must-have criteria before you read vendor pages, then judge each candidate against them.',
    'For anything you act on or repeat, find a second source of a different kind (for example official documentation plus an independent write-up) with a focused 2-minute check. One credible source is enough for a small, low-stakes fact.',
    "Keep downloaded web pages out of anything that is committed, backed up or archived, including the saved copy of a finished worker's files. Keep the extracted text and the link instead. Saved pages carry site keys (captcha, analytics) that secret scans flag, and one flagged file stops the whole backup.",
    get('PREFS_FINDINGS_TO_CHANGE') &&
      'Research is not finished as a report. It ends in a change the user can see, or a decision they can make that leads to one. If nothing changes because of it, say so plainly.',
  ]);

  return homes;
}

const bodyText = ({ lines, raw }) => raw ?? lines.map((l) => `- ${l}`).join('\n');
const sectionText = (s) => `## ${s.title}\n\n${bodyText(s)}`;

// The taste preset and private rules close the file, so they read as the user's own additions.
function closingSections({ privateRules, tastePreset }) {
  const out = [];
  const taste = tasteSection(tastePreset, 'sessions');
  if (taste) out.push(taste.trimEnd());
  const own = [...(privateRules?.everywhere ?? []), ...(privateRules?.sessions ?? [])];
  if (own.length) out.push(`## Private rules\n\n${PRIVATE_NOTE}\n\n${own.map((l) => `- ${l}`).join('\n')}`);
  return out;
}

const HEADER = `Written by ai-workstation-setup from your answers. Edit freely: re-running the
installer asks before replacing a changed file and keeps a backup.`;

// The always-loaded core file (~/.claude/rules/working-preferences.md): the rules almost every
// session needs, ending with a pointer to each on-demand skill that has rules.
export function renderPreferences(get, opts = {}) {
  const homes = placeRules(get, opts);
  const sections = (homes.core ?? []).map(sectionText);
  const skills = Object.keys(PREFERENCE_SKILLS).filter((name) => homes[name]);
  if (skills.length) {
    sections.push(
      `## Rules that load when needed\n\nThe rest of your rules are skills. Load the one that fits before that kind of work:\n\n${skills
        .map((name) => `- ${name}: ${PREFERENCE_SKILLS[name].when}.`)
        .join('\n')}`,
    );
  }
  return `# Working preferences\n\n${HEADER}\n\n${[...sections, ...closingSections(opts)].join('\n\n')}\n`;
}

// A frontmatter value as YAML reads it: plain when that is safe, double-quoted (JSON escaping is
// valid YAML) when it holds ": ", " #" or starts with a character YAML treats as syntax.
// An unquoted "rules: documents" is a nested mapping to a strict parser such as the skills CLI.
export function yamlScalar(text) {
  const s = String(text);
  return /: |\s#|^[\s\-?:,\[\]{}#&*!|>'"%@`]|\s$/.test(s) ? JSON.stringify(s) : s;
}

// The on-demand skills as { name: SKILL.md text }, only those that have rules.
export function renderPreferenceSkills(get, opts = {}) {
  const homes = placeRules(get, opts);
  const out = {};
  for (const [name, skill] of Object.entries(PREFERENCE_SKILLS)) {
    if (!homes[name]) continue;
    out[name] = `---
name: ${name}
description: ${yamlScalar(skill.description)}
---

# ${skill.title}

Part of your working preferences, written by ai-workstation-setup from your answers. The rules
for every session are in working-preferences.md. Edit freely: re-running the installer asks
before replacing a changed file and keeps a backup.

${homes[name].map(sectionText).join('\n\n')}
`;
  }
  return out;
}

// Firstmate's data/captain.md: the core rules and every skill's rules in one file, because a
// supervisor needs status, review-page and worker rules in almost every turn, and its harness
// may not load Claude Code skills.
export function renderCaptain(get, opts = {}) {
  const homes = placeRules(get, opts);
  const sections = [
    ...(homes.core ?? []).map(sectionText),
    ...Object.entries(PREFERENCE_SKILLS)
      .filter(([name]) => homes[name])
      .map(([name, skill]) => `## ${skill.title}\n\n${homes[name].map((s) => `### ${s.title}\n\n${bodyText(s)}`).join('\n\n')}`),
  ];
  return `# Working preferences\n\n${HEADER}\n\n${[...sections, ...closingSections(opts)].join('\n\n')}\n`;
}
