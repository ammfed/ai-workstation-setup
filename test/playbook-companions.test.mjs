import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The playbook and its companions are owned by the workflow repository; this setup ships only the two opt-in skills that go with it.
test('the opt-in government build style ships with the playbook, loads only on an explicit ask and says how it grows', () => {
  const style = fs.readFileSync(path.join(repoRoot, 'templates', 'skills', 'government-build-style', 'SKILL.md'), 'utf8');
  const description = style.match(/^---\nname: government-build-style\ndescription: (.*)\n---\n/)?.[1];
  assert.ok(description, 'the style has name and description frontmatter');
  assert.match(description, /ONLY when the person explicitly asks/);
  assert.match(description, /Never load it by default/);
  assert.match(description, /current project only/);
  assert.match(style, /## Growing this/);
  assert.match(style, /The newest dated rule wins\./);
});

test('the shot-prompts skill ships with the playbook and claims no licence', () => {
  const shots = fs.readFileSync(path.join(repoRoot, 'templates', 'skills', 'shot-prompts', 'SKILL.md'), 'utf8');
  assert.match(shots, /^---\nname: shot-prompts\ndescription: .+\n---\n/);
  assert.doesNotMatch(shots.split('\n').slice(0, 8).join('\n'), /license|adapted-from/);
});
