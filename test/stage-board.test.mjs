import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Intent: the user's ask to ship the stage board script with the installer. The script opens, moves, closes and reopens
// the phase issues and the board, builds each issue from the playbook beside it, supports --dry-run and changes nothing
// on a second run (playbook rule K5).
const repo = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const script = repo('templates/stage-board/stage-board.sh');
const playbook = repo('test/fixtures/stage-board-playbook.md');

// A stand-in for gh that keeps its issues, labels and board in a JSON file. These tests do not reach a real GitHub board.
const standIn = String.raw`#!/usr/bin/env node
const fs = require('fs');
const state = process.env.GH_STATE;
const db = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : { labels: [], issues: [], projects: [], log: [] };
const args = process.argv.slice(2);
db.log.push(args.join(' '));
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const out = (value) => process.stdout.write(typeof value === 'string' ? value + '\n' : JSON.stringify(value));
const issue = (n) => db.issues.find((i) => i.number === Number(n));
const board = (n = args[2]) => db.projects.find((p) => p.number === Number(n));
const [a, b] = args;
if (a === 'label' && b === 'create') {
  if (!db.labels.includes(args[2])) db.labels.push(args[2]);
} else if (a === 'issue' && b === 'list') {
  const label = flag('--label');
  if (process.env.GH_FAIL_LIST) { process.stderr.write('stand-in gh: HTTP 502\n'); process.exit(1); }
  out(db.issues.filter((i) => !label || i.labels.includes(label)).map(({ number, title, state: s, labels }) => ({ number, title, state: s, labels: labels.map((name) => ({ name })) })));
} else if (a === 'issue' && b === 'create') {
  const number = db.issues.length + 1;
  db.issues.push({ number, id: 9000 + number, title: flag('--title'), body: fs.readFileSync(flag('--body-file'), 'utf8'), labels: flag('--label').split(','), state: 'OPEN', subOf: null, blockedBy: [], comments: [] });
  out('https://github.com/' + flag('--repo') + '/issues/' + number);
} else if (a === 'issue' && (b === 'close' || b === 'reopen')) {
  if (process.env.GH_FAIL_CLOSE) { process.stderr.write('stand-in gh: HTTP 502\n'); process.exit(1); }
  const i = issue(args[2]); i.state = b === 'close' ? 'CLOSED' : 'OPEN';
  if (flag('--comment')) i.comments.push(flag('--comment'));
} else if (a === 'issue' && b === 'view') {
  out({ state: issue(args[2]).state, body: issue(args[2]).body });
} else if (a === 'issue' && b === 'edit') {
  const i = issue(args[2]);
  const gone = flag('--remove-label');
  if (gone) i.labels = i.labels.filter((name) => !gone.split(',').includes(name));
  else i.body = fs.readFileSync(flag('--body-file'), 'utf8');
} else if (a === 'api' && args[1] === 'graphql') {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const of = db.projects.find((p) => p.id === (input.variables.p ?? input.variables.f.slice(3)));
  if (input.query.includes('createProjectV2View')) of.views.push({ name: 'Stages', layout: 'BOARD_LAYOUT', verticalGroupByFields: { nodes: [{ name: 'Status' }] } });
  else if (input.query.includes('views(')) out({ data: { node: { views: { nodes: of.views } } } });
  else of.statusOptions = input.variables.o.map((o) => o.name);
} else if (a === 'api') {
  const path = args.find((x) => x.startsWith('repos/'));
  const [, , , , n, kind] = path.split('/');
  const post = args.includes('POST');
  const id = (args.find((x) => /^(sub_issue_id|issue_id)=/.test(x)) || '').split('=')[1];
  if (!kind) out({ id: issue(n).id });
  else if (kind === 'sub_issues' && !post) out(db.issues.filter((i) => i.subOf === Number(n)).map(({ number }) => ({ number })));
  else if (kind === 'sub_issues') db.issues.find((i) => i.id === Number(id)).subOf = Number(n);
  else if (!post) out(issue(n).blockedBy.map((number) => ({ number })));
  else issue(n).blockedBy.push(db.issues.find((i) => i.id === Number(id)).number);
} else if (a === 'project' && b === 'list') {
  out({ projects: db.projects.map(({ number, id, title }) => ({ number, id, title })) });
} else if (a === 'project' && b === 'create') {
  const number = db.projects.length + 1;
  db.projects.push({ number, id: 'PVT_' + number, title: flag('--title'), linked: false, statusOptions: ['Todo', 'In Progress', 'Done'], views: [{ name: 'View 1', layout: 'TABLE_LAYOUT' }], items: [] });
} else if (a === 'project' && b === 'link') {
  board().linked = true;
} else if (a === 'project' && b === 'field-list') {
  out({ fields: [{ id: 'F1_' + board().id, name: 'Status', options: board().statusOptions.map((name) => ({ id: 'O-' + name, name })) }] });
} else if (a === 'project' && b === 'item-add') {
  const number = Number(flag('--url').split('/').pop());
  if (!board(args[2]).items.some((i) => i.number === number)) board(args[2]).items.push({ id: 'I' + number, number, status: null });
} else if (a === 'project' && b === 'item-list') {
  if (process.env.GH_FAIL_ITEMS) { process.stderr.write('stand-in gh: HTTP 502\n'); process.exit(1); }
  out({ items: board().items.map((i) => ({ id: i.id, content: { number: i.number }, ...(i.status ? { status: i.status } : {}) })) });
} else if (a === 'project' && b === 'item-edit') {
  db.projects.find((p) => p.id === flag('--project-id')).items.find((i) => i.id === flag('--id')).status = flag('--single-select-option-id').slice(2);
} else {
  process.stderr.write('stand-in gh: unhandled ' + args.join(' ') + '\n');
  process.exit(1);
}
fs.writeFileSync(state, JSON.stringify(db));
`;

