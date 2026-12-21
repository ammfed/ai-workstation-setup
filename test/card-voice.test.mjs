// The card voice hook (templates/claude-code/bin/card-voice.mjs). Intent: cards must follow the
// person's writing rules (short, one question, plain words), and a card that breaks them is refused
// with the fix named. The limits are the ones the hook's header lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CARD_VOICE_MATCHER } from '../modules/claude-code/module.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'templates', 'claude-code', 'bin', 'card-voice.mjs');

// Runs the shipped hook once as Infinitary would before a card; '' when allowed.
function reply(toolInput, tool = 'mcp__infinitary__emit_card', raw, cwd) {
  const input = raw ?? JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, cwd });
  const r = spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout) return '';
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny');
  return out.permissionDecisionReason;
}

const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const GOOD = `<p>The hook is built and installed. People will not notice it; cards just get shorter.</p>
<form><fieldset><legend>Merge it now?</legend>
<label><input type="radio" name="merge" value="yes" data-inf-recommended> Yes</label>
<label><input type="radio" name="merge" value="no"> Not yet</label>
<label><input type="radio" name="merge" value="other" data-inf-write-in> Something else</label></fieldset>
<input type="hidden" name="token" value="x"></form>
<script>const a = "one two three"; // ignored -> text</script><style>.a { content: "—" }</style>
<svg viewBox="0 0 10 10"><text>${words(200)}</text></svg>
<details><summary>Evidence</summary><p>Run over sample cards.</p></details>`;

test('a short card with one question, hidden fields, scripts and a long svg passes', () => {
  assert.equal(reply({ title: 'Card voice hook is ready', body: GOOD }), '');
});

test('a card with no body (a prepared change story) passes', () => {
  assert.equal(reply({ title: 'Add the card voice hook', presentation: 3, actions: [{ id: 'merge' }] }), '');
});

test('open text over 120 words is refused with the count and the fix; 104 words pass', () => {
  const sentences = (n, tail) => `<p>${Array.from({ length: n }, () => `This is a short sentence with exactly ${tail}.`).join(' ')}</p>`;
  assert.match(reply({ title: 't', body: sentences(14, 'nine words') }), /open text is 126 words, over the 120 limit\. Cut it/);
  assert.equal(reply({ title: 't', body: sentences(13, 'eight') }), '');
});

test('the open limit counts words outside details only, and details are limited to 300', () => {
  assert.equal(reply({ title: 't', body: `<p>Short.</p><details><summary>More</summary>${Array.from({ length: 29 }, () => `<p>${words(10)}.</p>`).join('')}</details>` }), '');
  assert.match(reply({ title: 't', body: `<p>Short.</p><details><summary>More</summary>${Array.from({ length: 31 }, () => `<p>${words(10)}.</p>`).join('')}</details>` }), /folded text is 311 words, over the 300 limit/);
});

test('a sentence over 20 words is refused in the title, the reply, the open text and the folded text', () => {
  const long = `${words(21)}.`;
  for (const input of [{ title: long }, { title: 't', reply: long }, { title: 't', body: `<p>${long}</p>` }, { title: 't', body: `<details><p>${long}</p></details>` }]) {
    assert.match(reply(input), /1 sentence is over 20 words/, JSON.stringify(input).slice(0, 40));
  }
  assert.equal(reply({ title: 't', body: `<p>${words(20)}.</p><p>${words(20)}</p>` }), '', 'exactly 20 words, and block breaks split sentences');
  assert.match(reply({ title: 't', text: long }, 'mcp__infinitary__reply'), /over 20 words/);
});

test('more than one named question is refused; one group, a hidden field and a write-in are one question', () => {
  const two = '<input type="radio" name="a" value="1"><input type="radio" name="a" value="2"><select name="b"><option>x</option></select>';
  assert.match(reply({ title: 't', body: two }), /asks 2 questions \(a, b\)/);
  assert.equal(reply({ title: 't', body: '<input type="radio" name="a"><input type="radio" name="a"><input type="text" name="other" data-inf-write-in><input type="hidden" name="h">' }), '');
});

