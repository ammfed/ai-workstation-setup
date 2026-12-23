// The skills that come from a pack, each pack pinned to a reviewed commit.
// The installer copies these itself instead of using the skills CLI: the CLI installs a skill under
// its upstream name, so Emil's prototype would replace Matt Pocock's, and pstack's tdd and teach
// would do the same to his.

import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeDir, pinsFile, readPins, skillInstalled, stripCallOnly } from '../../lib/claude.mjs';

const PRINCIPLES = [
  'attack-the-premise', 'boundary-discipline', 'build-the-lever', 'encode-lessons-in-structure', 'exhaust-the-design-space',
  'experience-first', 'explain-the-number', 'fix-root-causes', 'foundational-thinking', 'guard-the-context-window',
  'laziness-protocol', 'make-operations-idempotent', 'migrate-callers-then-delete-legacy-apis', 'minimize-reader-load',
  'model-the-domain', 'never-block-on-the-human', 'outcome-oriented-execution', 'prove-it-works', 'redesign-from-first-principles',
  'separate-before-serializing-shared-state', 'sequence-verifiable-units', 'subtract-before-you-add',
  'test-behavior-not-implementation', 'type-system-discipline',
].map((name) => `principle-${name}`);

export const PACKS = {
  matt: {
    repo: 'mattpocock/skills',
    ref: '6634aff3416b6cd9cc6ac825ab68349096ff35eb',
    dir: 'skills/engineering',
    // Claude Code has its own /code-review.
    rename: { 'code-review': 'matt-code-review' },
  },
  emil: {
    repo: 'emilkowalski/skills',
    ref: '82d613b20ae1ef6e8c1951232d8f8edabf784f95',
    dir: 'skills',
    rename: { prototype: 'emil-prototype' },
    skills: [
      'ask-emil', 'ui-research', 'prototype', 'emil-design-eng', 'apple-design', 'mobile-native', 'animation-vocabulary',
      'pick-ui-library', 'animate', 'choreograph', 'gestures', 'animate-expo', 'break-ui', 'interrupt-ui', 'fix-layout-shift',
      'review-animations', 'animation-performance', 'learn-taste', 'remove-animations', 'improve-animations',
      'find-animation-opportunities', 'write-swift', 'ask-sonner',
    ],
  },
  pstack: {
    repo: 'cursor/plugins',
    ref: '559923e0c8236ab1ca43d0ccf56a634248053548',
    // The copy of pstack that upstream generates for Claude Code.
    dir: 'harness/pstack/claude-code/skills',
    root: 'harness/pstack/claude-code',
    rename: { tdd: 'pstack-tdd', teach: 'pstack-teach' },
    // Without it pstack's skills start helpers on models of their own choosing, not the session's.
    rule: 'pstack-models.md',
    skills: [
      'poteto-help', 'poteto-mode', 'how', 'why', 'architect', 'arena', 'interrogate', 'blast-radius', 'benchmark-checklist',
      'create-verification-skill', 'maintain-verification-skill', 'correct', 'reflect', 'no-prose', 'no-comments',
      'in-your-own-words', 'reframe',
      // Run by poteto-mode or poteto-help, so they would point at nothing without these.
      'unslop', 'technical-writing', 'typescript-best-practices', 'figure-it-out', 'show-me-your-work', 'swarm', 'tdd', 'teach',
      ...PRINCIPLES,
    ],
  },
  higgsfield: {
    repo: 'higgsfield-ai/skills',
    ref: '27000402070db19d958789d05b3b52b6f4718d7c',
    // Each skill is a folder at the root of the repository.
    dir: '',
    rename: {},
    skills: ['generate', 'brandkit', 'faceless-video', 'marketplace-cards', 'product-photoshoot', 'soul-id', 'video-explainer', 'websites', 'youtube-thumbnail']
      .map((name) => `higgsfield-${name}`),
  },
  hyperframes: {
    repo: 'heygen-com/hyperframes',
    // Release v0.10.63.
    ref: '78f4432694ed91817a9be6b62e2c02fb46026855',
    dir: 'skills',
    rename: {},
    // The hyperframes skill sends all media work to media-use.
    skills: ['hyperframes', 'hyperframes-cli', 'hyperframes-registry', 'media-use'],
  },
};

