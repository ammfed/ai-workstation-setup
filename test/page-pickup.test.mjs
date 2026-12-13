// Tests for templates/preferences/bin/page-pickup.mjs: who a page belongs to, one note per
// home with no answer text, once per answer across runs, a failed note sent again, and the
// timer it is scheduled with (lib/schedule.mjs).
// Run: node --test test/page-pickup.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchdPlist, scheduleEvery, systemdUnits } from '../lib/schedule.mjs';
import { ownerOf, owners, plan } from '../templates/preferences/bin/page-pickup.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'templates', 'preferences', 'bin', 'page-pickup.mjs');
const unix = process.platform !== 'win32';
const SECRET = 'the-answer-text-must-not-travel';

// A main home with one worker task (its own worktree) and one second-mate home, a fake
// fm-inbox.sh that logs each note, and a Lavish state file the test rewrites between runs.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-pickup-'));
  const main = path.join(root, 'main');
  const mate = path.join(root, 'mate');
  const worktree = path.join(root, 'wt', 'w1');
  for (const d of [path.join(main, 'state'), path.join(mate, 'state'), worktree, path.join(root, 'lavish'), path.join(root, 'cfg')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(main, 'state', 'w1.meta'), `worktree=${worktree}\nkind=ship\n`);
  fs.writeFileSync(path.join(main, 'state', 'mate.meta'), `worktree=${mate}\nkind=secondmate\nhome=${mate}\n`);
  const log = path.join(root, 'inbox.log');
  const inbox = path.join(root, 'fm-inbox.sh');
  fs.writeFileSync(inbox, `#!/bin/sh\nbody=$(cat)\nprintf '%s\\t%s\\t%s\\n' "$FM_HOME" "$*" "$(printf %s "$body" | tr '\\n' '~')" >> "${log}"\nexit "\${FAKE_EXIT:-0}"\n`, { mode: 0o755 });
  const config = path.join(root, 'cfg', 'config.json');
  fs.writeFileSync(config, JSON.stringify({ inbox, home: main, days: 14 }));
  const page = (file, title) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `<!doctype html><title>${title}</title><p>page</p>`);
    return file;
  };
  const files = {
    worker: page(path.join(worktree, 'review', 'plan.html'), 'Plan review'),
    mate: page(path.join(mate, 'data', 'old-task', 'cards.html'), 'Mate cards'),
    stray: page(path.join(root, 'elsewhere', 'loose.html'), 'Loose page'),
    collected: page(path.join(worktree, 'done.html'), 'Done page'),
    waiting: page(path.join(worktree, 'wait.html'), 'Waiting page'),
  };
  const now = new Date().toISOString();
  const answered = (key, file, n = 1) => ({
    key, file, status: 'open', updated_at: now,
    prompts: Array.from({ length: n }, (_, i) => ({ uid: '', prompt: `${SECRET} ${i}` })),
    chat: [{ role: 'agent', text: 'question' }, { role: 'user', text: SECRET, at: now }],
  });
  const sessions = {
    worker: answered('aaaa000000000001', files.worker),
    mate: answered('aaaa000000000002', files.mate),
    stray: answered('aaaa000000000003', files.stray),
    collected: { key: 'aaaa000000000004', file: files.collected, status: 'open', updated_at: now, prompts: [], chat: [{ role: 'agent', text: 'q' }, { role: 'user', text: SECRET, at: now }] },
    waiting: { key: 'aaaa000000000005', file: files.waiting, status: 'open', updated_at: now, prompts: [], chat: [{ role: 'agent', text: 'q' }] },
  };
  const save = () => fs.writeFileSync(path.join(root, 'lavish', 'state.json'), JSON.stringify({ sessions }));
  save();
  const run = (args = [], env = {}) => {
    const r = spawnSync(process.execPath, [script, '--config', config, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, LAVISH_AXI_STATE_DIR: path.join(root, 'lavish'), ...env } });
    const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
    fs.rmSync(log, { force: true });
    return { status: r.status, out: r.stdout + r.stderr, notes: lines.map((l) => { const [home, args, body] = l.split('\t'); return { home, args, body }; }) };
  };
  return { root, main, mate, worktree, files, sessions, save, run, record: path.join(root, 'cfg', 'notified.json') };
}

test('a page belongs to the deepest task or home that holds its file, else the main home', () => {
  const f = fixture();
  const places = owners(f.main);
  assert.deepEqual(ownerOf(f.files.worker, places, f.main), { home: f.main, task: 'w1', recorded: true });
  assert.deepEqual(ownerOf(f.files.mate, places, f.main), { home: f.mate, task: null, recorded: true });
  assert.deepEqual(ownerOf(f.files.stray, places, f.main), { home: f.main, task: null, recorded: false });
  // A task's data folder in its home counts as the task's, even when the page is not in its worktree.
  const inData = path.join(f.main, 'data', 'w1', 'brief-page.html');
  assert.equal(ownerOf(inData, places, f.main).task, 'w1');
  // A second-mate home that is gone is no place to wake: its pages fall back to the main home.
  fs.rmSync(path.join(f.mate, 'state'), { recursive: true });
  assert.deepEqual(ownerOf(f.files.mate, owners(f.main), f.main), { home: f.main, task: null, recorded: false });
});

test('the plan skips collected, waiting and already announced pages', () => {
  const pages = [
    { file: '/x/a.html', key: 'a', state: 'answered', answerId: '1' },
    { file: '/x/b.html', key: 'b', state: 'answered', answerId: '2' },
    { file: '/x/c.html', key: 'c', state: 'answered-collected', answerId: null },
    { file: '/x/d.html', key: 'd', state: 'waiting', answerId: null },
  ];
  const { notes, keep } = plan({ pages, record: { a: '1', c: 'old' }, places: [], mainHome: '/main', title: () => 'T' });
  assert.equal(notes.length, 1);
  assert.deepEqual(notes[0].items.map((i) => i.id), ['b']);
  assert.deepEqual(keep, { a: '1' }, 'a collected page drops out of the record');
});

