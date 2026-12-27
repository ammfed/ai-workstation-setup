// Claude Code config helpers shared by several modules.

import fs from 'node:fs';
import path from 'node:path';

export function claudeDir(ctx) {
  return ctx.values?.CLAUDE_DIR || path.join(ctx.home, '.claude');
}

/**
 * Settle the folder this run installs into: the CLAUDE_DIR answer, else ~/.claude. An inherited
 * CLAUDE_CONFIG_DIR never chooses it, because an app that runs sessions under its own accounts
 * sets it. The variable is rewritten for the commands this run starts (claude, the skills CLI,
 * herdr). It is removed for the default, not set to it: Claude Code reads a set variable as
 * another folder for .claude.json too. Returns the inherited folder this run passes over, if any.
 */
export function useClaudeDir(ctx, answer) {
  const standard = path.join(ctx.home, '.claude');
  const dir = answer && path.resolve(answer) !== standard ? path.resolve(answer) : '';
  const inherited = process.env.CLAUDE_CONFIG_DIR;
  if (answer) ctx.values.CLAUDE_DIR = dir || standard;
  if (dir) process.env.CLAUDE_CONFIG_DIR = dir;
  else delete process.env.CLAUDE_CONFIG_DIR;
  return inherited && path.resolve(inherited) !== (dir || standard) ? inherited : null;
}

export function settingsPath(ctx) {
  return path.join(claudeDir(ctx), 'settings.json');
}

export function readSettings(ctx) {
  const file = settingsPath(ctx);
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${file} is not valid JSON (${err.message})`);
  }
}

/** Add a SessionStart command hook unless one with the same command exists. */
export function addSessionStartHook(ctx, command) {
  return ctx.updateJson(
    settingsPath(ctx),
    (s) => {
      s.hooks ??= {};
      s.hooks.SessionStart ??= [];
      const present = s.hooks.SessionStart.some((m) => (m.hooks || []).some((h) => h.command === command));
      if (!present) s.hooks.SessionStart.push({ hooks: [{ type: 'command', command }] });
    },
    `SessionStart hook "${command}"`,
  );
}

/** Remove the SessionStart hooks whose command is exactly `command`; nothing changes when there is none. */
export function removeSessionStartHook(ctx, command) {
  return ctx.updateJson(
    settingsPath(ctx),
    (s) => {
      const list = s.hooks?.SessionStart;
      if (!list?.some((m) => (m.hooks || []).some((h) => h.command === command))) return;
      s.hooks.SessionStart = list.map((m) => ({ ...m, hooks: (m.hooks || []).filter((h) => h.command !== command) })).filter((m) => m.hooks.length);
    },
    `removed SessionStart hook "${command}"`,
  );
}

/**
 * The marker of a hook script this setup installs in Claude Code's hooks folder, for setHook and
 * removeHook: the script's place under any home (config folder name, hooks, file and the closing
 * quote). A copy a restore brought from another home is still found; a person's own hook that
 * runs another script with the same file name is not.
 */
export function hookPlace(ctx, file) {
  return placeMarker(path.basename(claudeDir(ctx)), 'hooks', file);
}

/** The marker of a script setup installs at `parts` under any home: those folders and file, and the closing quote. */
export function placeMarker(...parts) {
  return `${path.sep}${path.join(...parts)}"`;
}

// A place marker reads as its file name in the run's output: /x/.claude/hooks/git-guard.mjs" is git-guard.mjs.
const hookLabel = (marker) => path.basename(marker.split('"')[0]);

// Either separator matches a place marker: a settings file may name a script with / on Windows, or
// come from another system through a restore.
const slashes = (text) => String(text || '').replace(/\\/g, '/');
/** True when hook `h` is the one `marker` finds, the way setHook and removeHook find it. */
export const hasMarker = (h, marker) => slashes(h?.command).includes(slashes(marker));

