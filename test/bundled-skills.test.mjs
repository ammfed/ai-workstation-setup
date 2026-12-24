// The bundled skills the setup ships itself, not from a pinned pack: shot-prompts and government-build-style.
// Run: node --test test/bundled-skills.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the opt-in government build style loads only on an explicit ask and says how it grows', () => {
  const style = fs.readFileSync(path.join(repoRoot, 'templates', 'skills', 'government-build-style', 'SKILL.md'), 'utf8');
  const description = style.match(/^---\nname: government-build-style\ndescription: (.*)\n---\n/)?.[1];
  assert.ok(description, 'the style has name and description frontmatter');
  assert.match(description, /ONLY when the person explicitly asks/);
  assert.match(description, /Never load it by default/);
  assert.match(description, /current project only/);
  assert.match(style, /## Growing this/);
  assert.match(style, /The newest dated rule wins\./);
  assert.doesNotMatch(style, /playbook/i, 'the style names no workflow playbook');
});

test('the shot-prompts skill has its frontmatter and claims no licence', () => {
  const shots = fs.readFileSync(path.join(repoRoot, 'templates', 'skills', 'shot-prompts', 'SKILL.md'), 'utf8');
  assert.match(shots, /^---\nname: shot-prompts\ndescription: .+\n---\n/);
  assert.doesNotMatch(shots.split('\n').slice(0, 8).join('\n'), /license|adapted-from/);
});
