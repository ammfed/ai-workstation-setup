// The object every module receives. It owns platform detection, prompting,
// command execution, dry-run, and safe config edits, so a module only says
// WHAT it wants and never re-implements HOW (or how to not do it in --dry-run).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { detectWsl, isWindowsMount } from './wsl.mjs';
import { claudeDir, hookUsers } from './claude.mjs';
import { cloneVersion } from '../scripts/release.mjs';
import { OVERLAY_DEFAULT, applyOverlay, mergePatch, overlayFile, readOverlay } from './overlay.mjs';

const paint = (code) => (s) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = { dim: paint(2), bold: paint(1), green: paint(32), yellow: paint(33), red: paint(31), cyan: paint(36) };

export const OSES = ['linux', 'macos', 'wsl', 'windows'];
const TAG = 'ai-workstation-setup';

// A folder of an app that runs sessions under its own accounts, as PATH entry or inside a PATH line.
const APP_ACCOUNT_FOLDER = /[\\/]\.claude-infinitary-/;

/**
 * A service file without its PATH line. PATH is whatever the shell that ran the installer had,
 * so a unit that differs only there is up to date: pass this as writeFile's `same`. Quotes
 * around a plain word in an ExecStart line (no space, quote, backslash, % or $) change nothing
 * for systemd, so an older unit with the bare path counts as up to date too. A PATH line that
 * names an app account folder stays, so a rerun rewrites that unit; `anyPath` drops it too, to
 * tell whose a unit is.
 */
export const withoutPath = (text, anyPath = false) => String(text)
  .replace(/^Environment="PATH=.*$|<key>PATH<\/key><string>[^<]*<\/string>/m, (line) => (!anyPath && APP_ACCOUNT_FOLDER.test(line) ? line : ''))
  .replace(/^ExecStart=.*$/gm, (line) => line.replace(/"([^\s"\\%$]+)"/g, '$1'));

const CHECK_TIMEOUT_MS = 60_000;

/**
 * This run's PATH as a scheduled job gets it. An app that runs sessions under its own accounts
 * puts folders from ~/.claude-infinitary-* on PATH; a job must not keep running tools from them.
 */
export function scheduledPath() {
  return (process.env.PATH || '').split(path.delimiter).filter((dir) => !APP_ACCOUNT_FOLDER.test(dir)).join(path.delimiter);
}

/** Thrown to skip a step or module with a printed reason (not a failure). */
export class Skip extends Error {}

// ---------------------------------------------------------------- platform

function readProcVersion() {
  try {
    return fs.readFileSync('/proc/version', 'utf8');
  } catch {
    return null; // not Linux-like
  }
}

const HOST_WSL = process.platform === 'linux' ? detectWsl({ procVersion: readProcVersion() }) : { wsl: false, version: null };

function hostOs() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  return HOST_WSL.wsl ? 'wsl' : 'linux';
}

/**
 * The first `bin` on PATH. Inside WSL, Windows drives are skipped: WSL appends the Windows
 * PATH, and a Windows node, npm or git found there must never stand in for the Linux one.
 */
