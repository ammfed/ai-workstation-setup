import fs from 'node:fs';
import path from 'node:path';
import { Skip, scheduledPath, withoutPath } from '../../lib/context.mjs';
import { placeMarker, setHook } from '../../lib/claude.mjs';
import { GITLEAKS } from '../claude-code/module.mjs';
import { versionCheck } from '../agent-clis/tools.mjs';

// One scheduled pass a day that keeps what you depend on current: fast-forward clean repos,
// report watched repos that are behind, run the vault's own ingest on new raw files (and fail
// loudly when the raw folder is missing or empty), run a tool-update check, and read (never
// write) ClickUp and TickTick to compare them with what you expect. All of that is plain
// scripting in templates/daily-sync/bin/daily-sync.mjs; a model is asked only to explain a new
// drift item, so a quiet day makes no model call. The schedule is the simplest one the system
// has that survives a reboot: a systemd user timer (Persistent=true catches a missed run),
// launchd on macOS, else cron; on Windows the Task Scheduler command is printed for you.
// See docs/daily-sync.md.

const NAME = 'daily-sync';
const TAG = 'ai-workstation-setup daily-sync';
const LAUNCHD_LABEL = 'local.ai-workstation-setup.daily-sync';
// A second run that starts only when the morning run did not succeed that day (`--catch-up`).
const CATCHUP_TIME = '09:30';
const dir = (ctx) => path.join(ctx.home, '.config', 'ai-workstation-setup', NAME);

// A small model, no tools, no settings or MCP servers, and a one-line system prompt: about a
// thousand tokens per drift item explained.
const DEFAULT_MODEL =
  'claude -p --model haiku --tools "" --strict-mcp-config --no-session-persistence --setting-sources "" ' +
  '--system-prompt "Answer in at most three short lines of plain text, from the evidence given only."';

// What the vault step runs by default: the ingest the second-brain module installs. A vault that
// ships its own daily script (a `bin/daily`) is opted in by answering DAILY_SYNC_VAULT_RUN, so a
// vault without that script is never pointed at a file it does not have.
const DEFAULT_VAULT_DRY_RUN = 'node bin/ingest.mjs --dry-run';
const DEFAULT_VAULT_RUN = 'node bin/ingest.mjs --limit {limit}';
// Each raw file is an agent run, so this is also the most model calls a day the vault step makes.
const DEFAULT_VAULT_LIMIT = 50;

// The encrypted backup (templates/backup/bin/backup.mjs), run by the daily pass as one command.
const backupDir = (ctx) => path.join(ctx.home, '.config', 'ai-workstation-setup', 'backup');
// age encrypts the backup: from the system's packages, or Homebrew (github.com/FiloSottile/age README).
const AGE = {
  name: 'age',
  install: { unix: { pkg: { apt: 'age', dnf: 'age', pacman: 'age', zypper: 'age', apk: 'age', brew: 'age' } } },
  check: { about: 'reports its version', cmd: 'age --version', expect: /\d+\.\d+/ },
};
// The official TickTick CLI (npm @ticktick/ticktick-cli, by TickTeam) installs two commands,
// `ticktick` and its alias `ticktick-cli`; the checks only ever call `ticktick-cli`. The
// unofficial `ticktick-cli` npm package also installs a `ticktick` command, so npm refuses the
// official one beside it. Then the official CLI goes into its own folder and only
// `ticktick-cli` is linked into ~/.local/bin: nothing that calls `ticktick` changes.
function installTickTickCli(ctx) {
  const pkg = '@ticktick/ticktick-cli';
  if (!ctx.has('ticktick')) return ctx.npmGlobal(pkg);
  const prefix = path.join(ctx.home, '.local', 'share', 'ai-workstation-setup', 'ticktick-cli');
  const bin = path.join(ctx.home, '.local', 'bin');
  ctx.npmGlobal(pkg, { prefix });
  ctx.run(`mkdir -p "${bin}" && ln -sfn "${path.join(prefix, 'bin', 'ticktick-cli')}" "${path.join(bin, 'ticktick-cli')}"`);
  ctx.info('another package (the unofficial TickTick CLI) owns the `ticktick` command: the official CLI goes into its own folder, only `ticktick-cli` is linked, and `ticktick` stays as it is. Remove that package once nothing calls `ticktick`');
}
// Installed when the TickTick check is picked: the check and voice mode's tasks read call it.
const TICKTICK_CLI = {
  name: 'ticktick-cli',
  install: { default: installTickTickCli },
  pathHints: ['~/.local/bin'],
  check: versionCheck('ticktick-cli'),
};
// The first upload can take hours; later runs send only what changed.
const BACKUP_TIMEOUT_SEC = 3 * 3600 - 600;

