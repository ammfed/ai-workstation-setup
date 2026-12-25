#!/usr/bin/env node
// daily-sync - one daily alignment pass over the tools, notes and task surfaces you depend on.
//
// Every step is plain scripting: fast-forward clean repos, report watched repos that are
// behind, run the vault's own ingest on new raw files, run a tool-update check, compare
// recorded versions with the folder or repo that holds them, list review-page answers nobody
// collected, backlog items held past their date and second-mate homes without their worker rules,
// and read (never write) ClickUp and TickTick to compare them with what you expect. A model is
// called only to explain a NEW drift item a step could not settle itself (at most model.maxCalls
// per run), so a quiet day makes no model call at all. Every model call is counted in the log and the report.
//
// Each run writes one short report to reports/ next to config.json: a quiet run is one line.
// When something changed, needs you, or failed, the report is also piped to your notify
// command. A failed step or a previous run that never finished makes the report start with
// FAILED, and no successful run for staleHours is listed under "Needs you", so the job cannot
// go quiet unnoticed. A network that is down for the whole run is one line instead of a failure per
// step, and a vault busy with another vault job is reported only after several runs in a row.
// `--status` prints that FAILED line, for a session-start hook, which also catches a schedule
// that stopped running altogether. Before it come one line each for this setup and your dotfiles
// clone, comparing the date version on this machine with the newest one on GitHub.
//
// Usage:
//   node daily-sync.mjs              the scheduled run
//   node daily-sync.mjs --dry-run    no fetch, pull, ingest, command, model call, notify or state change
//   node daily-sync.mjs --status     the version lines, and one FAILED line when the job needs you
//   node daily-sync.mjs --backup     only the backup command, between daily passes
//   node daily-sync.mjs --catch-up   the scheduled run, skipped when a run already succeeded today
//   node daily-sync.mjs --config F   use another config file (default: config.json next to this script)
// Pause it by creating a file named "off" next to config.json; delete it to resume.
//
// Installed by ai-workstation-setup (daily-sync module). No dependencies.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dryRun = flag('--dry-run');

const expandHome = (p) => path.resolve(String(p).replace(/^~(?=$|[\\/])/, os.homedir()));
const tilde = (p) => {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
};

const configFile = expandHome(option('--config') || path.join(HERE, 'config.json'));
const BASE = path.dirname(configFile);
const FILES = {
  off: path.join(BASE, 'off'),
  lock: path.join(BASE, 'run.lock'),
  state: path.join(BASE, 'state.json'),
  log: path.join(BASE, 'daily-sync.log'),
  reports: path.join(BASE, 'reports'),
  backup: path.join(BASE, 'backup-run.json'),
};
const HOUR = 3_600_000;
const LOG_CAP = 512 * 1024;
const EVIDENCE_CAP = 4000;
const LOCK_STALE_HOURS = 6;

// A timer or cron starts with a bare PATH; make sure the node running this is found first.
process.env.PATH = [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter);
// A repo must never stop to ask for credentials; an unauthenticated fetch fails instead.
process.env.GIT_TERMINAL_PROMPT = '0';

// ---------------------------------------------------------------- small helpers

const pad = (n) => String(n).padStart(2, '0');
function stamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const lines = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const lastLine = (s) => lines(s).at(-1) || '';
// The last line that names a failure, else the last line: a run can fail early and still end on
// an ordinary line (a push that succeeds), which would read like a success in the report.
const errorLine = (s) => lines(s).findLast((l) => /\b(error|failed|refused|fatal)\b/i.test(l)) || lastLine(s);
const clip = (s, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const sample = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;
const exitText = (r) => (r.code === 'timeout' ? 'timed out' : `exit ${r.code}`);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

let logOpened = false;
function log(line) {
  const text = `${new Date().toISOString()} ${line}`;
  console.log(text);
  if (dryRun) return;
  if (!logOpened) {
    logOpened = true;
    try {
      if (fs.statSync(FILES.log).size > LOG_CAP) fs.renameSync(FILES.log, `${FILES.log}.1`);
    } catch {
      // no log yet
    }
  }
  fs.appendFileSync(FILES.log, `${text}\n`);
}

/** Run a shell command. `code` is the exit status, 'timeout', or the spawn error code. */
function sh(cmd, { cwd, env, timeoutSec = 300, input } = {}) {
  const r = spawnSync(cmd, {
    shell: true,
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    timeout: timeoutSec * 1000,
    killSignal: 'SIGKILL',
    maxBuffer: 32 * 1024 * 1024,
  });
  const code = r.error ? (r.error.code === 'ETIMEDOUT' ? 'timeout' : r.error.code) : r.status;
  return { code, out: r.stdout || '', err: r.stderr || '' };
}

function git(repo, gitArgs, timeoutSec = 60) {
  const r = spawnSync('git', ['-C', repo, ...gitArgs], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutSec * 1000,
    killSignal: 'SIGKILL',
  });
  const code = r.error ? (r.error.code === 'ETIMEDOUT' ? 'timeout' : r.error.code) : r.status;
  return { code, out: r.stdout || '', err: r.stderr || '' };
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));

// A network read gets one more try after a pause, so a blip (DNS, Wi-Fi coming back after
// sleep, a run caught up right after login) is not reported as a failure.
let retryWaitMs = 20_000;
function retry(fn) {
  const first = fn();
  if (first.code === 0) return first;
  sleep(retryWaitMs);
  return fn();
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// A run started at boot or right after wake-up can come before the network works: DNS is not up
// yet, or a captive or half-started connection answers every https host with the wrong
// certificate. Before any step runs, wait (at most networkWaitSec, default 600) until the host
// of each repo the run pulls, watches or pushes resolves and, for an https remote, accepts a TLS
// handshake with a valid certificate.
function remoteHost(url) {
  const u = String(url).trim();
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)/i.exec(u) || /^(?:[^@/\\:]+@)?([^/\\:@]+):(?![/\\])/.exec(u);
  return m?.[1];
}

/** `{ host, tlsPort }`: tlsPort is set for an https remote only; ssh and http get a DNS check. */
function remoteTarget(url) {
  const host = remoteHost(url);
  if (!host) return undefined;
  const https = /^https:\/\/(?:[^@/]*@)?[^/:]+(?::(\d+))?/i.exec(String(url).trim());
  return { host, tlsPort: https ? https[1] || '443' : '' };
}

// Runs in a child process, so a hung lookup or handshake is killed by the timeout. Prints the
// error code and exits 1 when the host cannot be reached.
const PROBE = `const [host, tlsPort] = process.argv.slice(1);
const fail = (e) => { console.log(e.code || e.message); process.exit(1); };
require('node:dns').lookup(host, (err) => {
  if (err) fail(err);
  if (!tlsPort) process.exit(0);
  const s = require('node:tls').connect({ host, port: Number(tlsPort), servername: host }, () => { s.end(); process.exit(0); });
  s.on('error', fail);
});`;

/** null when the target answers, else a short reason. */
function unreachable(target, timeoutSec) {
  const r = spawnSync(process.execPath, ['-e', PROBE, target.host, target.tlsPort], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: timeoutSec * 1000, killSignal: 'SIGKILL' });
  if (r.status === 0) return null;
  return r.error ? 'timed out' : lastLine(r.stdout) || `exit ${r.status}`;
}

/** The probe's error code in plain words, for the report. */
function plainWhy(code) {
  if (/ENOTFOUND|EAI_AGAIN|EAI_NONAME/.test(code)) return 'its name did not resolve';
  if (/ECONNREFUSED/.test(code)) return 'the connection was refused';
  if (/CERT|ALTNAME|SELF_SIGNED|SSL|TLS/i.test(code)) return 'it showed a certificate that does not check out';
  if (/timed out|ETIMEDOUT/.test(code)) return 'it did not answer';
  return code;
}

// Whether the network was still down after the wait, and why; set by waitForNetwork.
const network = { down: false, reason: '', waitSec: 0 };