// The script and the playbook sit side by side, as the installer leaves them.
function harness() {
  const dir = mkdtempSync(`${tmpdir()}/stage-board-`);
  copyFileSync(script, `${dir}/stage-board.sh`);
  copyFileSync(playbook, `${dir}/SKILL.md`);
  writeFileSync(`${dir}/gh`, standIn);
  chmodSync(`${dir}/gh`, 0o755);
  const state = `${dir}/state.json`;
  const runWith = (extra, ...args) =>
    spawnSync('bash', [`${dir}/stage-board.sh`, '--repo', 'owner/demo', ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_STATE: state, ...extra },
    });
  const run = (...args) => runWith({}, ...args);
  const read = () => JSON.parse(readFileSync(state, 'utf8'));
  return { dir, run, runWith, read, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const open = ['open', '--goal', 'Check lab results faster', '--dead-end', 'No lab will share its data', '--route', '1,2,6,7', '--skip', '4=Nothing has a screen'];

test('open files the map and one issue per phase, each blocked by the phase before, on a board with the four statuses', () => {
  const h = harness();
  try {
    const result = h.run(...open);
    assert.equal(result.status, 0, result.stderr);
    const db = h.read();
    assert.deepEqual(db.issues.map((i) => i.title), ['Phase 1: Get ready', 'Phase 2: Understand', 'Phase 6: Build', 'Phase 7: Prove', 'Project map']);
    assert.deepEqual(db.issues.map((i) => i.subOf), [5, 5, 5, 5, null], 'every phase is a sub-issue of the map');
    assert.deepEqual(db.issues.map((i) => i.blockedBy), [[], [1], [2], [3], []], 'each phase is blocked by the phase before on the route');
    assert.deepEqual(db.issues[3].labels, ['workflow-stage', 'stage-7-prove', 'gate'], 'a gated phase carries the gate label');
    assert.deepEqual(db.issues[2].labels, ['workflow-stage', 'stage-6-build'], 'Build has no gate');
    assert.match(db.issues[4].body, /Phase 4: Nothing has a screen/, 'the map names the skipped phase and why');
    assert.deepEqual(db.projects[0].statusOptions, ['Queued', 'In progress', 'Waiting for you', 'Done']);
    assert.equal(db.projects[0].linked, true, 'the board is linked to the repository');
    assert.deepEqual(db.projects[0].items.slice(0, 4).map((i) => i.status), ['Queued', 'Queued', 'Queued', 'Queued'], 'every phase starts Queued');
    assert.match(db.issues[2].body, /Pass: affected-code map/, 'a phase issue carries its checklist from the playbook');
    assert.match(db.issues[2].body, /Pass: orientation card/, 'a phase issue carries the every-phase checklist');
    assert.match(db.issues[2].body, /\*\*Done when\.\*\* Every slice's check is verified/, 'a phase issue carries its row from the playbook');
  } finally {
    h.done();
  }
});

test('a second open changes nothing, and a dry run changes nothing', () => {
  const h = harness();
  try {
    assert.equal(h.run('--dry-run', ...open).status, 0);
    const fresh = h.read();
    assert.deepEqual([fresh.labels, fresh.issues, fresh.projects], [[], [], []], 'a dry run on a fresh repository creates nothing');
    h.run(...open);
    const first = JSON.stringify({ ...h.read(), log: [] });
    const again = h.run(...open);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(JSON.stringify({ ...h.read(), log: [] }), first, 'the second run left every issue, link and item as it was');
    const dry = h.run('--dry-run', 'close', '6');
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(h.read().issues[2].state, 'OPEN', 'a dry run closes nothing');
    assert.match(dry.stderr, /would run: gh issue close 3/);
  } finally {
    h.done();
  }
});

test('move, close and reopen set the phase issue and its board status', () => {
  const h = harness();
  try {
    h.run(...open);
    assert.equal(h.run('move', '6', 'Waiting for you').status, 0);
    assert.equal(h.read().projects[0].items[2].status, 'Waiting for you');
    assert.equal(h.run('close', '6', '--comment', 'Slices merged').status, 0);
    let db = h.read();
    assert.equal(db.issues[2].state, 'CLOSED');
    assert.equal(db.projects[0].items[2].status, 'Done');
    assert.equal(h.run('reopen', '6', '--reason', 'The pilot found a defect').status, 0);
    db = h.read();
    assert.equal(db.issues[2].state, 'OPEN');
    assert.deepEqual(db.issues[2].comments, ['Slices merged', 'Reopened by a loop-back: The pilot found a defect']);
    assert.equal(db.projects[0].items[2].status, 'In progress');
    assert.notEqual(h.run('move', '5', 'Done').status, 0, 'a phase that is not on the route has no issue to move');
  } finally {
    h.done();
  }
});

test('the map shows where the work is, the next step and the dead-end test, and each move refreshes them', () => {
  const h = harness();
  try {
    h.run(...open);
    const map = () => h.read().issues.find((i) => i.title === 'Project map').body;
    assert.match(map(), /\*\*What would make this a dead end\.\*\* No lab will share its data/);
    assert.match(map(), /\*\*Where the work is\.\*\* Phase 1: Get ready\n\*\*Next step\.\*\* Phase 2: Understand/);
    h.run('close', '1');
    assert.match(map(), /\*\*Where the work is\.\*\* Phase 2: Understand\n\*\*Next step\.\*\* Phase 6: Build/);
    assert.match(map(), /- \[x\] Phase 1: Get ready #1\n- \[ \] Phase 2: Understand #2/);
    assert.equal(map().match(/<!-- position -->/g).length, 1, 'a refresh replaces the block and never adds a second');
  } finally {
    h.done();
  }
});

test('the board gets one board-layout view, and a failed issue read creates nothing', () => {
  const h = harness();
  try {
    const failed = h.runWith({ GH_FAIL_LIST: '1' }, ...open);
    assert.notEqual(failed.status, 0, 'a failed read is a failed run');
    assert.deepEqual(h.read().issues, [], 'a failed read is not read as "no issue yet", so nothing is filed twice');
    h.run(...open);
    h.run(...open);
    assert.deepEqual(h.read().projects[0].views.map((v) => v.layout), ['TABLE_LAYOUT', 'BOARD_LAYOUT'], 'one board view exists after two runs');
    const count = h.read().issues.length;
    assert.notEqual(h.runWith({ GH_FAIL_LIST: '1' }, ...open).status, 0);
    assert.equal(h.read().issues.length, count, 'a failed read on a filled repository files no duplicate');
  } finally {
    h.done();
  }
});

test('a dry run on a fresh repository lists every change it would make', () => {
  const h = harness();
  try {
    const dry = h.run('--dry-run', ...open);
    assert.equal(dry.status, 0, dry.stderr);
    for (const expected of [
      /gh project create/, /gh project link new/, /Status options/, /board view "Stages"/,
      /gh issue create .*Phase 1: Get ready/, /gh issue create .*Project map/,
      /sub_issues -F sub_issue_id=<id of new-1>/, /dependencies\/blocked_by -F issue_id=<id of new-1>/,
      /gh project item-add new/, /would set #new-1 to: Queued/, /would refresh the map issue/,
    ]) assert.match(dry.stderr, expected);
  } finally {
    h.done();
  }
});

test('Done comes only from close, a failed issue write leaves the board alone, and a closed phase moves only by reopen', () => {
  const h = harness();
  try {
    h.run(...open);
    const done = h.run('move', '2', 'Done');
    assert.notEqual(done.status, 0, 'move refuses Done');
    assert.equal(h.read().projects[0].items[1].status, 'Queued');
    const failedClose = h.runWith({ GH_FAIL_CLOSE: '1' }, 'close', '2');
    assert.notEqual(failedClose.status, 0);
    assert.equal(h.read().projects[0].items[1].status, 'Queued', 'the board stays Queued when the issue did not close');
    h.run('close', '2');
    assert.notEqual(h.run('move', '2', 'In progress').status, 0, 'a closed phase moves only by reopen');
    assert.equal(h.read().projects[0].items[1].status, 'Done');
    const failedReopen = h.runWith({ GH_FAIL_CLOSE: '1' }, 'reopen', '2', '--reason', 'x');
    assert.notEqual(failedReopen.status, 0);
    assert.equal(h.read().projects[0].items[1].status, 'Done', 'the board stays Done when the issue did not reopen');
  } finally {
    h.done();
  }
});

test('a later open updates the map goal, dead end and route, and the position follows the new route', () => {
  const h = harness();
  try {
    h.run(...open);
    const second = h.run('open', '--goal', 'Check lab results and reports', '--dead-end', 'The lab drops out', '--route', '1,2,7');
    assert.equal(second.status, 0, second.stderr);
    h.run('close', '1');
    h.run('close', '2');
    const map = h.read().issues.find((i) => i.title === 'Project map').body;
    assert.match(map, /\*\*Goal\.\*\* Check lab results and reports/);
    assert.match(map, /dead end\.\*\* The lab drops out/);
    assert.match(map, /\*\*Where the work is\.\*\* Phase 7: Prove\n/, 'Build left the route, so Prove is where the work is');
    assert.doesNotMatch(map, /Phase 6: Build/, 'a phase off the current route is not listed');
  } finally {
    h.done();
  }
});

test('a failed board-item read fails the run, and only a Status-grouped board view counts', () => {
  const h = harness();
  try {
    assert.notEqual(h.runWith({ GH_FAIL_ITEMS: '1' }, ...open).status, 0, 'new phases without Queued are a failed run');
    const db = h.read();
    db.projects[0].views = [{ name: 'By priority', layout: 'BOARD_LAYOUT', verticalGroupByFields: { nodes: [{ name: 'Priority' }] } }];
    writeFileSync(`${h.dir}/state.json`, JSON.stringify(db));
    assert.equal(h.run(...open).status, 0);
    assert.deepEqual(h.read().projects[0].views.map((v) => v.name), ['By priority', 'Stages'], 'a board grouped by another field does not stand in for the Status board');
  } finally {
    h.done();
  }
});

test('a second open keeps text added to the map outside the managed blocks, and a failed status read stops before the map refresh', () => {
  const h = harness();
  try {
    h.run(...open);
    const db = h.read();
    const map = db.issues.find((i) => i.title === 'Project map');
    map.body += '\n**Notes.** The owner added this line by hand\n';
    writeFileSync(`${h.dir}/state.json`, JSON.stringify(db));
    const before = JSON.stringify({ ...h.read(), log: [] });
    assert.equal(h.run(...open).status, 0);
    assert.equal(JSON.stringify({ ...h.read(), log: [] }), before, 'an identical second open leaves the map and everything else as it was');
    assert.match(h.read().issues.find((i) => i.title === 'Project map').body, /Notes\.\*\* The owner added this line by hand/);

    const failed = h.runWith({ GH_FAIL_ITEMS: '1' }, 'close', '1');
    assert.notEqual(failed.status, 0, 'a failed board read fails the command');
    const after = h.read().issues.find((i) => i.title === 'Project map').body;
    assert.match(after, /\*\*Where the work is\.\*\* Phase 1: Get ready/, 'the map was not refreshed after the failed status step');
  } finally {
    h.done();
  }
});

// Intent: the script runs on macOS, which ships bash 3.2. Where no bash 3.2 is at hand, BASH_ENV takes away the two features
// it lacks, mapfile and associative arrays, before the script starts.
test('open runs on a bash without mapfile or associative arrays', () => {
  const h = harness();
  try {
    writeFileSync(`${h.dir}/bash32.sh`, 'enable -n mapfile readarray\ndeclare() { case "$*" in *-A*) echo "declare: -A: invalid option" >&2; return 2 ;; esac; builtin declare "$@"; }\n');
    const result = h.runWith({ BASH_ENV: `${h.dir}/bash32.sh` }, ...open);
    assert.equal(result.status, 0, result.stderr);
    const db = h.read();
    assert.deepEqual(db.issues.map((i) => i.blockedBy), [[], [1], [2], [3], []], 'each phase still finds the issue number of the phase before it');
    assert.match(db.issues[2].body, /\*\*Done when\.\*\* Every slice's check is verified/, 'the phase row is still read from the playbook');
  } finally {
    h.done();
  }
});

// Intent: a second piece of work in one repository gets its own phase issues, not the closed ones of the first round
// (playbook rule K5).
test('new-round retires only a finished round, and the next open files new phases on the same board and map', () => {
  const h = harness();
  try {
    const round = (goal, route) => h.run('open', '--goal', goal, '--dead-end', 'The lab drops out', '--route', route);
    assert.equal(round('First piece of work', '1,6,7,9').status, 0);
    h.run('close', '1');
    h.run('close', '6');
    const early = h.run('new-round');
    assert.notEqual(early.status, 0, 'Prove is still open');
    assert.match(early.stdout, /close these first: #3/);
    assert.ok(h.read().issues[0].labels.includes('stage-1-get-ready'), 'a refused run retires nothing');

    h.run('close', '7');
    const dry = h.run('--dry-run', 'new-round');
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stderr, /would run: gh issue edit 1 --repo owner\/demo --remove-label workflow-stage,stage-1-get-ready/);
    assert.ok(h.read().issues[0].labels.includes('stage-1-get-ready'), 'a dry run retires nothing');

    const retired = h.run('new-round');
    assert.equal(retired.status, 0, retired.stderr);
    const second = round('Second piece of work', '1,6,7,9');
    assert.equal(second.status, 0, second.stderr);
    const db = h.read();
    const open = db.issues.filter((i) => i.state === 'OPEN');
    assert.deepEqual(open.map((i) => i.title), ['Phase 9: Grow', 'Project map', 'Phase 1: Get ready', 'Phase 6: Build', 'Phase 7: Prove'], 'new phases beside the standing Grow issue and the one map');
    assert.equal(db.projects.length, 1, 'the same board');
    const status = (number) => db.projects[0].items.find((i) => i.number === number).status;
    assert.deepEqual([status(1), status(2), status(3), status(6), status(7), status(8)], ['Done', 'Done', 'Done', 'Queued', 'Queued', 'Queued']);
    const map = db.issues.find((i) => i.title === 'Project map').body;
    assert.match(map, /\*\*Where the work is\.\*\* Phase 1: Get ready\n\*\*Next step\.\*\* Phase 6: Build/);
    assert.doesNotMatch(map, /#1\n/, 'the map lists only this round');
    assert.notEqual(h.run('new-round').status, 0, 'the new round is open, so a second run retires nothing');
  } finally {
    h.done();
  }
});

// Intent: playbook 6.0 section 11, moving from 5.x: the old stage issues are closed, then the phases open as a new round.
test('a 5.4 board moves to 6.0: every old stage closes, the old round retires and the new map lists only the new phases', () => {
  const h = harness();
  try {
    const old = (number, name, state) => ({ number, id: 9000 + number, title: name, body: '', labels: ['workflow-stage', name], state, subOf: null, blockedBy: [], comments: [] });
    const map = { number: 3, id: 9003, title: 'Project map', body: '<!-- managed -->\n<!-- /managed -->\n', labels: ['workflow-stage'], state: 'OPEN', subOf: null, blockedBy: [], comments: [] };
    writeFileSync(`${h.dir}/state.json`, JSON.stringify({ labels: [], issues: [old(1, 'stage-6-spec', 'CLOSED'), old(2, 'stage-9-learn', 'OPEN'), map], projects: [], log: [] }));
    const early = h.run('new-round');
    assert.match(early.stdout, /close these first: #2/, 'the old Learn issue is not the standing item of 6.0');

    const db = h.read();
    db.issues[1].state = 'CLOSED';
    writeFileSync(`${h.dir}/state.json`, JSON.stringify(db));
    assert.equal(h.run('new-round').status, 0);
    assert.deepEqual(h.read().issues.map((i) => i.labels), [[], [], ['workflow-stage']]);
    assert.equal(h.run(...open).status, 0);
    assert.doesNotMatch(h.read().issues[2].body, /stage-6-spec|stage-9-learn/);
  } finally {
    h.done();
  }
});

// Intent: the 6.0.b playbook has nine phases, six gates and its own table shape (playbook 6.0.b section 4).
test('from the 6.0.b playbook the script files nine phases with their names, six gates and the 6.0.b rows', () => {
  const h = harness();
  try {
    const result = h.run('open', '--goal', 'Check lab results faster', '--dead-end', 'No lab will share its data', '--route', '1,2,3,4,5,6,7,8,9');
    assert.equal(result.status, 0, result.stderr);
    const phases = h.read().issues.filter((i) => i.title !== 'Project map');
    assert.deepEqual(phases.map((i) => i.labels[1]), ['stage-1-get-ready', 'stage-2-understand', 'stage-3-explore', 'stage-4-shape', 'stage-5-plan', 'stage-6-build', 'stage-7-prove', 'stage-8-ship', 'stage-9-grow']);
    assert.deepEqual(phases.filter((i) => i.labels.includes('gate')).map((i) => i.title), ['Phase 2: Understand', 'Phase 3: Explore', 'Phase 4: Shape', 'Phase 5: Plan', 'Phase 7: Prove', 'Phase 8: Ship']);
    // The playbook test owns the version; here the issue only has to name the one in the playbook's title.
    const version = readFileSync(playbook, 'utf8').match(/^# Workflow playbook (\S+)$/m)[1];
    assert.ok(phases[5].body.includes(`from workflow playbook ${version}.`), phases[5].body.split('\n')[0]);
    assert.match(phases[5].body, /\*\*Done when\.\*\* Every slice's check is verified/);
    assert.match(phases[5].body, /Skill: implement \(matt\)/, 'the Build issue carries the 6.0.b checklist');
  } finally {
    h.done();
  }
});

test('a route with a phase the version does not have is refused, and nothing is filed', () => {
  const h = harness();
  try {
    const result = h.run('open', '--goal', 'x', '--dead-end', 'y', '--route', '1,10');
    assert.equal(result.status, 1);
    assert.match(result.stdout, /bad phase in route: 10/);
    assert.throws(() => h.read(), /ENOENT/, 'gh was never called');
  } finally {
    h.done();
  }
});

// Intent: one repository holds a separate stage board for each of several builds, and builds never share or overwrite
// each other's phase issues (the ask to let the script serve several builds per repository).
const round = (h, build, goal, ...args) =>
  h.run(...(build ? ['--build', build] : []), ...(args.length ? args : ['open', '--goal', goal, '--dead-end', 'The lab drops out', '--route', '1,6,9']));
const snapshot = (db, board) => JSON.stringify({ issues: db.issues.slice(board * 4, board * 4 + 4), board: db.projects[board] });

test('each build gets its own phase issues, map and board, and leaves the others as they were', () => {
  const h = harness();
  try {
    assert.equal(round(h, '', 'The first board').status, 0);
    const unnamed = snapshot(h.read(), 0);
    const first = round(h, 'alpha', 'Build alpha');
    assert.equal(first.status, 0, first.stderr);
    const alpha = snapshot(h.read(), 1);
    assert.equal(round(h, 'beta', 'Build beta').status, 0);
    const db = h.read();
    assert.equal(snapshot(db, 0), unnamed);
    assert.equal(snapshot(db, 1), alpha);
    assert.deepEqual(db.issues.slice(4).map((i) => i.title), [
      'alpha: Phase 1: Get ready', 'alpha: Phase 6: Build', 'alpha: Phase 9: Grow', 'alpha: project map',
      'beta: Phase 1: Get ready', 'beta: Phase 6: Build', 'beta: Phase 9: Grow', 'beta: project map',
    ]);
    assert.deepEqual(db.issues[4].labels, ['alpha-workflow', 'alpha-stage-1-get-ready']);
    assert.deepEqual(db.projects.map((p) => p.title), ['demo workflow', 'demo alpha workflow', 'demo beta workflow']);
    assert.deepEqual(db.projects.map((p) => p.items.map((i) => i.number).sort((a, b) => a - b)), [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]]);
    assert.match(db.issues[7].body, /\*\*Goal\.\*\* Build alpha/);
    assert.match(db.issues[11].body, /\*\*Goal\.\*\* Build beta/);
    assert.doesNotMatch(db.issues[11].body, /alpha/, 'the map lists only its own build');
    assert.equal(round(h, 'beta', 'Build beta').status, 0);
    assert.equal(h.read().issues.length, 12, 'a second open of a build files nothing');
  } finally {
    h.done();
  }
});

test('move, close, reopen and new-round act on the named build only, and no other open build holds it back', () => {
  const h = harness();
  try {
    for (const build of ['', 'alpha', 'beta']) assert.equal(round(h, build, `Goal ${build}`).status, 0);
    const before = h.read();
    const others = [snapshot(before, 0), snapshot(before, 1)];
    const untouched = () => assert.deepEqual([snapshot(h.read(), 0), snapshot(h.read(), 1)], others);
    for (const args of [['move', '6', 'Waiting for you'], ['close', '1'], ['reopen', '1', '--reason', 'x'], ['close', '1'], ['close', '6']]) {
      const result = round(h, 'beta', '', ...args);
      assert.equal(result.status, 0, result.stderr);
      untouched();
    }
    const retired = round(h, 'beta', '', 'new-round');
    assert.equal(retired.status, 0, retired.stdout);
    untouched();
    assert.deepEqual(h.read().issues.slice(8).map((i) => i.labels.length), [0, 0, 2, 1], 'its finished phases retire; Grow and the map stay');

    // And the unnamed board is not held back or retired by an open build.
    round(h, '', '', 'close', '1');
    round(h, '', '', 'close', '6');
    const plain = round(h, '', '', 'new-round');
    assert.equal(plain.status, 0, plain.stdout);
    assert.equal(snapshot(h.read(), 1), others[1]);
  } finally {
    h.done();
  }
});

test('a bad or misplaced build name is refused and changes nothing', () => {
  const h = harness();
  try {
    round(h, '', 'The first board');
    const before = JSON.stringify(h.read());
    for (const args of [
      ['--build', '', 'close', '1'], ['--build', 'Alpha', 'close', '1'], ['--build', 'a b', 'close', '1'], ['--build', 'a'.repeat(31), 'close', '1'],
      ['close', '1', '--build', 'alpha'], ['close', '1', '--comment', 'x', '--build', 'alpha'], ['reopen', '1', '--reason', 'x', '--build', 'alpha'],
    ]) {
      assert.notEqual(h.run(...args).status, 0, args.join(' '));
      assert.equal(JSON.stringify(h.read()), before, args.join(' '));
    }
    const missing = spawnSync('bash', [`${h.dir}/stage-board.sh`, '--repo', 'owner/demo', '--build'], { encoding: 'utf8', timeout: 10000 });
    assert.equal(missing.status, 2, 'a name left out ends the run');
  } finally {
    h.done();
  }
});