const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
const titleCase = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function parseTime(value) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value).trim());
  if (!m) throw new Error(`DAILY_SYNC_TIME must be HH:MM (24-hour), got "${value}"`);
  return { hour: Number(m[1]), minute: Number(m[2]), text: `${m[1].padStart(2, '0')}:${m[2]}` };
}

export function buildConfig(ctx, base) {
  const surfaces = ctx.get('DAILY_SYNC_SURFACES') || [];
  const config = {
    staleHours: 26,
    keepReports: 30,
    remindDays: 7,
    notify: ctx.get('DAILY_SYNC_NOTIFY'),
    model: { command: ctx.get('DAILY_SYNC_MODEL'), maxCalls: 3, timeoutSec: 180 },
    pull: list(ctx.get('DAILY_SYNC_PULL')).map((p) => ctx.path(p)),
    watch: list(ctx.get('DAILY_SYNC_WATCH')).map((p) => ctx.path(p)),
  };
  if (ctx.get('DAILY_SYNC_VAULT')) {
    config.vault = {
      path: ctx.get('DAILY_SYNC_VAULT_PATH'),
      rawDir: ctx.get('DAILY_SYNC_RAW_DIR'),
      dryRun: DEFAULT_VAULT_DRY_RUN,
      run: ctx.get('DAILY_SYNC_VAULT_RUN') || DEFAULT_VAULT_RUN,
      limit: Number(ctx.get('DAILY_SYNC_INGEST_LIMIT')) || DEFAULT_VAULT_LIMIT,
      requireClean: true,
      ignoreDirty: ['.obsidian/'],
      timeoutMin: 120,
    };
  }
  if (surfaces.includes('clickup')) {
    config.clickup = {
      workspace: ctx.get('DAILY_SYNC_CLICKUP_WORKSPACE'),
      space: ctx.get('DAILY_SYNC_CLICKUP_SPACE'),
      lists: list(ctx.get('DAILY_SYNC_CLICKUP_LISTS')),
    };
  }
  if (surfaces.includes('ticktick')) {
    config.ticktick = {
      command: ctx.get('DAILY_SYNC_TICKTICK_COMMAND'),
      ...(ctx.get('DAILY_SYNC_TICKTICK_AUTH_COMMAND') ? { authCommand: ctx.get('DAILY_SYNC_TICKTICK_AUTH_COMMAND') } : {}),
      lists: list(ctx.get('DAILY_SYNC_TICKTICK_LISTS')),
    };
  }
  // Lists review pages answered in the last 14 days whose answer nobody collected. Read-only,
  // silent when there are none. It uses the preferences module's answered-pages check when that
  // is installed, else the plain `lavish-axi` list.
  config.reviewPages = { check: path.join(ctx.home, '.config', 'ai-workstation-setup', 'review-pages.mjs'), days: 14, run: 'lavish-axi' };
  if (ctx.get('DAILY_SYNC_BACKUP')) {
    const script = path.join(backupDir(ctx), 'backup.mjs');
    (config.commands ??= []).push({ name: 'backup', run: `"${process.execPath}" "${script}" run`, timeoutSec: BACKUP_TIMEOUT_SEC });
    // Warns when the Secrets backup file the backup carries is missing or out of date.
    config.secretsBackup = { store: `${infinitaryHome(ctx)}/secrets`, export: path.join(backupDir(ctx), 'infinitary-export') };
  }
  config.versions = [];
  // The session-start version lines: the installer's record of this setup, and the dotfiles
  // clone that the dotfiles module links at ~/.dotfiles (skipped while that does not exist).
  config.releases = {
    setup: path.join(ctx.home, '.config', 'ai-workstation-setup', 'installed.json'),
    dotfiles: path.join(ctx.home, '.dotfiles'),
  };
  return config;
}

