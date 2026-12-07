import path from 'node:path';
import { Skip } from '../../lib/context.mjs';
import { versionCheck } from '../agent-clis/tools.mjs';

// backpass (github.com/kunchenguid/backpass) reads past agent sessions for a project
// and proposes fixes to its instruction files. Its analysis sends session content to
// an AI model, so this module only installs it behind templates/backpass/bin/backpass-gate.mjs:
// an allowlist of projects, a denylist word check over every session before any model
// call, one pinned agent and model, a kill switch, a lock, and never `backpass apply`.
// Install routes: `npm install -g backpass` and `npm install -g acpx@latest`, from each
// project's README (backpass reaches models only through acpx).

const dir = (ctx) => path.join(ctx.home, '.config', 'ai-workstation-setup', 'backpass');

const DENYLIST_STARTER = `# One word or phrase per line, matched case-insensitively.
# backpass-gate skips a whole project when any of its sessions mentions one of these,
# before anything is sent to a model. Add the names of clients, employers, people and
# projects you never want to leave this machine. An empty list blocks every run.
`;

// Claude model ids use dashes (claude-opus-5-5); a version written with a dot, as people say
// it (claude-opus-5.5), is read as the dashed id. Other models are left as written.
export function claudeModelId(model) {
  const id = String(model ?? '').trim();
  return id.startsWith('claude-') ? id.replace(/(\d)\.(?=\d)/g, '$1-') : id;
}

const CRON_MARK = '# ai-workstation-setup backpass';

/**
 * The crontab with `line` as its one backpass line, or with no backpass line when `line` is null.
 * Null when the crontab already is that way, so nothing is rewritten.
 */
export function scheduledCrontab(current, line) {
  const all = String(current).split('\n').filter(Boolean);
  const kept = all.filter((l) => !l.includes(CRON_MARK));
  const next = [...kept, ...(line ? [line] : [])];
  return next.length === all.length && next.every((l, i) => l === all[i]) ? null : `${next.join('\n')}\n`;
}

export default {
  name: 'backpass',
  title: 'backpass (learn from past sessions)',
  description: 'Opt-in: backpass proposes instruction-file fixes from past sessions, behind a privacy gate',
  order: 55,
  group: 'assistant',
  summary: 'fixes learned from past sessions',
  platforms: ['linux', 'macos', 'wsl', 'windows'],
  requires: ['core'],
  default: false,
  questions: [
    {
      key: 'BACKPASS_PROJECTS',
      type: 'text',
      message: 'Projects backpass may read, as comma-separated folders (only these are ever analyzed)',
      default: '',
    },
    {
      key: 'BACKPASS_CLONE_ROOTS',
      type: 'text',
      message: 'Other folders that hold copies (clones) of those projects, comma-separated, * allowed (empty when there are none)',
      default: '',
    },
    {
      key: 'BACKPASS_DENYLIST',
      type: 'text',
      path: true,
      message: 'Denylist file: sessions mentioning any word in it are never sent (created with instructions if missing)',
      default: '~/.config/ai-workstation-setup/backpass/denylist.txt',
    },
    {
      key: 'BACKPASS_AGENT',
      type: 'choice',
      message: 'The one agent backpass may use for its analysis',
      default: 'claude',
      choices: [
        { value: 'claude', label: 'claude - Claude Code' },
        { value: 'codex', label: 'codex - Codex CLI' },
      ],
    },
    {
      key: 'BACKPASS_MODEL',
      type: 'text',
      message: 'The one model backpass may use for both passes',
      default: (ctx) => (ctx.values.BACKPASS_AGENT === 'codex' ? 'gpt-5.5' : 'claude-opus-5-5'),
    },
    {
      key: 'BACKPASS_SCHEDULE',
      type: 'choice',
      message: 'Run it in the background',
      default: 'none',
      choices: [
        { value: 'none', label: 'none - only when you run it' },
        { value: '30m', label: '30m - every 30 minutes, one overdue project at a time (cron)' },
      ],
      when: (ctx) => ctx.os !== 'windows',
    },
  ],

  async install(ctx) {
    const projects = String(ctx.get('BACKPASS_PROJECTS') || '').split(',').map((p) => p.trim()).filter(Boolean);
    if (!projects.length) throw new Skip('no projects on the allowlist (BACKPASS_PROJECTS)');

    await ctx.step('acpx', () => ctx.ensureTool({ name: 'acpx', install: { default: { npm: 'acpx@latest' } }, check: versionCheck('acpx') }));
    await ctx.step('backpass', () => ctx.ensureTool({ name: 'backpass', install: { default: { npm: 'backpass' } }, check: versionCheck('backpass') }));

    const cloneRoots = String(ctx.get('BACKPASS_CLONE_ROOTS') || '').split(',').map((p) => p.trim()).filter(Boolean);
    const base = dir(ctx);
    const runner = path.join(base, 'backpass-gate.mjs');
    const denylist = ctx.get('BACKPASS_DENYLIST');
    const model = claudeModelId(ctx.get('BACKPASS_MODEL'));
    if (model !== String(ctx.get('BACKPASS_MODEL')).trim()) ctx.info(`backpass model ${ctx.get('BACKPASS_MODEL')} read as ${model}`);

    await ctx.step('privacy gate', async () => {
      await ctx.writeFile(runner, ctx.template('backpass/bin/backpass-gate.mjs'), { onConflict: 'ask' });
      await ctx.writeFile(denylist, DENYLIST_STARTER, { onConflict: 'keep' });
      await ctx.writeFile(
        path.join(base, 'config.json'),
        `${JSON.stringify(
          {
            projects: projects.map((p) => ctx.path(p)),
            cloneRoots,
            denylist,
            agent: ctx.get('BACKPASS_AGENT'),
            model,
            cooldownDays: 7,
          },
          null,
          2,
        )}\n`,
        { onConflict: 'ask' },
      );
      ctx.todo(`add your private words to ${denylist}; until it has one, every run is skipped`);
      ctx.todo(`check a project without any model call: node "${runner}" --dry-run`);
    });

    if (ctx.os === 'windows') {
      ctx.info(`to run it on a schedule, add a Task Scheduler task for: node "${runner}" --scheduled`);
    } else {
      // "none" also takes away a schedule an earlier run added, so answering none switches it off.
      await ctx.step('schedule', () => {
        const line = `*/30 * * * * "${process.execPath}" "${runner}" --scheduled >/dev/null 2>&1 ${CRON_MARK}`;
        const next = scheduledCrontab(ctx.capture('crontab -l 2>/dev/null') || '', ctx.get('BACKPASS_SCHEDULE') === '30m' ? line : null);
        if (next === null) return ctx.ok(ctx.get('BACKPASS_SCHEDULE') === '30m' ? 'backpass schedule already in crontab' : 'no backpass schedule');
        ctx.run('crontab -', { input: next });
      });
    }

    ctx.info(`pause it any time by creating ${path.join(base, 'off')}; review proposals with \`backpass apply\` in the project`);
  },
};
