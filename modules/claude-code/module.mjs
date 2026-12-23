import { Skip } from '../../lib/context.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { claudeDir, hookPlace, readSettings, removeHook, setHook, settingsPath } from '../../lib/claude.mjs';
import { versionCheck } from '../agent-clis/tools.mjs';

const PLUGINS = [
  {
    value: 'diagram-design',
    label: 'diagram-design - architecture, flow, sequence and chart diagrams',
    marketplace: 'cathrynlavery/diagram-design',
    marketplaceName: 'diagram-design',
    id: 'diagram-design@diagram-design',
  },
  {
    // github.com/kunchenguid/compact-adviser README "Claude Code": a function-hooks module, so it
    // only runs with CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1. It asks TypeSafe's Jev model whether the
    // session is at a safe point to /compact; installing it is consent to send that checkpoint context.
    value: 'compact-adviser',
    label: 'compact-adviser - hints when the session is at a safe point to /compact (sends checkpoint context to TypeSafe; needs a TypeSafe key)',
    marketplace: 'kunchenguid/compact-adviser',
    marketplaceName: 'compact-adviser',
    id: 'compact-adviser@compact-adviser',
    env: { CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: '1' },
    unsupported: { windows: 'compact-adviser supports macOS and Linux; use it inside WSL' },
    options: { mode: 'hint' },
    todo: 'compact-adviser: set TYPESAFE_API_KEY (https://console.typesafe.ai/settings/keys) in your environment or save it with /compact-adviser',
  },
];

const keep = { value: 'keep', label: 'keep (Claude Code default, or what you already set)' };

// gitleaks, the commit-time secret scanner (CLAUDE_SECRET_SCAN). Install routes from
// github.com/gitleaks/gitleaks README "Installing": Homebrew on macOS, and the prebuilt binaries
// on its releases page, checked against the release's checksums file; on Windows the package of whichever manager is there (winget
// Gitleaks.Gitleaks, scoop's main bucket or Chocolatey's gitleaks), as for git and gh in core.
const GITLEAKS_REPO = 'https://github.com/gitleaks/gitleaks';
function installGitleaks(ctx) {
  const arch = { x64: 'x64', arm64: 'arm64' }[ctx.platform.arch];
  if (!arch) throw new Error(`gitleaks publishes no Linux build for ${ctx.platform.arch}`);
  ctx.run(
    [
      'set -e',
      `tag=$(curl -fsSLI -o /dev/null -w '%{url_effective}' ${GITLEAKS_REPO}/releases/latest | sed 's#.*/tag/##')`,
      'ver=${tag#v}',
      'tmp=$(mktemp -d)',
      'cd "$tmp"',
      `asset="gitleaks_\${ver}_linux_${arch}.tar.gz"`,
      `curl -fsSL -o "$asset" "${GITLEAKS_REPO}/releases/download/$tag/$asset"`,
      `curl -fsSL -o sums "${GITLEAKS_REPO}/releases/download/$tag/gitleaks_\${ver}_checksums.txt"`,
      'grep -E " \\*?$asset$" sums > want',
      'sha256sum -c want',
      'tar xzf "$asset" gitleaks',
      'mkdir -p "$HOME/.local/bin"',
      'install -m 755 gitleaks "$HOME/.local/bin/gitleaks"',
      'cd / && rm -rf "$tmp"',
    ].join('; '),
  );
}
// Where Infinitary's card calls reach a hook (its docs/hooks.md, "The wire"): Bash for a crewmate
// served the app's tools as commands, mcp__infinitary__app_command under a sandbox policy, and the
// tool names for a build that serves them as tools. The hook reads only card calls among them.
export const CARD_VOICE_MATCHER = '^(Bash|mcp__infinitary__(emit_card|reply|app_command))$';

export const GITLEAKS = {
  name: 'gitleaks',
  install: { macos: { pkg: { brew: 'gitleaks' } }, windows: { pkg: { winget: 'Gitleaks.Gitleaks', scoop: 'gitleaks', choco: 'gitleaks' } }, linux: installGitleaks, wsl: installGitleaks },
  pathHints: ['~/.local/bin'],
  check: { about: 'reports its version', cmd: 'gitleaks version', expect: /\d+\.\d+\.\d+/ },
};