// The app's data folder: Linux keeps it in ~/.config, macOS in Application Support.
const infinitaryHome = (ctx) => (ctx.os === 'macos' ? '~/Library/Application Support/infinitary' : '~/.config/infinitary');
// A leading / anchors a pattern to the data folder's top: the app's own secrets/, logs/ and
// run.json are left out, while a task's evidence logs and run.json and a project's components/secrets
// source folder further down are kept (a data file in a secrets folder still stays out by its folder's name).
export const INFINITARY_EXCLUDE = [
  'accounts/', 'auth/', '/secrets/', 'local-door/', 'phone-door/', 'custom-auth.json', '*.auth', '*-auth.json', 'key', '*-key', '*_key',
  '*key.json', 'pin', '/run.json', 'Singleton*', 'Cache/', 'Code Cache/', 'GPUCache/', 'Dawn*Cache/', 'Crashpad/', 'Dictionaries/',
  'blob_storage/', 'Shared Dictionary/', 'Local Storage/', 'Session Storage/', 'SharedStorage*', 'Network Persistent State',
  // forges/ holds the forge sign-in tokens; the browser profiles keep the crew browser's sign-ins.
  // The two -kept ones are an installed Chrome's or Edge's kept profile, where the person signs in to
  // websites for the crew; the app never moves them to another computer.
  'forges/', 'task-browser-chrome/', 'task-browser-chrome-kept/', 'task-browser-edge-kept/', 'window-profile/',
  // The rest of the places the app's files command refuses as its sign-ins and keys (Infinitary's
  // docs/files.md, "What is refused"): integration sign-ins, the home's pairing key, website
  // sign-ins, task keys, a display key's part file, and in work/ the sign-ins of a computer that
  // runs work. Each is anchored to its place, because projects have folders named devices,
  // integrations or decisions too. standby/ and home-arriving/ hold another computer's record laid
  // out as a data folder, and moved-away/ the record a move set aside for its undo: the app cannot
  // tell every sign-in in them by place, and none of it is this computer's current data.
  '/integrations/', '/devices/', '/sign-in/', '/web-sign-ins/', '/task-browser-profiles/', '/task-channel/', '/pi-agent/',
  '/joined/', '/decisions/', '/Partitions/task-browser-kept/', '/display.auth.*.part', '/work/display.auth.*.part', '/moved-away/',
  '/work/home.json', '/work/claude-login.json', '/work/claude-accounts/', '/work/web-sign-ins/', '/work/sign-ins-made-since/',
  '/work/pi-agent/', '/work/task-channel/', '/work/chromium/', '/work/standby/', '/work/home-arriving/',
  // Rebuildable or scratch: downloaded models (some over the file cap, so half would come back), task temp
  // folders, worktree pools, caches, logs and load records.
  // worktrees/* is anchored, so it means only the task working copies at the data folder's top
  // level: linked git worktrees of fleet/<repo>.
  'worktrees/*', 'models/', 'crewmates/*/temp/', 'worktree-pool/', 'worktree-trash/', 'compile-cache/', 'cache/', '/logs/', 'load/',
];

/** The backup's config.json: what goes in, where it goes, and what a restore clones first. */
export function buildBackupConfig(ctx) {
  const tilde = (p) => (p.startsWith(ctx.home + path.sep) ? `~${p.slice(ctx.home.length)}` : p);
  const vault = ctx.values?.VAULT_PATH || (ctx.get('DAILY_SYNC_VAULT') ? ctx.get('DAILY_SYNC_VAULT_PATH') : '');
  const sources = [
    '~/.claude/projects/*/memory',
    // Infinitary's own data folder. Its sign-in, key and Secrets folders and the
    // browser caches stay out; the two databases come from snapshots (`databases` below).
    { path: infinitaryHome(ctx), exclude: INFINITARY_EXCLUDE },
    // Includes backup/infinitary-export/, where the Secrets backup file is saved (docs/restore.md).
    '~/.config/ai-workstation-setup',
    tilde(path.join(ctx.repoRoot, 'answers.env')),
    ...list(ctx.get('DAILY_SYNC_BACKUP_SOURCES')),
  ];
  return {
    remote: ctx.get('DAILY_SYNC_BACKUP_REMOTE'),
    recipients: [],
    sources,
    databases: [`${infinitaryHome(ctx)}/firstmate.db`, `${infinitaryHome(ctx)}/knowledge/knowledge.db`],
    maxFileMB: 100,
    repos: [
      { name: 'template', path: tilde(ctx.repoRoot) },
      ...(vault ? [{ name: 'vault', path: vault }] : []),
    ],
  };
}

