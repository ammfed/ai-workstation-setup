// The private overlay (lib/overlay.mjs) and the full workflow preset (answers.full-workflow.env).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context, detectPlatform } from '../lib/context.mjs';
import { applyOverlay, mergePatch, readOverlay } from '../lib/overlay.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function context(home, answers = {}) {
  const ctx = new Context({ platform: { ...detectPlatform(), home }, dryRun: false, interactive: false, answers: new Map(Object.entries(answers)), prompter: null, repoRoot });
  ctx.beginModule('test');
  return ctx;
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-test-'));
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test('a merge patch merges objects key by key, removes a key with null and replaces lists whole', () => {
  const out = mergePatch({ a: 1, b: { c: 2, d: 3 }, list: [1, 2], gone: true }, { b: { d: 4, e: 5 }, list: [9], gone: null, f: 'new' });
  assert.deepEqual(out, { a: 1, b: { c: 2, d: 4, e: 5 }, list: [9], f: 'new' });
});

test('edits replace text once, in order, and the result keeps a JSON merge first', () => {
  const text = `${JSON.stringify({ provider: 'openai', name: 'x' }, null, 2)}\n`;
  const out = applyOverlay(text, { merge: { provider: 'gemini' }, edits: [{ find: '"name": "x"', replace: '"name": "y"' }] });
  assert.deepEqual(JSON.parse(out), { provider: 'gemini', name: 'y' });
  assert.ok(out.endsWith('}\n'));
  assert.equal(applyOverlay('a $& b', { edits: [{ find: 'b', replace: '$&c' }] }), 'a $& $&c', 'replace text is literal');
});

test('an edit whose text the template no longer writes fails and names the edit, instead of dropping your change', () => {
  assert.throws(() => applyOverlay('the template changed\n', { edits: [{ find: 'old line', replace: 'mine' }] }, 'my.overlay.json'), /my\.overlay\.json: edit 1 no longer matches/);
  assert.throws(() => applyOverlay('twice twice\n', { edits: [{ find: 'twice', replace: 'once' }] }), /edit 1 matches 2 places/);
  assert.throws(() => applyOverlay('# not json\n', { merge: { a: 1 } }), /"merge" works only on a JSON file/);
});

test('an overlay file with an unknown key is refused', () => {
  const dir = tmp();
  const file = path.join(dir, 'x.overlay.json');
  put(file, JSON.stringify({ merge: {}, replace: 'all' }));
  assert.throws(() => readOverlay(file), /unknown key replace/);
  put(file, JSON.stringify({ '// why': 'a note', edits: [] }));
  assert.deepEqual(readOverlay(file).edits, []);
});

test('writeFile lays your overlay over the file it writes, and leaves files without one as rendered', async () => {
  const home = tmp();
  const overlay = path.join(home, 'overlay');
  put(path.join(overlay, '.config', 'tool', 'config.json.overlay.json'), JSON.stringify({ merge: { mine: true } }));
  const ctx = context(home, { SETUP_OVERLAY: overlay });
  await ctx.writeFile(path.join(home, '.config', 'tool', 'config.json'), `${JSON.stringify({ shared: 1 }, null, 2)}\n`);
  await ctx.writeFile(path.join(home, '.config', 'tool', 'other.txt'), 'plain\n');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.config', 'tool', 'config.json'), 'utf8')), { shared: 1, mine: true });
  assert.equal(fs.readFileSync(path.join(home, '.config', 'tool', 'other.txt'), 'utf8'), 'plain\n');
  // A second run finds the overlaid file up to date.
  const again = context(home, { SETUP_OVERLAY: overlay });
  assert.equal(await again.writeFile(path.join(home, '.config', 'tool', 'config.json'), `${JSON.stringify({ shared: 1 }, null, 2)}\n`), false);
});

test('a stale edit fails the write and leaves your file as it was', async () => {
  const home = tmp();
  const overlay = path.join(home, 'overlay');
  const target = path.join(home, 'rules.md');
  put(path.join(overlay, 'rules.md.overlay.json'), JSON.stringify({ edits: [{ find: 'old template line', replace: 'my line' }] }));
  put(target, 'my line\n');
  const ctx = context(home, { SETUP_OVERLAY: overlay });
  await assert.rejects(ctx.writeFile(target, 'new template line\n', { onConflict: 'replace' }), /edit 1 no longer matches/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'my line\n');
});

test('a named overlay folder that is missing stops every write; the default folder is used only when it exists', async () => {
  const home = tmp();
  const ctx = context(home, { SETUP_OVERLAY: path.join(home, 'nowhere') });
  await assert.rejects(ctx.writeFile(path.join(home, 'a.txt'), 'x\n'), /SETUP_OVERLAY folder .*nowhere does not exist/);
  assert.equal(fs.existsSync(path.join(home, 'a.txt')), false);
  const plain = context(home);
  await plain.writeFile(path.join(home, 'a.txt'), 'x\n');
  assert.equal(fs.readFileSync(path.join(home, 'a.txt'), 'utf8'), 'x\n');
  put(path.join(home, '.dotfiles', 'setup-overlay', 'b.txt.overlay.json'), JSON.stringify({ edits: [{ find: 'x', replace: 'y' }] }));
  await context(home).writeFile(path.join(home, 'b.txt'), 'x\n');
  assert.equal(fs.readFileSync(path.join(home, 'b.txt'), 'utf8'), 'y\n');
  const off = context(home, { SETUP_OVERLAY: '' });
  await off.writeFile(path.join(home, 'c.txt'), 'x\n');
  assert.equal(fs.readFileSync(path.join(home, 'c.txt'), 'utf8'), 'x\n');
});

test('the full workflow preset names only known keys, holds nothing personal, and plans cleanly on every platform', () => {
  const preset = fs.readFileSync(path.join(repoRoot, 'answers.full-workflow.env'), 'utf8');
  const example = fs.readFileSync(path.join(repoRoot, 'answers.example.env'), 'utf8');
  const keys = (t) => [...t.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]);
  assert.deepEqual(keys(preset), keys(example), 'the preset has the example file\'s keys, in its order');
  assert.doesNotMatch(preset, /\/home\/|\/Users\/|C:\\\\Users|@[a-z0-9-]+\.[a-z]/i, 'no full home paths or emails');
  assert.match(preset, /^DAILY_SYNC_BACKUP_REMOTE=https:\/\/github\.com\/<you>\/workstation-backup$/m);
  assert.match(preset, /^DAILY_SYNC_CLICKUP_WORKSPACE=$/m);
  assert.match(preset, /^FIRSTMATE_MATE_HOMES=all$/m);
  assert.match(preset, /^PREFS_TASTE_PRESET=yes$/m);
  for (const name of ['clickup', 'daily-sync', 'ledger', 'voice-mode', 'terminal']) assert.match(preset, new RegExp(`^MODULES=.*\\b${name}\\b`, 'm'), name);
  for (const os of ['linux', 'macos', 'wsl', 'windows']) {
    const home = tmp();
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib/installer.mjs'), '--dry-run', '--yes', '--platform', os, '--answers', path.join(repoRoot, 'answers.full-workflow.env')], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', VAULT_PATH: '', FM_HOME: '' },
      stdin: 'ignore',
    });
    assert.equal(r.status, 0, `${os}: ${r.stdout.slice(-3000)}${r.stderr}`);
    assert.doesNotMatch(r.stdout, /unknown key/i, os);
  }
});
