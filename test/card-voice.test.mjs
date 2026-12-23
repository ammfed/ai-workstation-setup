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

// Intent: in current Infinitary a crewmate sends cards with `infinitary-card-axi emit` and `reply`
// in its shell, and a hook sees each as Bash with the line in command, or as
// mcp__infinitary__app_command under a sandbox policy (Infinitary's docs/hooks.md, "The wire").
// The lines below are written the way crewmates write them, per the command's --help forms.
function taskFolders() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-shell-'));
  const work = path.join(data, 'worktrees', 'abc123');
  const cards = path.join(data, 'crewmates', 'abc123', 'card-bodies');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(cards, { recursive: true });
  return { data, work, cards };
}
const shell = (command, cwd, tool = 'Bash') => reply({ command, description: 'Show a card' }, tool, undefined, cwd);
const LONG = `${words(21)}.`;

test('a card sent from the shell or the command tool is refused like an emit_card call', () => {
  const { data, work, cards } = taskFolders();
  fs.writeFileSync(path.join(cards, 'bad.html'), `<p>${LONG}</p>`);
  fs.writeFileSync(path.join(cards, 'good.html'), GOOD);
  const bad = `infinitary-card-axi emit --title "One check needs you" --id voice-gap --body-file bad.html --asking --actions '[{"id":"accept","label":"Ship it","default":true}]'`;
  for (const tool of ['Bash', 'mcp__infinitary__app_command']) {
    assert.match(shell(bad, work, tool), /^Card voice: not shown\. Fix this and send it again\.\n1\. 1 sentence is over 20 words \(open text, 21 words/, tool);
  }
  assert.equal(shell(bad.replace('bad.html', 'good.html'), work), '');
  assert.match(shell(`infinitary-card-axi reply --card-id card-x --text '${LONG}'`, work), /reply, 21 words/);
  assert.equal(shell(`infinitary-card-axi reply --card-id card-x --text 'The tests pass now.'`, work), '');
  fs.rmSync(data, { recursive: true });
});

test('every way the card command takes a title, body or reply is read', () => {
  const { data, work, cards } = taskFolders();
  fs.writeFileSync(path.join(cards, 'good.html'), GOOD);
  fs.writeFileSync(path.join(work, 'call.json'), JSON.stringify({ title: 'Fast \u2014 fix', body_file: 'good.html' }));
  fs.writeFileSync(path.join(work, 'title.txt'), 'Fast \u2014 fix');
  const dash = /em dash/;
  for (const line of [
    "infinitary-card-axi emit 'Fast \u2014 fix' --body-file good.html",
    'infinitary-card-axi emit --title="Fast \u2014 fix"',
    'infinitary-card-axi emit --asking true --title "Fast \u2014 fix"',
    'infinitary-card-axi emit --asking "Fast \u2014 fix"',
    "infinitary-card-axi emit --input '{\"title\":\"Fast \u2014 fix\"}'",
    'infinitary-card-axi emit --input @call.json',
    'infinitary-card-axi emit --input call.json --id x',
    'infinitary-card-axi emit --title-file title.txt',
    "infinitary-card-axi emit --title ok --body \"$(cat <<'EOF'\n<p>Fast \u2014 fix, it's done (mostly).</p>\nEOF\n)\"",
    "infinitary-card-axi emit --title ok --reply $'Fast \\u2014 fix'".replace('\\u2014', '\u2014'),
    "infinitary-card-axi emit --title ok --body_file good.html --reply 'Fast \u2014 fix'",
    'git add -A && git commit -qm wip; infinitary-card-axi emit --title "Fast \u2014 fix"',
    'env LANG=C /opt/bin/infinitary-card-axi emit --title "Fast \u2014 fix"',
    'if true; then infinitary-card-axi emit --title "Fast \u2014 fix"; fi',
    'infinitary-card-axi emit --title "Fast \u2014 fix" 2>&1 | tail -3',
  ]) {
    assert.match(shell(line, work), dash, line);
  }
  const two = shell(`infinitary-card-axi emit --title 'A \u2014 b'; infinitary-card-axi reply --card-id c --text '${LONG}'`, work);
  assert.match(two, /^1\. Card 1 of 2: There is an em dash/m);
  assert.match(two, /^2\. Card 2 of 2: 1 sentence is over 20 words/m);
  fs.rmSync(data, { recursive: true });
});

test('other commands, help and values the shell computes at run time are let through', () => {
  const { data, work, cards } = taskFolders();
  fs.writeFileSync(path.join(cards, 'old.html'), `<p>${LONG}</p>`);
  fs.writeFileSync(path.join(work, 'title.txt'), 'Fast \u2014 fix');
  for (const line of [
    'git push --dry-run origin HEAD',
    'infinitary-task-axi progress --text "Fast \u2014 fix"',
    'echo infinitary-card-axi emit --title "Fast \u2014 fix"',
    'grep -rn "infinitary-card-axi emit --title \u2014" docs',
    'infinitary-card-axi emit --help --full',
    'infinitary-card-axi close --card-id "Fast \u2014 fix"',
    'infinitary-card-axi emit --title "$TITLE"',
    'infinitary-card-axi emit --title "$(cat title.txt)"',
    "infinitary-card-axi emit --title ok --body $(cat <<'EOF'\n<p>Fast \u2014 fix</p>\nEOF\n)",
    'infinitary-card-axi emit --title',
    "infinitary-card-axi emit --title 'one \u2014' 'two'",
    "infinitary-card-axi emit --title 'unclosed \u2014",
    // The line writes the body file before the card is sent, so the copy on disk is not the card.
    `cat > ${path.join(cards, 'old.html')} <<'EOF'\n<p>Short.</p>\nEOF\ninfinitary-card-axi emit --title ok --body-file ${path.join(cards, 'old.html')}`,
    `cd elsewhere && infinitary-card-axi emit --title-file title.txt`,
  ]) {
    assert.equal(shell(line, work), '', line);
  }
  assert.match(shell('infinitary-card-axi emit --title ok --body-file old.html', work), /over 20 words/, 'the same file is read when the line does not name it again');
  assert.match(shell('infinitary-card-axi emit --title-file title.txt', work), /em dash/, 'and a title file is read when no cd comes first');
  fs.rmSync(data, { recursive: true });
});

test('the card voice hook is off unless the person says yes, and on it registers on the card calls only', () => {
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
  for (const t of ['Bash', 'mcp__infinitary__app_command', 'mcp__infinitary__emit_card', 'mcp__infinitary__reply']) assert.ok(matcher.test(t), t);
  for (const t of ['mcp__infinitary__report', 'mcp__infinitary__reply_all', 'BashOutput', 'Write', 'emit_card']) assert.ok(!matcher.test(t), t);
  // Infinitary keeps running the copy it approved until Turn on is pressed again (docs/hooks.md).
  assert.match(on.out, /press Turn on beside each of these, and again beside any marked Changed: [^\n]*card-voice\.mjs/, on.out);
  assert.match(fs.readFileSync(path.join(repoRoot, 'answers.example.env'), 'utf8'), /^CLAUDE_CARD_VOICE=no$/m);
  for (const d of [off.home, on.home]) fs.rmSync(d, { recursive: true });
});