// Intent: a card must not rely on unticked recommended checkboxes; it offers an explicit radio choice.
const CHOICE = (items) => `<p>Three preferences can move over. Say which ones.</p>
<form><fieldset><legend>Which preferences should move?</legend>${items}
<label><input type="checkbox" name="prefs" value="other" data-inf-write-in> Something else</label></fieldset></form>`;
const BOX = (v, attrs = '') => `<label><input type="checkbox" name="prefs" value="${v}"${attrs}> ${v} preferences</label>`;

test('unchecked recommended checkboxes are refused and the fix names the radio choice', () => {
  const body = CHOICE(BOX('Writing', ' data-inf-recommended') + BOX('Review', ' data-inf-recommended') + BOX('Research'));
  const why = reply({ title: 'Choose preferences to move', body });
  assert.match(why, /2 checkboxes are marked data-inf-recommended but not checked/);
  assert.match(why, /Use the recommended set/);
  assert.match(why, /Choose items myself/);
  assert.match(reply({ title: 't', body: BOX('Writing', ' DATA-INF-RECOMMENDED') }), /1 checkbox is marked/);
  assert.match(reply({ title: 't', body: BOX('Writing', ' title="not checked" data-inf-recommended') }), /1 checkbox is marked/, 'quoted text is not a checked marker');
});

test('the explicit radio pattern, plain checkboxes and checked recommended checkboxes pass', () => {
  const radios = `<p>Pick how to choose.</p><form><fieldset><legend>Which preferences should move?</legend>
<label><input type="radio" name="mode" value="recommended" data-inf-recommended> Use the recommended set</label>
<label><input type="radio" name="mode" value="manual"> Choose items myself</label></fieldset></form>`;
  assert.equal(reply({ title: 'Choose preferences to move', body: radios }), '');
  assert.equal(reply({ title: 't', body: CHOICE(BOX('Writing') + BOX('Review')) }), '');
  assert.equal(reply({ title: 't', body: CHOICE(BOX('Writing', ' data-inf-recommended checked') + BOX('Review', ' data-inf-recommended checked="checked"')) }), '', 'careful-review exception');
  assert.equal(reply({ title: 't', body: BOX('Writing', ' title="use data-inf-recommended"') }), '', 'quoted text is not a recommended marker');
});

test('an em dash is refused anywhere, and an arrow only in open text', () => {
  assert.match(reply({ title: 'Fast \u2014 simple' }), /em dash/);
  assert.match(reply({ title: 't', body: '<details><p>Folded \u2014 text.</p></details>' }), /em dash/);
  assert.match(reply({ title: 't', body: '<p>Move on &mdash; now.</p>' }), /em dash/);
  for (const a of ['A \u2192 B', 'A -&gt; B', 'A =&gt; B', 'A \u21d2 B', 'A &rarr; B']) assert.match(reply({ title: 't', body: `<p>${a}</p>` }), /arrow shorthand/, a);
  assert.equal(reply({ title: 't', body: '<details><p>A -&gt; B</p></details><script>a => b</script>' }), '');
});

test('task codes, direction ids, card ids and commit hashes are refused in open text, not in details', () => {
  for (const id of ['ABC-12', 'd:example-rule', 'card-1a2b3c4d-5', 'card-5e6f7a8b-example-name', '3fa91c2', '3fa91c2d4e5b60718293a4b5c6d7e8f901a2b3c4']) {
    assert.match(reply({ title: 't', body: `<p>See ${id} for more.</p>` }), /internal ids/, id);
    assert.equal(reply({ title: 't', body: `<details><p>See ${id} for more.</p></details>` }), '', `${id} folded`);
  }
  assert.equal(reply({ title: 't', body: '<p>Uses UTF-8 and SHA-256, a card-based layout, and the word defaced.</p>' }), '');
});

test('padding words are refused wherever they stand', () => {
  for (const w of ['leverage', 'a robust fix', 'seamless', 'delve', 'comprehensive', 'utilize', 'in order to', "it\u2019s worth noting", 'essentially', 'Basically']) {
    assert.match(reply({ title: 't', body: `<p>We ${w} it.</p>` }), /Padding words/, w);
  }
  assert.match(reply({ title: 't', reply: 'It is essentially done.' }), /Padding words: essentially/);
});

