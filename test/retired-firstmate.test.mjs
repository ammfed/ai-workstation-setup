// Tests for a rerun on a machine that had the firstmate module. Intent: a rerun on such a machine
// leaves a note and removes nothing the person made. Fixture: a home folder with a Firstmate clone,
// its config and a Claude Code hook, all invented; the installer reads a saved answers file that
// still lists the retired module. Run: node --test test/retired-firstmate.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Every file and folder under `dir` with its content, so a change of any kind shows up.
function snapshot(dir) {
  const out = {};
  const walk = (p) => {
    for (const name of fs.readdirSync(p).sort()) {
      const full = path.join(p, name);
      const st = fs.lstatSync(full);
      out[path.relative(dir, full)] = st.isDirectory() ? 'dir' : `${st.size}:${fs.readFileSync(full, 'utf8')}`;
      if (st.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return out;
}

function fixtureHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-firstmate-'));
  const clone = path.join(home, 'firstmate');
  fs.mkdirSync(path.join(clone, '.git'), { recursive: true });
  fs.mkdirSync(path.join(clone, 'config'), { recursive: true });
  fs.writeFileSync(path.join(clone, 'config', 'backend'), 'tmux\n');
  fs.mkdirSync(path.join(home, '.claude', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'hooks', 'firstmate-session-name.mjs'), '// invented hook\n');
  fs.writeFileSync(
    path.join(home, '.claude', 'settings.json'),
    JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `node "${home}/.claude/hooks/firstmate-session-name.mjs"` }] }] } }, null, 2),
  );
  const answers = path.join(home, 'answers.env');
  fs.writeFileSync(answers, ['MODULES=firstmate', `FIRSTMATE_DIR=${clone}`, 'FIRSTMATE_BACKEND=tmux', ''].join('\n'));
  return { home, answers };
}

// A real run, so the Firstmate folders are checked as they stand. Skipped on Windows, where the
// HOME override does not hold for the installer.
test('a rerun with a saved firstmate module leaves a note and removes nothing the person made', { skip: process.platform === 'win32' }, () => {
  const { home, answers } = fixtureHome();
  try {
    const before = snapshot(home);
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--yes', '--answers', answers], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', VAULT_PATH: '', FM_HOME: '', CLAUDE_CONFIG_DIR: '' },
      stdin: 'ignore',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /firstmate: Firstmate was replaced by Infinitary and is no longer set up here\./);
    assert.match(r.stdout, /Nothing was removed\./);
    // The run may add its own record under the setup's folder; nothing that existed may change or go.
    const after = snapshot(home);
    for (const [file, content] of Object.entries(before)) assert.equal(after[file], content, `${file} was removed or changed`);
    const added = Object.keys(after).filter((file) => !(file in before));
    assert.ok(added.every((file) => file === '.config' || file.startsWith(path.join('.config', 'ai-workstation-setup'))), `added outside the setup folder: ${added}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// Intent: the same rerun, where the saved answers still name the Firstmate target and the
// Firstmate check; those choices are dropped with a note rather than refusing the whole run.
test('saved answers that name the retired Firstmate choices drop them with a note, and the run goes on', { skip: process.platform === 'win32' }, () => {
  const { home, answers } = fixtureHome();
  fs.writeFileSync(answers, ['MODULES=preferences,daily-sync', 'PREFS_TARGETS=claude,firstmate', 'DAILY_SYNC_SURFACES=tool-updates,clickup', ''].join('\n'));
  try {
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', 'linux', '--answers', answers], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', VAULT_PATH: '', FM_HOME: '', CLAUDE_CONFIG_DIR: '' },
      stdin: 'ignore',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PREFS_TARGETS: firstmate is retired and no longer offered; it was dropped/);
    assert.match(r.stdout, /DAILY_SYNC_SURFACES: tool-updates is retired and no longer offered; it was dropped/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// Intent: the captain's ruling to retire the ledger and the voice lookout (AIWS-94 review, medium):
// a rerun with a saved ledger module leaves the same kind of note, and the saved lookout and task
// sync answers are dropped with a note rather than read as live choices.
test('a rerun with a saved ledger module leaves a note, and the retired lookout and task sync answers are dropped', { skip: process.platform === 'win32' }, () => {
  const { home, answers } = fixtureHome();
  fs.writeFileSync(answers, ['MODULES=ledger,preferences,daily-sync', 'PREFS_TARGETS=claude', 'DAILY_SYNC_SURFACES=sync,clickup', 'VOICE_LOOKOUT=yes', ''].join('\n'));
  try {
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', 'linux', '--answers', answers], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', VAULT_PATH: '', FM_HOME: '', CLAUDE_CONFIG_DIR: '' },
      stdin: 'ignore',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /ledger: The ledger was retired/);
    assert.match(r.stdout, /DAILY_SYNC_SURFACES: sync is retired and no longer offered; it was dropped/);
    assert.match(r.stdout, /ignoring VOICE_LOOKOUT \(no question uses it any more\)/);
    assert.doesNotMatch(r.stdout, /ledger.*will be installed|\[x\] A running record/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