function waitForNetwork(config) {
  const waitSec = config.networkWaitSec === undefined ? 600 : Number(config.networkWaitSec);
  network.waitSec = waitSec;
  if (dryRun || !(waitSec > 0)) return;
  const repos = [...[...(config.pull || []), ...(config.watch || [])].map(repoEntry), ...(config.vault?.path ? [repoEntry(config.vault.path)] : [])];
  const targets = new Map();
  for (const r of repos) {
    if (!isRepo(r.path)) continue;
    const t = remoteTarget(git(r.path, ['remote', 'get-url', '--push', r.remote]).out);
    if (t) targets.set(`${t.host}:${t.tlsPort}`, t);
  }
  const deadline = Date.now() + waitSec * 1000;
  for (const t of targets.values()) {
    const began = Date.now();
    let why;
    while ((why = unreachable(t, 15))) {
      const left = deadline - Date.now();
      if (left <= 0) {
        Object.assign(network, { down: true, reason: `${t.host}: ${plainWhy(why)}` });
        return log(`network: ${t.host} could not be reached within ${waitSec}s (${why}); the steps that need it still run`);
      }
      sleep(Math.min(5000, left));
    }
    if (Date.now() - began > 1000) log(`network: ${t.host} answered after ${Math.round((Date.now() - began) / 1000)}s`);
  }
}

// A step failure that says the network itself is not there, rather than one service refusing:
// DNS, a refused or reset connection, no route, a timeout, or a TLS or certificate error.
const NET_ERROR =
  /resolve host|name or service not known|name resolution|getaddrinfo|ENOTFOUND|EAI_AGAIN|connection refused|ECONNREFUSED|connection reset|ECONNRESET|network is unreachable|ENETUNREACH|no route to host|EHOSTUNREACH|timed out|ETIMEDOUT|failed to connect|could not connect|unable to connect|\bssl\b|\btls\b|certificate|subject name|CERT_|self[- ]signed/i;

// Network steps that worked this run. One success means the network was up, so every failure
// stays its own line.
let netOk = 0;

// When the network was down for the whole run, every step that needs it fails at once. Those
// failures become one line, which never makes the run FAILED or sends the report by itself; a
// network that stays down for staleHours is reported as no successful run, as any other gap is.
function foldNetworkFailures() {
  const net = items.filter((i) => i.net);
  if (netOk > 0 || !net.length) return null;
  const matched = net.filter((i) => NET_ERROR.test(i.text));
  if (!network.down && !(matched.length >= 2 && matched.length === net.length)) return null;
  for (const i of net) items.splice(items.indexOf(i), 1);
  const reason = network.reason || clip(matched[0].text, 160);
  const w = network.waitSec;
  const waited = network.down && w ? ` after a ${w >= 60 ? `${Math.round(w / 60)}-minute` : `${w}-second`} wait` : '';
  return `network was down${waited}, so ${net.length} step(s) that need it could not run (${reason}); the next run tries again`;
}

// A clock that is not synced to network time makes the schedule fire late and can make every
// certificate look wrong. Linux only; `clockCommand` "" turns it off.
function clockNote(config) {
  const cmd = config.clockCommand ?? (process.platform === 'linux' ? 'timedatectl show -p NTPSynchronized --value' : '');
  if (!cmd) return;
  const r = sh(cmd, { timeoutSec: 10 });
  if (r.code === 0 && r.out.trim() === 'no') notes.push('clock: the system clock is not synced to network time, so runs can start late and secure connections can fail; turn on automatic time');
}

// ---------------------------------------------------------------- findings

// changed: something this run did. attention: drift it could not settle, reported until it
// clears. failed: a step that could not do its job. Only failed makes the run FAILED.
const items = [];
const add = (level, key, text, extra = {}) => items.push({ level, key, text, ...extra });
const modelCalls = { explain: 0, ingest: 0 };
// Plain lines at the end of the report that never make a run FAILED or send it by themselves.
const notes = [];
let checks = 0;
// The vault stayed busy with another vault job for the whole lock wait.
let vaultBusy = false;
// How many runs in a row may find the vault busy before the report tells you: the vault's timers
// catch up together after a wake-up, so one or two busy runs are a coincidence, while three
// separate starts that all find it busy point to a job that is stuck or never ends.
const BUSY_RUNS_NOTICE = 3;

function check(name, fn) {
  checks += 1;
  try {
    fn();
  } catch (err) {
    add('failed', `${name}:error`, `${name}: ${err.message}`);
  }
}

// ---------------------------------------------------------------- repositories

function repoEntry(entry) {
  const e = typeof entry === 'string' ? { path: entry } : entry;
  return { remote: 'origin', ignoreDirty: [], ...e, path: expandHome(e.path) };
}

const isRepo = (p) => fs.existsSync(p) && git(p, ['rev-parse', '--is-inside-work-tree']).out.trim() === 'true';

/** Changed paths, minus those under an ignored prefix (such as an editor's settings folder). */
function dirtyPaths(p, ignore, untracked) {
  const r = git(p, ['status', '--porcelain', `--untracked-files=${untracked ? 'normal' : 'no'}`]);
  if (r.code !== 0) throw new Error(`git status failed in ${tilde(p)}: ${lastLine(r.err)}`);
  return r.out
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => l.slice(3).split(' -> '))
    .map((f) => f.replace(/^"|"$/g, ''))
    .filter((f) => !ignore.some((prefix) => f.startsWith(prefix)));
}

