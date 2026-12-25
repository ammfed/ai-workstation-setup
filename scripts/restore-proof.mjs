#!/usr/bin/env node
// restore-proof - prove that a backup brings your Infinitary setup back.
//
// Restores the encrypted backup into a new scratch home (your repositories, the records step of
// restore.sh and your dotfiles' relink command only: no installer, no apt, no sign-ins) and
// compares that home's Infinitary data with this one. Every difference is printed by name; no
// value from a file or database ever is. Your own data is only read, and the keyring is never
// opened. See docs/restore.md, "Prove it".
//
// Usage: node scripts/restore-proof.mjs --backup <repo URL or path> --identity <key file>
//          [--home <new folder>] [--keep] [--screenshot <file.png>] [--app <Infinitary command>]
// Exit status: 0 everything matches, 1 something differs or did not restore, 2 it could not run.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATABASES, compareHomes, dataDir } from '../lib/restore-compare.mjs';
import { screenshotRestoredApp } from '../lib/restore-app.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = os.homedir();
const argv = process.argv.slice(2);
const option = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};
const expand = (p) => path.resolve(String(p).replace(/^~(?=$|[\\/])/, LIVE));
class Cannot extends Error {}

if (argv.includes('--help') || argv.includes('-h')) {
  const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1);
  console.log(lines.slice(0, lines.findIndex((l) => !l.startsWith('//'))).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}

// The restore runs in an environment of its own, so nothing in it can reach the live home, the
// session bus or the keyring. A token you pass in the environment is the one way it signs in to
// clone a private repository.
function scratchEnv(home) {
  const keep = ['PATH', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_SSH_COMMAND', 'GH_TOKEN', 'GITHUB_TOKEN'];
  const env = Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
  const gh = env.GH_TOKEN || env.GITHUB_TOKEN ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '!gh auth git-credential' } : {};
  return { ...env, ...gh, HOME: home, GIT_TERMINAL_PROMPT: '0' };
}

// A remote URL can carry a password or token.
const redact = (text) => text.replace(/(\w+:\/\/)[^/\s@]+@/g, '$1');

function child(args, env, { quiet = false, cwd } = {}) {
  const r = spawnSync(args[0], args.slice(1), { env, cwd, encoding: 'utf8', maxBuffer: 256 << 20 });
  const out = redact(`${r.stdout || ''}${r.stderr || ''}`);
  if (!quiet || r.status !== 0) process.stdout.write(out.replace(/^(?=.)/gm, '  '));
  return { ok: r.status === 0, stdout: r.stdout };
}

