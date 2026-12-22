import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Skip } from '../../lib/context.mjs';
import { claudeDir, hookPlace, removeHook, setHook } from '../../lib/claude.mjs';
import { pickHomes, registeredHomes } from '../../lib/firstmate-homes.mjs';
import { TOOLS, versionCheck } from '../agent-clis/tools.mjs';
import { reminderTokens } from '../claude-code/module.mjs';

// Firstmate is used from an upstream clone (github.com/kunchenguid/firstmate);
// this module only clones it and writes its local, gitignored config/ files.
// Accepted values come from its docs/configuration.md.
const UPSTREAM = 'https://github.com/kunchenguid/firstmate';
const HARNESSES = ['claude', 'codex', 'opencode', 'pi', 'pi-signed', 'grok', 'kimi', 'cursor', 'omp'];
const CREW_ONLY_HARNESSES = ['gemini', 'muse', 'rovo', 'agy'];
const TREEHOUSE_BACKENDS = ['tmux', 'herdr', 'zellij', 'cmux'];
const BOOTSTRAP_TOOLS = ['git', 'node', 'gh', 'jq', 'no-mistakes', 'gh-axi', 'chrome-devtools-axi', 'tasks-axi', 'quota-axi'];

const BACKENDS = {
  tmux: {
    label: 'tmux - the reference default',
    tool: {
      name: 'tmux',
      install: { unix: { pkg: { apt: 'tmux', dnf: 'tmux', pacman: 'tmux', zypper: 'tmux', apk: 'tmux', brew: 'tmux' } } },
      // `tmux --version` is not a valid option, and its two-part version fails the shared pattern.
      check: { about: 'reports its version', cmd: 'tmux -V', expect: /^tmux \S+/m },
    },
  },
  herdr: { label: 'herdr - terminal workspace manager built for agents', tool: TOOLS.herdr },
  zellij: {
    label: 'zellij',
    tool: {
      name: 'zellij',
      install: { macos: { pkg: { brew: 'zellij' } }, linux: { pkg: { pacman: 'zellij', brew: 'zellij' } } },
      unsupported: { default: 'install zellij by hand: https://zellij.dev/documentation/installation' },
      check: versionCheck('zellij'),
    },
  },
  cmux: { label: 'cmux (macOS)', manual: 'install cmux by hand; see docs/cmux-backend.md in your firstmate clone' },
  orca: { label: 'orca', manual: 'install orca by hand; see docs/orca-backend.md in your firstmate clone' },
};

// Profiles use the current model ids; a non-Claude harness keeps only the effort.
export function dispatchProfiles(kind, harness) {
  const profile = (model, effort) => ({ harness, ...(harness === 'claude' ? { model } : {}), effort });
  if (kind === 'capable') {
    // A starting example after docs/model-map.md; change it to suit your own work. Each task
    // gets its model and effort when it starts. Fable is left out: it runs only when you name it.
    return {
      rules: [
        {
          when: 'Design and judgment work: slides or a deck, a game, any look or front-end design work (screens, a visual look, layout, characters, clickable user journeys, whether or not the look is settled), a plan, a spec, an architecture decision, judging the quality of other work, a security audit, a code bug hunt whose cause is not yet known, or research that runs many steps to a decision or a finished write-up.',
          use: [profile('claude-opus-5-5', 'high')],
          why: 'At medium effort this work comes out weaker and drops earlier instructions. Fix or build on Opus 5.5 at medium once the cause is proven or the plan is settled. Research runs as one Opus 5.5 orchestrator that plans, splits and judges the work at high effort: Haiku 5.5 subagents at medium effort run direct fetch-and-report tasks in parallel and report back, agy with gemini-4-hydrogen-medium (claude-sonnet-4-6 on a Gemini quota error) runs bulk sweeps, Sonnet 5.5 at medium drafts, and a weak fetcher re-runs once on Sonnet 5.5 at medium. Many cheap fetchers give wider coverage at low cost.',
        },
        {
          when: 'Routine work: supervision, building or fixing to a settled spec, a scout report, an ordinary audit, documents, pages, or polish of a settled frontend look (spacing, copy, states, small layout fixes, usability fixes).',
          use: [profile('claude-opus-5-5', 'medium')],
          why: 'Opus 5.5 at medium effort handles routine work. A weak result re-runs once at high effort.',
        },
        {
          when: 'A small, well-defined task with a clear outcome and little ambiguity: a bug fix with a clear repro, a docs or copy edit, a version bump, a config tweak, or another narrow mechanical change.',
          use: [profile('claude-sonnet-5-5', 'medium')],
          why: 'Small, clear tasks go to the faster model at medium effort; after a failed check, re-run on Opus 5.5 at medium effort.',
        },
      ],
      default: [profile('claude-opus-5-5', 'medium')],
    };
  }
  return {
    rules: [
      {
        when: 'building: implementing a product, prototype, demo or other build deliverable (not docs-only edits, research or routine housekeeping)',
        use: [profile('claude-opus-5-5', 'high')],
        why: 'Build work gets the most capable model.',
      },
      {
        when: 'planning, architecture or design decisions, hard reasoning, debugging, refactoring, or judgment calls',
        use: [profile('claude-sonnet-5-5', 'medium')],
        why: 'Reasoning-heavy work gets more effort on a balanced model.',
      },
    ],
    default: [profile('claude-sonnet-5-5', 'low')],
  };
}