/**
 * Make `command` the one hook for `event` whose command contains `marker`: an older
 * entry with a different command or matcher (for example a changed argument) is replaced.
 * Every other hook is kept. `file` picks another settings file, such as one project's
 * .claude/settings.local.json; `matcher` limits the hook to some tools (PreToolUse "Agent|Task").
 */
export function setHook(ctx, event, marker, command, { file = settingsPath(ctx), matcher } = {}) {
  return ctx.updateJson(
    file,
    (s) => {
      s.hooks ??= {};
      s.hooks[event] ??= [];
      const ours = (h) => h.command === command || hasMarker(h, marker);
      // Done only when the one entry it owns is this command: an older copy beside it (a restore
      // into a new home leaves one) is dropped too, not kept because the new one exists.
      const owned = s.hooks[event].flatMap((m) => (m.hooks || []).filter(ours).map((h) => [m.matcher, h.command]));
      if (owned.length === 1 && owned[0][0] === matcher && owned[0][1] === command) return;
      s.hooks[event] = s.hooks[event]
        .map((m) => ({ ...m, hooks: (m.hooks || []).filter((h) => !ours(h)) }))
        .filter((m) => m.hooks.length);
      s.hooks[event].push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command }] });
    },
    `${event} hook ${hookLabel(marker)}${file === settingsPath(ctx) ? '' : ` in ${file}`}`,
  );
}

/** Remove every `event` hook whose command contains `marker`; nothing changes when there is none. */
export function removeHook(ctx, event, marker, file = settingsPath(ctx)) {
  return ctx.updateJson(
    file,
    (s) => {
      if (!s.hooks?.[event]) return;
      const ours = (h) => hasMarker(h, marker);
      if (!s.hooks[event].some((m) => (m.hooks || []).some(ours))) return;
      s.hooks[event] = s.hooks[event]
        .map((m) => ({ ...m, hooks: (m.hooks || []).filter((h) => !ours(h)) }))
        .filter((m) => m.hooks.length);
    },
    `removed ${event} hook ${hookLabel(marker)}`,
  );
}

/**
 * For a hook script another tool writes and registers as `<program> '<full path>' ...` (herdr:
 * bash '.../hooks/herdr-agent-state.sh' session), drop each hook that runs a copy at another path:
 * one whose first argument ends in the same folder and file name as `current`, but is not `current`.
 * A restore into a new home leaves the old home's copy, and the tool adds its own beside it. An
 * event with no hook running `current` itself is left alone, so the tool never loses its only hook.
 */
export function dropOtherHomeHooks(ctx, current) {
  const tail = current.split(/[\\/]/).slice(-2).join('/');
  const runs = (h) => String(h?.command || '').match(/^\S+\s+(['"])(.+?)\1(?:\s|$)/)?.[2];
  const stale = (h) => {
    const file = runs(h);
    return Boolean(file) && file !== current && file.replace(/\\/g, '/').endsWith(`/${tail}`);
  };
  return ctx.updateJson(
    settingsPath(ctx),
    (s) => {
      for (const [event, list] of Object.entries(s.hooks || {})) {
        if (!Array.isArray(list)) continue;
        const all = list.flatMap((m) => m?.hooks || []);
        if (!all.some((h) => runs(h) === current) || !all.some(stale)) continue;
        s.hooks[event] = list.map((m) => ({ ...m, hooks: (m.hooks || []).filter((h) => !stale(h)) })).filter((m) => m.hooks.length);
      }
    },
    `removed hooks running ${tail} from another home`,
  );
}

export function setClaudeEnv(ctx, key, value) {
  return ctx.updateJson(
    settingsPath(ctx),
    (s) => {
      s.env ??= {};
      s.env[key] = value;
    },
    `env ${key}`,
  );
}

/** True when Claude Code already has the skill `name` installed user-wide. */
export function skillInstalled(ctx, name) {
  return fs.existsSync(path.join(claudeDir(ctx), 'skills', name, 'SKILL.md'));
}

/** True when the skills CLI recorded `name` in its lock file, so `skills update` can refresh it. */
export function skillTracked(ctx, name) {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(ctx.home, '.agents', '.skill-lock.json'), 'utf8'));
    return Boolean(lock.skills?.[name]);
  } catch {
    return false;
  }
}