// ------------------------------------------------------------------ schedulers

const sq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const unitQuote = (s) => `"${String(s).replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The hours of the backup-only runs: every `every` hours from the daily pass, which already backs up.
const backupHours = (time, every) =>
  Array.from({ length: every ? 24 / every - 1 : 0 }, (_, i) => (time.hour + (i + 1) * every) % 24).sort((a, b) => a - b);
const BACKUP_JOB = `${NAME}-backup`;

const beforeCatchUp = (time) => time.hour * 60 + time.minute < 9 * 60 + 30;

export async function systemdTimer(ctx, script, time, every = 0) {
  const unitDir = path.join(ctx.home, '.config', 'systemd', 'user');
  const catchUp = parseTime(CATCHUP_TIME);
  const units = [{ name: NAME, time, args: '', what: 'Run daily-sync every day at' }];
  if (beforeCatchUp(time)) units.push({ name: `${NAME}-catchup`, time: catchUp, args: ' --catch-up', what: 'Run daily-sync again if the morning run did not succeed, at' });
  else ctx.info(`no catch-up run: it would start at ${CATCHUP_TIME}, before your ${time.text} run`);
  const hours = backupHours(time, every);
  const minute = String(time.minute).padStart(2, '0');
  if (hours.length) {
    const at = `${hours.map((h) => String(h).padStart(2, '0')).join(',')}:${minute}`;
    units.push({ name: BACKUP_JOB, time: { text: at }, args: ' --backup', what: 'Back up again between daily passes, at', about: 'Backup between daily passes' });
  } else if (fs.existsSync(path.join(unitDir, `${BACKUP_JOB}.timer`))) {
    ctx.run(`systemctl --user disable --now ${BACKUP_JOB}.timer; rm -f "${path.join(unitDir, `${BACKUP_JOB}.service`)}" "${path.join(unitDir, `${BACKUP_JOB}.timer`)}"; systemctl --user daemon-reload`);
  }
  // A user timer cannot wait for network-online.target (a system unit), so the script itself
  // waits, for a bounded time, until the repos it pulls and pushes can be resolved.
  let wrote = false;
  const notEnabled = [];
  for (const u of units) {
    const service = [
      '[Unit]',
      `Description=${u.about || `Daily alignment pass${u.args ? ' (catch-up)' : ''}`} (${TAG})`,
      '',
      '[Service]',
      'Type=oneshot',
      'Nice=10',
      'TimeoutStartSec=3h',
      `Environment=${unitQuote(`PATH=${scheduledPath()}`)}`,
      `ExecStart=${unitQuote(process.execPath)} ${unitQuote(script)}${u.args}`,
      '',
    ].join('\n');
    const timer = [
      '[Unit]',
      `Description=${u.what} ${u.time.text} (${TAG})`,
      '',
      '[Timer]',
      `OnCalendar=*-*-* ${u.time.text}:00`,
      'Persistent=true',
      '',
      '[Install]',
      'WantedBy=timers.target',
      '',
    ].join('\n');
    const wroteService = await ctx.writeFile(path.join(unitDir, `${u.name}.service`), service, { onConflict: 'ask', same: withoutPath });
    const wroteTimer = await ctx.writeFile(path.join(unitDir, `${u.name}.timer`), timer, { onConflict: 'ask' });
    wrote = wrote || wroteService || wroteTimer;
    if (ctx.capture(`systemctl --user is-enabled ${u.name}.timer`) !== 'enabled') notEnabled.push(u.name);
  }
  const timers = units.map((u) => `${u.name}.timer`).join(' ');
  if (wrote || notEnabled.length) ctx.run(`systemctl --user daemon-reload && systemctl --user enable --now ${timers}`);
  else ctx.ok(`${timers} ${units.length > 1 ? 'are' : 'is'} enabled`);
  if (ctx.capture('loginctl show-user "$USER" --property=Linger --value') === 'no') {
    ctx.info('the timer runs while you are logged in and catches up on a missed run at your next login; `loginctl enable-linger` makes it run while you are logged out too');
  }
  ctx.info(`disable it with: systemctl --user disable --now ${timers}`);
}

export function cronLine(ctx, script, time, every = 0) {
  const entry = (t, args) => `${t.minute} ${t.hour} * * * PATH=${sq(scheduledPath())} ${sq(process.execPath)} ${sq(script)}${args} >/dev/null 2>&1 # ${TAG}`;
  const wanted = [entry(time, '')];
  if (beforeCatchUp(time)) wanted.push(entry(parseTime(CATCHUP_TIME), ' --catch-up'));
  const hours = backupHours(time, every);
  if (hours.length) wanted.push(entry({ minute: time.minute, hour: hours.join(',') }, ' --backup'));
  const current = ctx.capture('crontab -l 2>/dev/null') || '';
  const ours = current.split('\n').filter((l) => l.includes(`# ${TAG}`));
  if (ours.length === wanted.length && wanted.every((l) => ours.includes(l))) return ctx.ok('daily-sync is already in your crontab');
  const kept = current.split('\n').filter((l) => l && !l.includes(`# ${TAG}`));
  ctx.run('crontab -', { input: `${[...kept, ...wanted].join('\n')}\n` });
  ctx.info(`cron does not catch up on a missed run${wanted.length > 1 ? `; the ${CATCHUP_TIME} run covers a morning run that failed, and a machine that was off` : ''}, so the next run reports it as FAILED (no successful run for over a day)`);
  ctx.info(`disable it by removing the lines marked "# ${TAG}" with: crontab -e`);
}

