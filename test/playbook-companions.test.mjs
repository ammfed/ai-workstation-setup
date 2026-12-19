import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const playbook = path.join(repoRoot, 'templates', 'skills', 'workflow-playbook');

test('the installer copies each playbook companion file, and the playbook points to it', () => {
  const module = fs.readFileSync(path.join(repoRoot, 'modules', 'skills', 'module.mjs'), 'utf8');
  const skill = fs.readFileSync(path.join(playbook, 'SKILL.md'), 'utf8');
  for (const file of ['checkpoints.md', 'video.md', 'slides.md', 'building.md', 'film.md', 'motion-look.md', 'stakeholder-docs.md', 'phase-checks.md']) {
    assert.ok(fs.existsSync(path.join(playbook, file)), `${file} is in the template`);
    assert.ok(module.includes(`['skills/workflow-playbook/${file}', '${file}']`), `the installer copies ${file}`);
    assert.ok(skill.includes(`\`${file}\``), `the playbook points to ${file}`);
  }
});

test('the playbook keeps plans free of timing apart from the journey showcase record and an estimate the owner asks for', () => {
  const skill = fs.readFileSync(path.join(playbook, 'SKILL.md'), 'utf8');
  assert.match(skill, /Plans show the order of the work, never days, hours or estimates, unless the owner asks for an estimate; then give a range\./);
  // building.md points to the same rule with the same exception.
  assert.match(fs.readFileSync(path.join(playbook, 'building.md'), 'utf8'), /unless the owner asks for estimates; then give ranges: playbook rule 1\.6/);
  assert.match(skill, /journey showcase: the hours spent/);
});

test('the opt-in government build style ships with the playbook, loads only on an explicit ask and says how it grows', () => {
  const module = fs.readFileSync(path.join(repoRoot, 'modules', 'skills', 'module.mjs'), 'utf8');
  const skill = fs.readFileSync(path.join(playbook, 'SKILL.md'), 'utf8');
  const style = fs.readFileSync(path.join(repoRoot, 'templates', 'skills', 'government-build-style', 'SKILL.md'), 'utf8');
  assert.ok(module.includes("writeBundledSkill(ctx, 'government-build-style')"), 'the playbook choice installs the style');
  const description = style.match(/^---\nname: government-build-style\ndescription: (.*)\n---\n/)?.[1];
  assert.ok(description, 'the style has name and description frontmatter');
  assert.match(description, /ONLY when the person explicitly asks/);
  assert.match(description, /Never load it by default/);
  assert.match(description, /current project only/);
  assert.match(skill, /use the government build style/);
  assert.match(skill, /Never load a sector style without that ask/);
  for (const text of [style, fs.readFileSync(path.join(playbook, 'building.md'), 'utf8')]) {
    assert.match(text, /## Growing this/);
    assert.match(text, /The newest dated rule wins\./);
    assert.match(text, /strike the old text through with `~~` and keep it/);
  }
});

test('the shot-prompts skill ships with the playbook, which points to it, and claims no licence', () => {
  const module = fs.readFileSync(path.join(repoRoot, 'modules', 'skills', 'module.mjs'), 'utf8');
  const skill = fs.readFileSync(path.join(playbook, 'SKILL.md'), 'utf8');
  const film = fs.readFileSync(path.join(playbook, 'film.md'), 'utf8');
  const shots = fs.readFileSync(path.join(repoRoot, 'templates', 'skills', 'shot-prompts', 'SKILL.md'), 'utf8');
  assert.ok(module.includes("writeBundledSkill(ctx, 'shot-prompts')"), 'the playbook choice installs shot-prompts');
  assert.match(shots, /^---\nname: shot-prompts\ndescription: .+\n---\n/);
  assert.doesNotMatch(shots.split('\n').slice(0, 8).join('\n'), /license|adapted-from/);
  assert.match(fs.readFileSync(path.join(playbook, 'phase-checks.md'), 'utf8'), /\| shot-prompts \|/);
  assert.ok(skill.includes('`film.md`') && film.includes('`shot-prompts`'));
});

test('the motion-led look is reached from the slides look stage and runs the look before content', () => {
  const slides = fs.readFileSync(path.join(playbook, 'slides.md'), 'utf8');
  const look = fs.readFileSync(path.join(playbook, 'motion-look.md'), 'utf8');
  assert.match(slides, /5\. \*\*Run a motion-led look when the deck must hold a room\.\*\*\n   - [^\n]*read `motion-look\.md` in this skill's folder/);
  assert.match(look, /This file extends stage 4 \(Look round\) of `slides\.md`\./);
  assert.match(look, /Content and slide order wait until the look is approved\./);
  assert.match(look, /\| Trap \| What it cost \| The rule that prevents it \|/);
});

test('each stage gets a drafted stakeholder document that the agent never sends and never hosts', () => {
  const skill = fs.readFileSync(path.join(playbook, 'SKILL.md'), 'utf8');
  const docs = fs.readFileSync(path.join(playbook, 'stakeholder-docs.md'), 'utf8');
  assert.match(skill, /9\. \*\*Draft each stage's stakeholder document, and never send it\.\*\*/);
  assert.match(skill, /The agent never sends it\./);
  assert.match(skill, /A deliverable in stakeholder-docs\.md \(rule 4\.9\)[^\n]*is a dated record/);
  // Source: the approved deliverables list (standard business names, three tiers).
  for (const doc of ['Project brief', 'User research report', 'Statement of work', 'Solution design and security', 'Status report', 'Closure report', 'Handover pack']) {
    assert.match(docs, new RegExp(`^### ${doc}$`, 'm'), `${doc} has a template`);
  }
  const tier = (name) => docs.split(new RegExp(`^### ${name}`, 'm'))[1].split(/^###? /m)[0];
  for (const doc of ['Alignment slides', 'Demo', 'Statement of work', 'Final build \\(live\\)', 'Source code', 'Handover pack']) {
    assert.match(tier('Essential'), new RegExp(`\\| ${doc} \\|`), `${doc} is essential`);
  }
  for (const doc of ['Project brief', 'Status report', 'Solution design and security', 'Test report', 'Release notes', 'Training video', 'Closure report']) {
    assert.match(tier('Second priority'), new RegExp(`\\| ${doc} \\|`), `${doc} is second priority`);
  }
  assert.match(tier('Essential'), /\| Source code \| 8\. Ship \|/);
  assert.match(tier('Second priority'), /\| Status report \|[^\n]*runs long/);
  assert.match(docs, /Capture, Feel and Lock get no deliverable of their own\./);
  assert.match(tier('Extra'), /Business case, user research report, design files, brand assets, project plan, risk log, data migration plan and support plan\./);
  for (const old of ['Scope note', 'Progress note', 'Handover page', 'Results note', 'Try-out note']) {
    assert.doesNotMatch(docs, new RegExp(old), `${old} is renamed`);
  }
  assert.match(docs, /No hosted page\./);
});

test('the playbook states the three fixes as stage steps', () => {
  const skill = fs.readFileSync(path.join(playbook, 'SKILL.md'), 'utf8');
  const building = fs.readFileSync(path.join(playbook, 'building.md'), 'utf8');
  assert.match(skill, /\*\*Each stage opens with a plain guide\.\*\*[^\n]*what they get[^\n]*what they decide[^\n]*what they can skip/);
  assert.match(skill, /\*\*A first slice that works end to end\.\*\*[^\n]*on staging, with sample data/);
  assert.match(skill, /\*\*A pilot item\.\*\*[^\n]*Everyone follows only after the go/);
  assert.match(building, /first slice is one whole journey on staging/);
  assert.match(building, /Ship starts with a pilot/);
});
