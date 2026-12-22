// Tests for the home rewrite of a restore into another home folder (lib/home-paths.mjs, applied by
// lib/restore.mjs): the installer answers, the user units and the setup's config and state files
// must name the new home, or they point at folders that do not exist and the timers fail.
// The restore test needs git and age (skipped without); pgrep and systemctl are stand-ins, so it
// never touches this machine's app or units.
// Run: node --test test/home-paths.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rewriteHome, rewriteHomeInFile } from '../lib/home-paths.mjs';

const answers = [
  'SETUP_OVERLAY=/home/ann/.dotfiles/setup-overlay',
  'VAULT_PATH="/home/ann/second-brain"',
  'EXTRA_PATH=/usr/bin:/home/ann/.local/bin',
  'HOME_ONLY=/home/ann',
  'OTHER_USER=/home/ann2/notes',
  'NESTED=/srv/home/ann/data',
  'MODULES=core,skills',
].join('\n');

test('old-home paths in answers move to the new home, and look-alikes stay', () => {
  assert.equal(
    rewriteHome(answers, '/home/ann', '/Users/bob'),
    [
      'SETUP_OVERLAY=/Users/bob/.dotfiles/setup-overlay',
      'VAULT_PATH="/Users/bob/second-brain"',
      'EXTRA_PATH=/usr/bin:/Users/bob/.local/bin',
      'HOME_ONLY=/Users/bob',
      'OTHER_USER=/home/ann2/notes',
      'NESTED=/srv/home/ann/data',
      'MODULES=core,skills',
    ].join('\n'),
  );
});

test('the same home changes nothing', () => {
  assert.equal(rewriteHome(answers, '/home/ann', '/home/ann'), answers);
});

test('a file is rewritten in place and the changed lines counted; a dry run only counts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-paths-'));
  const file = path.join(dir, 'answers.env');
  fs.writeFileSync(file, answers);
  assert.equal(rewriteHomeInFile(file, '/home/ann', '/home/bob', { dryRun: true }), 4);
  assert.equal(fs.readFileSync(file, 'utf8'), answers);
  assert.equal(rewriteHomeInFile(file, '/home/ann', '/home/bob'), 4);
  assert.match(fs.readFileSync(file, 'utf8'), /^SETUP_OVERLAY=\/home\/bob\/\.dotfiles\/setup-overlay$/m);
  assert.equal(rewriteHomeInFile(path.join(dir, 'missing.env'), '/home/ann', '/home/bob'), 0);
  fs.rmSync(dir, { recursive: true });
});

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engine = path.join(repoRoot, 'templates', 'backup', 'bin', 'backup.mjs');
const restoreScript = path.join(repoRoot, 'lib', 'restore.mjs');
const hasAge = spawnSync('age', ['--version']).status === 0 && spawnSync('age-keygen', ['--version']).status === 0;
const skip = process.platform === 'win32' || !hasAge ? 'needs age and age-keygen on PATH (and a POSIX system)' : false;
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