async function launchdAgent(ctx, script, time, every) {
  const agents = path.join(ctx.home, 'Library', 'LaunchAgents');
  const plist = path.join(agents, `${LAUNCHD_LABEL}.plist`);
  const backupLabel = `${LAUNCHD_LABEL}-backup`;
  const backupPlist = path.join(agents, `${backupLabel}.plist`);
  const hours = backupHours(time, every);
  if (hours.length) {
    const at = hours.map((h) => `<dict><key>Hour</key><integer>${h}</integer><key>Minute</key><integer>${time.minute}</integer></dict>`).join('');
    const backupContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${backupLabel}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(process.execPath)}</string><string>${xml(script)}</string><string>--backup</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(scheduledPath())}</string></dict>
  <key>StartCalendarInterval</key>
  <array>${at}</array>
</dict>
</plist>
`;
    if (await ctx.writeFile(backupPlist, backupContent, { onConflict: 'ask', same: withoutPath })) {
      ctx.run(`launchctl bootout gui/$(id -u)/${backupLabel} 2>/dev/null; launchctl bootstrap gui/$(id -u) "${backupPlist}"`);
    }
  } else if (fs.existsSync(backupPlist)) {
    ctx.run(`launchctl bootout gui/$(id -u)/${backupLabel} 2>/dev/null; rm -f "${backupPlist}"`);
  }
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(process.execPath)}</string><string>${xml(script)}</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(scheduledPath())}</string></dict>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>${time.hour}</integer><key>Minute</key><integer>${time.minute}</integer></dict>
</dict>
</plist>
`;
  if (await ctx.writeFile(plist, content, { onConflict: 'ask', same: withoutPath })) {
    ctx.run(`launchctl bootout gui/$(id -u)/${LAUNCHD_LABEL} 2>/dev/null; launchctl bootstrap gui/$(id -u) "${plist}"`);
  }
  ctx.info('launchd runs a missed time when the Mac wakes from sleep; a run missed while it was off is reported as FAILED by the next one');
  ctx.info(`disable it with: launchctl bootout gui/$(id -u)/${LAUNCHD_LABEL} (and delete ${plist})`);
}

