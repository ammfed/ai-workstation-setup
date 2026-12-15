#!/usr/bin/env node
// github-current: is each project's work on GitHub, or only on this computer? Read-only.
//
// Finished work that never left the computer looks finished and is one disk failure from gone.
// This compares the newest deliverable in each project's folder with the project's GitHub record:
// the last push to its repo, or the newest update of its Home Repo issue. Projects are the second
// mates in the Firstmate home's registry (each one's data/ folder), checked from the day they are
// registered, plus any entry in "projects" that names a "folder". It also looks at every clone in
// the "clones" folders.
//
// One line per project. These need action:
//   BEHIND      the work here is more than a day newer than its GitHub record
//   NO RECORD   nothing on GitHub: no issue with the label, or a clone with no GitHub remote
//   UNPUSHED    a clone has commits on its branches that no remote has
//   REPO GONE   GitHub has no such repo, or this account cannot see it
//   UNKNOWN     the question could not be answered (the reason follows), so do not read it as ok
//
// Usage: node github-current.mjs [--config <file>]
//   --config <file>  default ~/.config/ai-workstation-setup/github-current/config.json
// The config (every key optional; `~` is your home folder):
//   {
//     "firstmateHome": "~/firstmate",          whose data/secondmates.md lists the second mates
//     "homeRepo": "you/home-repo",             or the local folder of its clone
//     "clones": ["~/repos"],                   folders that hold clones, or clones themselves
//     "projects": {
//       "website": { "repo": "you/website" },            a project with its own repo
//       "course": { "label": "project:learning" },       its issue's label, when not project:<name>
//       "garden": { "folder": "~/garden" },              a project that is not a second mate
//       "tools": { "repo": "you/tools", "label": "project:tools" }   either record counts
//     },
//     "localOnly": { "scratch": "kept on this computer on purpose" }
//   }
// Give a project with a repo a label only when some of its work is recorded in an issue on
// purpose: an issue update then hides a repo that fell behind.
// Exit status: 0 nothing to do, 1 something needs action, 2 usage, a config that cannot be read,
// or GitHub cannot be reached (nothing was checked).
//
// Installed by ai-workstation-setup (preferences module, PREFS_ISSUES). Needs gh, signed in.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = 'usage: github-current.mjs [--config <file>]';
const DAY = 24 * 3_600_000;
const SKIP_DIRS = ['.git', 'node_modules'];
// What a project hands over: a report, a page, a glossary or a vision. Logs and state are not work.
const isDeliverable = (name) => ['report.md', 'GLOSSARY.md', 'vision.md'].includes(name) || name.endsWith('.html');

const expand = (p) => path.resolve(String(p).replace(/^~(?=$|[\\/])/, os.homedir()));
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60_000 });
  const error = r.error?.message || String(r.stderr || '').trim().split('\n').pop() || `exit ${r.status}`;
  return { ok: !r.error && r.status === 0, out: String(r.stdout || '').trim(), error };
}

/** The newest deliverable below `root` as { at, file }, or null. Files directly in it are bookkeeping. */
export function newestDeliverable(root) {
  let best = null;
  const walk = (dir, top) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.includes(e.name)) walk(file, false);
      } else if (!top && e.isFile() && isDeliverable(e.name)) {
        const at = fs.statSync(file).mtimeMs;
        if (!best || at > best.at) best = { at, file: path.relative(root, file) };
      }
    }
  };
  walk(root, true);
  return best;
}

/** The second mates a Firstmate registry lists on this computer, as { name, folder }. */
export function registeredMates(registry) {
  return String(registry || '')
    .split('\n')
    .filter((line) => !/\(host:/.test(line))
    .map((line) => /^- (\S+) .*?\(home: ([^;)]+)[;)]/.exec(line))
    .filter(Boolean)
    .map(([, name, home]) => ({ name, folder: path.join(expand(home.trim()), 'data') }));
}

const githubRepos = (text) => [...new Set([...text.matchAll(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?(?=\s|$)/g)].map((m) => m[1]))];