// Every client-side hook name gets the same script in the global hooks folder, so a repository's
// own hooks still run once core.hooksPath points there (templates/claude-code/git-hook.sh).
export const GIT_HOOK_NAMES = [
  'applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg',
  'post-commit', 'pre-rebase', 'post-checkout', 'post-merge', 'pre-push', 'pre-auto-gc', 'post-rewrite', 'sendemail-validate',
];
const gitHooksDir = (ctx) => path.join(ctx.home, '.config', 'ai-workstation-setup', 'git-hooks');

// Allow rules that let an agent merge a pull request without asking first (CLAUDE_ALLOW_PR_MERGE).
export const PR_MERGE_RULES = ['Bash(gh pr merge:*)', 'Bash(gh-axi pr merge:*)'];

// A helper started without a named model runs on this one, not on its parent's model. It is a backstop:
// the models rules name a model for every helper. A value the person already set stays.
export const DEFAULT_SUBAGENT_MODEL = 'claude-sonnet-5-5';
export function setDefaultSubagentModel(s) {
  s.env ??= {};
  s.env.CLAUDE_CODE_SUBAGENT_MODEL ??= DEFAULT_SUBAGENT_MODEL;
}
const EFFORTS = ['low', 'medium', 'high', 'xhigh'];

// "claude-opus-5-5=xhigh, claude-sonnet-5-5=low" -> { 'claude-opus-5-5': 'xhigh', ... }
export function parseModelEfforts(text) {
  const out = {};
  for (const pair of String(text || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [model, level] = pair.split('=').map((s) => s.trim());
    if (!model || !EFFORTS.includes(level)) {
      throw new Error(`CLAUDE_MODEL_EFFORTS: "${pair}" should look like model=level, with level one of ${EFFORTS.join(', ')}`);
    }
    out[model] = level;
  }
  return out;
}

// A context reminder threshold: "auto" (seven eighths of the auto-compact window that applies
// to the session, worked out by the hook) or a whole number of tokens.
export function reminderTokens(text, key) {
  const value = String(text ?? '').trim();
  if (value === 'auto') return value;
  const tokens = Number(value);
  if (!Number.isInteger(tokens) || tokens < 50000 || tokens > 1000000) {
    throw new Error(`${key}: "${text}" should be auto or a whole number of tokens from 50000 to 1000000`);
  }
  return tokens;
}

/**
 * Register the context-reminder hook on prompts and on tool calls, so a long run of tool
 * calls is reminded before it reaches compaction, and with `compact` also on SessionStart.
 */
export function registerContextReminder(ctx, command, compact) {
  for (const event of ['UserPromptSubmit', 'PostToolUse', ...(compact ? ['SessionStart'] : [])]) setHook(ctx, event, hookPlace(ctx, 'context-reminder.mjs'), command);
}

// A read-only helper on Haiku for reading, lookup and summaries (docs/model-map.md). A reader
// the person wrote is never replaced; a version this setup shipped is refreshed.
export function installReaderAgent(ctx) {
  return ctx.writeFile(path.join(claudeDir(ctx), 'agents', 'reader.md'), ctx.template('claude-code/agents/reader.md'), { onConflict: 'ask' });
}

export default {
  name: 'claude-code',
  title: 'Claude Code',
  description: 'Claude Code CLI plus settings: model, effort, theme, status line, plugins',
  order: 20,
  group: 'assistant',
  summary: 'Claude Code with sensible settings',
  platforms: ['linux', 'macos', 'wsl', 'windows'],
  requires: ['core'],
  default: true,
  questions: [
    {
      key: 'CLAUDE_DESKTOP',
      type: 'confirm',
      message: 'Also install the Claude desktop app (its Code tab runs Claude Code)?',
      default: true,
      when: (ctx) => ctx.os === 'windows',
    },
    {
      key: 'CLAUDE_MODEL',
      type: 'choice',
      message: 'Default model',
      // docs/model-map.md: the most capable model at medium effort for everyday work.
      default: 'opus',
      choices: [
        keep,
        { value: 'opus', label: 'opus - most capable (recommended)' },
        { value: 'opus[1m]', label: 'opus[1m] - most capable, with the 1M-token context window' },
        { value: 'sonnet', label: 'sonnet - balanced' },
        { value: 'haiku', label: 'haiku - fastest' },
      ],
    },
    {
      key: 'CLAUDE_PERMISSION_MODE',
      type: 'choice',
      message: 'Default permission mode',
      default: 'keep',
      choices: [
        keep,
        { value: 'auto', label: 'auto - a classifier reviews each action and asks only about risky ones' },
        { value: 'default', label: 'default - ask before edits and commands' },
        { value: 'acceptEdits', label: 'acceptEdits - accept file edits, ask before commands' },
      ],
    },
    {
      key: 'CLAUDE_EFFORT',
      type: 'choice',
      // In the user settings the top-level effortLevel reaches Opus 5, Fable 5.1 and older
      // models only; newer ones take their level from CLAUDE_MODEL_EFFORTS (modelSettings).
      message: 'Default effort level (reaches older models; Opus 5.5 has its own level, asked later)',
      default: 'medium',
      choices: [keep, ...EFFORTS.map((value) => ({ value }))],
    },
    {
      key: 'CLAUDE_THEME',
      type: 'choice',
      message: 'Theme',
      default: 'keep',
      choices: [keep, { value: 'dark' }, { value: 'light' }],
    },
    {
      key: 'CLAUDE_THINKING_SUMMARIES',
      type: 'choice',
      message: 'Thinking summaries in the transcript',
      default: 'keep',
      choices: [keep, { value: 'hide', label: 'hide - a collapsed stub, for calmer output' }, { value: 'show', label: 'show - summaries of Claude\'s thinking' }],
    },
    {
      key: 'CLAUDE_STATUSLINE',
      type: 'choice',
      message: 'Status line',
      default: 'gauges',
      choices: [
        { value: 'gauges', label: 'gauges - model, cost, branch, then bars for context, the 5-hour and the weekly limit with reset times (no extra install)' },
        { value: 'ccstatusline', label: 'ccstatusline - model, git branch, context and usage gauges (customizable)' },
        { value: 'none', label: 'none - leave the status line alone' },
      ],
    },
    {
      key: 'CLAUDE_MODEL_EFFORTS',
      type: 'text',
      message: 'Default effort per model, like "claude-opus-5-5=medium, claude-sonnet-5-5=low" (levels: low, medium, high, xhigh; empty to keep)',
      default: 'claude-opus-5-5=medium',
    },
    {
      key: 'CLAUDE_REMOTE_CONTROL',
      type: 'choice',
      message: 'Remote Control (follow and steer sessions from the Claude app) at the start of every session',
      default: 'keep',
      choices: [keep, { value: 'on', label: 'on - connect automatically' }, { value: 'off', label: 'off - only when you run /remote-control' }],
    },
    {
      key: 'CLAUDE_TUI',
      type: 'choice',
      message: 'Terminal view',
      default: 'keep',
      choices: [keep, { value: 'fullscreen', label: 'fullscreen - flicker-free, with its own scrollback' }, { value: 'default', label: 'default - the classic view' }],
    },
    {
      key: 'CLAUDE_PUSH_NOTIFICATIONS',
      type: 'choice',
      message: 'Push notifications: let Claude send a notification to your phone (through the Claude app) when it decides one is worth it',
      default: 'keep',
      choices: [keep, { value: 'on' }, { value: 'off' }],
    },
    {
      key: 'CLAUDE_FEEDBACK_DRAFTS',
      type: 'choice',
      message: 'Feedback drafts: let Claude queue draft feedback to Anthropic for you to review before anything is sent',
      default: 'keep',
      choices: [keep, { value: 'on' }, { value: 'off', label: 'off - Claude never drafts feedback' }],
    },
    {
      key: 'CLAUDE_SESSION_PERSISTENCE',
      type: 'choice',
      message: 'Save transcripts and history even for sessions started from inside another Claude Code session (CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1), so agents you launch can be resumed',
      default: 'keep',
      choices: [keep, { value: 'on' }, { value: 'off', label: 'off - remove the setting and let Claude Code decide' }],
    },
    {
      key: 'CLAUDE_SKIP_BYPASS_PROMPT',
      type: 'choice',
      message: 'Skip the confirmation before bypass-permissions mode (only if you run agents that way on purpose)',
      default: 'keep',
      choices: [keep, { value: 'on', label: 'on - no confirmation' }, { value: 'off', label: 'off - always confirm' }],
    },
    {
      key: 'CLAUDE_SPINNER_TIPS',
      type: 'choice',
      message: 'Tips under the spinner while Claude works',
      default: 'keep',
      choices: [keep, { value: 'on' }, { value: 'off', label: 'off - a quieter screen' }],
    },
    {
      key: 'CLAUDE_ALLOW_PR_MERGE',
      type: 'confirm',
      message: 'Let agents merge pull requests without asking you first (adds allow rules for `gh pr merge` and `gh-axi pr merge`)?',
      default: false,
    },
    {
      key: 'CLAUDE_AUTOCOMPACT_WINDOW',
      type: 'text',
      message: 'Compact the conversation automatically at how many tokens (100000 to 1000000; empty to keep)',
      default: '',
    },
    {
      key: 'CLAUDE_PLUGINS',
      type: 'multi',
      message: 'Plugins to install',
      default: ['diagram-design'],
      choices: PLUGINS,
    },
    {
      key: 'CLAUDE_CONTEXT_REMINDER',
      type: 'confirm',
      message: 'Add a hook that reminds the agent to save its notes once the context gets large, before it is compacted?',
      default: true,
    },
    {
      key: 'CLAUDE_CONTEXT_REMINDER_TOKENS',
      type: 'text',
      message: 'Remind once the context passes how many tokens ("auto": seven eighths of the auto-compact window, so 350000 for a 400000 window)',
      default: 'auto',
      when: (ctx) => ctx.get('CLAUDE_CONTEXT_REMINDER'),
    },
    {
      key: 'CLAUDE_CONTEXT_REMINDER_TEXT',
      type: 'text',
      message: 'What the reminder tells the agent to do, such as "Run /stow now, then continue." (empty: save what matters, then carry on)',
      default: '',
      when: (ctx) => ctx.get('CLAUDE_CONTEXT_REMINDER'),
    },
    {
      key: 'CLAUDE_COMPACT_REMINDER',
      type: 'confirm',
      message: 'Also remind the agent right after a compaction to recover and save anything that mattered?',
      default: true,
      when: (ctx) => ctx.get('CLAUDE_CONTEXT_REMINDER'),
    },
    {
      key: 'CLAUDE_STOW_GATE',
      type: 'confirm',
      message: 'Refuse every tool call once the context gets large, until the agent has run the stow skill (a hard stop, stricter than the reminder)?',
      default: false,
    },
    {
      key: 'CLAUDE_STOW_GATE_TOKENS',
      type: 'text',
      message: 'Stop tool calls once the context passes how many tokens ("auto": three quarters of the auto-compact window, so 300000 for a 400000 window)',
      default: 'auto',
      when: (ctx) => ctx.get('CLAUDE_STOW_GATE'),
    },
    {
      key: 'CLAUDE_HELPER_MODEL_GATE',
      type: 'confirm',
      message: 'Refuse to start a helper agent unless a model is named for it, so a helper never quietly runs on the expensive main model?',
      default: true,
    },
    {
      key: 'CLAUDE_GIT_GUARD',
      type: 'confirm',
      message:
        'Block the git commands that destroy work when an agent runs them: force-push, git reset --hard, git clean, and deleting a branch (an ordinary push stays free; a blocked command is one you run yourself)?',
      default: false,
    },
    {
      key: 'CLAUDE_CARD_VOICE',
      type: 'confirm',
      message:
        "Refuse an Infinitary card or reply whose words break the writing rules (over 120 open words, a sentence over 20 words, more than one question, a recommended checkbox left unticked, em dashes, arrows, internal ids, padding words), and say what to fix? A card that is refused is sent again, shorter",
      default: false,
    },
    {
      key: 'CLAUDE_SECRET_SCAN',
      type: 'confirm',
      message:
        "Scan every commit on this computer for secrets before it is made? Installs gitleaks from its official source and sets git's global hooks folder, which still runs each repository's own hooks",
      default: false,
    },
    {
      key: 'CLAUDE_READER_AGENT',
      type: 'confirm',
      message: 'Add a read-only "reader" subagent on Haiku for reading, lookup and summaries (keeps your own reader if you have one)?',
      default: true,
    },
    {
      key: 'CLAUDE_UPDATE_REMINDER',
      type: 'confirm',
      message: 'At the start of a session, at most once a day, say when this template has a newer version?',
      default: true,
    },
  ],

  async install(ctx) {
    const state = await ctx.step('Claude Code', () =>
      ctx.ensureTool({
        name: 'Claude Code',
        bin: 'claude',
        install: {
          unix: 'curl -fsSL https://claude.ai/install.sh | bash',
          windows: 'irm https://claude.ai/install.ps1 | iex',
        },
        pathHints: ['~/.local/bin'],
        check: versionCheck('claude'),
      }),
    );
    // Claude's sign-in is the one stop at the end. An earlier install counts as signed in
    // unless Claude says it is not (`claude auth status` reports loggedIn).
    const signedOut = state === 'installed' || (state === 'present' && ctx.os !== 'windows' && /"loggedIn":\s*false/.test(ctx.capture('claude auth status 2>&1 || true') ?? ''));
    if (signedOut) ctx.signIn({ name: 'Claude', cmd: 'claude auth login', todo: 'run `claude` once and sign in' });

    // Anthropic's installer, published to winget as Anthropic.Claude (https://code.claude.com/docs/en/desktop).
    if (ctx.os === 'windows' && ctx.get('CLAUDE_DESKTOP')) {
      await ctx.step('Claude desktop app', () => {
        if ((ctx.capture('winget list --id Anthropic.Claude -e') || '').includes('Anthropic.Claude')) return ctx.ok('Claude desktop app already installed');
        ctx.run('winget install --id Anthropic.Claude -e --accept-source-agreements --accept-package-agreements');
        ctx.todo('open the Claude app once, sign in, and pick the Code tab');
      });
    }

    await ctx.step('settings', () =>
      ctx.updateJson(
        settingsPath(ctx),
        (s) => {
          for (const [key, answer] of [['model', 'CLAUDE_MODEL'], ['effortLevel', 'CLAUDE_EFFORT'], ['theme', 'CLAUDE_THEME']]) {
            const v = ctx.get(answer);
            if (v && v !== 'keep') s[key] = v;
          }
          const mode = ctx.get('CLAUDE_PERMISSION_MODE');
          if (mode && mode !== 'keep') {
            s.permissions ??= {};
            s.permissions.defaultMode = mode;
          }
          const thinking = ctx.get('CLAUDE_THINKING_SUMMARIES');
          if (thinking && thinking !== 'keep') s.showThinkingSummaries = thinking === 'show';
          for (const [model, effortLevel] of Object.entries(parseModelEfforts(ctx.get('CLAUDE_MODEL_EFFORTS')))) {
            s.modelSettings ??= {};
            s.modelSettings[model] = { ...s.modelSettings[model], effortLevel };
          }
          const remote = ctx.get('CLAUDE_REMOTE_CONTROL');
          if (remote && remote !== 'keep') s.remoteControlAtStartup = remote === 'on';
          const tui = ctx.get('CLAUDE_TUI');
          if (tui && tui !== 'keep') s.tui = tui;
          for (const [key, answer] of [
            ['spinnerTipsEnabled', 'CLAUDE_SPINNER_TIPS'],
            ['agentPushNotifEnabled', 'CLAUDE_PUSH_NOTIFICATIONS'],
            ['feedbackDrafts', 'CLAUDE_FEEDBACK_DRAFTS'],
            ['skipDangerousModePermissionPrompt', 'CLAUDE_SKIP_BYPASS_PROMPT'],
          ]) {
            const v = ctx.get(answer);
            if (v && v !== 'keep') s[key] = v === 'on';
          }
          const persist = ctx.get('CLAUDE_SESSION_PERSISTENCE');
          if (persist === 'on') {
            s.env ??= {};
            s.env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE = '1';
          } else if (persist === 'off' && s.env) delete s.env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE;
          setDefaultSubagentModel(s);
          const window = String(ctx.get('CLAUDE_AUTOCOMPACT_WINDOW') || '').trim();
          if (window) {
            const tokens = Number(window);
            if (!Number.isInteger(tokens) || tokens < 100000 || tokens > 1000000) {
              throw new Error('CLAUDE_AUTOCOMPACT_WINDOW must be a whole number from 100000 to 1000000');
            }
            s.autoCompactWindow = tokens;
          }
        },
        'model, effort, theme, permission mode, thinking summaries, Remote Control, view, auto-compact, spinner tips, notifications, feedback drafts, session persistence, the default helper model and the bypass prompt',
      ),
    );

    // Off by default: merging is a decision people usually keep for themselves. Answering no
    // leaves any rule you added yourself in place.
    if (ctx.get('CLAUDE_ALLOW_PR_MERGE')) {
      await ctx.step('allow PR merge', () =>
        ctx.updateJson(
          settingsPath(ctx),
          (s) => {
            s.permissions ??= {};
            s.permissions.allow ??= [];
            for (const rule of PR_MERGE_RULES) if (!s.permissions.allow.includes(rule)) s.permissions.allow.push(rule);
          },
          'allow rules for merging pull requests',
        ),
      );
    }

    if (ctx.get('CLAUDE_STATUSLINE') === 'gauges') {
      await ctx.step('status line', async () => {
        const script = path.join(claudeDir(ctx), 'statusline-gauges.mjs');
        const command = `node "${script}"`;
        const current = readSettings(ctx).statusLine;
        if (current && current.command !== command) {
          throw new Skip(`a status line is already configured (${current.command}); left untouched`);
        }
        await ctx.writeFile(script, ctx.template('claude-code/bin/statusline-gauges.mjs'), { onConflict: 'ask' });
        ctx.updateJson(
          settingsPath(ctx),
          (s) => {
            s.statusLine = { type: 'command', command, padding: 0 };
          },
          'status line',
        );
      });
    }

    if (ctx.get('CLAUDE_STATUSLINE') === 'ccstatusline') {
      await ctx.step('status line', () => {
        const current = readSettings(ctx).statusLine;
        if (current && !String(current.command || '').includes('ccstatusline')) {
          throw new Skip(`a status line is already configured (${current.command}); left untouched`);
        }
        ctx.updateJson(
          settingsPath(ctx),
          (s) => {
            s.statusLine = { type: 'command', command: 'npx -y ccstatusline@latest', padding: 0 };
          },
          'status line',
        );
        ctx.info('customize its widgets any time with: npx -y ccstatusline@latest');
      });
    }

    for (const p of PLUGINS.filter((pl) => ctx.get('CLAUDE_PLUGINS').includes(pl.value))) {
      const unsupported = ctx.forOs(p.unsupported);
      if (unsupported) {
        await ctx.step(`plugin ${p.value}`, () => {
          throw new Skip(unsupported);
        });
        continue;
      }
      await ctx.step(`plugin ${p.value}`, () => {
        if (readSettings(ctx).enabledPlugins?.[p.id]) return ctx.ok(`plugin ${p.value} already enabled`);
        if (!ctx.dryRun && !ctx.has('claude')) throw new Skip('`claude` is not on PATH yet; open a new terminal and re-run');
        const marketplaces = ctx.capture('claude plugin marketplace list') || '';
        if (!marketplaces.includes(p.marketplaceName)) ctx.run(`claude plugin marketplace add ${p.marketplace}`);
        ctx.run(`claude plugin install ${p.id}`);
        if (p.todo) ctx.todo(p.todo);
      });
      for (const [key, value] of Object.entries(p.env || {})) await ctx.step(`${p.value} ${key}`, () => ctx.setUserEnv(key, value));
      if (p.options) {
        await ctx.step(`${p.value} options`, () =>
          ctx.updateJson(
            settingsPath(ctx),
            (s) => {
              s.pluginConfigs ??= {};
              // Only a starting point: options you already set are kept.
              s.pluginConfigs[p.id] = { ...s.pluginConfigs[p.id], options: { ...p.options, ...s.pluginConfigs[p.id]?.options } };
            },
            `${p.value} options`,
          ),
        );
      }
    }

    if (ctx.get('CLAUDE_READER_AGENT')) await ctx.step('reader subagent', () => installReaderAgent(ctx));

    if (ctx.get('CLAUDE_CONTEXT_REMINDER')) {
      await ctx.step('context reminder hook', async () => {
        const tokens = reminderTokens(ctx.get('CLAUDE_CONTEXT_REMINDER_TOKENS'), 'CLAUDE_CONTEXT_REMINDER_TOKENS');
        const text = String(ctx.get('CLAUDE_CONTEXT_REMINDER_TEXT') || '').trim();
        if (text.includes('"')) throw new Error('CLAUDE_CONTEXT_REMINDER_TEXT: leave out double quotes');
        const script = path.join(claudeDir(ctx), 'hooks', 'context-reminder.mjs');
        await ctx.writeFile(script, ctx.template('claude-code/bin/context-reminder.mjs'), { onConflict: 'ask' });
        const command = `node "${script}" ${tokens} --user${text ? ` "${text}"` : ''}`;
        registerContextReminder(ctx, command, ctx.get('CLAUDE_COMPACT_REMINDER'));
      });
    }

    // A PreToolUse hook that refuses tool calls past the stow line until the stow skill has
    // started; see templates/claude-code/bin/stow-gate.mjs. Answering no removes the hook.
    await ctx.step('stow gate hook', async () => {
      if (!ctx.get('CLAUDE_STOW_GATE')) return removeHook(ctx, 'PreToolUse', hookPlace(ctx, 'stow-gate.mjs'));
      const tokens = reminderTokens(ctx.get('CLAUDE_STOW_GATE_TOKENS'), 'CLAUDE_STOW_GATE_TOKENS');
      const script = path.join(claudeDir(ctx), 'hooks', 'stow-gate.mjs');
      await ctx.writeFile(script, ctx.template('claude-code/bin/stow-gate.mjs'), { onConflict: 'ask' });
      setHook(ctx, 'PreToolUse', hookPlace(ctx, 'stow-gate.mjs'), `node "${script}" ${tokens}`);
    });

    // A PreToolUse hook on the Agent tool that refuses a helper with no model named; see
    // templates/claude-code/bin/helper-model-gate.mjs. Answering no removes the hook.
    await ctx.step('helper model gate hook', async () => {
      if (!ctx.get('CLAUDE_HELPER_MODEL_GATE')) return removeHook(ctx, 'PreToolUse', hookPlace(ctx, 'helper-model-gate.mjs'));
      const script = path.join(claudeDir(ctx), 'hooks', 'helper-model-gate.mjs');
      await ctx.writeFile(script, ctx.template('claude-code/bin/helper-model-gate.mjs'), { onConflict: 'ask' });
      setHook(ctx, 'PreToolUse', hookPlace(ctx, 'helper-model-gate.mjs'), `node "${script}"`, { matcher: 'Agent|Task' });
    });

    // A PreToolUse hook on the Bash tool that blocks force-push, hard reset, clean and deleting a
    // branch; see templates/claude-code/bin/git-guard.mjs. Answering no removes the hook.
    await ctx.step('git guard hook', async () => {
      if (!ctx.get('CLAUDE_GIT_GUARD')) return removeHook(ctx, 'PreToolUse', hookPlace(ctx, 'git-guard.mjs'));
      const script = path.join(claudeDir(ctx), 'hooks', 'git-guard.mjs');
      await ctx.writeFile(script, ctx.template('claude-code/bin/git-guard.mjs'), { onConflict: 'ask' });
      setHook(ctx, 'PreToolUse', hookPlace(ctx, 'git-guard.mjs'), `node "${script}"`, { matcher: 'Bash' });
    });

    // A PreToolUse hook on Infinitary's card calls that refuses a card whose words break the
    // writing rules; see templates/claude-code/bin/card-voice.mjs. Answering no removes it.
    await ctx.step('card voice hook', async () => {
      if (!ctx.get('CLAUDE_CARD_VOICE')) return removeHook(ctx, 'PreToolUse', hookPlace(ctx, 'card-voice.mjs'));
      const script = path.join(claudeDir(ctx), 'hooks', 'card-voice.mjs');
      await ctx.writeFile(script, ctx.template('claude-code/bin/card-voice.mjs'), { onConflict: 'ask' });
      setHook(ctx, 'PreToolUse', hookPlace(ctx, 'card-voice.mjs'), `node "${script}"`, { matcher: CARD_VOICE_MATCHER });
      // Card voice marks an Infinitary user, so this one to-do covers every hook Infinitary would list.
      const hooks = ['CLAUDE_GIT_GUARD', 'CLAUDE_HELPER_MODEL_GATE', 'CLAUDE_CONTEXT_REMINDER']
        .filter((key) => ctx.get(key))
        .map((key) => `${key.slice('CLAUDE_'.length).toLowerCase().replaceAll('_', '-')}.mjs`);
      // Infinitary keeps running the copy it approved until Turn on is pressed again for a hook it
      // shows as Changed, so an update reaches it only after that press.
      ctx.todo(`Infinitary runs no hook until you turn it on: open Settings, General, Hooks, turn the Hooks row on, then press Turn on beside each of these, and again beside any marked Changed: ${[...hooks, 'card-voice.mjs'].join(', ')}`);
    });

    // gitleaks before every commit, through git's global hooks folder. A hooks folder that is
    // someone else's is left alone; answering no unsets ours (the files stay, unused).
    await ctx.step('commit secret scan', async () => {
      const dir = gitHooksDir(ctx);
      const current = ctx.capture('git config --global --get core.hooksPath');
      const ours = current && path.resolve(ctx.path(current)) === path.resolve(dir);
      if (!ctx.get('CLAUDE_SECRET_SCAN')) {
        if (ours) ctx.run('git config --global --unset core.hooksPath');
        return;
      }
      if (current && !ours) throw new Skip(`git's global hooks folder is already set to ${current}; add a gitleaks step to its pre-commit hook yourself (gitleaks git --pre-commit --redact --staged)`);
      await ctx.ensureTool(GITLEAKS);
      const hook = ctx.template('claude-code/git-hook.sh');
      for (const name of GIT_HOOK_NAMES) await ctx.writeFile(path.join(dir, name), hook, { onConflict: 'ask', mode: 0o755 });
      if (!ours) ctx.run(`git config --global core.hooksPath "${dir}"`);
      ctx.info(`a commit that gitleaks stops: take the secret out, or mark a false positive with a gitleaks:allow comment; turn the scan off by answering no to CLAUDE_SECRET_SCAN`);
    });

    // Fetches the template at most once a day and prints one line when this clone is behind;
    // see templates/claude-code/bin/update-check.mjs. Answering no removes the hook.
    await ctx.step('update reminder hook', async () => {
      if (!ctx.get('CLAUDE_UPDATE_REMINDER')) return removeHook(ctx, 'SessionStart', hookPlace(ctx, 'update-check.mjs'));
      if (!fs.existsSync(path.join(ctx.repoRoot, '.git'))) throw new Skip('this copy of the template is not a git clone, so there is no newer version to look for');
      const script = path.join(claudeDir(ctx), 'hooks', 'update-check.mjs');
      await ctx.writeFile(script, ctx.template('claude-code/bin/update-check.mjs'), { onConflict: 'ask' });
      setHook(ctx, 'SessionStart', hookPlace(ctx, 'update-check.mjs'), `node "${script}" "${ctx.repoRoot}"`);
    });
  },
};