async function schedule(ctx, script, time, every) {
  if (ctx.os === 'windows') {
    ctx.todo(
      `schedule it with Task Scheduler: schtasks /Create /SC DAILY /ST ${time.text} /TN "${NAME}" /TR "\\"${process.execPath}\\" \\"${script}\\"" /F` +
        ' (a missed run is reported as FAILED by the next one)',
    );
    return;
  }
  if (ctx.os === 'macos') return launchdAgent(ctx, script, time, every);
  if (ctx.platform.simulated) {
    ctx.info(`would use a systemd user timer at ${time.text}${every ? `, with a backup every ${every} hours,` : ''} when \`systemctl --user\` works, else a crontab line`);
    return;
  }
  if (ctx.capture('systemctl --user show-environment') !== null) return systemdTimer(ctx, script, time, every);
  if (ctx.has('crontab')) return cronLine(ctx, script, time, every);
  const hint = ctx.os === 'wsl' ? ' (in WSL, turn on systemd in /etc/wsl.conf, or install and start cron)' : '';
  throw new Skip(`no systemd user session and no crontab found${hint}; run \`node "${script}"\` once a day yourself`);
}

// ------------------------------------------------------------------ module

export default {
  name: NAME,
  title: 'Daily sync (one daily alignment pass)',
  description: 'Opt-in: a daily job that pulls clean repos, ingests new raw files, checks tool updates and reads task surfaces for drift, reporting loudly',
  order: 90,
  group: 'agents',
  summary: 'a daily check that keeps repos, notes and tasks in line',
  platforms: ['linux', 'macos', 'wsl', 'windows'],
  requires: ['core'],
  default: false,
  questions: [
    { key: 'DAILY_SYNC_TIME', type: 'text', message: 'Time of day to run it (24-hour HH:MM)', default: '07:30' },
    {
      key: 'DAILY_SYNC_SCHEDULE',
      type: 'choice',
      message: 'Schedule it',
      default: 'auto',
      choices: [
        { value: 'auto', label: 'auto - systemd user timer, launchd on macOS, else cron (Windows: the Task Scheduler command is printed)' },
        { value: 'none', label: 'none - only when you run it' },
      ],
    },
    { key: 'DAILY_SYNC_PULL', type: 'text', message: 'Repos to fast-forward when clean and behind, comma-separated folders (never forced, stashed or reset)', default: '' },
    {
      key: 'DAILY_SYNC_WATCH',
      type: 'text',
      message: 'Repos another tool updates: only reported when behind, never touched (comma-separated folders)',
      default: '',
    },
    { key: 'DAILY_SYNC_VAULT', type: 'confirm', message: 'Run the vault ingest on new raw files, failing loudly when the raw folder is missing or empty?', default: (ctx) => 'VAULT_PATH' in ctx.values },
    {
      key: 'DAILY_SYNC_VAULT_PATH',
      type: 'text',
      path: true,
      message: 'Vault folder',
      default: (ctx) => ctx.values.VAULT_PATH || '~/second-brain',
      when: (ctx) => ctx.get('DAILY_SYNC_VAULT'),
    },
    {
      key: 'DAILY_SYNC_RAW_DIR',
      type: 'text',
      path: true,
      message: 'Raw source folder the ingest reads',
      default: (ctx) => ctx.values.VAULT_RAW_DIR || '~/raw-sources',
      when: (ctx) => ctx.get('DAILY_SYNC_VAULT'),
    },
    {
      key: 'DAILY_SYNC_VAULT_RUN',
      type: 'text',
      message: "Command run in the vault for the real work, {limit} replaced by the limit below (`bin/daily --limit {limit}` if your vault ships a daily script)",
      default: DEFAULT_VAULT_RUN,
      when: (ctx) => ctx.get('DAILY_SYNC_VAULT'),
    },
    {
      key: 'DAILY_SYNC_INGEST_LIMIT',
      type: 'text',
      message: 'At most this many raw files processed per run (each one is an agent run)',
      default: String(DEFAULT_VAULT_LIMIT),
      when: (ctx) => ctx.get('DAILY_SYNC_VAULT'),
    },
    {
      key: 'DAILY_SYNC_SURFACES',
      type: 'multi',
      message: 'What else to check (all read-only)',
      default: () => [],
      choices: [
        { value: 'clickup', label: 'clickup - the lists you expect in a ClickUp space, read with clickup-axi' },
        { value: 'ticktick', label: 'ticktick - the lists you expect in TickTick, read with a command you give' },
      ],
      // Choices retired with Firstmate and the ledger are dropped when saved.
      retired: { 'tool-updates': '', sync: '' },
    },
    {
      key: 'DAILY_SYNC_CLICKUP_WORKSPACE',
      type: 'text',
      message: 'ClickUp workspace id, needed when your token sees more than one (a schedule does not read your shell profile)',
      default: '',
      when: (ctx) => ctx.get('DAILY_SYNC_SURFACES').includes('clickup'),
    },
    { key: 'DAILY_SYNC_CLICKUP_SPACE', type: 'text', message: 'ClickUp space to check (name or id)', default: '', when: (ctx) => ctx.get('DAILY_SYNC_SURFACES').includes('clickup') },
    {
      key: 'DAILY_SYNC_CLICKUP_LISTS',
      type: 'text',
      message: 'ClickUp list ids you expect in that space, comma-separated',
      default: '',
      when: (ctx) => ctx.get('DAILY_SYNC_SURFACES').includes('clickup'),
    },
    {
      key: 'DAILY_SYNC_TICKTICK_LISTS',
      type: 'text',
      message: 'TickTick lists you expect, comma-separated',
      default: (ctx) => list(ctx.values.VAULT_PILLARS).map(titleCase).join(','),
      when: (ctx) => ctx.get('DAILY_SYNC_SURFACES').includes('ticktick'),
    },
    {
      key: 'DAILY_SYNC_TICKTICK_COMMAND',
      type: 'text',
      message: 'A read-only command that prints your TickTick lists as JSON (a list of objects with a "name"), signed in beforehand',
      default: 'ticktick-cli project list --json',
      when: (ctx) => ctx.get('DAILY_SYNC_SURFACES').includes('ticktick'),
    },
    {
      key: 'DAILY_SYNC_TICKTICK_AUTH_COMMAND',
      type: 'text',
      message: 'A command run first to check you are signed in to TickTick (empty: skip the check; a failed read is reported anyway)',
      default: 'ticktick-cli auth status',
      when: (ctx) => ctx.get('DAILY_SYNC_SURFACES').includes('ticktick'),
    },
    {
      key: 'DAILY_SYNC_BACKUP',
      type: 'confirm',
      message: 'Back up your records encrypted to a private repository every day (Infinitary data, Claude Code memory, installer answers)? Linux, macOS and WSL',
      default: false,
    },
    {
      key: 'DAILY_SYNC_BACKUP_REMOTE',
      type: 'text',
      message: 'The PRIVATE repository the encrypted backup is pushed to, made empty beforehand (such as https://github.com/<you>/workstation-backup)',
      default: '',
      when: (ctx) => ctx.get('DAILY_SYNC_BACKUP'),
    },
    {
      key: 'DAILY_SYNC_BACKUP_SOURCES',
      type: 'text',
      message: 'More folders or files to back up, comma-separated (`*` matches one folder name; secret files are always left out)',
      default: '',
      when: (ctx) => ctx.get('DAILY_SYNC_BACKUP'),
    },
    {
      key: 'DAILY_SYNC_BACKUP_HOURS',
      type: 'choice',
      message: 'Back up how often, in hours? Below 24, extra runs between the daily passes only back up',
      default: '24',
      choices: ['24', '12', '8', '6', '4', '3', '2', '1'].map((v) => ({ value: v, label: v === '24' ? '24 - with the daily pass only' : `${v} - every ${v} hour(s)` })),
      when: (ctx) => ctx.get('DAILY_SYNC_BACKUP'),
    },
    {
      key: 'DAILY_SYNC_NOTIFY',
      type: 'text',
      message: 'Command that receives the report on stdin when something changed, needs you or failed (empty: report file only)',
      default: '',
    },
    { key: 'DAILY_SYNC_MODEL', type: 'text', message: 'Command for one short model call per new drift item it cannot settle (empty: never call a model)', default: DEFAULT_MODEL },
    {
      key: 'DAILY_SYNC_SESSION_HOOK',
      type: 'confirm',
      message: 'Add a Claude Code session-start check that speaks up only when a run failed or none succeeded for a day?',
      default: true,
    },
  ],

  async install(ctx) {
    const time = parseTime(ctx.get('DAILY_SYNC_TIME'));
    const base = dir(ctx);
    const script = path.join(base, 'daily-sync.mjs');
    const configFile = path.join(base, 'config.json');
    const surfaces = ctx.get('DAILY_SYNC_SURFACES') || [];

    await ctx.step('script and config', async () => {
      await ctx.writeFile(script, ctx.template('daily-sync/bin/daily-sync.mjs'), { onConflict: 'ask', mode: 0o755 });
      await ctx.writeFile(configFile, `${JSON.stringify(buildConfig(ctx, base), null, 2)}\n`, { onConflict: 'ask' });
    });

    if (surfaces.includes('clickup')) {
      await ctx.step('clickup', () => {
        if (!ctx.dryRun && !ctx.has('clickup-axi')) throw new Skip('clickup-axi is not installed; pick the clickup module, then re-run');
        if (!ctx.get('DAILY_SYNC_CLICKUP_SPACE') || !list(ctx.get('DAILY_SYNC_CLICKUP_LISTS')).length) {
          ctx.todo(`set clickup.space and clickup.lists in ${configFile}; until then every run reports the check as failed`);
        }
      });
    }
    if (surfaces.includes('ticktick')) {
      await ctx.step('ticktick-cli', () => ctx.ensureTool(TICKTICK_CLI));
      await ctx.step('ticktick', () => {
        const bin = ctx.get('DAILY_SYNC_TICKTICK_COMMAND').split(/\s+/)[0];
        if (!ctx.dryRun && bin && !ctx.has(bin)) ctx.todo(`install and sign in to \`${bin}\`, or change ticktick.command in ${configFile}; until then every run reports the check as failed`);
      });
    }

    if (ctx.get('DAILY_SYNC_BACKUP')) {
      await ctx.step('encrypted backup', async () => {
        if (ctx.os === 'windows') throw new Skip('the encrypted backup runs on Linux, macOS and WSL');
        await ctx.ensureTool(AGE);
        await ctx.ensureTool(GITLEAKS);
        const bdir = backupDir(ctx);
        const bscript = path.join(bdir, 'backup.mjs');
        const bconfig = path.join(bdir, 'config.json');
        await ctx.writeFile(bscript, ctx.template('backup/bin/backup.mjs'), { onConflict: 'ask', mode: 0o755 });
        await ctx.writeFile(bconfig, `${JSON.stringify(buildBackupConfig(ctx), null, 2)}\n`, { onConflict: 'ask' });
        if (!ctx.get('DAILY_SYNC_BACKUP_REMOTE')) ctx.todo(`set "remote" in ${bconfig} to your private backup repository; until then the backup stays on this machine`);
        ctx.todo(
          `make the backup's key and its first upload (docs/restore.md, "Keys"): node "${bscript}" keygen <safe place>/interim-key.txt, ` +
            `then node "${bscript}" init-key --holder <the public key it printed>, then node "${bscript}" run --verbose. Until then every daily run reports the backup as failed`,
        );
      });
    }

    const hours = ctx.get('DAILY_SYNC_BACKUP') ? Number(ctx.get('DAILY_SYNC_BACKUP_HOURS')) || 24 : 24;
    if (ctx.get('DAILY_SYNC_SCHEDULE') === 'auto') await ctx.step('schedule', () => schedule(ctx, script, time, hours < 24 ? hours : 0));
    // Replaced by its marker, not added beside: a restore into a new home leaves the old home's copy.
    // The marker is the installed script's place under any home, so another daily-sync.mjs is kept.
    const marker = `${placeMarker('.config', 'ai-workstation-setup', NAME, 'daily-sync.mjs')} --status`;
    if (ctx.get('DAILY_SYNC_SESSION_HOOK')) await ctx.step('session check', () => setHook(ctx, 'SessionStart', marker, `node "${script}" --status`));

    ctx.todo(`see what a run would do, changing nothing: node "${script}" --dry-run`);
    ctx.info(`reports go to ${path.join(base, 'reports')}; pause it by creating ${path.join(base, 'off')}; more checks (such as recorded versions) are described in docs/daily-sync.md`);
  },
};