test('a restore into another home rewrites units and setup files, keeps history, and verify lists them', { skip }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'restore-home-')));
  const oldHome = path.join(tmp, 'ann');
  const newHome = path.join(tmp, 'bob');
  const bin = path.join(tmp, 'bin');
  const calls = path.join(tmp, 'systemctl.log');
  const setup = '.config/ai-workstation-setup';
  const unit = '.config/systemd/user/daily-sync.service';
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const unitText = `[Service]\nExecStart="/usr/bin/node" "${oldHome}/${setup}/daily-sync/daily-sync.mjs"\n`;
  const moved = {
    [unit]: unitText,
    [`${setup}/daily-sync/config.json`]: `{"vault":"${oldHome}/second-brain","other":"${oldHome}2/notes"}\n`,
    [`${setup}/daily-sync/state.json`]: `{"lastRun":{"report":"${oldHome}/${setup}/daily-sync/reports/a.md"}}\n`,
    [`${setup}/shipped.json`]: `${JSON.stringify({ [path.join(oldHome, unit)]: [sha256(unitText)] }, null, 2)}\n`,
  };
  const kept = {
    [`${setup}/daily-sync/daily-sync.log`]: `ran in ${oldHome}\n`,
    [`${setup}/daily-sync/reports/a.md`]: `report for ${oldHome}\n`,
    [`${setup}/backups/config.json.1`]: `{"vault":"${oldHome}/second-brain"}\n`,
    [`${setup}/blob.bin`]: Buffer.concat([Buffer.from([0, 255, 254]), Buffer.from(`${oldHome}/x`)]),
    'notes/own.txt': `see ${oldHome}/notes\n`,
  };
  for (const [rel, data] of Object.entries({ ...moved, ...kept })) write(path.join(oldHome, rel), data);
  // A real backup holds many files: here the plan the restore reads is over 1 MB.
  const many = path.join(oldHome, setup, 'daily-sync', 'reports', 'many');
  fs.mkdirSync(many, { recursive: true });
  for (let i = 0; i < 5000; i += 1) fs.writeFileSync(path.join(many, `${'report-'.repeat(30)}${i}`), '');
  for (const [name, body] of [['pgrep', 'exit 1'], ['systemctl', `echo "$*" >> "${calls}"`], ['gitleaks', 'while [ "$1" != --report-path ]; do shift; done; echo "[]" > "$2"']]) {
    write(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  const env = (home) => ({ ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig') });
  const ok = (cmd, args, home) => {
    const r = spawnSync(cmd, args, { env: env(home), encoding: 'utf8' });
    assert.equal(r.status, 0, `${cmd} ${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const key = path.join(tmp, 'holder.txt');
  ok('age-keygen', ['-o', key], oldHome);
  const holder = ok('age-keygen', ['-y', key], oldHome).trim();
  const store = path.join(tmp, 'store');
  const config = path.join(tmp, 'config.json');
  write(config, JSON.stringify({ store, state: path.join(tmp, 'state'), sources: ['~/.config/systemd/user', `~/${setup}`, '~/notes'], gitleaks: path.join(bin, 'gitleaks'), skipMetered: false }));
  ok(process.execPath, [engine, 'init-key', '--holder', holder, '--config', config], oldHome);
  ok(process.execPath, [engine, 'run', '--config', config], oldHome);

  const restore = (step) => ok(process.execPath, [restoreScript, '--backup', store, '--store', path.join(tmp, 'clone'), '--identity', key, '--step', step], newHome);
  restore('records');
  const read = (rel) => fs.readFileSync(path.join(newHome, rel));
  assert.equal(String(read(unit)), `[Service]\nExecStart="/usr/bin/node" "${newHome}/${setup}/daily-sync/daily-sync.mjs"\n`);
  assert.equal(String(read(`${setup}/daily-sync/config.json`)), `{"vault":"${newHome}/second-brain","other":"${oldHome}2/notes"}\n`);
  assert.equal(JSON.parse(read(`${setup}/daily-sync/state.json`)).lastRun.report, `${newHome}/${setup}/daily-sync/reports/a.md`);
  // The rewritten unit is still a version the setup shipped, under its new path.
  assert.ok(JSON.parse(read(`${setup}/shipped.json`))[path.join(newHome, unit)].includes(sha256(read(unit))));
  for (const [rel, data] of Object.entries(kept)) assert.deepEqual(read(rel), Buffer.from(data), rel);
  if (process.platform === 'linux') assert.match(fs.readFileSync(calls, 'utf8'), /^--user daemon-reload$/m);

  const first = restore('verify');
  assert.match(first, / 0 difference/);
  assert.match(first, /changed on purpose, so not compared: 4 file\(s\)/);
  for (const rel of Object.keys(moved)) assert.ok(first.includes(`\n  ${rel}\n`), rel);

  // A rewritten file that changes again is a difference again.
  fs.appendFileSync(path.join(newHome, unit), '# edited\n');
  const second = restore('verify');
  assert.match(second, /daily-sync\.service: size/);
  assert.match(second, /changed on purpose, so not compared: 3 file\(s\)/);
  fs.rmSync(tmp, { recursive: true });
});