// With the capable profiles on Claude, second mates run like the default worker: Opus 5.5 at
// medium (docs/model-map.md). Otherwise they follow the harness's own default.
export function secondmateDefault(dispatch, harness) {
  return dispatch === 'capable' && harness === 'claude' ? 'claude claude-opus-5-5 medium' : 'default';
}

// The registry parser and the home choice live in lib/firstmate-homes.mjs, shared with the
// preferences module and the hook guard.
export { localSecondmateHomes, pickHomes } from '../../lib/firstmate-homes.mjs';

// Schema: "Watched tool updates" in firstmate's docs/configuration.md. The axi tools
// announce a newer release through their own `update --check`.
function watchedTools(dir, clis) {
  const announcing = (name) => ({ name, command: name, version_args: ['--version'], announce_args: ['update', '--check'], announce_pattern: 'available: true' });
  return {
    tools: [
      { name: 'firstmate', git: { repo: dir, remote: 'origin' } },
      announcing('quota-axi'),
      ...(clis.includes('lavish-axi') ? [announcing('lavish-axi')] : []),
    ],
  };
}

// One standing backlog item per home for a weekly look back at the work. No timer, schedule or
// service runs it: tasks-axi holds it until next Monday (a "future" hold, which only gates
// dispatch), and after each pass Firstmate holds it again for the week after instead of closing it.
export const WEEKLY_ITEM = {
  id: 'weekly-improvement',
  title: 'Weekly improvement pass: look back at the week and pick what to change in the setup (recurring, weekly)',
  body:
    'Standing item. Never close it. Once a week, look back at the work of the past week: finished and stalled tasks, reports, retros and repeated questions. ' +
    'Pick the one or two changes to the setup (rules, skills, checks, briefs) that would have helped most, and add each as its own backlog item for the user to approve. ' +
    'Then hold this item again until next Monday with a future hold. No timer runs it; the hold date brings it back.',
  reason: 'weekly improvement pass, held until the next week starts',
};

/** True when a backlog already has the weekly item, open or closed, so a re-run adds nothing. */
export function hasWeeklyItem(backlog) {
  return new RegExp(`^- \\[[ xX]\\] ${WEEKLY_ITEM.id} `, 'm').test(String(backlog || ''));
}

/** The next Monday after `date` (UTC), as YYYY-MM-DD: the first day the item comes up. */
export function nextMonday(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + (((8 - d.getUTCDay()) % 7) || 7));
  return d.toISOString().slice(0, 10);
}