/** Every line of the check, as { state, name, detail, flagged }. `gh` is a stand-in for tests. */
export function inspect(config, { gh = (...args) => run('gh', args) } = {}) {
  const lines = [];
  const add = (state, name, detail) => lines.push({ state, name, detail, flagged: !['ok', 'local only'].includes(state) });
  const git = (dir, ...args) => run('git', ['-C', dir, ...args]);
  const { projects = {}, localOnly = {}, clones = [] } = config;

  let homeRepo = config.homeRepo || '';
  if (homeRepo && fs.existsSync(expand(homeRepo))) homeRepo = githubRepos(git(expand(homeRepo), 'remote', 'get-url', 'origin').out)[0] || '';

  // A GitHub answer is { at }, { gone } or { error }: a failed call is never read as "nothing there".
  const pushed = (repo) => {
    const r = gh('api', `repos/${repo}`, '-q', '.pushed_at');
    if (r.ok) return { at: Date.parse(r.out) || null };
    return /HTTP 404/.test(r.error) ? { gone: true } : { error: r.error };
  };
  const issueUpdated = (label) => {
    const r = gh('issue', 'list', '-R', homeRepo, '--state', 'all', '--limit', '100', '--label', label, '--json', 'updatedAt');
    if (!r.ok) return { error: r.error };
    return { at: Math.max(0, ...JSON.parse(r.out || '[]').map((i) => Date.parse(i.updatedAt))) || null };
  };

  const project = (name, folder) => {
    if (localOnly[name] !== undefined) return add('local only', name, localOnly[name]);
    if (!fs.existsSync(folder)) return add('UNKNOWN', name, `its folder ${folder} does not exist`);
    const local = newestDeliverable(folder);
    if (!local) return add('ok', name, 'no deliverables yet');
    const { repo, label = repo ? null : `project:${name}` } = projects[name] || {};
    const newest = `newest: ${local.file}`;
    if (label && !homeRepo) return add('NO RECORD', name, `it has no repo, and the config names no homeRepo for its issue; ${newest}`);
    const records = [];
    if (repo) records.push({ where: repo, ...pushed(repo) });
    if (label) records.push({ where: `${homeRepo} issue ${label}`, ...issueUpdated(label) });
    const where = records.map((r) => r.where).join(' or ');
    if (records.some((r) => r.gone)) return add('REPO GONE', name, `${repo} not found on GitHub; ${newest}`);
    const error = records.find((r) => r.error)?.error;
    if (error) return add('UNKNOWN', name, `${where}: ${error}`);
    const at = Math.max(0, ...records.map((r) => r.at || 0));
    const state = !at ? 'NO RECORD' : local.at - at > DAY ? 'BEHIND' : 'ok';
    add(state, name, `local ${day(local.at)}, GitHub ${at ? day(at) : 'none'} (${where}) ${newest}`);
  };

  const clone = (dir) => {
    const name = path.basename(dir);
    if (localOnly[name] !== undefined) return add('local only', name, localOnly[name]);
    const repos = githubRepos(git(dir, 'remote', '-v').out);
    if (!repos.length) return add('NO RECORD', name, 'no GitHub remote');
    for (const repo of repos) {
      const r = pushed(repo);
      if (r.gone) return add('REPO GONE', name, `${repo} not found on GitHub`);
      if (r.error) return add('UNKNOWN', name, `${repo}: ${r.error}`);
    }
    const ahead = git(dir, 'rev-list', '--count', '--branches', '--not', '--remotes');
    if (!ahead.ok) return add('UNKNOWN', name, ahead.error);
    if (ahead.out !== '0') add('UNPUSHED', name, `${ahead.out} commit(s)`);
  };

  const home = config.firstmateHome && path.join(expand(config.firstmateHome), 'data', 'secondmates.md');
  const mates = home && fs.existsSync(home) ? registeredMates(fs.readFileSync(home, 'utf8')) : [];
  const others = Object.entries(projects).filter(([, p]) => p?.folder).map(([name, p]) => ({ name, folder: expand(p.folder) }));
  for (const { name, folder } of [...mates, ...others]) project(name, folder);

  const isClone = (dir) => fs.existsSync(path.join(dir, '.git'));
  const dirs = clones.map(expand).filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => (isClone(dir) ? [dir] : fs.readdirSync(dir).sort().map((n) => path.join(dir, n)).filter(isClone)));
  for (const dir of new Set(dirs)) clone(dir);
  return lines;
}

function main(argv) {
  let file = path.join(os.homedir(), '.config', 'ai-workstation-setup', 'github-current', 'config.json');
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--config' && argv[i + 1]) file = expand(argv[++i]);
    else if (argv[i] === '-h' || argv[i] === '--help') return console.log(USAGE), 0;
    else return console.error(`github-current: unknown argument ${argv[i]}\n${USAGE}`), 2;
  }
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return console.error(`github-current: cannot read ${file}: ${err.message}`), 2;
  }
  const signedIn = run('gh', ['api', 'user', '-q', '.login']);
  if (!signedIn.ok) return console.error(`UNKNOWN: GitHub cannot be reached, so nothing was checked (${signedIn.error})`), 2;
  const lines = inspect(config);
  for (const l of lines) console.log(`${l.state.padEnd(10)} ${l.name}: ${l.detail}`);
  if (!lines.length) console.log('github-current: no projects or clones to check; add them to the config');
  return lines.some((l) => l.flagged) ? 1 : 0;
}

const self = process.argv[1] && fs.realpathSync(process.argv[1]);
if (self && self === fs.realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
