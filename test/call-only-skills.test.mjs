// Tests the installer's handling of call-only skills: an installed one is opened to the model.
// Run: node --test test/call-only-skills.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import skills from '../modules/skills/module.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Source: the captain's ruling that every skill can be started by the model, though upstream ships
// these three for a person to start.
test('the installer opens an already installed call-only skill to the model', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'open-skills-'));
  const names = ['wayfinder', 'to-spec', 'to-tickets'];
  for (const name of names) {
    fs.mkdirSync(path.join(home, '.claude', 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndisable-model-invocation: true\n---\n`);
  }
  const answers = path.join(home, 'answers.env');
  fs.writeFileSync(answers, `SKILLS=${names.join(',')}\nSKILLS_OFFERED=${skills.questions.find((q) => q.key === 'SKILLS').default}\n`);
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib', 'installer.mjs'), '--dry-run', '--yes', '--platform', 'linux', '--answers', answers, '--modules', 'skills'], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const name of names) assert.ok(r.stdout.includes(`would write ${path.join(home, '.claude', 'skills', name, 'SKILL.md')}`), `${name}: ${r.stdout}`);
});