/** The name a pack's skill has once installed. */
export const installedName = (pack, name) => pack.rename[name] ?? name;

/** Point a file's mentions of a renamed skill (/name, ../name/, `name`, **name**) at its new name. A web address that ends in the old name stays. */
export function renameRefs(text, rename) {
  return Object.entries(rename).reduce(
    (out, [from, to]) => out
      .replace(new RegExp(`(\\.\\./(?:skills/)?|\\./skills/|(?<![\\w./>-])/(?:pstack:)?)${from}(?![\\w-]|/<)`, 'g'), `$1${to}`)
      .replace(new RegExp(`(\`|\\*\\*)${from}\\1`, 'g'), `$1${to}$1`),
    text,
  );
}

// pstack's docs and README sit in ~/.claude/pstack, since ~/.claude/docs is not this pack's to fill.
const movedDocLinks = (text) => text.replace(/((?:\.\.\/){2,})(docs\/|README\.md)/g, '$1pstack/$2');

function skillFile(pack, name, rel, text) {
  let out = renameRefs(text, pack.rename);
  if (rel === 'SKILL.md') out = stripCallOnly(out).replace(/^name: .*$/m, `name: ${installedName(pack, name)}`);
  return pack.root ? movedDocLinks(out) : out;
}

/** The Claude Code adapter and the other docs, with their names and paths matching this install. */
function docFile(pack, claude, rel, text) {
  // These files sit one folder deeper than upstream has them, so a link out of docs/ climbs once more.
  let out = renameRefs(text, pack.rename).replace(/\]\(((?:\.\.\/)+)(skills|agents)\//g, ']($1../$2/');
  if (rel === 'README.md') out = out.replace(/\]\(\.\/(skills|agents)\//g, '](../$1/');
  if (rel === path.join('docs', 'harness', 'claude-code.md')) {
    out = out
      .replace(/`<pstack>` means the folder that holds `skills\/` and `docs\/`\./, `The skills are in \`${claude}/skills/\`; \`<pstack>\` is \`${claude}/pstack\`, which holds \`docs/\` and \`README.md\`.`)
      .replaceAll('<pstack>/skills/', `${claude}/skills/`)
      .replace(/pstack:(?=[a-z<])/g, '');
  }
  return out;
}

function agentFile(claude, text) {
  return text
    // A Cursor model slug is not one Claude Code accepts; without the line the agent follows the session's model.
    .replace(/^model: .*\r?\n/m, '')
    .replace(/With no path, before any other work,[\s\S]*?stop and tell your parent\./, `With no path, read \`${claude}/skills/poteto-mode/SKILL.md\`.`);
}

const filesIn = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** Fetch exactly the pinned commit into a new temporary folder. */
function checkout(pack) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-pack-'));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} of ${pack.repo} failed: ${(r.stderr || r.error?.message || '').trim()}`);
  };
  git('init', '--quiet');
  git('fetch', '--quiet', '--depth', '1', `https://github.com/${pack.repo}.git`, pack.ref);
  git('checkout', '--quiet', 'FETCH_HEAD');
  return dir;
}

/**
 * Copy one pack file. Pictures, fonts and audio are copied byte for byte: reading them as text
 * corrupts them. With `binaryOnly`, a text file is left as it is on disk.
 */
async function copyFile(ctx, source, target, edit, { binaryOnly = false } = {}) {
  const mode = fs.statSync(source).mode & 0o111 ? 0o755 : undefined;
  const bytes = fs.readFileSync(source);
  const text = isUtf8(bytes);
  if (text && binaryOnly) return;
  await ctx.writeFile(target, text ? edit(bytes.toString('utf8')) : bytes, { onConflict: 'replace', mode });
}