async function main() {
  const backup = option('--backup');
  const identity = option('--identity') && expand(option('--identity'));
  if (!backup || !identity) throw new Cannot('usage: node scripts/restore-proof.mjs --backup <repo URL or path> --identity <key file> (--help says more)');
  if (!fs.existsSync(identity)) throw new Cannot(`there is no key file at ${identity}`);
  try {
    await import('node:sqlite');
  } catch {
    throw new Cannot('this needs Node 22.13 or newer, for node:sqlite');
  }
  const database = path.join(dataDir(LIVE), DATABASES[0]);
  if (!fs.existsSync(database)) throw new Cannot(`there is no Infinitary data to compare with: ${database} does not exist`);

  const scratch = option('--home')
    ? expand(option('--home'))
    : path.join(LIVE, '.cache', 'ai-workstation-setup', `restore-proof-${process.pid}`);
  if (fs.existsSync(scratch)) throw new Cannot(`${scratch} already exists; --home names a folder for this run to make`);
  if (`${scratch}${path.sep}`.startsWith(`${dataDir(LIVE)}${path.sep}`)) throw new Cannot('--home must be outside the Infinitary data folder');
  fs.mkdirSync(scratch, { recursive: true, mode: 0o700 });
  const home = path.join(scratch, 'home');
  const work = path.join(scratch, 'work');
  fs.mkdirSync(home);
  const keep = argv.includes('--keep');
  const remove = () => !keep && fs.rmSync(scratch, { recursive: true, force: true });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => (remove(), process.exit(2)));

  try {
    const env = scratchEnv(home);
    const restore = path.join(repoRoot, 'lib', 'restore.mjs');
    const store = path.join(home, '.local', 'share', 'ai-workstation-setup', 'backup-store');
    const source = fs.existsSync(backup) ? path.resolve(backup) : backup;
    // Each step's commands are shown only when it fails.
    const step = (name) => child([process.execPath, restore, '--backup', source, '--identity', identity, '--scratch', '--yes', '--step', name], env, { quiet: true });
    console.log(`restore into ${scratch}`);
    if (!step('template').ok) throw new Cannot('the backup could not be opened; see above');
    const engine = path.join(repoRoot, 'templates', 'backup', 'bin', 'backup.mjs');
    const planned = child([process.execPath, engine, 'plan', '--store', store, '--identity', identity], env, { quiet: true });
    if (!planned.ok) throw new Cannot('the backup plan could not be read; see above');
    const plan = JSON.parse(planned.stdout);
    const failed = [];
    // restore.sh runs from a clone you made yourself, so none of its steps makes this one.
    for (const r of plan.repos.filter((x) => x.name === 'template' && x.url && !x.missing)) {
      const dir = path.join(home, r.p);
      if (!child(['git', 'clone', '-q', r.url, dir], env).ok) failed.push(`clone ${r.p}`);
      else if (r.head && r.pushed !== false) child(['git', '-C', dir, 'checkout', '-q', ...(r.branch ? ['-B', r.branch, r.head] : ['--detach', r.head])], env);
    }
    for (const name of ['dotfiles', 'vault', 'records']) {
      const r = step(name);
      if (!r.ok) failed.push(`the ${name} step`);
      else for (const line of r.stdout.split('\n')) if (line.startsWith('restored:')) console.log(`  ${line}`);
    }
    // The records step puts the dotfile links back pointing into this home's ~/.dotfiles, which only
    // the dotfiles' own relink command makes. It runs after the records, not after the clone,
    // because its links wait for folders such as ~/.claude that the installer makes and this proof
    // leaves to the records step.
    for (const r of plan.repos.filter((x) => x.name === 'dotfiles' && x.relink && !x.missing)) {
      const dir = path.join(home, r.p);
      // A clone that failed is already named by its step.
      if (!fs.existsSync(dir)) continue;
      if (child(['sh', '-c', r.relink], env, { quiet: true, cwd: dir }).ok) console.log(`  relinked: ran ${r.relink} in ~/${r.p}`);
      else failed.push(`the dotfiles relink command (${r.relink})`);
    }

    console.log(`\ncompare with ${LIVE}, backup of ${plan.at}`);
    const { differences, notes } = await compareHomes({ live: LIVE, restored: home, work, plan });
    for (const f of failed) differences.unshift(`restore: ${f} failed (see above)`);
    for (const n of notes) console.log(`  note: ${n}`);
    for (const d of differences) console.log(`  ${d}`);
    console.log(differences.length ? `${differences.length} difference(s)` : 'everything compared is the same');

    let shot = null;
    const png = option('--screenshot') && expand(option('--screenshot'));
    if (png) {
      console.log('\nopen the app on the restored home, offline');
      shot = screenshotRestoredApp({ restored: home, live: LIVE, png, ...(option('--app') ? { app: expand(option('--app')) } : {}) });
      console.log(shot ? `  FAILED: ${shot}` : `  screenshot saved to ${png}`);
    }
    return differences.length || shot ? 1 : 0;
  } finally {
    remove();
    if (keep) console.log(`kept ${scratch}; delete it when you are done, it holds your restored data`);
  }
}

main().then(
  (code) => (process.exitCode = code),
  (err) => {
    console.error(`restore-proof: ${err instanceof Cannot ? err.message : err.stack}`);
    process.exitCode = 2;
  },
);