// The item goes in through tasks-axi, the tool that owns the backlog format (it also makes a
// missing data/backlog.md). A closed or removed-by-hand item is the person's call: one that
// is closed stays closed, and FIRSTMATE_WEEKLY_ITEM=no stops the installer adding it again.
function addWeeklyItem(ctx, home, today = new Date()) {
  const file = path.join(home, 'data', 'backlog.md');
  if (hasWeeklyItem(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')) {
    ctx.ok(`${file} already has the ${WEEKLY_ITEM.id} item`);
    return false;
  }
  if (!ctx.dryRun && !ctx.has('tasks-axi')) throw new Skip('tasks-axi is not on PATH (the agent-clis module installs it); re-run after installing it');
  const q = (s) => `'${s.replace(/'/g, "'\\''")}'`;
  ctx.run(`tasks-axi add ${WEEKLY_ITEM.id} ${q(WEEKLY_ITEM.title)} --kind task --queue --body ${q(WEEKLY_ITEM.body)} --file ${q(file)}`);
  ctx.run(`tasks-axi hold ${WEEKLY_ITEM.id} --reason ${q(WEEKLY_ITEM.reason)} --kind future --until ${nextMonday(today)} --file ${q(file)}`);
  return true;
}

const STOW_TEXT = 'Context is large. Run /stow now, before anything else, then continue.';

export function stowTokens(text) {
  return reminderTokens(text, 'FIRSTMATE_STOW_REMINDER_TOKENS');
}

function pinHome(ctx, where, value) {
  return ctx.updateJson(
    path.join(where, '.claude', 'settings.local.json'),
    (s) => {
      s.env ??= {};
      s.env.FM_HOME = value;
    },
    `FM_HOME pin in ${where}`,
  );
}

// Claude Code applies the main worktree root's settings.local.json env over a linked
// worktree's own settings and over the launch environment. A pin on the clone would
// therefore override every second-mate home that is a worktree of it. Earlier runs wrote one.
function unpinHome(ctx, where) {
  return ctx.updateJson(
    path.join(where, '.claude', 'settings.local.json'),
    (s) => {
      if (!s.env || !('FM_HOME' in s.env)) return;
      delete s.env.FM_HOME;
      if (!Object.keys(s.env).length) delete s.env;
    },
    `FM_HOME pin removed from ${where}`,
  );
}

// A linked worktree has its own git dir apart from the common one. A folder that is not a
// git checkout is not a worktree.
export function isLinkedWorktree(dir) {
  const git = (arg) => {
    const r = spawnSync('git', ['-C', dir, 'rev-parse', arg], { encoding: 'utf8' });
    return r.status === 0 ? fs.realpathSync(path.resolve(dir, r.stdout.trim())) : null;
  };
  const gitDir = git('--git-dir');
  const common = git('--git-common-dir');
  return Boolean(gitDir && common && gitDir !== common);
}

export default {
  name: 'firstmate',
  title: 'Firstmate',
  description: 'Firstmate agent-fleet supervisor: upstream clone plus your config choices',
  order: 60,
  group: 'agents',
  summary: 'Firstmate to run and watch several agents for you',
  platforms: ['linux', 'macos', 'wsl'],
  unsupported: { windows: 'firstmate needs Linux; .\\install.ps1 --modules wsl sets up WSL and installs it there' },
  requires: ['core', 'agent-clis'],
  default: true,
  questions: [
    { key: 'FIRSTMATE_DIR', type: 'text', path: true, message: 'Where to clone firstmate', default: '~/firstmate' },
    {
      key: 'FIRSTMATE_HOME',
      type: 'text',
      path: true,
      message: 'Operational home for config, state and data, kept apart from the code (FM_HOME; empty keeps them in the clone)',
      default: '',
    },
    {
      key: 'FIRSTMATE_PIN_HOME',
      type: 'confirm',
      message: 'Pin FM_HOME in the Claude Code settings of each standalone second-mate home, so its sessions act on that home?',
      default: true,
    },
    {
      key: 'FIRSTMATE_BACKEND',
      type: 'choice',
      message: 'Runtime backend (where worker agents run)',
      default: 'tmux',
      choices: Object.entries(BACKENDS).map(([value, b]) => ({ value, label: b.label })),
    },
    {
      key: 'FIRSTMATE_CREW_HARNESS',
      type: 'choice',
      message: 'Crewmate harness ("default" mirrors the harness you run firstmate in)',
      default: 'default',
      choices: ['default', ...HARNESSES, ...CREW_ONLY_HARNESSES].map((value) => ({ value })),
    },
    {
      key: 'FIRSTMATE_PERMISSION_MODE',
      type: 'choice',
      message: 'Permission mode for Claude workers',
      default: 'bypass',
      choices: [
        { value: 'bypass', label: 'bypass - skip permission prompts (upstream default)' },
        { value: 'auto', label: "auto - Claude Code's classifier-reviewed permission mode" },
      ],
    },
    {
      key: 'FIRSTMATE_BACKLOG',
      type: 'choice',
      message: 'Backlog backend',
      default: 'tasks-axi',
      choices: [
        { value: 'tasks-axi', label: 'tasks-axi - markdown backlog managed through the CLI (default)' },
        { value: 'manual', label: 'manual - firstmate hand-edits its backlog' },
      ],
    },
    {
      key: 'FIRSTMATE_DISPATCH',
      type: 'choice',
      message: 'Crew dispatch profiles (config/crew-dispatch.json)',
      default: 'capable',
      choices: [
        { value: 'capable', label: 'capable - effort picked per task: Opus at high effort for slides, games, look and front-end design, plans, specs, architecture, judging and unknown-cause bug hunts, Opus at medium for routine work, small clear tasks on Sonnet at medium, Fable only when you name it (docs/model-map.md)' },
        { value: 'starter', label: 'starter - strong model for builds, more effort for planning, light default' },
        { value: 'none', label: 'none - every worker uses the crew harness' },
      ],
    },
    {
      key: 'FIRSTMATE_DISPATCH_HARNESS',
      type: 'choice',
      message: 'Harness used in the dispatch profiles',
      default: 'claude',
      choices: [...HARNESSES, ...CREW_ONLY_HARNESSES].map((value) => ({ value })),
      when: (ctx) => ctx.get('FIRSTMATE_DISPATCH') !== 'none',
    },
    {
      key: 'FIRSTMATE_SECONDMATE_HARNESS',
      type: 'text',
      message: 'Secondmate harness line "<harness> [model] [effort]", or "default"',
      default: (ctx) => secondmateDefault(ctx.get('FIRSTMATE_DISPATCH'), ctx.get('FIRSTMATE_DISPATCH_HARNESS')),
    },
    {
      key: 'FIRSTMATE_HERDR_SPACES',
      type: 'choice',
      message: "Herdr presentation spaces (each task in its own disposable workspace; firstmate's docs/herdr-backend.md)",
      default: 'keep',
      choices: [
        { value: 'keep', label: 'keep - leave it to firstmate (on for Herdr 0.8 and newer)' },
        { value: 'off', label: 'off - tasks share the flat layout' },
        { value: 'on', label: 'on' },
      ],
      when: (ctx) => ctx.get('FIRSTMATE_BACKEND') === 'herdr',
    },
    {
      key: 'FIRSTMATE_MEMORY_BUDGET',
      type: 'text',
      message: 'Startup memory budget in estimated tokens for preferences and learnings (empty keeps the firstmate default, 7500)',
      default: '',
    },
    {
      key: 'FIRSTMATE_STOW_REMINDER',
      type: 'confirm',
      message: 'Remind the main Firstmate session and each second mate to run /stow (save its state) once its context gets large, before it is compacted?',
      default: true,
    },
    {
      key: 'FIRSTMATE_STOW_REMINDER_TOKENS',
      type: 'text',
      message: 'Remind once the context passes how many tokens ("auto": seven eighths of that home\'s auto-compact window, so 175000 for a 200000 window)',
      default: 'auto',
      when: (ctx) => ctx.get('FIRSTMATE_STOW_REMINDER'),
    },
    {
      key: 'FIRSTMATE_SESSION_NAMES',
      type: 'confirm',
      message: 'Name each worker and second-mate session after its task (for example "AI workstation mate"), instead of "Firstmate operational input"?',
      default: true,
    },
    {
      key: 'FIRSTMATE_WATCH_UPDATES',
      type: 'confirm',
      message: 'Watch for updates to firstmate, quota-axi and lavish-axi (config/watched-tools.json)?',
      default: true,
    },
    {
      key: 'FIRSTMATE_MATE_HOMES',
      type: 'text',
      message: 'Second-mate homes this setup may write into: all, none, or a comma-separated list of home folder names (a home left out is never touched)',
      default: 'all',
    },
    {
      key: 'FIRSTMATE_WEEKLY_ITEM',
      type: 'confirm',
      message: 'Keep one standing weekly improvement item in each home backlog (a backlog item held until each Monday, no timer)?',
      default: true,
    },
  ],

  async install(ctx) {
    const dir = ctx.get('FIRSTMATE_DIR');
    const backend = ctx.get('FIRSTMATE_BACKEND');

    await ctx.step('toolchain', () => {
      const missing = BOOTSTRAP_TOOLS.filter((t) => !ctx.has(t));
      if (!missing.length) return ctx.ok('firstmate bootstrap tools are present');
      ctx.info(`firstmate expects ${missing.join(', ')} (from core and agent-clis); its bootstrap re-checks and offers installs on first launch`);
    });

    const b = BACKENDS[backend];
    await ctx.step(`backend ${backend}`, () => {
      if (b.manual) throw new Skip(b.manual);
      return ctx.ensureTool(b.tool);
    });
    if (TREEHOUSE_BACKENDS.includes(backend)) await ctx.step('treehouse', () => ctx.ensureTool(TOOLS.treehouse));

    const cloned = await ctx.step('clone', () => {
      if (fs.existsSync(path.join(dir, '.git'))) {
        ctx.ok(`${dir} is already a clone`);
        return true;
      }
      if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} exists and is not a git clone; choose another FIRSTMATE_DIR`);
      ctx.run(`git clone ${UPSTREAM} "${dir}"`);
      return true;
    });
    if (cloned === undefined) return;

    const home = ctx.get('FIRSTMATE_HOME') || '';
    const opsHome = home || dir;
    const config = (name) => path.join(opsHome, 'config', name);
    if (home) {
      // firstmate's docs/configuration.md "FM_HOME": scripts run from the clone, state, data,
      // config and projects come from $FM_HOME. Only a default, at the end of the startup file:
      // an export would override the per-directory FM_HOME of a second-mate home.
      await ctx.step('FM_HOME', () => ctx.setUserEnvDefault('FM_HOME', home));
    } else {
      await ctx.step('FM_HOME', () => ctx.removeUserEnv('FM_HOME'));
    }
    // Second mates are found in the registry, so a re-run after adding one covers it too.
    // Only the homes the person chose (FIRSTMATE_MATE_HOMES); a home left out is never touched.
    const { chosen: mates, left } = pickHomes(registeredHomes(opsHome), ctx.get('FIRSTMATE_MATE_HOMES'));
    for (const mate of left) ctx.skip(`${mate} is not in FIRSTMATE_MATE_HOMES; left untouched`);
    const mateStep = (label, mate, fn) =>
      ctx.step(`${label} ${path.basename(mate)}`, () => {
        if (!fs.existsSync(path.join(mate, '.fm-secondmate-home'))) throw new Skip(`${mate} is not a second-mate home (no .fm-secondmate-home)`);
        return fn();
      });
    if (ctx.get('FIRSTMATE_PIN_HOME')) {
      // A Claude Code session started in a home does not always get FM_HOME in its tool
      // environment, and scripts such as fm-send refuse to guess (firstmate issue 5713). The
      // pin goes in a standalone second-mate home's gitignored .claude/settings.local.json.
      // Never on the clone, and never on a mate home that is a git worktree: see unpinHome.
      for (const mate of mates) {
        await mateStep('FM_HOME pin', mate, () => {
          if (isLinkedWorktree(mate)) throw new Skip(`${mate} is a git worktree; its launch environment carries FM_HOME`);
          return pinHome(ctx, mate, mate);
        });
      }
    }
    // An older run pinned the clone itself.
    await ctx.step('FM_HOME pin on the clone', () => unpinHome(ctx, dir));
    const secondmate = ctx.get('FIRSTMATE_SECONDMATE_HARNESS').trim() || 'default';
    const head = secondmate.split(/\s+/)[0];
    if (head !== 'default' && !HARNESSES.includes(head)) ctx.warn(`secondmate harness "${head}" is not one of ${HARNESSES.join(', ')}`);

    await ctx.step('config/backend', () => ctx.writeFile(config('backend'), `${backend}\n`, { onConflict: 'ask' }));
    await ctx.step('config/crew-harness', () => ctx.writeFile(config('crew-harness'), `${ctx.get('FIRSTMATE_CREW_HARNESS')}\n`, { onConflict: 'ask' }));
    if (secondmate !== 'default') {
      await ctx.step('config/secondmate-harness', () => ctx.writeFile(config('secondmate-harness'), `${secondmate}\n`, { onConflict: 'ask' }));
    }
    await ctx.step('config/claude-permission-mode', () =>
      ctx.writeFile(config('claude-permission-mode'), `${ctx.get('FIRSTMATE_PERMISSION_MODE')}\n`, { onConflict: 'ask' }),
    );
    if (ctx.get('FIRSTMATE_BACKLOG') === 'manual') {
      await ctx.step('config/backlog-backend', () => ctx.writeFile(config('backlog-backend'), 'manual\n', { onConflict: 'ask' }));
    }
    const dispatch = ctx.get('FIRSTMATE_DISPATCH');
    if (dispatch !== 'none') {
      await ctx.step('config/crew-dispatch.json', () =>
        ctx.writeFile(config('crew-dispatch.json'), `${JSON.stringify(dispatchProfiles(dispatch, ctx.get('FIRSTMATE_DISPATCH_HARNESS')), null, 2)}\n`, {
          onConflict: 'ask',
        }),
      );
    }
    const spaces = backend === 'herdr' ? ctx.get('FIRSTMATE_HERDR_SPACES') : 'keep';
    if (spaces && spaces !== 'keep') {
      await ctx.step('config/herdr-presentation-spaces', () => ctx.writeFile(config('herdr-presentation-spaces'), `${spaces}\n`, { onConflict: 'ask' }));
    }
    const budget = String(ctx.get('FIRSTMATE_MEMORY_BUDGET') || '').trim();
    if (budget) {
      await ctx.step('config/startup-memory-budget', () => {
        if (!/^[1-9]\d*$/.test(budget)) throw new Error('FIRSTMATE_MEMORY_BUDGET must be a positive whole number of tokens');
        return ctx.writeFile(config('startup-memory-budget'), `${budget}\n`, { onConflict: 'ask' });
      });
    }
    if (ctx.get('FIRSTMATE_WATCH_UPDATES')) {
      await ctx.step('config/watched-tools.json', async () => {
        const written = await ctx.writeFile(config('watched-tools.json'), `${JSON.stringify(watchedTools(dir, ctx.get('AGENT_CLIS') || []), null, 2)}\n`, {
          onConflict: 'ask',
        });
        if (written) ctx.todo(`arm the update check once: cd "${dir}" && bin/fm-tool-update-check.sh arm`);
      });
    }
    if (ctx.get('FIRSTMATE_STOW_REMINDER')) {
      // The claude-code module's context-reminder hook with its own text, registered in the
      // gitignored .claude/settings.local.json of the clone (where the main session starts) and
      // of each second-mate home. Workers run from their own worktrees and never see it.
      const tokens = stowTokens(ctx.get('FIRSTMATE_STOW_REMINDER_TOKENS'));
      const script = path.join(claudeDir(ctx), 'hooks', 'context-reminder.mjs');
      const command = `node "${script}" ${tokens} "${STOW_TEXT}"`;
      const register = (where) => setHook(ctx, 'UserPromptSubmit', hookPlace(ctx, 'context-reminder.mjs'), command, { file: path.join(where, '.claude', 'settings.local.json') });
      await ctx.step('stow reminder', async () => {
        await ctx.writeFile(script, ctx.template('claude-code/bin/context-reminder.mjs'), { onConflict: 'ask' });
        register(dir);
      });
      for (const mate of mates) await mateStep('stow reminder', mate, () => register(mate));
    }
    // Claude Code titles a session from its first prompt, and Firstmate starts every worker
    // and second mate with the same doorbell line. A user-level UserPromptSubmit hook names
    // the session after the task instead; it stays quiet for every other prompt.
    const nameScript = path.join(claudeDir(ctx), 'hooks', 'firstmate-session-name.mjs');
    if (ctx.get('FIRSTMATE_SESSION_NAMES')) {
      await ctx.step('session names', async () => {
        await ctx.writeFile(nameScript, ctx.template('claude-code/bin/firstmate-session-name.mjs'), { onConflict: 'ask' });
        setHook(ctx, 'UserPromptSubmit', hookPlace(ctx, 'firstmate-session-name.mjs'), `node "${nameScript}"`);
      });
    } else {
      await ctx.step('session names', () => removeHook(ctx, 'UserPromptSubmit', hookPlace(ctx, 'firstmate-session-name.mjs')));
    }
    if (ctx.get('FIRSTMATE_WEEKLY_ITEM')) {
      await ctx.step('weekly improvement item', () => addWeeklyItem(ctx, opsHome));
      for (const mate of mates) await mateStep('weekly improvement item', mate, () => addWeeklyItem(ctx, mate));
    }
    ctx.todo(`start firstmate: cd "${dir}" && claude   (or your harness; its AGENTS.md takes over)`);
    ctx.info('second mates (one persistent home per domain): see docs/firstmate.md');
  },
};
