// Tests for lib/home-paths.mjs: the rewrite restore.mjs applies to the restored installer answers
// when the backup came from another home folder (DOTF-50: SETUP_OVERLAY=/home/<old>/... was
// left pointing at a folder that did not exist).
// Run: node --test test/home-paths.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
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