test('one reason names every fault, each with a fix', () => {
  const why = reply({ title: 'Big \u2014 card', body: `<p>${words(30)}. See ABC-12 -&gt; done.</p><input name="a"><input name="b">` });
  for (const part of ['over 20 words', 'asks 2 questions', 'em dash', 'arrow shorthand', 'internal ids']) assert.match(why, new RegExp(part));
  assert.match(why, /^Card voice: not shown\. Fix these and send it again\.\n1\. /);
});

test('body_file is read when it is absolute, and an unreadable file or payload allows the call', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-voice-'));
  const file = path.join(dir, 'card.html');
  fs.writeFileSync(file, `<p>${words(21)}.</p>`);
  assert.match(reply({ title: 't', body_file: file }), /over 20 words/);
  assert.equal(reply({ title: 't', body_file: path.join(dir, 'missing.html') }), '');
  assert.equal(reply(null, '', 'not json'), '');
  assert.equal(reply(null, '', ''), '');
  assert.equal(reply({ title: 'a \u2014 b' }, 'mcp__infinitary__other_tool'), '', 'only emit_card and reply are read');
  fs.rmSync(dir, { recursive: true });
});

test('a relative body_file is read from the task card folder named by the payload cwd, and nowhere else', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-data-'));
  const work = path.join(data, 'worktrees', 'abc123');
  const folder = path.join(data, 'crewmates', 'abc123', 'card-bodies');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'card.html'), `<p>${words(21)}.</p>`);
  fs.writeFileSync(path.join(work, 'index.html'), `<p>${words(21)}.</p>`);
  fs.writeFileSync(path.join(work, 'other.html'), `<p>${words(21)}.</p>`);
  assert.match(reply({ title: 't', body_file: 'card.html' }, undefined, undefined, work), /over 20 words/);
  assert.equal(reply({ title: 't', body_file: 'index.html' }, undefined, undefined, work), '', 'a working copy file is not the card');
  assert.equal(reply({ title: 't', body_file: '../../../worktrees/abc123/other.html' }, undefined, undefined, work), '', 'no leaving the card folder');
  assert.equal(reply({ title: 't', body_file: 'card.html' }), '', 'no cwd: allowed');
  fs.rmSync(data, { recursive: true });
});

test('the card voice hook is off unless the person says yes, and on it registers on emit_card and reply only', () => {
  const run = (text) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-home-'));
    const answers = path.join(home, 'answers.env');
    fs.writeFileSync(answers, text);
    const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib', 'installer.mjs'), '--dry-run', '--yes', '--modules', 'claude-code', '--answers', answers], { encoding: 'utf8', env });
    return { home, out: r.stdout + r.stderr };
  };
  const off = run('');
  assert.doesNotMatch(off.out, /would (write|update).*card-voice/, off.out);
  const on = run('CLAUDE_CARD_VOICE=yes\n');
  assert.match(on.out, /Settings, General, Hooks/, 'the person is told to turn the hook on in Infinitary');
  assert.doesNotMatch(off.out, /Settings, General, Hooks/);
  assert.match(on.out, /PreToolUse hook card-voice\.mjs/, on.out);
  assert.ok(on.out.includes(`would write ${path.join(on.home, '.claude', 'hooks', 'card-voice.mjs')}`), on.out);
  const matcher = new RegExp(CARD_VOICE_MATCHER);
  for (const t of ['mcp__infinitary__emit_card', 'mcp__infinitary__reply']) assert.ok(matcher.test(t), t);
  for (const t of ['mcp__infinitary__report', 'mcp__infinitary__reply_all', 'Bash', 'emit_card']) assert.ok(!matcher.test(t), t);
  assert.match(fs.readFileSync(path.join(repoRoot, 'answers.example.env'), 'utf8'), /^CLAUDE_CARD_VOICE=no$/m);
  for (const d of [off.home, on.home]) fs.rmSync(d, { recursive: true });
});
