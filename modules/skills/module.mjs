import fs from 'node:fs';
import path from 'node:path';
import { Skip } from '../../lib/context.mjs';
import { runComposio } from '../agent-clis/tools.mjs';
import { allowModelInvocation, claudeDir, installSkill, skillInstalled } from '../../lib/claude.mjs';
import { PACKS, installPack, installedName } from './packs.mjs';

// The workflow playbook and its companions live in the public workflow repository, and the skills
// CLI installs them from its skills/workflow-playbook folder, like every other skill here. Only the
// principle checker and the stage board script stay in this repo: the workflow repository holds no
// script for the playbook, and its stage-board.md says to install the script beside it.
export const WORKFLOW_REPO = 'ammfed/infinitary-workflow';

// The pointers this setup writes (rule ids in the preferences, the checker) are for playbook 3.x to 6.x.
// The skills CLI installs the repository's default branch, so a later major version must stop here
// instead of installing rules these pointers no longer match.
const PLAYBOOK_MAJORS = [3, 4, 5, 6];
const playbookMajor = (ctx, name = 'workflow-playbook') => {
  try {
    const text = fs.readFileSync(path.join(claudeDir(ctx), 'skills', name, 'SKILL.md'), 'utf8');
    return Number(text.match(/^# Workflow playbook (\d+)\./m)?.[1]) || null;
  } catch {
    return null;
  }
};

function checkPlaybookMajor(ctx, name) {
  if (ctx.dryRun) return;
  const major = playbookMajor(ctx, name);
  if (!PLAYBOOK_MAJORS.includes(major)) throw new Error(`the workflow repository now serves playbook ${major ?? 'of an unknown version'}, and this setup is written for ${PLAYBOOK_MAJORS.join('.x, ')}.x; update this setup first`);
}

// A playbook from before 3.0 (the copy this setup used to ship, or any without a 3.x to 6.x title).
const legacyPlaybook = (ctx) => skillInstalled(ctx, 'workflow-playbook') && !PLAYBOOK_MAJORS.includes(playbookMajor(ctx));

const filesIn = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/**
 * Replace a pre-3.0 playbook once, with a backup of every file, when the person says yes to
 * PLAYBOOK_MIGRATE or already chose to update skills. Otherwise it is skipped and their copy stays as it is.
 */
function preparePlaybook(ctx) {
  if (!legacyPlaybook(ctx)) return {};
  if (!ctx.get('SKILLS_UPDATE') && !ctx.get('PLAYBOOK_MIGRATE')) {
    throw new Skip('your workflow-playbook from before 3.0 is kept; set PLAYBOOK_MIGRATE=yes and rerun to replace it, with a backup');
  }
  if (!ctx.dryRun) for (const file of filesIn(path.join(claudeDir(ctx), 'skills', 'workflow-playbook'))) ctx.backup(file);
  return { update: true };
}

/**
 * Write a skill this repo ships in templates/skills/<name> to ~/.claude/skills/<name>.
 * A copy this setup shipped earlier is refreshed; a local edit is left alone.
 */
export async function writeBundledSkill(ctx, name) {
  const dir = path.join(claudeDir(ctx), 'skills', name);
  return ctx.writeFile(path.join(dir, 'SKILL.md'), ctx.template(`skills/${name}/SKILL.md`), { onConflict: 'ask' });
}

/** The principle checker the playbook's rules run, written into the folder the skills CLI installed. */
export async function writePrincipleChecker(ctx, name = 'workflow-playbook') {
  const file = path.join(claudeDir(ctx), 'skills', name, 'principles', 'bin', 'principle-check.mjs');
  return ctx.writeFile(file, ctx.template('principles/bin/principle-check.mjs'), { onConflict: 'ask' });
}

/**
 * The stage board script, written beside the playbook's stage-board.md. It files issues under the
 * stage names of playbook 5.x, so a copy of any other major gets none and does the board by hand. It is the reviewed copy in templates/stage-board, and it is
 * executable on the person's machine, the mode applying when the file is first written.
 */
export async function writeStageBoard(ctx) {
  if (!ctx.dryRun && playbookMajor(ctx) !== 5) return false;
  const file = path.join(claudeDir(ctx), 'skills', 'workflow-playbook', 'stage-board.sh');
  return ctx.writeFile(file, ctx.template('stage-board/stage-board.sh'), { onConflict: 'ask', mode: 0o755 });
}

// Kun is pinned to a reviewed commit, the way no-mistakes is pinned to its tool's tag. The kun
// skill itself only downloads Kun's newest instructions from the main branch and tells the agent to
// follow them, so pinning the skill alone pins nothing: the install also keeps Kun's four root files
// at the same commit in kunDir, and the Kun rule in working-preferences.md sends sessions there.
// A newer upstream comes to the owner as a card from the weekly rules check (rules-check.mjs).
export const KUN_REPO = 'kunchenguid/kun';
export const KUN_REF = '6c43e629927e2d2387ece67af6b200dc481db600';
const KUN_DOCS = ['ENTRY.md', 'TOOLS.md', 'OPINIONS.md', 'VOICE.md'];
export const kunDir = (ctx) => path.join(ctx.home, '.config', 'ai-workstation-setup', 'kun');

async function installKunCopy(ctx) {
  const dir = kunDir(ctx);
  if (ctx.dryRun) return ctx.info(`would download Kun's ${KUN_DOCS.join(', ')} at ${KUN_REF.slice(0, 7)} to ${dir}`);
  for (const file of KUN_DOCS) {
    const url = `https://raw.githubusercontent.com/${KUN_REPO}/${KUN_REF}/${file}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    await ctx.writeFile(path.join(dir, file), await res.text(), { onConflict: 'replace' });
  }
  await ctx.writeFile(path.join(dir, 'pin.json'), `${JSON.stringify({ repo: KUN_REPO, ref: KUN_REF }, null, 2)}\n`, { onConflict: 'replace' });
}

/** A choice installed from a pinned pack (packs.mjs). */
const packChoice = (value, pack, names, label) => ({ value, label, packed: names.map((n) => installedName(pack, n)), install: (ctx) => installPack(ctx, pack, names) });
const mattChoice = (name, label) => packChoice(installedName(PACKS.matt, name), PACKS.matt, [name], label);

// Installed user-wide for Claude Code: from its pinned pack, or with the skills CLI (github.com/vercel-labs/skills).
const SKILLS = [
  { value: 'kun', repo: KUN_REPO, label: 'kun - how Kun thinks, builds and solves problems, pinned to a reviewed version', ref: () => KUN_REF, after: installKunCopy },
  { value: 'vision', repo: 'kunchenguid/vision', label: 'vision - draft and stress-test a VISION.md for a repository, then refine it with you on a review board' },
  { value: 'grilling', repo: 'mattpocock/skills', label: 'grilling - stress-test a plan, decision or idea' },
  { value: 'teach', repo: 'mattpocock/skills', label: 'teach - learn a new skill or concept in your workspace' },
  { value: 'tdd', repo: 'mattpocock/skills', label: 'tdd - build features and fix bugs test-first, red-green-refactor' },
  { value: 'codebase-design', repo: 'mattpocock/skills', label: 'codebase-design - shared vocabulary for deep modules, seams and testable interfaces' },
  { value: 'to-spec', repo: 'mattpocock/skills', label: 'to-spec - turn the current conversation into a spec in your issue tracker' },
  { value: 'to-tickets', repo: 'mattpocock/skills', label: 'to-tickets - break a plan or spec into tickets with their blocking edges' },
  { value: 'to-questionnaire', repo: 'mattpocock/skills', label: 'to-questionnaire - turn an open decision into a questionnaire' },
  {
    value: 'setup-matt-pocock-skills',
    repo: 'mattpocock/skills',
    label: 'setup-matt-pocock-skills - once per repo, set up its issue tracker, triage labels and domain docs for these skills',
  },
  { value: 'triage', repo: 'mattpocock/skills', label: 'triage - move issues through needs-triage, needs-info, ready-for-agent, ready-for-human and wontfix' },
  { value: 'diagnosing-bugs', repo: 'mattpocock/skills', label: 'diagnosing-bugs - find the cause of a hard bug or a slowdown before fixing it' },
  {
    value: 'wayfinder',
    repo: 'mattpocock/skills',
    label:
      'wayfinder - tracks open decisions for work that takes more than one session as tickets on a map. ' +
      'With workflow-playbook, the agent first draws a simple map on its own. ' +
      'Its tracker is local Markdown by default, with no setup skill to install. ' +
      'Also installs its helpers domain-modeling, research and prototype, which can start on their own in any session: ' +
      'research and prototype answer general research and UI-exploration requests, ' +
      'domain-modeling writes GLOSSARY.md and docs/adr into the repo it runs in',
    helpers: ['domain-modeling', 'research', 'prototype'],
  },
  { value: 'find-docs', repo: 'upstash/context7', label: 'find-docs - fetch current library docs with ctx7' },
  {
    value: 'no-mistakes',
    repo: 'kunchenguid/no-mistakes',
    label: 'no-mistakes - run the no-mistakes validation pipeline from chat, at the version of the installed tool (agent-clis installs the tool; skipped without it)',
    needs: { bin: 'no-mistakes', what: 'the no-mistakes CLI' },
    // The skill documents the commands of one release, so it comes from the installed tool's tag.
    ref: (ctx) => ctx.capture('no-mistakes --version')?.match(/version (v\d+\.\d+\.\d+)/)?.[1],
  },
  {
    value: 'stow',
    repo: 'kunchenguid/firstmate',
    label: 'stow - before compacting or a break, save what this session learned into the files where it belongs',
  },
  {
    value: 'retro',
    repo: 'mattpocock/skills',
    label:
      'retro - looks back at a coding session and suggests changes to the agent environment (signposts, automated checks, coding standards, instruction size). ' +
      'Also installs its helper writing-for-agents, which retro reads first and which can start on its own when you write skills or agent files',
    helpers: ['writing-for-agents'],
  },
  mattChoice('ask-matt', 'ask-matt - which Matt Pocock skill or flow fits your situation'),
  mattChoice('code-review', "matt-code-review - Matt Pocock's two-axis review, standards and spec (renamed, since Claude Code has its own code-review)"),
  mattChoice('improve-codebase-architecture', 'improve-codebase-architecture - survey a codebase for ways to deepen its modules'),
  mattChoice('implement', 'implement - build a spec or a set of tickets'),
  mattChoice('pr', 'pr - the body text of a pull request'),
  mattChoice('wizard', 'wizard - a script that walks you through a setup only a person can do'),
  packChoice('emil-skills', PACKS.emil, PACKS.emil.skills,
    "emil-skills - Emil Kowalski's interface and motion skills, ask-emil first; its prototype skill is installed as emil-prototype"),
  packChoice('pstack-skills', PACKS.pstack, PACKS.pstack.skills,
    'pstack-skills - the pstack engineering skills and principles the workflow playbooks use, poteto-help first; its tdd and teach are installed as pstack-tdd and pstack-teach'),
  {
    value: 'workflow-playbook-6-0-b',
    repo: WORKFLOW_REPO,
    label: 'workflow-playbook-6-0-b - the nine-phase version of the working method, beside workflow-playbook (6.0.a). Use one of the two per project',
    after: async (ctx) => {
      checkPlaybookMajor(ctx, 'workflow-playbook-6-0-b');
      await writePrincipleChecker(ctx, 'workflow-playbook-6-0-b');
    },
  },
  {
    value: 'workflow-playbook',
    label:
      'workflow-playbook - a working method for long projects run with AI agents. Covers the phases from an idea to shipped and improved, owner gates, ' +
      'a map that always shows the next step, evidence and research at every stage, four review points with checks before every page, when to ask or act, wording, briefs, ' +
      'memory and status, a standing improve step, and the steps from a weak prototype to a liked direction, an approved journey map and an aligned rules list, and a design and interface method for anything with a screen. ' +
      'Also adds government-build-style, an opt-in style that loads only when you ask for it by name, and shot-prompts, for writing prompts for AI video models. ' +
      'Tracks the newest 3.x to 6.x release in the public Infinitary workflow repository, github.com/ammfed/infinitary-workflow.',
    repo: WORKFLOW_REPO,
    // government-build-style is an opt-in sector style the playbook points to. It ships with the
    // playbook but loads only when the person asks for it by name, so it needs no question of its own.
    after: async (ctx) => {
      checkPlaybookMajor(ctx);
      await writePrincipleChecker(ctx);
      await writeStageBoard(ctx);
      await writeBundledSkill(ctx, 'government-build-style');
      await writeBundledSkill(ctx, 'shot-prompts');
    },
    prepare: preparePlaybook,
  },
  { value: 'motion-designer', repo: 'dylantarre/animation-principles', label: 'motion-designer - plan and review the motion in any video: timing, easing, staging and follow-through' },
  {
    value: 'composio-cli',
    label: "composio-cli - Composio's own Claude Code plugin and skill, added by `composio setup` (agent-clis installs the tool; skipped without it)",
    needs: { bin: 'composio', what: 'the composio CLI' },
    install: (ctx) => runComposio(ctx, 'composio setup --target claude --yes'),
  },
];
// The default is the full set, so a fresh clone works like the setup it came from; untick
// what you do not want. docs/route.md shows where each skill fits in a software project.
const DEFAULTS = SKILLS.map((s) => s.value);
// Choices no longer offered, and the choice that covers each, so a saved answer naming one still runs.
// grill-me and grill-with-docs only called grilling (and domain-modeling, which wayfinder installs).
const RETIRED = { 'grill-me': 'grilling', 'grill-with-docs': 'grilling' };

// Every skill a choice installs, helpers included.
const skillNames = (s) => (s.repo ? [s.value, ...(s.helpers ?? [])] : []);
const chosenSkills = (ctx) => SKILLS.filter((s) => ctx.get('SKILLS').includes(s.value));

/**
 * A saved SKILLS answer plus the default skills that were not on offer when it was given
 * (SKILLS_OFFERED), so a rerun pulls new skills but never turns back on one you unticked.
 * An answer older than SKILLS_OFFERED gets the whole default set, unless it was "none".
 */
function withNewSkills(ctx, saved) {
  const before = ctx.answers.get('SKILLS_OFFERED');
  if (before === undefined && !saved.length) return saved;
  const offered = String(before ?? '').split(',').map((v) => v.trim());
  const added = DEFAULTS.filter((v) => !saved.includes(v) && !offered.includes(v));
  if (added.length) ctx.info(`new skills added to your selection: ${added.join(', ')} (to leave one out, remove it from SKILLS in answers.env)`);
  return [...saved, ...added];
}

/**
 * Why a skill cannot be installed yet, or null. Its tool must be on PATH; agent-clis runs
 * first, so a dry run also counts a tool that this run's agent-clis would install.
 */
function missingTool(ctx, s) {
  if (!s.needs || ctx.has(s.needs.bin)) return null;
  if (ctx.dryRun && (ctx.get('AGENT_CLIS') ?? []).includes(s.needs.bin)) return null;
  return `${s.needs.what} is not installed (install it, then rerun with --modules skills)`;
}

/** Install one skill choice: its own installer, or the skills CLI (pinned when it has a ref), then its extra step. */
async function installChoice(ctx, s, opts) {
  const more = s.prepare?.(ctx) ?? {};
  if (s.install) await s.install(ctx);
  else await installSkill(ctx, s.repo, s.value, { ...opts, ...more, ref: s.ref?.(ctx) });
  // Every run: an update brings the upstream file back, call-only flag included.
  for (const name of s.packed ?? [s.value]) await allowModelInvocation(ctx, name);
  if (s.after) await s.after(ctx);
}

/** Run one skill's step and note how it ended, for the recap at the end of the install. */
async function tallied(ctx, tally, label, fn) {
  const { skips, failures } = ctx.record;
  const before = [skips.length, failures.length];
  await ctx.step(label, fn);
  if (failures.length > before[1]) tally.failed.push(failures.at(-1));
  else if (skips.length > before[0]) tally.skipped.push(skips.at(-1));
  else tally.installed.push(label);
}

export default {
  name: 'skills',
  title: 'Agent skills',
  description: 'Claude Code skills, downloaded from their upstreams: kun, vision, grilling, teach, tdd, codebase-design, to-spec, to-tickets, to-questionnaire, setup-matt-pocock-skills, triage, diagnosing-bugs, wayfinder, find-docs, no-mistakes, stow, retro, ask-matt, matt-code-review, improve-codebase-architecture, implement, pr, wizard, the Emil Kowalski and pstack packs, workflow-playbook, workflow-playbook-6-0-b, motion-designer, composio-cli',
  order: 50,
  group: 'assistant',
  summary: 'skills for planning and test-first coding',
  platforms: ['linux', 'macos', 'wsl', 'windows'],
  requires: ['core'],
  default: true,
  questions: [
    {
      key: 'SKILLS',
      type: 'multi',
      message: 'Skills to install for Claude Code',
      default: DEFAULTS,
      choices: SKILLS,
      retired: RETIRED,
      refresh: withNewSkills,
    },
    {
      key: 'SKILLS_OFFERED',
      type: 'text',
      message: 'Skills on offer when SKILLS was answered (kept by the installer, so a rerun knows which skills are new)',
      default: SKILLS.map((s) => s.value).join(','),
      useDefault: () => true,
      refresh: () => SKILLS.map((s) => s.value).join(','),
    },
    {
      key: 'SKILLS_UPDATE',
      type: 'confirm',
      message: 'Update the chosen skills you already have to their latest upstream version (replaces local edits to them)?',
      default: true,
      when: (ctx) => chosenSkills(ctx).some((s) => skillNames(s).some((n) => skillInstalled(ctx, n))),
    },
    {
      key: 'PLAYBOOK_MIGRATE',
      type: 'confirm',
      message: 'Replace your workflow-playbook from before 3.0 with the current one from the workflow repository (every file of yours is backed up first)?',
      default: true,
      when: (ctx) => chosenSkills(ctx).some((s) => s.value === 'workflow-playbook') && legacyPlaybook(ctx) && !ctx.get('SKILLS_UPDATE'),
    },
  ],

  async install(ctx) {
    const chosen = chosenSkills(ctx);
    if (!chosen.length) ctx.ok('no skills selected');
    const opts = { update: Boolean(ctx.get('SKILLS_UPDATE')) };
    const tally = { installed: [], skipped: [], failed: [] };
    for (const s of chosen) {
      const missing = missingTool(ctx, s);
      await tallied(ctx, tally, s.value, () => {
        if (missing) throw new Skip(missing);
        return installChoice(ctx, s, opts);
      });
      if (missing) continue;
      for (const h of s.helpers ?? []) {
        await tallied(ctx, tally, `${h} (for ${s.value})`, async () => {
          await installSkill(ctx, s.repo, h, opts);
          await allowModelInvocation(ctx, h);
        });
      }
    }
    ctx.info('the clickup module installs its own skill');
    if (!chosen.length) return;
    if (tally.installed.length) ctx.report(`${ctx.dryRun ? 'would install' : 'installed'}: ${tally.installed.join(', ')}`);
    for (const line of tally.skipped) ctx.report(`skipped: ${line}`);
    for (const line of tally.failed) ctx.report(`failed: ${line}`);
    ctx.report('Restart Claude Code so the new skills load.');
  },
};