function defaultBranch(p, remote) {
  const head = git(p, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]).out.trim();
  if (head.startsWith(`${remote}/`)) return head.slice(remote.length + 1);
  for (const b of ['main', 'master']) {
    if (git(p, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${b}`]).code === 0) return b;
  }
  return null;
}

const localRef = (p, branch) => (git(p, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).code === 0 ? branch : 'HEAD');

function divergence(p, upstream) {
  const mine = git(p, ['log', '--oneline', '-n', '10', `${upstream}..HEAD`]).out.trim();
  const theirs = git(p, ['log', '--oneline', '-n', '10', `HEAD..${upstream}`]).out.trim();
  return `Local commits not upstream:\n${mine}\n\nUpstream commits not local:\n${theirs}`;
}

// How a diverged branch would merge, without touching the work tree, the index or any ref:
// which files both sides changed, and whether `git merge-tree` (git 2.38 or later) finds a
// conflict. A clean merge keeps every commit on both sides, so its command is named.
function mergePreview(p, upstream) {
  const base = git(p, ['merge-base', 'HEAD', upstream]).out.trim();
  const changed = (to) => new Set(git(p, ['diff', '--name-only', base, to]).out.split('\n').filter(Boolean));
  const theirs = changed(upstream);
  const both = [...changed('HEAD')].filter((f) => theirs.has(f));
  const t = git(p, ['merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', upstream]);
  const merge = `\`git -C ${tilde(p)} merge ${upstream}\` keeps every commit on both sides`;
  if (t.code === 1) {
    const conflicts = t.out.split('\n').slice(1).filter(Boolean);
    return `${both.length ? `both sides change ${sample(both)}, and ` : ''}a merge conflicts in ${sample(conflicts)}; that needs a person`;
  }
  if (t.code !== 0) return both.length ? `both sides change ${sample(both)}` : 'the two sides change no file in common';
  return both.length ? `both sides change ${sample(both)} but merge without conflict: ${merge}` : `the two sides change no file in common and merge cleanly: ${merge}`;
}

// Fast-forward only: a clean default branch that is strictly behind. Anything else is
// reported and left exactly as it is: never a force, stash, reset, merge commit or rebase.
function pull(entry) {
  const { path: p, remote, ignoreDirty } = repoEntry(entry);
  const label = `repo ${tilde(p)}`;
  const key = `pull:${p}`;
  if (!isRepo(p)) return add('failed', `${key}:missing`, `${label}: not a git repository`);
  if (!dryRun) {
    const f = retry(() => git(p, ['fetch', '--quiet', remote], 120));
    if (f.code !== 0) return add('failed', `${key}:fetch`, `${label}: fetch from ${remote} failed (${exitText(f)}): ${clip(lastLine(f.err))}`, { net: true });
    netOk += 1;
  }
  const def = defaultBranch(p, remote);
  if (!def) return add('attention', `${key}:default`, `${label}: cannot tell ${remote}'s default branch; run \`git remote set-head ${remote} --auto\` in it`);
  const upstream = `${remote}/${def}`;
  const counts = git(p, ['rev-list', '--left-right', '--count', `${localRef(p, def)}...${upstream}`]);
  if (counts.code !== 0) throw new Error(`cannot compare ${tilde(p)} with ${upstream}: ${lastLine(counts.err)}`);
  const [ahead, behind] = counts.out.trim().split(/\s+/).map(Number);
  if (!behind) return log(`ok   ${label}: up to date with ${upstream}`);
  const branch = git(p, ['symbolic-ref', '--quiet', '--short', 'HEAD']).out.trim();
  if (branch !== def) {
    return add('attention', `${key}:branch`, `${label}: ${upstream} has ${behind} new commit(s), but it is on ${branch || 'a detached HEAD'}, not ${def}; not pulled`);
  }
  if (ahead) {
    return add('attention', `${key}:diverged`, `${label}: diverged from ${upstream} (${ahead} local, ${behind} upstream commit(s)); not pulled; ${mergePreview(p, upstream)}`, {
      explain: true,
      evidence: divergence(p, upstream),
    });
  }
  const dirty = dirtyPaths(p, ignoreDirty, false);
  if (dirty.length) {
    return add('attention', `${key}:dirty`, `${label}: ${behind} upstream commit(s) waiting, but it has uncommitted changes (${sample(dirty)}); not pulled`);
  }
  if (dryRun) return add('changed', `${key}:pulled`, `${label}: would fast-forward ${behind} commit(s) from ${upstream}`);
  const m = git(p, ['merge', '--ff-only', '--quiet', upstream], 120);
  if (m.code !== 0) return add('failed', `${key}:merge`, `${label}: fast-forward failed: ${clip(lastLine(m.err))}`);
  add('changed', `${key}:pulled`, `${label}: fast-forwarded ${behind} commit(s) from ${upstream}`);
}

// Watched only: read-only probes (ls-remote, rev-parse, cat-file, merge-base), no fetch, so
// a repo another tool owns is never changed. It is reported when its remote has moved on.
function watch(entry) {
  const { path: p, remote } = repoEntry(entry);
  const label = `repo ${tilde(p)}`;
  const key = `watch:${p}`;
  if (!isRepo(p)) return add('failed', `${key}:missing`, `${label}: not a git repository`);
  const branch = defaultBranch(p, remote) || git(p, ['symbolic-ref', '--quiet', '--short', 'HEAD']).out.trim();
  if (!branch) return add('attention', `${key}:branch`, `${label}: no default branch known; cannot tell whether it is behind`);
  const r = retry(() => git(p, ['ls-remote', remote, `refs/heads/${branch}`], 60));
  if (r.code !== 0) return add('failed', `${key}:remote`, `${label}: ${remote} did not answer (${exitText(r)}): ${clip(lastLine(r.err))}`, { net: true });
  netOk += 1;
  const sha = r.out.trim().split(/\s+/)[0];
  if (!sha) return add('attention', `${key}:no-branch`, `${label}: ${remote} has no branch ${branch}`);
  const ref = localRef(p, branch);
  const local = git(p, ['rev-parse', ref]).out.trim();
  const has = sha === local || (git(p, ['cat-file', '-e', `${sha}^{commit}`]).code === 0 && git(p, ['merge-base', '--is-ancestor', sha, ref]).code === 0);
  if (has) return log(`ok   ${label}: current with ${remote}/${branch}`);
  add('attention', `${key}:behind`, `${label}: behind ${remote}/${branch} (now at ${sha.slice(0, 7)}); watched only, so update it with its own tool`);
}

// ---------------------------------------------------------------- the vault

function countFiles(dir, cap = 100_000) {
  let n = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (n >= cap || e.name.startsWith('.')) continue;
      if (e.isDirectory()) walk(path.join(d, e.name));
      else if (e.isFile()) n += 1;
    }
  };
  walk(dir);
  return n;
}

