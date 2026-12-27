import path from 'node:path';
import { Skip, scheduledPath, withoutPath } from './context.mjs';
import { cronCommand, ensureCronLine } from './cron.mjs';

// Run a script every few minutes, in a way that survives a reboot: a systemd user timer, a
// launchd agent on macOS, else a crontab line. Windows gets the Task Scheduler command as a to-do.
// The same order the news-digest and daily-sync schedules use.

const unitQuote = (s) => `"${String(s).replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The systemd service and timer text for `node <script>` every `minutes` minutes. */
export function systemdUnits({ name, tag, what, script, minutes }) {
  const service = [
    '[Unit]',
    `Description=${what} (${tag})`,
    '',
    '[Service]',
    'Type=oneshot',
    'Nice=10',
    `Environment=${unitQuote(`PATH=${scheduledPath()}`)}`,
    `ExecStart=${unitQuote(process.execPath)} ${unitQuote(script)}`,
    '',
  ].join('\n');
  const timer = [
    '[Unit]',
    `Description=Run ${name} every ${minutes} minutes (${tag})`,
    '',
    '[Timer]',
    'OnBootSec=2min',
    `OnUnitActiveSec=${minutes}min`,
    '',
    '[Install]',
    'WantedBy=timers.target',
    '',
  ].join('\n');
  return { service, timer };
}

/** The launchd agent plist for `node <script>` every `minutes` minutes, and once at login. */
export function launchdPlist({ label, script, minutes }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(process.execPath)}</string><string>${xml(script)}</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(scheduledPath())}</string></dict>
  <key>StartInterval</key><integer>${minutes * 60}</integer>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
`;
}

/**
 * Schedule `node <script>` every `minutes` minutes (1 to 59).
 * spec: { name, tag, what, label, script, minutes }; name is the unit and task name, tag marks
 * the crontab line, what describes the job, label is the launchd label.
 */
export async function scheduleEvery(ctx, spec) {
  const { name, tag, label, script, minutes } = spec;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 59) throw new Error(`${name}: minutes must be a whole number from 1 to 59, got ${minutes}`);
  if (ctx.os === 'windows') {
    ctx.todo(`schedule it with Task Scheduler: schtasks /Create /SC MINUTE /MO ${minutes} /TN "${name}" /TR "\\"${process.execPath}\\" \\"${script}\\"" /F`);
    return;
  }
  if (ctx.os === 'macos') {
    const plist = path.join(ctx.home, 'Library', 'LaunchAgents', `${label}.plist`);
    if (await ctx.writeFile(plist, launchdPlist(spec), { onConflict: 'ask', same: withoutPath })) {
      ctx.run(`launchctl bootout gui/$(id -u)/${label} 2>/dev/null; launchctl bootstrap gui/$(id -u) "${plist}"`);
    }
    ctx.info(`disable it with: launchctl bootout gui/$(id -u)/${label} (and delete ${plist})`);
    return;
  }
  if (ctx.platform.simulated) {
    ctx.info(`would use a systemd user timer every ${minutes} minutes when \`systemctl --user\` works, else a crontab line`);
    return;
  }
  if (ctx.capture('systemctl --user show-environment') !== null) {
    const unitDir = path.join(ctx.home, '.config', 'systemd', 'user');
    const { service, timer } = systemdUnits(spec);
    const a = await ctx.writeFile(path.join(unitDir, `${name}.service`), service, { onConflict: 'ask', same: withoutPath });
    const b = await ctx.writeFile(path.join(unitDir, `${name}.timer`), timer, { onConflict: 'ask' });
    const enabled = ctx.capture(`systemctl --user is-enabled ${name}.timer`) === 'enabled';
    if (a || b || !enabled) ctx.run(`systemctl --user daemon-reload && systemctl --user enable --now ${name}.timer`);
    else ctx.ok(`${name}.timer is enabled`);
    ctx.info(`disable it with: systemctl --user disable --now ${name}.timer`);
    return;
  }
  if (ctx.has('crontab')) {
    ensureCronLine(ctx, `*/${minutes} * * * *`, cronCommand(script), tag);
    return;
  }
  const hint = ctx.os === 'wsl' ? ' (in WSL, turn on systemd in /etc/wsl.conf, or install and start cron)' : '';
  throw new Skip(`no systemd user session and no crontab found${hint}; run \`node "${script}"\` yourself`);
}