export function which(bin) {
  const exts = process.platform === 'win32' ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT;.PS1').split(';')] : [''];
  for (const dir of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    if (!dir || (HOST_WSL.wsl && isWindowsMount(dir))) continue;
    for (const ext of exts) {
      const p = path.join(dir, bin + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

const PKG_BY_OS = {
  windows: ['winget', 'scoop', 'choco'],
  macos: ['brew'],
  linux: ['apt-get', 'dnf', 'pacman', 'zypper', 'apk', 'brew'],
};

export function detectPlatform(override) {
  const host = hostOs();
  const name = override || host;
  if (!OSES.includes(name)) throw new Error(`unknown platform "${name}" (expected one of ${OSES.join(', ')})`);
  const simulated = name !== host;
  const candidates = PKG_BY_OS[name === 'wsl' ? 'linux' : name];
  const pkg = simulated ? candidates[0] : candidates.find((p) => which(p)) || null;
  return {
    os: name,
    host,
    simulated,
    arch: process.arch,
    pkg: pkg === 'apt-get' ? 'apt' : pkg,
    shell: name === 'windows' ? 'powershell' : path.basename(process.env.SHELL || 'sh'),
    home: os.homedir(),
    // 1 or 2 inside WSL when the kernel says so; a simulated run assumes WSL 2.
    wslVersion: name !== 'wsl' ? null : simulated ? 2 : HOST_WSL.version,
    isRoot: typeof process.getuid === 'function' && process.getuid() === 0,
  };
}

// ---------------------------------------------------------------- answers

/**
 * A HOME set to a test folder does not isolate a real run: a full path in the answers still
 * points at the real files, so the run writes there. A real run therefore refuses when HOME is
 * not the account's own home folder and a path answer points outside HOME. Dry runs pass.
 * `paths` is [[key, value]] for the path answers of this run. Returns the reason, or null.
 */
export function testHomeProblem({ dryRun, home = os.homedir(), accountHome = accountHomeDir(), paths }) {
  if (dryRun || !accountHome || path.resolve(home) === path.resolve(accountHome)) return null;
  const outside = paths.filter(([, p]) => {
    if (!p || !path.isAbsolute(p)) return false;
    const rel = path.relative(path.resolve(home), path.resolve(p));
    return rel.startsWith('..') || path.isAbsolute(rel);
  });
  if (!outside.length) return null;
  return (
    `HOME (${home}) is not your own home folder (${accountHome}), and ${outside.map(([k]) => k).join(', ')} ` +
    `point${outside.length === 1 ? 's' : ''} outside it, so this run would change your real files. ` +
    'Preview with --dry-run, or point those answers inside the test HOME.'
  );
}

function accountHomeDir() {
  try {
    return os.userInfo().homedir;
  } catch {
    return null;
  }
}

export function parseAnswersFile(file) {
  const out = new Map();
  const text = fs.readFileSync(file, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (!m) throw new Error(`${file}: cannot parse line "${line}" (expected KEY=value)`);
    out.set(m[1], m[2].replace(/^(['"])(.*)\1$/, '$2'));
  }
  return out;
}

function expandHome(p) {
  return typeof p === 'string' && (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) ? path.join(os.homedir(), p.slice(1)) : p;
}

function fill(text, vars) {
  return text.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// ---------------------------------------------------------------- context

export class Context {
  constructor({ platform, dryRun, interactive, answers, prompter, repoRoot }) {
    Object.assign(this, { platform, dryRun, interactive, answers, prompter, repoRoot });
    // A person at a terminal can type a password; an AI assistant's shell or a pipe cannot.
    this.terminal = Boolean(process.stdin.isTTY);
    this.values = {};
    this.secrets = {};
    this.backedUp = new Set(); // files backed up, or created, by this run: none needs a backup again
    this.startPath = (process.env.PATH || process.env.Path || '').split(path.delimiter); // PATH as the person's shell gave it
    this.aptUpdated = false;
    this.acceptPlan = false; // set by the installer when the person goes ahead with the plan
    this.askAnyway = new Set(); // keys asked even then: a part picked under customise to choose them
    this.rerun = false; // set by the installer when answers saved by an earlier run are read
    this.firstRun = false; // set by the installer when nothing shows an earlier run here
    this.signIns = []; // sign-ins that wait for the last screen (see signIn)
    this.keys = []; // keys that wait for the same screen (see keyAtEnd)
    this.record = null;
    this.sink = null; // a file descriptor for the detail while the progress screen is up (see say)
    this.progress = null; // that screen, told when something else is about to print
    this.rendered = new Map(); // template output -> { rel, vars, earlier }, so writeFile knows a file it ships
    this.history = new Map(); // template rel -> raw texts of it in this clone's history
  }

  get os() {
    return this.platform.os;
  }

  get home() {
    return this.platform.home;
  }

  /** Pick a value for this OS: exact os, then linux for wsl, then unix, then default. */
  forOs(map) {
    if (!map) return undefined;
    const { os: name } = this.platform;
    if (name in map) return map[name];
    if (name === 'wsl' && 'linux' in map) return map.linux;
    if (name !== 'windows' && 'unix' in map) return map.unix;
    return map.default;
  }

  // ------------------------------------------------------------ logging

  beginModule(name) {
    this.record = { name, failures: [], skips: [], warnings: [], todos: [], report: [] };
    return this.record;
  }
  /**
   * One line of detail. At a terminal, while the progress screen is up, it goes to the setup
   * notes file instead (see lib/progress.mjs); otherwise it prints.
   */
  say(line) {
    if (this.sink === null) return console.log(line);
    fs.writeSync(this.sink, `${line.replace(/\x1b\[[0-9;]*m/g, '')}\n`);
  }
  info(msg) {
    this.say(`  ${c.dim('•')} ${msg}`);
  }
  ok(msg) {
    this.say(`  ${c.green('✓')} ${msg}`);
  }
  warn(msg) {
    this.say(`  ${c.yellow('!')} ${msg}`);
    this.record?.warnings.push(msg);
  }
  skip(msg) {
    this.say(`  ${c.yellow('–')} skipped: ${msg}`);
    this.record?.skips.push(msg);
  }
  /** Something the user must do by hand afterwards; repeated in the final summary. */
  todo(msg) {
    this.say(`  ${c.cyan('→')} to do: ${msg}`);
    this.record?.todos.push(msg);
  }
  /**
   * A sign-in this run needs. At a terminal it waits for the last screen, so the install
   * never stops halfway; with --yes it is a to-do. `wanted: false` puts it on the "Later"
   * list instead (a re-run at a terminal offers it again); `later` is that list's line.
   */
  signIn({ name, cmd, wanted = true, later, todo = cmd }) {
    if (!this.interactive) return this.todo(todo);
    const rec = this.record;
    this.signIns.push({ name, cmd, wanted: wanted || this.rerun, later, todo, rec });
    this.info(`${name}: ${wanted || this.rerun ? 'you sign in at the end' : 'sign in later, when you want it'}`);
  }
  /**
   * A key this run still needs. At a terminal it is asked for on the last screen, after the
   * sign-ins, so nothing stops halfway; with --yes it is a to-do. `apply(key)` uses a pasted key;
   * `none()` runs when the person adds it later; `todo` (if any) goes on the to-do list then.
   */
  keyAtEnd({ name, label, apply, none, todo }) {
    if (!this.interactive) {
      if (todo) this.todo(todo);
      return none?.();
    }
    this.keys.push({ name, label, apply, none, todo, rec: this.record });
    this.info(`${name}: you add the key at the end`);
  }
  /** A line for this module's block at the end of the final summary; printed only there. */
  report(msg) {
    this.record?.report.push(msg);
  }
  fail(msg) {
    this.say(`  ${c.red('✗')} ${msg}`);
    this.record?.failures.push(msg);
  }

  /** Run one unit of work; a failure is recorded and the module continues. */
  async step(label, fn) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof Skip) this.skip(`${label}: ${err.message}`);
      else this.fail(`${label}: ${err.message}`);
      return undefined;
    }
  }

  // ------------------------------------------------------------ questions

  async ask(q) {
    if (q.type === 'secret') return this.askSecret(q);
    let v = this.answers.get(q.key);
    if (v === undefined) {
      const def = typeof q.default === 'function' ? q.default(this) : q.default;
      // useDefault(ctx): the module settled this one already (a "use the recommended set" answer).
      // acceptPlan: the person went ahead with the plan, so every question takes its recommended
      // answer, except one marked alwaysAsk because it has none, or one a part picked to choose.
      const settled = q.useDefault?.(this) || (this.acceptPlan && !q.alwaysAsk && !this.askAnyway.has(q.key));
      v = this.interactive && !settled ? await this.prompter.ask(q, def) : def;
    } else if (q.refresh) {
      // refresh(ctx, saved): a saved answer brought up to date, e.g. with a choice added since.
      v = q.refresh(this, this.normalize(q, v));
    }
    v = this.normalize(q, v);
    this.values[q.key] = v;
    return v;
  }

  normalize(q, v) {
    switch (q.type) {
      case 'confirm':
        if (typeof v === 'boolean') return v;
        if (/^(y|yes|true|1)$/i.test(String(v))) return true;
        if (/^(n|no|false|0|)$/i.test(String(v ?? ''))) return false;
        throw new Error(`${q.key}: expected yes or no, got "${v}"`);
      case 'multi': {
        const list = Array.isArray(v) ? v : String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        if (list.length === 1 && list[0] === 'none') return [];
        const allowed = q.choices.map((ch) => ch.value);
        // retired: { old: 'replacement' }. A saved choice no longer offered is swapped for what covers it; an empty replacement just drops it.
        for (const [old, by] of Object.entries(q.retired ?? {})) {
          const at = list.indexOf(old);
          if (at < 0 || allowed.includes(old)) continue;
          const add = allowed.includes(by) && !list.includes(by);
          list.splice(at, 1, ...(add ? [by] : []));
          this.info(by ? `${q.key}: ${old} is retired; ${by} covers it (${add ? 'added in its place' : 'already chosen'})` : `${q.key}: ${old} is retired and no longer offered; it was dropped`);
        }
        const bad = list.filter((x) => !allowed.includes(x));
        if (bad.length) throw new Error(`${q.key}: unknown option(s) ${bad.join(', ')} (allowed: ${allowed.join(', ')})`);
        return list;
      }
      case 'choice':
        // allowEmpty: no answer is a valid answer. custom: a RegExp that also accepts any value of that shape.
        if (q.allowEmpty && (v === undefined || v === '')) return '';
        if (q.custom && typeof v === 'string' && q.custom.test(v)) return v;
        if (!q.choices.some((ch) => ch.value === v)) {
          throw new Error(`${q.key}: "${v}" is not one of ${q.choices.map((ch) => ch.value).join(', ')}${q.custom ? ` or ${q.customHint || 'a custom value'}` : ''}`);
        }
        return v;
      default: {
        if (!q.path) return String(v ?? '');
        const p = expandHome(String(v ?? ''));
        // Your data never lives in the clone: updates would collide with it, and it could be committed.
        const rel = p && path.relative(this.repoRoot, path.resolve(p));
        if (p && (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)))) {
          throw new Error(`${q.key}: ${p} is inside this clone; choose a folder outside it`);
        }
        return p;
      }
    }
  }

  /**
   * Secrets come from the environment, never from, or into, an answers file. At a terminal a
   * missing one is asked for on the last screen: the module calls keyAtEnd for it.
   */
  async askSecret(q) {
    const envName = q.env || q.key;
    const v = process.env[envName] || '';
    this.secrets[q.key] = v;
    return v;
  }

  get(key) {
    return key in this.secrets ? this.secrets[key] : this.values[key];
  }

  // While the progress screen is up it steps aside for the question and draws again below it.
  async confirm(message, def = true) {
    if (!this.interactive) return def;
    if (this.sink === null) return this.prompter.confirm(message, def);
    this.progress?.interrupt();
    try {
      return await this.prompter.confirm(message, def);
    } finally {
      this.progress?.resume();
    }
  }

  // ------------------------------------------------------------ commands

  has(bin) {
    if (this.platform.simulated) return false;
    return Boolean(which(bin));
  }

  shellFor(cmd) {
    if (this.platform.host === 'windows') return ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd]];
    return [which('bash') ? 'bash' : 'sh', ['-c', cmd]];
  }

  /** Read-only probe: runs even in --dry-run. Returns trimmed stdout, or null on failure. */
  capture(cmd) {
    if (this.platform.simulated) return null;
    const [bin, args] = this.shellFor(cmd);
    const r = spawnSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return r.status === 0 ? r.stdout.trim() : null;
  }

  /**
   * Run a command that changes the machine. Prints instead of running in --dry-run.
   * `redact` lists secret substrings that must never be printed.
   */
  run(cmd, { env, input, redact = [], show = false, capture = false } = {}) {
    const shown = redact.filter(Boolean).reduce((s, r) => s.split(r).join('***'), cmd);
    // show: the person has to see this one (it asks them something), even on the progress screen.
    const say = show && this.sink !== null ? (line) => (this.progress?.interrupt(), console.log(line)) : (line) => this.say(line);
    if (this.dryRun) {
      say(`  ${c.cyan('~')} would run: ${shown}`);
      return;
    }
    say(`  ${c.dim('$')} ${shown}`);
    this.prompter?.release();
    const [bin, args] = this.shellFor(cmd);
    const out = capture ? 'pipe' : show || this.sink === null ? 'inherit' : this.sink;
    const r = spawnSync(bin, args, {
      stdio: [input === undefined ? 'inherit' : 'pipe', out, out],
      input,
      env: { ...process.env, ...this.unattendedEnv(), ...env },
      encoding: 'utf8',
    });
    if (r.error) throw r.error;
    // capture keeps the output so a caller can tell a known, harmless failure from a real one; it is still printed.
    const output = capture ? `${r.stdout ?? ''}${r.stderr ?? ''}` : '';
    if (output) say(output.trimEnd());
    if (r.status !== 0) throw Object.assign(new Error(`command failed (exit ${r.status}): ${cmd}`), { output });
    if (this.platform.host === 'windows') this.refreshPath();
  }

  // Vendor install scripts that prompt (the Codex one asks whether to launch Codex when it
  // finishes) must not wait on a person who is not there. CODEX_NON_INTERACTIVE is the setting
  // that script reads; NON_INTERACTIVE set directly has no effect on it.
  unattendedEnv() {
    return !this.interactive || !this.terminal ? { CODEX_NON_INTERACTIVE: '1' } : {};
  }

  sudo() {
    if (this.os === 'windows' || this.os === 'macos' || this.platform.isRoot) return '';
    if (!this.platform.simulated && !which('sudo')) return '';
    // sudo may ask for a password only when someone can type it (also with --yes at a terminal).
    return this.interactive || this.terminal ? 'sudo ' : 'sudo -n ';
  }

  /** Install with the detected package manager. `names` maps manager -> package spec. */
  pkgInstall(names) {
    const pm = this.platform.pkg;
    if (!pm) throw new Skip(`no supported package manager found (looked for ${PKG_BY_OS[this.os === 'wsl' ? 'linux' : this.os].join(', ')})`);
    const spec = names[pm];
    if (!spec) throw new Skip(`no package known for ${pm}; install it manually`);
    const s = this.sudo();
    switch (pm) {
      case 'apt':
        if (!this.aptUpdated) {
          this.run(`${s}apt-get update`);
          this.aptUpdated = true;
        }
        return this.run(`${s}env DEBIAN_FRONTEND=noninteractive apt-get install -y ${spec}`);
      case 'dnf':
        return this.run(`${s}dnf install -y ${spec}`);
      case 'pacman':
        return this.run(`${s}pacman -S --needed --noconfirm ${spec}`);
      case 'zypper':
        return this.run(`${s}zypper --non-interactive install ${spec}`);
      case 'apk':
        return this.run(`${s}apk add ${spec}`);
      case 'brew':
        return this.run(`brew install ${spec}`);
      case 'winget':
        return this.run(`winget install --id ${spec} -e --accept-source-agreements --accept-package-agreements`);
      case 'scoop':
        return this.run(`scoop install ${spec}`);
      case 'choco':
        return this.run(`choco install -y ${spec}`);
      default:
        throw new Skip(`package manager ${pm} is not supported`);
    }
  }

  /**
   * `npm install -g`. With `prefix`, into that folder instead of npm's global one: its commands
   * land in <prefix>/bin and nothing already on PATH is touched (for a package whose command
   * name another package owns).
   */
  npmGlobal(pkg, { prefix } = {}) {
    if (prefix) {
      this.run(`npm install -g --prefix "${prefix}" ${pkg}`);
      return;
    }
    if (!this.dryRun && this.os !== 'windows') {
      const prefix = this.capture('npm prefix -g');
      if (prefix) {
        try {
          fs.accessSync(prefix, fs.constants.W_OK);
        } catch {
          throw new Error(
            `npm's global prefix ${prefix} is not writable. Use a per-user Node (the core module installs one with nvm) ` +
              `or run: npm config set prefix ~/.npm-global (and add ~/.npm-global/bin to PATH)`,
          );
        }
      }
    }
    this.run(`npm install -g ${pkg}`);
  }

  /**
   * Make sure a CLI exists. spec.install maps os -> shell string | { pkg } | { npm } | function.
   * spec.unsupported maps os -> reason, printed when that OS has no install route.
   */
  async ensureTool(spec) {
    const bin = spec.bin || spec.name;
    if (this.has(bin)) {
      this.ok(`${spec.name} already installed`);
      this.checkTool(spec);
      return 'present';
    }
    const how = this.forOs(spec.install);
    if (!how) {
      throw new Skip(this.forOs(spec.unsupported) || `no install route for ${spec.name} on ${this.os}`);
    }
    if (typeof how === 'function') await how(this);
    else if (typeof how === 'string') this.run(how);
    else if (how.pkg) this.pkgInstall(how.pkg);
    else if (how.npm) this.npmGlobal(how.npm);
    if (this.dryRun) {
      this.checkTool(spec);
      return 'installed';
    }
    for (const dir of spec.pathHints || []) this.addToProcessPath(dir);
    const found = which(bin);
    if (found) {
      this.ok(`${spec.name} installed`);
      const home = (spec.pathHints || []).map(expandHome).find((d) => path.dirname(found) === d);
      if (home) await this.addUserPath(home);
      this.checkTool(spec);
    } else this.warn(`${spec.name} was installed but \`${bin}\` is not on PATH yet; open a new terminal`);
    return 'installed';
  }

  /**
   * Prove a tool works, not only that it is on PATH. `spec.check` is a harmless command of
   * the tool's own: `cmd` runs with `{tmp}` replaced by a fresh temporary folder (holding
   * `files`, removed afterwards), and it must exit 0 with stdout and stderr together (some CLIs print their version to stderr) matching `expect`. It runs every time,
   * so a re-run is also a health check of each installed tool; --dry-run only names it.
   * A check is a third-party command, so it is killed after `timeoutMs` (default 60s) and
   * a check that never returns fails its step instead of wedging the install.
   */
  checkTool({ name, check }) {
    if (!check) return;
    if (this.dryRun) {
      this.info(`would check ${name}: ${check.about}`);
      return;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${TAG}-check-`));
    try {
      for (const [file, text] of Object.entries(check.files || {})) fs.writeFileSync(path.join(tmp, file), text);
      const timeout = check.timeoutMs ?? CHECK_TIMEOUT_MS;
      const [bin, args] = this.shellFor(check.cmd.split('{tmp}').join(tmp));
      const r = spawnSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, killSignal: 'SIGKILL' });
      if (r.error?.code === 'ETIMEDOUT') {
        throw new Error(`installed, but its check timed out after ${timeout / 1000}s (${check.about}): ${check.cmd}`);
      }
      const out = r.status === 0 ? `${r.stdout}\n${r.stderr}`.trim() : null;
      if (out === null || !check.expect.test(out)) throw new Error(`installed, but its check failed (${check.about}): ${check.cmd}`);
      this.ok(`${name} works: ${check.about}`);
    } finally {
      // On Windows a killed check can still hold the folder (EBUSY). That must never replace the check's own result.
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch (e) {
        this.warn(`could not remove the temporary folder ${tmp} (${e.code || e.message}); safe to delete by hand`);
      }
    }
  }

  addToProcessPath(dir) {
    const d = expandHome(dir);
    const parts = (process.env.PATH || '').split(path.delimiter);
    if (!parts.includes(d)) process.env.PATH = [d, ...parts].join(path.delimiter);
  }

  refreshPath() {
    const [bin, args] = this.shellFor(
      "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')",
    );
    const r = spawnSync(bin, args, { encoding: 'utf8' });
    if (r.status !== 0) return;
    const merged = new Set([...(process.env.Path || process.env.PATH || '').split(';'), ...r.stdout.trim().split(';')]);
    process.env.Path = [...merged].filter(Boolean).join(';');
  }

  // ------------------------------------------------------------ files

  path(...parts) {
    return path.join(...parts.map(expandHome));
  }

  template(rel, vars = {}, earlier = []) {
    const out = fill(fs.readFileSync(path.join(this.repoRoot, 'templates', rel), 'utf8'), vars);
    this.rendered.set(out, { rel, vars, earlier });
    return out;
  }

  /** Where the installer records a hash of each shipped file it writes, outside the clone. */
  get shippedManifest() {
    return path.join(this.home, '.config', TAG, 'shipped.json');
  }

  readShipped() {
    try {
      return JSON.parse(fs.readFileSync(this.shippedManifest, 'utf8'));
    } catch {
      return {};
    }
  }

  /** Remember that `content` was shipped to `target`, so a later run knows it is not a local edit. */
  recordShipped(target, content) {
    if (this.dryRun) return;
    const all = this.readShipped();
    const hashes = all[target] || [];
    const h = sha256(content);
    if (hashes.includes(h)) return;
    all[target] = [...hashes, h];
    fs.mkdirSync(path.dirname(this.shippedManifest), { recursive: true });
    fs.writeFileSync(this.shippedManifest, `${JSON.stringify(all, null, 2)}\n`);
  }

  /** Where the installer records which version of this clone a real run installed. */
  get installRecord() {
    return path.join(this.home, '.config', TAG, 'installed.json');
  }

  /**
   * Record the clone's version (its date tag, see scripts/release.mjs), commit and today's date,
   * so the daily-sync status line can compare this machine with GitHub. Not on a dry run.
   */
  recordInstall() {
    if (this.dryRun) return;
    const v = cloneVersion(this.repoRoot);
    if (!v) return;
    const record = { version: v.version, commit: v.commit, date: new Date().toISOString(), clone: this.repoRoot };
    fs.mkdirSync(path.dirname(this.installRecord), { recursive: true });
    fs.writeFileSync(this.installRecord, `${JSON.stringify(record, null, 2)}\n`);
  }

  /** Every version of a template in this clone's git history (none outside a git clone). */
  pastVersions(rel) {
    if (!this.history.has(rel)) {
      const file = `templates/${rel}`;
      const git = (args) => spawnSync('git', ['-C', this.repoRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
      const log = git(['log', '--format=%H', 'HEAD', '--', file]);
      const shas = log.status === 0 ? log.stdout.split('\n').filter(Boolean) : [];
      this.history.set(rel, shas.map((sha) => git(['show', `${sha}:${file}`])).filter((r) => r.status === 0).map((r) => r.stdout));
    }
    return this.history.get(rel);
  }

  /**
   * Is `current` (the file on disk) a version this setup shipped to `target`? Yes when the
   * manifest recorded it, or, for installs older than the manifest, when it matches a past
   * version of the same template filled in with today's values. Text built in code has no
   * template (`origin` is undefined), so only the manifest can say.
   */
  wasShipped(target, current, origin) {
    if ((this.readShipped()[target] || []).includes(sha256(current))) return true;
    if (!origin) return false;
    const lf = (t) => t.replace(/\r\n/g, '\n'); // a Windows checkout may have CRLF where git history has LF
    const fills = [origin.vars, ...origin.earlier.map((over) => ({ ...origin.vars, ...over }))];
    const overlays = this.pastOverlays(target);
    const same = (text) => lf(text) === lf(current);
    return this.pastVersions(origin.rel).some((text) => fills.some((vars) => {
      const filled = fill(text, vars);
      if (same(filled)) return true;
      // A file shipped with an overlay laid over it is that day's template plus that day's overlay.
      return overlays.some((overlay) => {
        try {
          return same(applyOverlay(filled, overlay));
        } catch {
          return false; // an old overlay whose edit does not match this template version
        }
      });
    }));
  }

  /**
   * Every version of the overlay for `target`: today's file first, then each earlier version in
   * the overlay folder's git history (none when the folder is not a git repository).
   */
  pastOverlays(target) {
    const dir = this.overlayDir;
    const file = dir && overlayFile(dir, this.home, target);
    if (!file) return [];
    if (!this.overlayHistory) this.overlayHistory = new Map();
    if (!this.overlayHistory.has(file)) {
      const out = [];
      try { out.push(readOverlay(file)); } catch { /* an unreadable overlay fails the write itself */ }
      const git = (args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
      // `git show <sha>:<path>` reads the path from the repository root, and the overlay folder
      // may be a subfolder of a larger repository (the dotfiles repo holds it in setup-overlay/).
      const top = git(['rev-parse', '--show-toplevel']);
      const root = top.status === 0 ? top.stdout.trim() : dir;
      const rel = path.relative(fs.realpathSync(root), fs.realpathSync(file)).split(path.sep).join('/');
      // `git log -- <path>` is relative to the folder given to -C, unlike `git show`.
      const log = git(['log', '--format=%H', '--', path.relative(dir, file).split(path.sep).join('/')]);
      for (const sha of log.status === 0 ? log.stdout.split('\n').filter(Boolean) : []) {
        const shown = git(['show', `${sha}:${rel}`]);
        if (shown.status !== 0) continue;
        try {
          const data = JSON.parse(shown.stdout);
          if (data && typeof data === 'object' && !Array.isArray(data)) out.push(data);
        } catch { /* a version that was not valid JSON shipped nothing */ }
      }
      this.overlayHistory.set(file, out);
    }
    return this.overlayHistory.get(file);
  }

  /**
   * An unrecognised JSON file whose overlay has a merge: the overlay's merge laid over the file
   * as it is on disk, so keys the overlay does not name stay and the overlay's keys win. Null
   * when there is no such overlay, the file is not a JSON object, or nothing would change.
   */
  overlayUpgrade(target, current) {
    const dir = this.overlayDir;
    const file = dir && overlayFile(dir, this.home, target);
    if (!file) return null;
    const overlay = readOverlay(file);
    if (overlay.merge === undefined) return null;
    let data;
    try { data = JSON.parse(current); } catch { return null; }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
    const out = `${JSON.stringify(mergePatch(data, overlay.merge), null, 2)}\n`;
    return out === current ? null : out;
  }

  /**
   * Keep a copy of a file before it changes, as <name>.bak-<stamp>. Every copy goes to one
   * folder, ~/.config/ai-workstation-setup/backups/, never beside the file: Claude Code reads
   * every file in a skill folder, and an agent that searches the skills or rules folders for
   * old wording finds a copy beside the file. A file inside the skills folder keeps its
   * `skills/<path inside the skills folder>` place; any other file goes to `files/` and its
   * path below the home folder (an outside file, to its path with the drive or root removed).
   * Only the last three copies of each file are kept; the oldest go.
   */
  backup(file) {
    if (this.backedUp.has(file) || !fs.existsSync(file)) return;
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    // Resolved; Windows paths ignore case.
    const skills = path.resolve(claudeDir(this), 'skills');
    const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const under = (dir, p) => fold(p).startsWith(fold(`${dir}${path.sep}`));
    const abs = path.resolve(file);
    const root = path.join(this.home, '.config', TAG, 'backups');
    let place;
    if (under(skills, abs)) place = path.join('skills', path.relative(skills, abs));
    else if (under(path.resolve(this.home), abs)) place = path.join('files', path.relative(path.resolve(this.home), abs));
    else place = path.join('files', '_outside', abs.slice(path.parse(abs).root.length).replace(/^[\\/]+/, '').replace(/:/g, ''));
    const copy = path.join(root, `${place}.bak-${stamp}`);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(file, copy);
    this.backedUp.add(file);
    this.info(`backed up ${file} -> ${copy}`);
    this.pruneBackups(copy);
  }

  /** Keep the newest `keep` copies of one file's backups; the stamp in the name sorts by time. */
  pruneBackups(copy, keep = 3) {
    const dir = path.dirname(copy);
    const prefix = `${path.basename(copy).replace(/\.bak-[^.]*$/, '')}.bak-`;
    const copies = fs.readdirSync(dir).filter((n) => n.startsWith(prefix) && /^\d{8}-\d{6}$/.test(n.slice(prefix.length))).sort();
    for (const old of copies.slice(0, Math.max(0, copies.length - keep))) {
      try { fs.rmSync(path.join(dir, old)); } catch { /* a copy that cannot go stays */ }
    }
  }

  /**
   * Your private overlay folder (lib/overlay.mjs), or null for none. SETUP_OVERLAY is read from
   * the answers even when the module that asks it is not part of this run, so no run writes your
   * files without your overlay. The default folder is used only when it exists; a folder you named
   * that is missing stops every write, so a run never puts the public text over your own.
   */
  get overlayDir() {
    if (this.overlayChecked) return this.overlayPath;
    this.overlayChecked = true;
    const named = this.get('SETUP_OVERLAY') ?? this.answers?.get?.('SETUP_OVERLAY');
    const raw = named ?? OVERLAY_DEFAULT;
    // `~` is this run's home folder (the one the installer writes into), not the process's.
    const resolve = (p) => path.resolve(String(p).replace(/^~(?=$|[\\/])/, this.home));
    let dir = raw ? resolve(raw) : null;
    // The default, however its `~` was expanded (an answer is expanded when it is asked), is
    // optional and always means this run's home, so a test home never picks up your own overlay.
    const isDefault = dir === resolve(OVERLAY_DEFAULT) || dir === this.path(OVERLAY_DEFAULT);
    if (isDefault) dir = resolve(OVERLAY_DEFAULT);
    if (dir && !fs.existsSync(dir) && !isDefault) {
      this.overlayMissing = dir;
    }
    this.overlayPath = dir && fs.existsSync(dir) ? dir : null;
    return this.overlayPath;
  }

  /** `content` with your overlay for `target` laid over it, when the overlay has one. */
  overlaid(target, content) {
    const dir = this.overlayDir;
    if (this.overlayMissing) throw new Error(`SETUP_OVERLAY folder ${this.overlayMissing} does not exist; fix the path or empty it, then run again`);
    const file = dir && overlayFile(dir, this.home, target);
    if (!file) return content;
    const out = applyOverlay(content, readOverlay(file), file);
    this.info(`${target}: your overlay ${file} applied`);
    return out;
  }

  /**
   * Write a file. An identical file is left alone. A different existing file is
   * never silently replaced: `onConflict: 'keep'` leaves it, 'ask' asks (default
   * keep) and backs it up before replacing, 'replace' backs it up and replaces it without
   * asking (only for a step the user opted into by name). Without a terminal, 'ask' replaces a file
   * only when the copy on disk is a version this setup shipped (see wasShipped), whether its
   * text came from a template or was built in code; any other difference is a local edit and
   * is left alone, except a JSON file whose overlay has a `merge`: that merge is laid over the
   * file on disk, with a backup (see overlayUpgrade); at a terminal it asks first, default no. Every file written, or found already up to
   * date, is recorded as shipped, except such a merged file, which holds local keys.
   * `same` maps a text to the part that matters: a file equal to `content` under it counts as
   * up to date (see withoutPath).
   */
  async writeFile(file, content, { onConflict = 'keep', mode, same } = {}) {
    const target = expandHome(file);
    const origin = this.rendered.get(content);
    content = this.overlaid(target, content);
    let refresh = false;
    if (fs.existsSync(target)) {
      const current = fs.readFileSync(target, Buffer.isBuffer(content) ? null : 'utf8');
      if (Buffer.isBuffer(content) ? current.equals(content) : current === content || (same && same(current) === same(content))) {
        this.ok(`${target} is already up to date`);
        this.recordShipped(target, current);
        return false;
      }
      const unattended = onConflict === 'ask' && (!this.interactive || this.sink !== null);
      refresh = unattended && this.wasShipped(target, current, origin);
      if (onConflict === 'ask' && !refresh) {
        const upgraded = this.overlayUpgrade(target, current);
        if (upgraded !== null && this.interactive && !this.dryRun
          && !(await this.confirm(`${target} differs from what this setup writes. Merge your overlay into it (your other settings stay, a backup is kept)?`, false))) {
          this.skip(`${target} exists with different content; left untouched`);
          return false;
        }
        if (upgraded !== null) {
          if (this.dryRun) {
            this.say(`  ${c.cyan('~')} would merge your overlay into ${target} (a file this setup did not recognise; your other settings stay, a backup is kept)`);
            return true;
          }
          this.backup(target);
          fs.writeFileSync(target, upgraded, mode ? { mode } : undefined);
          // Not recorded as shipped: it holds local keys, and a shipped hash would let the next run replace the file whole.
          this.ok(`merged your overlay into ${target} (your other settings stay)`);
          return true;
        }
      }
      const replace = refresh || onConflict === 'replace' || (onConflict === 'ask' && (await this.confirm(`${target} exists and differs. Replace it (a backup is kept)?`, false)));
      if (!replace) {
        this.skip(`${target} exists with different content${onConflict === 'ask' ? ' (a local edit, not a version this setup shipped)' : ''}; left untouched`);
        return false;
      }
    }
    const why = refresh ? ' (it was an older version this setup shipped)' : '';
    if (this.dryRun) {
      this.say(`  ${c.cyan('~')} would ${refresh ? 'replace' : 'write'} ${target}${why}`);
      return true;
    }
    this.backup(target);
    this.backedUp.add(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, mode ? { mode } : undefined);
    this.recordShipped(target, content);
    this.ok(`${refresh ? 'replaced' : 'wrote'} ${target}${why}`);
    return true;
  }

  /**
   * Remove a file this setup no longer ships. It goes, with a backup kept, only when the copy on
   * disk is a version this setup shipped (the manifest says so) and no Claude Code settings file
   * still registers it as a hook (see hookUsers); otherwise it stays, with a to-do to remove it by
   * hand. A missing file needs nothing.
   */
  removeShipped(file, why) {
    const target = expandHome(file);
    if (!fs.existsSync(target)) return false;
    if (!this.wasShipped(target, fs.readFileSync(target, 'utf8'))) {
      this.todo(`${target} is retired (${why}) but has local edits, so it was left in place; delete it by hand when you no longer need it`);
      return false;
    }
    const users = hookUsers(this, target);
    if (users.length) {
      this.todo(`${target} is retired (${why}) but is still a hook in ${users.join(', ')}, so it was left in place; remove it from there first, then delete it by hand`);
      return false;
    }
    if (this.dryRun) {
      this.say(`  ${c.cyan('~')} would remove ${target} (${why})`);
      return true;
    }
    this.backup(target);
    fs.rmSync(target);
    this.ok(`removed ${target} (${why})`);
    return true;
  }

  mkdir(dir) {
    const target = expandHome(dir);
    if (fs.existsSync(target)) return false;
    if (this.dryRun) this.say(`  ${c.cyan('~')} would create ${target}/`);
    else fs.mkdirSync(target, { recursive: true });
    return true;
  }

  /** Edit a JSON file through a mutator. Refuses to touch a file it cannot parse. */
  updateJson(file, mutate, label = file) {
    const target = expandHome(file);
    let data = {};
    if (fs.existsSync(target)) {
      try {
        data = JSON.parse(fs.readFileSync(target, 'utf8'));
      } catch (err) {
        throw new Error(`${target} is not valid JSON (${err.message}); fix it by hand, it was not changed`);
      }
    }
    const before = JSON.stringify(data);
    mutate(data);
    if (JSON.stringify(data) === before) {
      this.ok(`${label}: already configured`);
      return false;
    }
    if (this.dryRun) {
      this.say(`  ${c.cyan('~')} would update ${target} (${label})`);
      return true;
    }
    this.backup(target);
    this.backedUp.add(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`);
    this.ok(`updated ${target} (${label})`);
    return true;
  }

  /** The shell startup file this setup adds its lines to (fish: its own conf.d file). */
  profileFile() {
    if (this.platform.shell === 'fish') return path.join(this.home, '.config', 'fish', 'conf.d', `${TAG}.fish`);
    return path.join(this.home, { zsh: '.zshrc', bash: this.os === 'macos' ? '.bash_profile' : '.bashrc' }[this.platform.shell] || '.profile');
  }

  /**
   * Put a folder on PATH for future shells, when the shell this run started from did not have
   * it (a tool's own installer may leave that to you). Windows installers set the user Path.
   */
  async addUserPath(dir) {
    const d = expandHome(dir);
    if (this.os === 'windows' || this.startPath.includes(d)) return;
    const shown = d.startsWith(`${this.home}${path.sep}`) ? `$HOME/${path.relative(this.home, d).split(path.sep).join('/')}` : d;
    const line =
      this.platform.shell === 'fish'
        ? `fish_add_path -g "${shown}"  # ${TAG}`
        : `case ":$PATH:" in *":${shown}:"*) ;; *) export PATH="${shown}:$PATH" ;; esac  # ${TAG}`;
    const profile = this.profileFile();
    const text = fs.existsSync(profile) ? fs.readFileSync(profile, 'utf8') : '';
    if (text.split('\n').includes(line)) return this.ok(`${shown} is on PATH in ${profile}`);
    if (this.dryRun) return this.say(`  ${c.cyan('~')} would add ${shown} to PATH in ${profile}`);
    this.backup(profile);
    this.backedUp.add(profile);
    fs.mkdirSync(path.dirname(profile), { recursive: true });
    fs.writeFileSync(profile, `${text.replace(/\n*$/, '')}${text ? '\n' : ''}${line}\n`);
    this.ok(`added ${shown} to PATH in ${profile} (new shells pick it up)`);
  }

  /** Persist an environment variable for future shells. */
  async setUserEnv(key, value) {
    process.env[key] = value;
    if (this.os === 'windows') {
      const current = this.capture(`[Environment]::GetEnvironmentVariable('${key}','User')`);
      if (current === value) return this.ok(`${key} already set for your user`);
      return this.run(`[Environment]::SetEnvironmentVariable('${key}', '${value.replace(/'/g, "''")}', 'User')`);
    }
    const fish = this.platform.shell === 'fish';
    const profile = this.profileFile();
    const quoted = `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
    const line = fish ? `set -gx ${key} ${quoted}  # ${TAG}` : `export ${key}=${quoted}  # ${TAG}`;
    const text = fs.existsSync(profile) ? fs.readFileSync(profile, 'utf8') : '';
    const lines = text.split('\n');
    const pattern = fish ? new RegExp(`^\\s*set\\s+-gx\\s+${key}\\s`) : new RegExp(`^\\s*export\\s+${key}=`);
    const idx = lines.findIndex((l) => pattern.test(l));
    if (idx >= 0 && lines[idx] === line) return this.ok(`${key} already exported in ${profile}`);
    if (idx >= 0 && !lines[idx].includes(`# ${TAG}`)) {
      return this.warn(`${key} is already set in ${profile} by you; left untouched (wanted ${value})`);
    }
    if (this.dryRun) return this.say(`  ${c.cyan('~')} would set ${key} in ${profile}`);
    this.backup(profile);
    this.backedUp.add(profile);
    if (idx >= 0) lines[idx] = line;
    else lines.splice(lines.length && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length, 0, line);
    fs.mkdirSync(path.dirname(profile), { recursive: true });
    fs.writeFileSync(profile, `${lines.join('\n').replace(/\n*$/, '')}\n`);
    this.ok(`set ${key} in ${profile} (new shells pick it up)`);
  }

  /**
   * Give a variable a default for future shells without overriding one a shell already has:
   * `: "${KEY:=value}"` goes at the end of the startup file, after any per-directory rule, and
   * replaces this setup's older `export KEY=` line. A line of yours without the marker stays.
   * Not for Windows, which has no startup file; use setUserEnv there.
   */
  async setUserEnvDefault(key, value) {
    const fish = this.platform.shell === 'fish';
    const profile = this.profileFile();
    const escaped = value.replace(/(["\\$`])/g, '\\$1');
    const line = fish ? `set -q ${key}; or set -gx ${key} "${escaped}"  # ${TAG}` : `: "\${${key}:=${escaped}}"  # ${TAG}`;
    const text = fs.existsSync(profile) ? fs.readFileSync(profile, 'utf8') : '';
    const lines = text.split('\n');
    const ours = this.#envLines(key, fish);
    const mine = lines.filter((l) => ours(l));
    if (mine.length === 1 && mine[0] === line && lines.lastIndexOf(line) >= lines.length - 2) return this.ok(`${key} default already set in ${profile}`);
    if (lines.some((l) => !l.includes(`# ${TAG}`) && this.#envLines(key, fish, true)(l))) {
      this.warn(`${key} is also set in ${profile} by you; it stays, and the default only fills in when nothing else has set it`);
    }
    if (this.dryRun) return console.log(`  ${c.cyan('~')} would set a ${key} default in ${profile}`);
    this.backup(profile);
    this.backedUp.add(profile);
    const kept = lines.filter((l) => !ours(l));
    while (kept.length && kept[kept.length - 1] === '') kept.pop();
    fs.mkdirSync(path.dirname(profile), { recursive: true });
    fs.writeFileSync(profile, `${[...kept, line].join('\n')}\n`);
    this.ok(`set a ${key} default in ${profile} (new shells pick it up)`);
  }

  /** Remove the lines this setup wrote for a variable (marker `# ai-workstation-setup`), and nothing else. */
  async removeUserEnv(key) {
    const fish = this.platform.shell === 'fish';
    const profile = this.profileFile();
    if (!fs.existsSync(profile)) return this.ok(`${key} is not set in ${profile}`);
    const lines = fs.readFileSync(profile, 'utf8').split('\n');
    const ours = this.#envLines(key, fish);
    if (!lines.some((l) => ours(l))) return this.ok(`${key} is not set by this setup in ${profile}`);
    if (this.dryRun) return console.log(`  ${c.cyan('~')} would remove ${key} from ${profile}`);
    this.backup(profile);
    this.backedUp.add(profile);
    fs.writeFileSync(profile, `${lines.filter((l) => !ours(l)).join('\n').replace(/\n*$/, '')}\n`);
    this.ok(`removed ${key} from ${profile} (new shells pick it up)`);
  }

  /** Matches this setup's own lines for a variable: `export`, `set -gx`, or the `:=` default, each with the marker. */
  #envLines(key, fish, any = false) {
    const forms = fish ? [`^\\s*set\\s+-gx\\s+${key}\\s`, `^\\s*set\\s+-q\\s+${key};`] : [`^\\s*export\\s+${key}=`, `^\\s*:\\s+"\\$\\{${key}:=`];
    const re = new RegExp(forms.join('|'));
    return (l) => re.test(l) && (any || l.includes(`# ${TAG}`));
  }
}