// The vault's own ingest (or its own daily script: `run` decides), with RAW_DIR passed
// explicitly so the schedule never depends on a shell profile. A raw folder that is missing or empty is a failure, never a quiet "nothing
// new": an ingest pointed at the wrong folder reads nothing and says so politely.
function vault(v) {
  const vp = expandHome(v.path);
  if (!fs.existsSync(vp)) return add('failed', 'vault:missing', `vault: ${tilde(vp)} does not exist`);
  if (!v.dryRun || !v.run) return add('failed', 'vault:config', 'vault: needs both a dryRun and a run command');
  if (!v.rawDir) return add('failed', 'vault:raw-unset', 'vault: rawDir is not set, so there is no raw folder to check ingest against');
  const raw = expandHome(v.rawDir);
  let files;
  try {
    files = countFiles(raw);
  } catch {
    return add('failed', 'vault:raw-missing', `vault: raw folder ${tilde(raw)} does not exist, so ingest would read nothing`);
  }
  if (!files) return add('failed', 'vault:raw-empty', `vault: raw folder ${tilde(raw)} has no files, so ingest would read nothing (wrong folder?)`);

  const env = { RAW_DIR: raw, VAULT_PATH: vp, ...expandEnv(v.env) };
  const limit = Number(v.limit) || 50;
  // The vault's jobs share one lock (<vault>/.ingest/lock), and timers that missed their time all
  // start together after a wake-up. A busy vault is asked again every lockPollSec (30) seconds
  // for at most lockWaitSec (600); one that stays busy is counted in run() instead of reported.
  const busy = (r) => r.code !== 0 && /holds the lock/i.test(r.out + r.err);
  // A --dry-run you started by hand does not sit through the wait.
  const lockWaitMs = dryRun ? 0 : (v.lockWaitSec === undefined ? 600 : Number(v.lockWaitSec)) * 1000;
  const pollMs = (Number(v.lockPollSec) || 30) * 1000;
  const began = Date.now();
  let d = sh(v.dryRun, { cwd: vp, env, timeoutSec: 600 });
  const wasBusy = busy(d);
  while (busy(d) && Date.now() - began < lockWaitMs) {
    sleep(Math.min(pollMs, lockWaitMs - (Date.now() - began)));
    d = sh(v.dryRun, { cwd: vp, env, timeoutSec: 600 });
  }
  const text = d.out + d.err;
  if (busy(d)) {
    vaultBusy = true;
    return log(`busy vault: another vault job held its lock for the whole ${Math.round(lockWaitMs / 1000)}s wait; ingest is checked again next run`);
  }
  if (wasBusy) log(`vault: another vault job held its lock; it was free after ${Math.round((Date.now() - began) / 1000)}s`);
  if (d.code !== 0) return add('failed', 'vault:dry-run', `vault: ingest dry run failed (${exitText(d)}): ${clip(errorLine(text))}`);
  const pending = (text.match(/^would (?:ingest|update|retry)\b/gm) || []).length;
  if (!pending) return log(`ok   vault: ${files} raw file(s) in ${tilde(raw)}, nothing new to ingest`);

  const batch = Math.min(pending, limit);
  const more = pending > batch ? `; ${pending - batch} more wait for the next run` : '';
  if (dryRun) return add('changed', 'vault:ingest', `vault: would ingest ${batch} of ${pending} new raw file(s)${more}`);
  if (v.requireClean !== false && isRepo(vp)) {
    const dirty = dirtyPaths(vp, v.ignoreDirty || [], true);
    if (dirty.length) {
      return add('attention', 'vault:dirty', `vault: ${pending} new raw file(s) waiting, but the vault has uncommitted changes (${sample(dirty)}); ingest runs once they are committed or discarded`);
    }
  }
  // The run command is stopped at timeoutMin. INGEST_DEADLINE (Unix seconds) comes earlier, by
  // a tenth of the time or 10 minutes at most, so an ingest that honours it (the template's
  // bin/ingest.mjs does) stops starting files in time and the command's own last steps still run.
  const timeoutSec = (Number(v.timeoutMin) || 120) * 60;
  const deadline = Math.floor(Date.now() / 1000 + timeoutSec - Math.min(600, timeoutSec / 10));
  const ranFrom = Date.now();
  const r = sh(String(v.run).split('{limit}').join(String(limit)), { cwd: vp, env: { INGEST_DEADLINE: String(deadline), ...env }, timeoutSec });
  const out = r.out + r.err;
  const runs = (out.match(/^ingest(?:ing:| \()/gm) || []).length;
  modelCalls.ingest += runs;
  // The whole run output stays next to the reports: the report quotes one line, this has the rest.
  const runLog = path.join(FILES.reports, 'vault-run-latest.log');
  try {
    fs.mkdirSync(FILES.reports, { recursive: true });
    fs.writeFileSync(runLog, out);
  } catch (err) {
    log(`note vault run output: ${err.message}`);
  }
  if (r.code === 'timeout') {
    return add('failed', 'vault:ingest', `vault: ingest was stopped at its ${timeoutSec / 60}-minute limit after ${runs} file(s), so anything the run command does after the ingest (such as a commit or push) did not run; lower vault.limit or raise vault.timeoutMin. Last line: ${clip(lastLine(out))}`);
  }
  if (r.code !== 0) return add('failed', 'vault:ingest', `vault: ingest failed (${exitText(r)}): ${clip(errorLine(out))}`);
  const atDeadline = /^ingest: stopped at the deadline/m.test(out);
  // A stop the ingest chose itself: the vault's quota gate held it, or its time budget ended.
  const stop = out.match(/^ingest: stopped at the (quota gate|time budget)\b.*$/m);
  const stopWhy = stop && stop[1];
  const left = atDeadline ? `; it stopped at its time limit and ${pending - runs} more wait for the next run` : stopWhy ? `; it stopped at the ${stopWhy} and ${pending - runs} more wait for the next run` : more;
  // Two failure formats: `<x> failed on: <file>` (bin/ingest.mjs) and `ingest: FAILED <file>: <reason>` (the vault's bash bin/ingest, on stderr).
  const failedOn = [...out.matchAll(/^(?:\S+ failed on:\s*(.+)|ingest: FAILED (.+?): .*)$/gm)].map((m) => (m[1] || m[2]).trim());
  // A failure may print no "ingesting:" line of its own, so a failed file still counts as an attempt.
  const attempts = Math.max(runs, failedOn.length);
  const ok = Math.max(0, attempts - failedOn.length);
  // A run where every attempt failed ingested nothing: that is a failed run, not a changed one.
  if (attempts > 0 && ok === 0) {
    return add('failed', 'vault:ingest-all-failed', `vault: every ingest attempt failed (${attempts} of ${attempts}), so nothing was ingested (${sample(failedOn)}); check that the vault's agent command runs, then retry with --retry-failed`);
  }
  // The run command ended well but read no file, though files waited: its time went to something
  // before the ingest (a long sort, a wait). That needs a look, it is not a change.
  if (attempts === 0 && batch > 0 && stop) {
    // An expected skip, not a problem: quote the stop line and, before it, the gate's reason.
    const before = out.slice(0, stop.index).split('\n').reverse().find((l) => /^quota-gate: /.test(l));
    const why = [before, stop[0]].filter(Boolean).map((l) => clip(l.trim(), 200)).join('. ');
    notes.push(`vault: ingest stopped on purpose, ${pending} raw file(s) wait for the next run. ${why}. Full run output: ${tilde(runLog)}`);
    return;
  }
  if (attempts === 0 && batch > 0) {
    return add('attention', 'vault:ingest-none', `vault: the run command ended without an error after ${Math.round((Date.now() - ranFrom) / 60000)} minute(s) but ingested none of the ${pending} waiting raw file(s); see what it spent its time on (full output: ${tilde(runLog)}). Last line: ${clip(lastLine(out))}`);
  }
  add('changed', 'vault:ingest', `vault: ingested ${failedOn.length ? `${ok} of ${attempts}` : runs} new raw file(s) with the vault's own agent${left}`);
  for (const f of failedOn) {
    add('attention', `vault:ingest-failed:${f}`, `vault: ingest could not process ${f}; it is ledgered as failed (retry with --retry-failed)`);
  }
}

// Read-only vault checks: a stuck pipeline run and lint problems. A vault without
// bin/status or bin/lint skips that check.
function vaultHealth(v) {
  const vp = expandHome(v.path);
  if (fs.existsSync(path.join(vp, 'bin', 'status'))) {
    const st = sh('bin/status', { cwd: vp, timeoutSec: 30 });
    if (st.code !== 0) add('attention', 'vault:stuck', `vault: ${clip(lastLine(st.out + st.err))}`);
  }
  if (fs.existsSync(path.join(vp, 'bin', 'lint'))) {
    const l = sh('bin/lint', { cwd: vp, timeoutSec: 300 });
    if (l.code !== 0) add('attention', 'vault:lint', `vault: lint found problems: ${clip(lastLine(l.out + l.err))}`);
  }
}

// ---------------------------------------------------------------- vault use and stale sources

function walkFiles(dir, visit) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, visit);
    else if (e.isFile()) visit(p);
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// How many agent sessions of the last 7 days made a tool call that names the vault. It reads the
// local Claude session logs and keeps only two counts: nothing from a session is copied anywhere.
function vaultUse(v) {
  const logs = expandHome(v.sessionLogs || path.join(os.homedir(), '.claude', 'projects'));
  const vp = expandHome(v.path);
  const since = Date.now() - 7 * 24 * HOUR;
  // The logs are JSON, where a Windows path has its backslashes doubled, so both spellings are looked for.
  const spellings = [...new Set([vp, tilde(vp)].flatMap((p) => [p, JSON.stringify(p).slice(1, -1)]))];
  const named = new RegExp(`(?:${spellings.map(escapeRe).join('|')})(?![\\w-])`);
  let sessions = 0;
  let used = 0;
  try {
    walkFiles(logs, (file) => {
      if (!file.endsWith('.jsonl')) return;
      try {
        if (fs.statSync(file).mtimeMs < since) return;
        sessions += 1;
        const text = fs.readFileSync(file, 'utf8');
        if (named.test(text) && text.split('\n').some((l) => l.includes('"tool_use"') && named.test(l))) used += 1;
      } catch {
        // an unreadable log is not counted
      }
    });
  } catch {
    // no log folder
  }
  notes.push(sessions ? `vault use: ${used} of ${sessions} agent sessions in the last 7 days` : `vault use: no agent session logs found in ${tilde(logs)} for the last 7 days`);
}

// The sources people export by hand (mail as .eml, a bookmarks export) go quiet without a sound.
const SOURCES = [
  { name: 'email', what: '.eml file', match: /\.eml$/i, action: 'export a fresh copy of your mail into that folder' },
  { name: 'bookmarks', what: 'bookmarks export', match: /^bookmarks.*\.html$/i, action: 'export your bookmarks again into that folder' },
];

function staleSources(v) {
  if (!v.rawDir) return;
  const raw = expandHome(v.rawDir);
  const days = Number(v.staleSourceDays) || 14;
  for (const s of SOURCES) {
    let newest = 0;
    walkFiles(raw, (file) => {
      if (s.match.test(path.basename(file))) newest = Math.max(newest, fs.statSync(file).mtimeMs);
    });
    const age = Math.floor((Date.now() - newest) / (24 * HOUR));
    if (newest && age > days) {
      add('attention', `source:stale:${s.name}`, `${s.name}: the newest ${s.what} in ${tilde(raw)} is ${age} days old (${stamp(newest).slice(0, 10)}); ${s.action}`);
    }
  }
}

// These two are extras: a failure to read them is logged, never a failed run.
function soft(name, fn) {
  try {
    fn();
  } catch (err) {
    log(`note ${name}: ${err.message}`);
  }
}

function expandEnv(env = {}) {
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, /^~[\\/]/.test(String(v)) ? expandHome(v) : String(v)]));
}

// ---------------------------------------------------------------- review pages

// Read-only: pages the user answered whose answer no agent has collected yet. This step never
// polls, because a poll takes the answer away from the agent that made the page.
// With the answered-pages check installed (`check`, written by the preferences module), it reads
// Lavish's state file, which also covers pages ended with Send & End. Without it, `lavish-axi`
// lists the pages that are not ended as rows `file,status,url,pending,listener`.
function reviewPages(spec) {
  const check = spec.check && expandHome(spec.check);
  let answered;
  if (check && fs.existsSync(check)) {
    const r = sh(`"${process.execPath}" "${check}" --json --days ${Number(spec.days) || 14}`, { timeoutSec: 30 });
    if (r.code !== 0) throw new Error(`could not read the pages: ${exitText(r)}`);
    answered = JSON.parse(r.out).filter((p) => p.state === 'answered').map((p) => p.file);
  } else {
    const r = sh(spec.run || 'lavish-axi', { timeoutSec: 30 });
    if (r.code !== 0) throw new Error(`could not list the pages: ${exitText(r)}`);
    answered = lines(r.out).map((line) => /^(.+?),(open|feedback),"?https?:[^",]*"?,([1-9]\d*),[^,]*$/.exec(line)).filter(Boolean).map((m) => m[1]);
  }
  if (!answered.length) return;
  add('attention', 'review:answered', `review pages: ${answered.length} answered and not collected (the agent that made each page collects its answer): ${sample(answered)}`, { track: 'text' });
}

