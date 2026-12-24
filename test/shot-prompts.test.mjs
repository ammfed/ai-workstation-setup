// The shot-prompts skill is a bundled skill the setup ships itself, not from a pinned pack.
// Run: node --test test/shot-prompts.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the shot-prompts skill has its frontmatter and claims no licence', () => {
  const shots = fs.readFileSync(path.join(repoRoot, 'templates', 'skills', 'shot-prompts', 'SKILL.md'), 'utf8');
  assert.match(shots, /^---\nname: shot-prompts\ndescription: .+\n---\n/);
  assert.doesNotMatch(shots.split('\n').slice(0, 8).join('\n'), /license|adapted-from/);
});