test('one note per owning home, with page id, title, file and task, and never the answer', { skip: !unix }, () => {
  const f = fixture();
  const r = f.run();
  assert.equal(r.status, 0, r.out);
  assert.equal(r.notes.length, 2, r.out);
  const toMain = r.notes.find((n) => n.home === f.main);
  const toMate = r.notes.find((n) => n.home === f.mate);
  assert.match(toMain.args, /^note --request-id page-pickup:[0-9a-f]{24} -$/);
  assert.match(toMain.body, /page aaaa000000000001, "Plan review", file .*plan\.html, made by task w1/);
  assert.match(toMain.body, /page aaaa000000000003, "Loose page", file .*loose\.html, owner not recorded/);
  assert.match(toMate.body, /page aaaa000000000002, "Mate cards", .*made in this home, no task recorded/);
  for (const n of r.notes) {
    assert.doesNotMatch(n.body, new RegExp(SECRET), 'no answer text in a note');
    assert.doesNotMatch(n.body, /Done page|Waiting page/, 'collected and waiting pages are not announced');
  }
});

test('a page is announced once per new answer, and again only when answered again', { skip: !unix }, () => {
  const f = fixture();
  assert.equal(f.run().notes.length, 2);
  assert.deepEqual(f.run().notes, [], 'a second run with no new answer sends nothing');

  // The worker page is answered a second time before anyone collected it: only it comes back.
  f.sessions.worker.prompts.push({ uid: '', prompt: `${SECRET} again` });
  f.save();
  const again = f.run();
  assert.equal(again.notes.length, 1);
  assert.equal(again.notes[0].home, f.main);
  assert.match(again.notes[0].body, /aaaa000000000001/);
  assert.doesNotMatch(again.notes[0].body, /aaaa000000000003/);
  assert.deepEqual(f.run().notes, []);

  // Once collected, the page leaves the record; a later answer is announced again.
  f.sessions.worker.prompts = [];
  f.save();
  assert.deepEqual(f.run().notes, []);
  assert.equal(JSON.parse(fs.readFileSync(f.record, 'utf8')).notified.aaaa000000000001, undefined);
  f.sessions.worker.prompts = [{ uid: 'p9', prompt: SECRET }];
  f.save();
  assert.equal(f.run().notes.length, 1);
});

test('a failed note is not recorded and goes again, with the same request id', { skip: !unix }, () => {
  const f = fixture();
  const failed = f.run([], { FAKE_EXIT: '1' });
  assert.equal(failed.status, 1);
  assert.match(failed.out, /FAILED \(exit 1/);
  const retry = f.run();
  assert.equal(retry.status, 0);
  assert.deepEqual(retry.notes.map((n) => n.args).sort(), failed.notes.map((n) => n.args).sort(), 'the repeat carries the same request ids');
  assert.deepEqual(f.run().notes, []);
});

test('a dry run sends and records nothing; old pages are left out', { skip: !unix }, () => {
  const f = fixture();
  const dry = f.run(['--dry-run']);
  assert.equal(dry.status, 0);
  assert.deepEqual(dry.notes, []);
  assert.match(dry.out, /would send a note for 2 page\(s\)/);
  assert.equal(fs.existsSync(f.record), false);

  for (const s of Object.values(f.sessions)) s.updated_at = '2020-01-01T00:00:00.000Z';
  f.save();
  assert.deepEqual(f.run().notes, [], 'pages older than the window wake nobody');
});

test('a missing config is an error, not a silent success', { skip: !unix }, () => {
  const r = spawnSync(process.execPath, [script, '--config', path.join(os.tmpdir(), 'no-such-pickup', 'config.json')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no config at/);
});

test('the timer runs every few minutes and survives a reboot', async () => {
  const spec = { name: 'page-pickup', tag: 'tag', what: 'Wake', label: 'local.x.page-pickup', script: '/s/page-pickup.mjs', minutes: 5 };
  const { service, timer } = systemdUnits(spec);
  assert.match(service, /^Type=oneshot$/m);
  assert.match(service, /^ExecStart=".*" "\/s\/page-pickup\.mjs"$/m);
  assert.match(timer, /^OnBootSec=2min$/m);
  assert.match(timer, /^OnUnitActiveSec=5min$/m);
  assert.match(timer, /^WantedBy=timers\.target$/m);
  assert.match(launchdPlist(spec), /<key>StartInterval<\/key><integer>300<\/integer>/);
  await assert.rejects(scheduleEvery({ os: 'linux' }, { ...spec, minutes: 0 }), /whole number from 1 to 59/);
});

test('the installer plan sets the pickup up only when asked, and not on Windows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-pickup-answers-'));
  const base = fs.readFileSync(path.join(repoRoot, 'answers.example.env'), 'utf8');
  const dry = (value, platform) => {
    const answers = path.join(dir, `${value}-${platform}.env`);
    fs.writeFileSync(answers, base.replace(/^PREFS_PAGE_PICKUP=.*$/m, `PREFS_PAGE_PICKUP=${value}`));
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'lib', 'installer.mjs'), '--dry-run', '--yes', '--modules', 'preferences', '--answers', answers, '--platform', platform], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout;
  };
  assert.doesNotMatch(dry('no', 'macos'), /page-pickup/);
  const on = dry('yes', 'macos');
  assert.match(on, /page-pickup\.mjs/);
  assert.match(on, /local\.ai-workstation-setup\.page-pickup\.plist/);
  assert.match(dry('yes', 'windows'), /Firstmate runs in WSL/);
});