// ---------------------------------------------------------------- backlogs

// Read-only: open items in a Firstmate backlog (the tasks-axi format) whose hold date has passed.
// A standing item such as the weekly improvement pass comes back only by its hold date, and
// nothing runs it when that date passes unnoticed.
function backlog(file) {
  const target = expandHome(file);
  if (!fs.existsSync(target)) return log(`note backlog: ${tilde(target)} not found`);
  const today = stamp(Date.now()).slice(0, 10);
  for (const line of fs.readFileSync(target, 'utf8').split('\n')) {
    const m = /^- \[ \] (\S+) - .*\(hold-until: (\d{4}-\d\d-\d\d)\)/.exec(line);
    if (m && m[2] < today) {
      add('attention', `backlog:${target}:${m[1]}`, `backlog: ${m[1]} in ${tilde(target)} was held until ${m[2]}, a date that has passed; run it or hold it again`);
    }
  }
}

// ---------------------------------------------------------------- second-mate homes

// Read-only: registered second-mate homes with no config/brief-include.md, so their workers miss
// the standing rules. The installer writes that file, so a home created after the last install has
// none until someone looks. The registry is read on every run, from beside the main home's
// backlog, and only when the main home has the file itself.
function mateBriefs(backlogFile) {
  const home = path.dirname(path.dirname(expandHome(backlogFile)));
  const include = path.join('config', 'brief-include.md');
  const registry = path.join(home, 'data', 'secondmates.md');
  if (!fs.existsSync(registry) || !fs.existsSync(path.join(home, include))) return;
  for (const line of fs.readFileSync(registry, 'utf8').split('\n')) {
    const mate = line.startsWith('- ') && !/\(host:/.test(line) && /\(home: ([^;)]+)[;)]/.exec(line)?.[1].trim();
    if (!mate || fs.existsSync(path.join(mate, include))) continue;
    add('attention', `brief:${mate}`, `second-mate home without worker rules: ${tilde(path.join(mate, include))} is missing; re-run the installer's preferences module with this home in FIRSTMATE_MATE_HOMES`);
  }
}

// ---------------------------------------------------------------- commands and versions

