// Tests for the test-HOME refusal: a HOME set to a test folder does not isolate a real run,
// because full paths in the answers still point at the real files. A real run refuses then
// (exit 2) and writes nothing; a dry run, or a run whose paths stay inside HOME, goes ahead.
// Run: node --test test/test-home.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { testHomeProblem } from '../lib/context.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('a real run with a test HOME and a path outside it is refused, naming the answer', () => {
  const why = testHomeProblem({ dryRun: false, home: '/scratch', accountHome: '/acct', paths: [['FIRSTMATE_HOME', '/acct/fm'], ['VAULT_PATH', '/scratch/vault']] });
  assert.match(why, /FIRSTMATE_HOME points outside it/);
  assert.doesNotMatch(why, /VAULT_PATH/);
});

test('a dry run, the own home, or paths inside the test HOME pass', () => {
  const paths = [['FIRSTMATE_HOME', '/acct/fm']];
  assert.equal(testHomeProblem({ dryRun: true, home: '/scratch', accountHome: '/acct', paths }), null);
  assert.equal(testHomeProblem({ dryRun: false, home: '/acct', accountHome: '/acct', paths }), null);
  assert.equal(testHomeProblem({ dryRun: false, home: '/scratch', accountHome: '/acct', paths: [['FIRSTMATE_HOME', '/scratch/fm'], ['X', ''], ['Y', 'relative']] }), null);
});

// End to end, the way the 8 Nov run hit it: the preferences module alone, with HOME in a test
// folder and the saved FIRSTMATE_HOME (another module's answer) outside it. Every path here is in
// a temporary folder, so even a broken guard touches nothing real.
test('the installer refuses such a run before writing anything', { skip: process.platform === 'win32' && 'runs the Linux plan' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'test-home-'));
  const home = path.join(tmp, 'home');
  const outside = path.join(tmp, 'outside-fm');
  fs.mkdirSync(home);
  const answers = path.join(tmp, 'answers.env');
  fs.writeFileSync(answers, `MODULES=preferences\nPREFS_TARGETS=claude,firstmate\nFIRSTMATE_HOME=${outside}\n`);
  const env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' };
  for (const k of ['VAULT_PATH', 'FM_HOME', 'FIRSTMATE_HOME']) delete env[k];
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--yes', '--answers', answers], { encoding: 'utf8', env, stdin: 'ignore' });
  try {
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /FIRSTMATE_HOME points outside it/);
    assert.equal(fs.existsSync(outside), false, 'nothing is written outside the test HOME');
    assert.deepEqual(fs.readdirSync(home), [], 'nothing is written inside it either');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