// Only the frontmatter: a skill may quote the flag in its own text.
export const stripCallOnly = (text) => text.replace(/^---\r?\n[\s\S]*?\r?\n---/, (head) => head.replace(/^disable-model-invocation:.*\r?\n/m, ''));

/** Let the model start an installed skill that its pack ships for a person to start. */
export async function allowModelInvocation(ctx, name) {
  const file = path.join(claudeDir(ctx), 'skills', name, 'SKILL.md');
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  const open = stripCallOnly(text);
  if (open !== text) await ctx.writeFile(file, open, { onConflict: 'replace' });
}

/**
 * Install an agent skill for Claude Code, user-wide, with the skills CLI (github.com/vercel-labs/skills).
 * An installed skill is left alone unless `update` is set: then the CLI's own `skills update`
 * refreshes one it tracks, and adding it again replaces one it does not (copied by hand, or older).
 * `ref` (a tag) pins the skill to that version of its repo, whatever `update` says: it is added
 * again only when the tag differs from the one recorded at its last install.
 */
export function installSkill(ctx, repo, name, { update = false, ref } = {}) {
  if (ref) return installPinnedSkill(ctx, repo, name, ref);
  const add = `npx -y skills add ${repo} --skill ${name} -g -a claude-code -y`;
  if (!skillInstalled(ctx, name)) return ctx.run(add);
  if (!update) {
    ctx.ok(`skill ${name} already installed`);
    return;
  }
  ctx.run(skillTracked(ctx, name) ? `npx -y skills update ${name} -g -y` : add);
}

// The tag each pinned skill was last installed at, kept outside the skill folder.
export const pinsFile = (ctx) => path.join(ctx.home, '.config', 'ai-workstation-setup', 'skill-pins.json');

export function readPins(ctx) {
  try {
    return JSON.parse(fs.readFileSync(pinsFile(ctx), 'utf8'));
  } catch {
    return {}; // no pins yet
  }
}

function installPinnedSkill(ctx, repo, name, ref) {
  const pins = readPins(ctx);
  if (skillInstalled(ctx, name) && pins[name] === ref) {
    ctx.ok(`skill ${name} already installed at ${ref}`);
    return;
  }
  ctx.run(`npx -y skills add ${repo}#${ref} --skill ${name} -g -a claude-code -y`);
  ctx.updateJson(pinsFile(ctx), (data) => {
    data[name] = ref;
  }, `${name} skill version`);
}

/**
 * The Claude Code settings files a hook can be registered in: the user's own settings.json and
 * settings.local.json.
 */
export function settingsFilesToCheck(ctx) {
  const files = ['settings.json', 'settings.local.json'].map((n) => path.join(claudeDir(ctx), n));
  return files.filter((f) => fs.existsSync(f));
}

/**
 * The settings files that still register `file` as a hook command, by its full path or as
 * hooks/<its name>. A file one of them names is live: removing it breaks every tool call there.
 */
export function hookUsers(ctx, file) {
  const marks = [file, `hooks/${path.basename(file)}`, `hooks\\${path.basename(file)}`];
  return settingsFilesToCheck(ctx).filter((settings) => {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(settings, 'utf8'));
    } catch {
      return true; // a file that cannot be read cannot clear the hook, so it counts as a user
    }
    const commands = Object.values(data.hooks || {}).flat().flatMap((m) => (m?.hooks || []).map((h) => String(h?.command || '')));
    return commands.some((cmd) => marks.some((m) => cmd.includes(m)));
  });
}