// A command that prints nothing when all is well and one line per finding when not, such as
// a tool-update check. Its output is reported again only when it changes.
// Infinitary keeps one sealed record per secret under values/, in its Secrets folder or, after a
// restore, under recovered/<id>/. Adding, replacing or removing one changes that folder. Its use
// history changes on every use and says nothing about what a backup holds. Only names and times
// are read, never a record.
function secretsChanged(store) {
  const listed = (dir) => {
    try {
      return fs.readdirSync(dir);
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  };
  const recovered = path.join(store, 'recovered');
  let count = 0;
  let newest = 0;
  for (const home of [store, ...listed(recovered).map((n) => path.join(recovered, n))]) {
    const values = path.join(home, 'values');
    const records = listed(values).filter((n) => n.endsWith('.json'));
    count += records.length;
    if (!fs.existsSync(values)) continue;
    for (const f of [values, ...records.map((n) => path.join(values, n))]) newest = Math.max(newest, fs.statSync(f).mtimeMs);
  }
  return { count, newest };
}

function secretsBackup(spec) {
  const { count, newest } = secretsChanged(expandHome(spec.store));
  const dir = expandHome(spec.export);
  const saved = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((n) => n.endsWith('.infinitary-recovery'))
    .map((n) => fs.statSync(path.join(dir, n)).mtimeMs);
  const last = Math.max(0, ...saved);
  const how = `save one into ${tilde(dir)} (Infinitary: Secrets, Access, history & recovery, Backup and restore)`;
  if (!saved.length) {
    // With no secret kept there is nothing a backup file could hold.
    if (count) add('attention', 'secrets:backup', `Secrets backup: there is none, so your ${count} Infinitary secret(s) cannot be restored; ${how}`, { track: 'text' });
  } else if (newest > last) {
    add('attention', 'secrets:backup', `Secrets backup: saved ${stamp(last)}, before the last change to your Secrets (${stamp(newest)}); ${how}`, { track: 'text' });
  }
}

function command(c) {
  if (dryRun) return log(`dry  ${c.name}: would run ${c.run}`);
  const r = sh(c.run, { cwd: c.cwd ? expandHome(c.cwd) : undefined, env: expandEnv(c.env), timeoutSec: Number(c.timeoutSec) || 300 });
  if (r.code !== 0) {
    // A command may or may not use the network, so only a failure that says so joins a network-down line.
    const text = `${c.name}: ${exitText(r)}: ${clip(lastLine(r.err || r.out))}`;
    return add('failed', `cmd:${c.name}:failed`, text, { net: NET_ERROR.test(text) });
  }
  const prefix = `${c.name}:`.toLowerCase();
  const out = lines(r.out)
    .map((l) => (l.toLowerCase().startsWith(prefix) ? l.slice(prefix.length).trim() : l))
    .join('; ');
  if (!out) return log(`ok   ${c.name}: nothing to report`);
  add('attention', `cmd:${c.name}`, `${c.name}: ${clip(out, 600)}`, { track: 'text' });
}

// A version source's `file` is one path, or a list tried in order: the first that exists is read.
const fileCandidates = (src) => [].concat(src.file).map(expandHome);

function sourceFile(src) {
  const paths = fileCandidates(src);
  const found = paths.find((p) => fs.existsSync(p));
  if (!found) throw new Error(`no file to read, tried ${paths.map(tilde).join(', ')}`);
  return found;
}

function readVersions(src) {
  if (!src?.pattern) throw new Error('each version source needs a pattern');
  let text;
  if (src.file) text = fs.readFileSync(sourceFile(src), 'utf8');
  else if (src.dir) text = fs.readdirSync(expandHome(src.dir)).join('\n');
  else if (src.command) {
    const r = sh(src.command, { timeoutSec: 60 });
    if (r.code !== 0) throw new Error(`\`${src.command}\` ${exitText(r)}`);
    text = r.out;
  } else throw new Error('each version source needs a file, dir or command');
  return [...text.matchAll(new RegExp(src.pattern, 'gm'))].map((m) => m[1] ?? m[0]);
}

function cmpVersion(a, b) {
  const pa = a.split(/\D+/).filter(Boolean).map(Number);
  const pb = b.split(/\D+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

const where = (src) => {
  if (src.file) return tilde(fileCandidates(src).find((p) => fs.existsSync(p)) ?? fileCandidates(src)[0]);
  return src.dir ? tilde(expandHome(src.dir)) : `\`${src.command}\``;
};

function head(file) {
  try {
    return clip(fs.readFileSync(expandHome(file), 'utf8'), EVIDENCE_CAP);
  } catch {
    return undefined;
  }
}

// The version you have on record (a note, a lock file, a README) against the folder or repo
// that holds the thing itself. The highest version each side mentions is compared.
function version(v) {
  const rec = readVersions(v.recorded).sort(cmpVersion).at(-1);
  const act = readVersions(v.actual).sort(cmpVersion).at(-1);
  if (!rec) return add('failed', `version:${v.name}:recorded`, `${v.name}: no version matching /${v.recorded.pattern}/ in ${where(v.recorded)}`);
  if (!act) return add('failed', `version:${v.name}:actual`, `${v.name}: no version matching /${v.actual.pattern}/ in ${where(v.actual)}`);
  if (cmpVersion(rec, act) === 0) return log(`ok   ${v.name}: ${rec} on record and in ${where(v.actual)}`);
  add('attention', `version:${v.name}:${rec}:${act}`, `${v.name}: ${rec} on record in ${where(v.recorded)}, but ${where(v.actual)} holds ${act}`, {
    explain: true,
    evidence: v.evidence ? head(v.evidence) : undefined,
  });
}

// ---------------------------------------------------------------- task surfaces (read only)

function expectedLists(spec) {
  if (Array.isArray(spec)) return spec.map((x) => (typeof x === 'object' ? { id: String(x.id), name: x.name } : { id: String(x) }));
  if (!spec?.file) throw new Error('clickup.lists must be a list of ids or { "file": ..., "key": ... }');
  const data = JSON.parse(fs.readFileSync(expandHome(spec.file), 'utf8'));
  const node = spec.key ? spec.key.split('.').reduce((o, k) => o?.[k], data) : data;
  if (!node || typeof node !== 'object') throw new Error(`${tilde(expandHome(spec.file))} has no "${spec.key}"`);
  return (Array.isArray(node) ? node : Object.values(node)).map((x) => (typeof x === 'object' ? { id: String(x.id), name: x.name } : { id: String(x) }));
}

// clickup-axi prints `lists[N]{id,name,folder}:` followed by one indented row per list.
function parseClickupLists(out) {
  const live = new Map();
  let inTable = false;
  for (const line of out.split(/\r?\n/)) {
    if (/^lists\[\d+\]/.test(line)) inTable = true;
    else if (!/^\s/.test(line)) inTable = false;
    else if (inTable) {
      const m = line.match(/^\s+"?(\d+)"?,(.*),([^,]*)$/);
      if (m) live.set(m[1], `${m[3] === '(folderless)' ? '' : `${m[3].replace(/^"|"$/g, '')} / `}${m[2].replace(/^"|"$/g, '')}`);
    }
  }
  return live;
}

function clickup(c) {
  const expected = expectedLists(c.lists);
  // A scheduled run does not see your shell profile, so the workspace is passed explicitly.
  const env = c.workspace ? { CLICKUP_AXI_WORKSPACE: String(c.workspace) } : {};
  const r = retry(() => sh(`${c.command || 'clickup-axi'} lists --space "${c.space}"`, { env, timeoutSec: 120 }));
  if (r.code !== 0) return add('failed', 'clickup:read', `clickup: could not read the lists of space ${c.space} (${exitText(r)}): ${clip(lastLine(r.err || r.out))}`, { net: true });
  netOk += 1;
  const live = parseClickupLists(r.out);
  if (!live.size) return add('failed', 'clickup:parse', `clickup: read no list from space ${c.space}; is the space right, and did clickup-axi's output change?`);
  const source = c.lists.file ? ` in ${tilde(expandHome(c.lists.file))}` : '';
  const evidence = `Expected lists${source}:\n${expected.map((e) => `${e.id} ${e.name || ''}`).join('\n')}\n\nActive lists now:\n${[...live].map(([id, n]) => `${id} ${n}`).join('\n')}`;
  const missing = expected.filter((e) => !live.has(e.id));
  const extra = [...live.keys()].filter((id) => !expected.some((e) => e.id === id));
  for (const e of missing) {
    add('attention', `clickup:missing:${e.id}`, `clickup: expected list ${e.id}${e.name ? ` (${e.name})` : ''} is no longer active in space ${c.space}`, { explain: true, evidence });
  }
  for (const id of extra) {
    add('attention', `clickup:extra:${id}`, `clickup: list ${id} (${live.get(id)}) is active in space ${c.space} but not expected${source}`, { explain: true, evidence });
  }
  if (!missing.length && !extra.length) log(`ok   clickup: the ${expected.length} expected list(s) are the active lists of space ${c.space}`);
}

function ticktick(t) {
  if (!t.command) return add('failed', 'ticktick:config', 'ticktick: no read command configured (ticktick.command)');
  if (t.authCommand) {
    const a = retry(() => sh(t.authCommand, { timeoutSec: 60 }));
    if (a.code !== 0 || /not signed in|not authenticated|unauthenticated|expired/i.test(a.out)) {
      const why = clip(lastLine(a.out + a.err));
      // A sign-in check that could not reach its server says nothing about the sign-in.
      if (a.code !== 0 && NET_ERROR.test(why)) return add('failed', 'ticktick:auth-net', `ticktick: the sign-in check could not reach its server (${exitText(a)}): ${why}`, { net: true });
      return add('attention', 'ticktick:auth', `ticktick: not signed in (\`${t.authCommand}\`: ${why}); sign in once and it is read without prompts again`);
    }
    const secs = Number((a.out.match(/expires\s+(?:in\s+)?(\d+)\s*s/i) || [])[1]);
    if (secs && secs < 14 * 86_400) add('attention', 'ticktick:expiring', `ticktick: the sign-in expires in ${Math.floor(secs / 86_400)} day(s); renew it before then`);
  }
  const r = retry(() => sh(t.command, { timeoutSec: 120 }));
  if (r.code !== 0) return add('failed', 'ticktick:read', `ticktick: read failed (${exitText(r)}): ${clip(lastLine(r.err || r.out))}`, { net: true });
  netOk += 1;
  let names;
  try {
    const data = JSON.parse(r.out);
    names = (Array.isArray(data) ? data : data.projects || []).map((p) => p.name).filter(Boolean);
  } catch {
    return add('failed', 'ticktick:parse', 'ticktick: the read command did not print a JSON list of objects with a "name"');
  }
  const want = (t.lists || []).map(String);
  const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const evidence = `Expected lists:\n${want.join('\n')}\n\nLists now:\n${names.join('\n')}`;
  const missing = want.filter((w) => !names.some((n) => same(n, w)));
  const extra = names.filter((n) => !want.some((w) => same(w, n)));
  for (const w of missing) add('attention', `ticktick:missing:${w.toLowerCase()}`, `ticktick: expected list "${w}" is missing`, { explain: true, evidence });
  for (const n of extra) add('attention', `ticktick:extra:${n.toLowerCase()}`, `ticktick: list "${n}" is not one you expect`, { explain: true, evidence });
  if (!missing.length && !extra.length) log(`ok   ticktick: the ${want.length} expected list(s) are all there`);
}

// ---------------------------------------------------------------- the one bounded model call

function explain(model, item) {
  const prompt = [
    'A daily alignment check found one item it could not settle mechanically.',
    'In at most three short lines of plain text (no markdown), say what most likely happened and the one next step for the owner.',
    'Use only the evidence below; if it is not enough, say what to look at.',
    '',
    `Item: ${item.text}`,
    '',
    'Evidence:',
    clip(item.evidence || '(none)', EVIDENCE_CAP),
  ].join('\n');
  modelCalls.explain += 1;
  const r = sh(model.command, { input: prompt, timeoutSec: Number(model.timeoutSec) || 180 });
  if (r.code !== 0) return `(model call failed: ${exitText(r)})`;
  return lines(r.out.replace(/\*\*|__|^#+\s*/gm, '')).slice(0, 3).join(' / ') || '(model gave no answer)';
}

// ---------------------------------------------------------------- report and delivery

function report(startedAt, networkDown) {
  const by = (level) => items.filter((i) => i.level === level);
  const [failed, changed, attention] = [by('failed'), by('changed'), by('attention')];
  const calls = modelCalls.explain + modelCalls.ingest;
  const callText = calls
    ? `model calls: ${[modelCalls.explain && `${modelCalls.explain} to explain drift`, modelCalls.ingest && `${modelCalls.ingest} by the vault ingest`].filter(Boolean).join(', ')}`
    : 'no model calls';
  const when = stamp(startedAt);
  if (!items.length && !networkDown) return [`daily-sync ${when}: all quiet (${checks} check(s), ${callText})`, ...notes].join('\n');
  const counts = [networkDown && 'network was down', failed.length && `${failed.length} failed`, changed.length && `${changed.length} changed`, attention.length && `${attention.length} need you`];
  const section = (title, list) =>
    list.length ? [`${title}:`, ...list.map((i) => `- ${i.still ? '(still) ' : ''}${i.text}${i.model ? `\n  model: ${i.model}` : ''}`)] : [];
  return [
    `${failed.length ? 'FAILED ' : ''}daily-sync ${when}: ${counts.filter(Boolean).join(', ')} (${callText})`,
    ...(networkDown ? [networkDown] : []),
    ...section('Failed', failed),
    ...section('Changed', changed),
    ...section('Needs you', attention),
    ...notes,
    `Log: ${tilde(FILES.log)}`,
  ].join('\n');
}

function saveReport(text, startedAt, keep) {
  fs.mkdirSync(FILES.reports, { recursive: true });
  const d = new Date(startedAt);
  const file = path.join(FILES.reports, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.md`);
  fs.writeFileSync(file, `${text}\n`);
  fs.writeFileSync(path.join(FILES.reports, 'latest.md'), `${text}\n`);
  const old = fs.readdirSync(FILES.reports).filter((f) => /^\d{4}-\d\d-\d\d-\d{4}\.md$/.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - keep))) fs.rmSync(path.join(FILES.reports, f), { force: true });
  return file;
}

// ---------------------------------------------------------------- the run

function takeLock() {
  try {
    fs.writeFileSync(FILES.lock, JSON.stringify({ pid: process.pid, startedAt: Date.now() }), { flag: 'wx' });
    return { taken: true };
  } catch {
    const held = readJson(FILES.lock, {});
    const age = Date.now() - (held.startedAt || fs.statSync(FILES.lock).mtimeMs);
    if (held.pid && alive(held.pid) && age < LOCK_STALE_HOURS * HOUR) return { taken: false, held };
    fs.rmSync(FILES.lock, { force: true });
    const again = takeLock();
    return { ...again, unfinished: held };
  }
}

function run() {
  const startedAt = Date.now();
  const config = readJson(configFile, null);
  const state = readJson(FILES.state, {});
  if (!config) {
    log(`FAILED daily-sync: ${tilde(configFile)} is missing or not valid JSON`);
    if (!dryRun && fs.existsSync(BASE)) writeJson(FILES.state, { ...state, lastRun: { at: startedAt, failed: 1, error: 'config unreadable' } });
    return 2;
  }
  if (fs.existsSync(FILES.off)) {
    log('skipped: paused (an "off" file is next to config.json)');
    if (!dryRun) writeJson(FILES.state, { ...state, paused: true });
    return 0;
  }

  // The catch-up run: the morning run already succeeded today, so there is nothing to catch up.
  if (flag('--catch-up') && state.lastSuccess && stamp(state.lastSuccess).slice(0, 10) === stamp(Date.now()).slice(0, 10)) {
    log(`skipped: catch-up not needed, a run succeeded today at ${stamp(state.lastSuccess).slice(11)}`);
    return 0;
  }

  let lock = { taken: true };
  if (!dryRun) {
    lock = takeLock();
    if (!lock.taken) {
      log(`skipped: another run is in progress (pid ${lock.held.pid})`);
      return 0;
    }
  }
  log(`start${dryRun ? ' (dry run)' : ''}: ${tilde(configFile)}`);

  if (config.retryWaitSec !== undefined) retryWaitMs = Number(config.retryWaitSec) * 1000;

  // The runs before this one: never finished, or none succeeded for too long.
  const staleHours = Number(config.staleHours) || 26;
  if (lock.unfinished) {
    const since = lock.unfinished.startedAt ? stamp(lock.unfinished.startedAt) : 'at an unknown time';
    add('failed', 'run:unfinished', `the previous run (started ${since}) never finished; see ${tilde(FILES.log)}`, { run: true });
  }
  if (state.lastSuccess && !state.paused && startedAt - state.lastSuccess > staleHours * HOUR) {
    const hours = Math.round((startedAt - state.lastSuccess) / HOUR);
    // A notice, not a failed step: this run's own checks decide whether it is FAILED, and a pass records the success.
    const why = state.lastRun?.networkDown ? 'the network was down at the last run' : 'the schedule missed runs (machine off, timer stopped) or they failed';
    add('attention', 'run:stale', `no successful run since ${stamp(state.lastSuccess)} (${hours}h ago): ${why}`);
  }

  waitForNetwork(config);
  clockNote(config);

  for (const r of config.pull || []) check('pull', () => pull(r));
  for (const r of config.watch || []) check('watch', () => watch(r));
  if (config.vault) check('vault', () => vault(config.vault));
  if (config.vault) check('vault-health', () => vaultHealth(config.vault));
  if (config.vault) {
    soft('stale sources', () => staleSources(config.vault));
    soft('vault use', () => vaultUse(config.vault));
  }
  if (config.reviewPages) soft('review pages', () => reviewPages(config.reviewPages));
  if (config.secretsBackup) soft('secrets backup', () => secretsBackup(config.secretsBackup));
  for (const f of config.backlogs || []) soft('backlog', () => backlog(f));
  for (const f of config.backlogs || []) soft('second-mate homes', () => mateBriefs(f));
  for (const c of config.commands || []) check(c.name || 'command', () => command(c));
  for (const v of config.versions || []) check(v.name || 'version', () => version(v));
  if (config.clickup) check('clickup', () => clickup(config.clickup));
  if (config.ticktick) check('ticktick', () => ticktick(config.ticktick));
  const networkDown = foldNetworkFailures();

  // A vault that stays busy is only a log line and a note, until it has been busy for
  // BUSY_RUNS_NOTICE runs in a row.
  const busyRuns = vaultBusy ? (state.vaultBusy?.runs || 0) + 1 : 0;
  const busySince = vaultBusy ? state.vaultBusy?.since || startedAt : undefined;
  if (busyRuns >= BUSY_RUNS_NOTICE) {
    add('attention', 'vault:busy', `vault: another vault job has held its lock through the last ${busyRuns} runs (since ${stamp(busySince)}), so nothing was ingested; check which vault job is stuck`);
  } else if (vaultBusy) {
    notes.push(`vault: busy with another vault job for the whole wait; ingest is checked again next run (${busyRuns} busy run(s) in a row, reported at ${BUSY_RUNS_NOTICE})`);
  }

  // A FAILED report was sent last time, so say it is over, or it looks like it still is.
  if (state.lastRun?.failed && !items.some((i) => i.level === 'failed')) {
    add('changed', 'run:recovered', `recovered: the run at ${stamp(state.lastRun.at)} failed; this one did not`);
  }

  // Drift reported before is "still"; only new drift can reach a model, and only a few items.
  const previous = state.attention || {};
  const model = config.model || {};
  let budget = model.command ? Number(model.maxCalls ?? 3) : 0;
  for (const i of items.filter((x) => x.level === 'attention')) {
    const before = previous[i.key];
    i.still = Boolean(before) && (i.track !== 'text' || before.text === i.text);
    if (i.still || !i.explain || budget <= 0) continue;
    if (dryRun) {
      log(`dry  would ask the model about: ${i.text}`);
      continue;
    }
    budget -= 1;
    i.model = explain(model, i);
  }

  const text = report(startedAt, networkDown);
  const failed = items.filter((i) => i.level === 'failed');
  const attention = items.filter((i) => i.level === 'attention');
  const remindMs = (Number(config.remindDays) || 7) * 24 * HOUR;
  const due = attention.some((i) => i.still && startedAt - (previous[i.key]?.notified || 0) >= remindMs);
  const notify = failed.length > 0 || items.some((i) => i.level === 'changed') || attention.some((i) => !i.still) || due;
  log(`model calls: ${modelCalls.explain} to explain drift, ${modelCalls.ingest} by the vault ingest`);

  if (dryRun) {
    console.log(`\n${text}\n\n(dry run: ${notify ? 'this report would be sent' : 'nothing would be sent'}; no state was changed)`);
    return failed.length ? 1 : 0;
  }

  const reportFile = saveReport(text, startedAt, Number(config.keepReports) || 30);
  let notifyError = null;
  if (notify && config.notify) {
    const r = sh(config.notify, { input: `${text}\n`, timeoutSec: 60 });
    if (r.code !== 0) {
      notifyError = `\`${config.notify}\` ${exitText(r)}: ${clip(lastLine(r.err || r.out))}`;
      fs.appendFileSync(reportFile, `\nFAILED to deliver this report: ${notifyError}\n`);
    }
    log(notifyError ? `FAILED to deliver the report: ${notifyError}` : 'report delivered');
  } else {
    log(notify ? 'report written (no notify command configured)' : 'quiet: nothing to deliver');
  }

  const attentionState = {};
  for (const i of attention) {
    const before = previous[i.key];
    const notified = notify && !notifyError ? startedAt : before?.notified || 0;
    attentionState[i.key] = { text: i.text, since: before?.since || startedAt, notified };
  }
  const ownFailures = failed.filter((i) => !i.run).length;
  writeJson(FILES.state, {
    lastRun: { at: startedAt, finishedAt: Date.now(), failed: failed.length, report: reportFile, notifyError, ...(networkDown ? { networkDown: true } : {}) },
    lastSuccess: ownFailures || networkDown ? state.lastSuccess : startedAt,
    attention: attentionState,
    paused: false,
    ...(busyRuns ? { vaultBusy: { runs: busyRuns, since: busySince } } : {}),
  });
  fs.rmSync(FILES.lock, { force: true });
  log(`end: ${text.split('\n')[0]}`);
  return failed.length || notifyError ? 1 : 0;
}

// ---------------------------------------------------------------- the backup on its own

// The extra scheduled runs between two daily passes (`--backup`): only the backup command, with its
// own record, so they never count as the daily pass. What it prints is sent once, when it changes.
function backupOnly() {
  const config = readJson(configFile, null);
  if (!config) {
    log(`FAILED daily-sync backup: ${tilde(configFile)} is missing or not valid JSON`);
    return 2;
  }
  const c = (config.commands || []).find((x) => x.name === 'backup');
  if (fs.existsSync(FILES.off) || !c) {
    log(c ? 'backup skipped: paused (an "off" file is next to config.json)' : 'backup skipped: config.json has no backup command');
    return 0;
  }
  if (dryRun) {
    command(c);
    return 0;
  }
  waitForNetwork(config);
  const before = readJson(FILES.backup, {});
  const startedAt = Date.now();
  const r = sh(c.run, { env: expandEnv(c.env), timeoutSec: Number(c.timeoutSec) || 300 });
  const failed = r.code !== 0;
  const text = failed ? `backup: ${exitText(r)}: ${clip(lastLine(r.err || r.out))}` : clip(lines(r.out).join('; '), 600);
  let told = text === before.told ? before.told : '';
  if (text && !told) {
    const message = `${failed ? 'FAILED ' : ''}daily-sync ${stamp(startedAt)}: ${text}`;
    const sent = config.notify ? sh(config.notify, { input: `${message}\n`, timeoutSec: 60 }) : { code: 0 };
    if (sent.code === 0) told = text;
    else log(`FAILED to deliver the backup report: ${exitText(sent)}`);
  }
  writeJson(FILES.backup, { at: startedAt, failed, text, told });
  log(`backup: ${text || 'done'}`);
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------- release lines

// Date versions (YYYY.MM.DD, then .2, .3 for later merges that day) are git tags that the
// repos' release workflow puts on every merge to main. See scripts/release.mjs in the template.
const TAG_GLOB = '[0-9][0-9][0-9][0-9].[0-9][0-9].[0-9][0-9]*';
const RELEASES_TTL = HOUR;

function parseVersion(text) {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d+))?$/.exec(String(text).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : 1] : null;
}

function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 4; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** A clone's version: its newest date tag on the first-parent line, else its last commit's UTC date. */
function cloneVersion(dir) {
  const head = git(dir, ['log', '-1', '--format=%cI']);
  if (head.code !== 0 || !head.out.trim()) return null;
  const tag = git(dir, ['describe', '--tags', '--abbrev=0', '--first-parent', '--match', TAG_GLOB, 'HEAD']);
  if (tag.code === 0 && parseVersion(tag.out)) return tag.out.trim();
  const d = new Date(head.out.trim());
  return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}`;
}

/**
 * The date tags on GitHub for a clone's remote (upstream when it has one, as a fork does, else
 * origin), at most one network call an hour per repo; null when the remote cannot be read.
 */
function remoteTags(name, dir, cache) {
  const hit = cache[name];
  if (hit && hit.dir === dir && Date.now() - hit.at < RELEASES_TTL) return hit.tags;
  const remotes = lines(git(dir, ['remote']).out);
  const remote = remotes.includes('upstream') ? 'upstream' : remotes.includes('origin') ? 'origin' : null;
  let tags = null;
  if (remote) {
    // A session must never wait on an SSH passphrase or host-key prompt.
    process.env.GIT_SSH_COMMAND ||= 'ssh -o BatchMode=yes -o ConnectTimeout=5';
    const r = git(dir, ['ls-remote', '--tags', '--refs', remote], 8);
    if (r.code === 0) tags = lines(r.out).map((l) => l.split('refs/tags/')[1]).filter((t) => t && parseVersion(t));
  }
  cache[name] = { dir, at: Date.now(), tags };
  return tags;
}

/** One line comparing this machine's version with the newest one on GitHub. */
function releaseLine(name, machine, tags) {
  if (!machine) return `${name}: machine version not recorded yet; re-run the installer`;
  if (!tags) return `${name}: machine ${machine} (GitHub not reachable)`;
  if (!tags.length) return `${name}: machine ${machine} (GitHub has no version tags yet)`;
  const newest = tags.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b));
  const behind = tags.filter((t) => compareVersions(t, machine) > 0).length;
  if (behind) return `${name}: machine ${machine} < GitHub ${newest} (${behind} behind)`;
  if (compareVersions(machine, newest) > 0) return `${name}: machine ${machine} > GitHub ${newest} (ahead)`;
  return `${name}: machine ${machine} = GitHub ${newest} (up to date)`;
}

/** The setup line from the installer's record, and the dotfiles line when that clone exists. */
function releaseLines(config) {
  const where = config.releases;
  if (!where) return [];
  const cacheFile = path.join(BASE, 'releases.json');
  const cache = readJson(cacheFile, {});
  const out = [];
  if (where.setup) {
    const record = readJson(expandHome(where.setup), null);
    const clone = record?.clone && fs.existsSync(record.clone) ? record.clone : null;
    out.push(releaseLine('setup', record?.version, clone ? remoteTags('setup', clone, cache) : null));
  }
  if (where.dotfiles && fs.existsSync(expandHome(where.dotfiles))) {
    const dir = fs.realpathSync(expandHome(where.dotfiles));
    out.push(releaseLine('dotfiles', cloneVersion(dir), remoteTags('dotfiles', dir, cache)));
  }
  try {
    writeJson(cacheFile, cache);
  } catch {
    // a status line never fails over its cache
  }
  return out;
}

// For a session-start hook: the release lines, and a FAILED line only when the job needs you.
function status() {
  const config = readJson(configFile, {});
  try {
    for (const line of releaseLines(config)) console.log(line);
  } catch {
    // a broken version line must never hide the FAILED line below
  }
  if (fs.existsSync(FILES.off)) return 0;
  const state = readJson(FILES.state, null);
  const backup = readJson(FILES.backup, {});
  // A later daily pass runs the backup too, and its own line covers it.
  if (backup.failed && backup.at > (state?.lastRun?.at || 0)) console.log(`FAILED daily-sync: the backup run of ${stamp(backup.at)} failed; read ${tilde(FILES.log)}`);
  const staleMs = (Number(config.staleHours) || 26) * HOUR;
  const say = (line) => console.log(`FAILED daily-sync: ${line}`);
  if (!state?.lastRun) {
    let age = 0;
    try {
      age = Date.now() - fs.statSync(configFile).mtimeMs;
    } catch {
      return 0;
    }
    if (age > staleMs) say(`it has never run, though it was set up ${Math.round(age / HOUR)}h ago; check its schedule`);
    return 0;
  }
  const readIt = state.lastRun.report ? `; read ${tilde(state.lastRun.report)}` : '';
  if (state.lastRun.failed) say(`the last run (${stamp(state.lastRun.at)}) had ${state.lastRun.failed} failed step(s)${readIt}`);
  else if (state.lastRun.notifyError) say(`the last report could not be delivered (${state.lastRun.notifyError})${readIt}`);
  else if (Date.now() - (state.lastSuccess || 0) > staleMs) say(`no successful run since ${stamp(state.lastSuccess || state.lastRun.at)}; check its schedule`);
  return 0;
}

let code;
try {
  code = flag('--status') ? status() : flag('--backup') ? backupOnly() : run();
} catch (err) {
  // Something this script did not expect: still loud, still in the log and the state.
  const line = `FAILED daily-sync: ${err.stack || err.message}`;
  console.error(line);
  if (!dryRun && !flag('--status')) {
    try {
      fs.appendFileSync(FILES.log, `${new Date().toISOString()} ${line}\n`);
      const state = readJson(FILES.state, {});
      writeJson(FILES.state, { ...state, lastRun: { at: Date.now(), failed: 1, error: err.message } });
      const config = readJson(configFile, {});
      if (config.notify) sh(config.notify, { input: `FAILED daily-sync ${stamp(Date.now())}: ${err.message}\n`, timeoutSec: 60 });
      fs.rmSync(FILES.lock, { force: true });
    } catch {
      // nothing more can be done; the lock left behind is reported by the next run
    }
  }
  code = 1;
}
process.exitCode = code;