async function installSupport(ctx, pack, source, claude, options) {
  const root = path.join(source, pack.root);
  for (const file of [path.join(root, 'README.md'), ...filesIn(path.join(root, 'docs'))]) {
    const rel = path.relative(root, file);
    await copyFile(ctx, file, path.join(claude, 'pstack', rel), (text) => docFile(pack, claude, rel, text), options);
  }
  for (const file of filesIn(path.join(root, 'agents'))) {
    await copyFile(ctx, file, path.join(claude, 'agents', path.basename(file)), (text) => agentFile(claude, text), options);
  }
}

// The pins file's list of the skills and support files copied byte for byte. Setups before
// 2026.12.23.2 copied every file as text, which broke pictures, fonts and audio; a copy at its pin
// but missing from this list gets only those files copied again, so its text and local edits stay.
const BYTE_COPIES = 'copied byte for byte';

/**
 * Install `names` from a pinned pack into ~/.claude/skills. A skill already at this pin is left as it
 * is, except that a copy an older setup made gets its binary files again (see BYTE_COPIES);
 * anything else is written from the pinned commit, with a backup of each file it replaces.
 */
export async function installPack(ctx, pack, names, { fetch = checkout } = {}) {
  const pins = readPins(ctx);
  const exact = new Set(pins[BYTE_COPIES] ?? []);
  const claude = claudeDir(ctx);
  // Outside the pin check, so a run puts the rule back after a person deletes it.
  if (pack.rule) await ctx.writeFile(path.join(claude, 'rules', pack.rule), ctx.template(`pstack/${pack.rule}`), { onConflict: 'ask' });
  const due = [];
  const repair = [];
  for (const name of names) {
    const target = installedName(pack, name);
    if (!skillInstalled(ctx, target) || pins[target] !== pack.ref) due.push(name);
    else if (!exact.has(target)) repair.push(name);
    else ctx.ok(`skill ${target} already installed at ${pack.ref}`);
  }
  const supportKey = pack.root && `${pack.repo} support files`;
  const supportDue = supportKey && (due.length || pins[supportKey] !== pack.ref);
  const supportRepair = supportKey && !supportDue && !exact.has(supportKey);
  if (!due.length && !repair.length && !supportDue && !supportRepair) return;
  if (ctx.dryRun) {
    for (const name of due) ctx.info(`would install skill ${installedName(pack, name)} from ${pack.repo} at ${pack.ref.slice(0, 7)}`);
    if (supportDue) ctx.info(`would write the docs and agents of ${pack.repo} under ${claude}`);
    // One line for all the repairs of this call: which files are binary is known only after the fetch.
    const skills = repair.length === 1 ? `skill ${installedName(pack, repair[0])}` : repair.length && `${repair.length} skills`;
    const repaired = [skills, supportRepair && 'the docs and agents'].filter(Boolean).join(' and ');
    if (repaired) ctx.info(`would copy any pictures, fonts or audio in ${repaired} of ${pack.repo} again, in case an earlier setup broke them`);
    return;
  }
  const source = fetch(pack);
  try {
    for (const [list, binaryOnly] of [[due, false], [repair, true]]) {
      for (const name of list) {
        const from = path.join(source, pack.dir, name);
        for (const file of filesIn(from)) {
          const rel = path.relative(from, file);
          await copyFile(ctx, file, path.join(claude, 'skills', installedName(pack, name), rel), (text) => skillFile(pack, name, rel, text), { binaryOnly });
        }
      }
    }
    if (supportDue || supportRepair) await installSupport(ctx, pack, source, claude, { binaryOnly: supportRepair });
    ctx.updateJson(pinsFile(ctx), (data) => {
      const written = [...due, ...repair].map((name) => installedName(pack, name));
      for (const name of due) data[installedName(pack, name)] = pack.ref;
      if (supportKey) {
        data[supportKey] = pack.ref;
        written.push(supportKey);
      }
      data[BYTE_COPIES] = [...new Set([...(data[BYTE_COPIES] ?? []), ...written])];
    }, `versions of the skills from ${pack.repo}`);
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
  }
}
