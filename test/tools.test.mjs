// Tests for a tool spec's `check`: after install, and on every re-run, ensureTool runs the
// tool's own harmless command and fails the step when the output does not match, so a tool
// that is on PATH but broken is reported instead of skipped. Uses node itself as the tool.
// Run: node --test test/tools.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context, detectPlatform } from '../lib/context.mjs';
import { TOOLS } from '../modules/agent-clis/tools.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function context({ dryRun = false } = {}) {
  const ctx = new Context({ platform: detectPlatform(), dryRun, interactive: false, answers: new Map(), prompter: null, repoRoot });
  return { ctx, rec: ctx.beginModule('test') };
}

// Prints the folder it ran from and a sum, so a test can see both the result and the temp folder.
const nodeTool = (expect) => ({
  name: 'node',
  install: { default: 'true' },
  check: { about: 'adds two numbers', files: { 'check.js': 'console.log(__dirname); console.log(6 * 7)' }, cmd: 'node "{tmp}/check.js"', expect },
});

test('a passing check keeps the step ok and removes its temporary folder', async () => {
  const { ctx, rec } = context();
  let output = '';
  const tool = nodeTool({ test: (out) => ((output = out), /42/.test(out)) });
  assert.equal(await ctx.step('node', () => ctx.ensureTool(tool)), 'present');
  assert.deepEqual(rec.failures, []);
  const dir = output.split(/\r?\n/)[0];
  assert.ok(dir && !fs.existsSync(dir), `temporary folder ${dir} should be gone`);
});

test('a check whose output does not match fails the step', async () => {
  const { ctx, rec } = context();
  assert.equal(await ctx.step('node', () => ctx.ensureTool(nodeTool(/^43$/m))), undefined);
  assert.equal(rec.failures.length, 1);
  assert.match(rec.failures[0], /node: installed, but its check failed \(adds two numbers\)/);
});

test('--dry-run names the check without running it', async () => {
  const { ctx, rec } = context({ dryRun: true });
  assert.equal(await ctx.step('node', () => ctx.ensureTool(nodeTool(/never matches/))), 'present');
  assert.deepEqual(rec.failures, []);
});

// A dry run is the plan people are told to read first, so it has to name the checks of the
// tools it would install too, not only of the ones already on PATH.
test('--dry-run names the check of a tool that is not installed yet', async () => {
  const { ctx, rec } = context({ dryRun: true });
  const printed = [];
  const log = console.log;
  console.log = (line) => printed.push(line);
  try {
    const tool = { ...nodeTool(/never matches/), name: 'absent-tool' };
    assert.equal(await ctx.step('absent-tool', () => ctx.ensureTool(tool)), 'installed');
  } finally {
    console.log = log;
  }
  assert.deepEqual(rec.failures, []);
  assert.ok(
    printed.some((line) => line.includes('would check absent-tool: adds two numbers')),
    printed.join('\n'),
  );
});

// A check runs a third-party command, so one that never returns must not wedge the install:
// it is killed and fails its step like any other failing check. 500ms stands in for the 60s default.
test('a check that never returns fails its step when it times out', async () => {
  const { ctx, rec } = context();
  const tool = {
    name: 'node',
    install: { default: 'true' },
    check: {
      about: 'never returns',
      files: { 'hang.js': 'setInterval(() => {}, 1000)' },
      cmd: 'node "{tmp}/hang.js"',
      expect: /never matches/,
      timeoutMs: 500,
    },
  };
  const started = Date.now();
  assert.equal(await ctx.step('node', () => ctx.ensureTool(tool)), undefined);
  assert.ok(Date.now() - started < 30_000, 'the check should be killed, not waited out');
  assert.equal(rec.failures.length, 1);
  assert.match(rec.failures[0], /node: installed, but its check timed out after 0\.5s \(never returns\)/);
});

// On Windows a killed check can leave its temporary folder busy (EBUSY). The failed cleanup
// must not hide the real result: the timed-out message survives, and the cleanup only warns.
test('a failed cleanup of the check folder does not hide the timed-out message', async () => {
  const { ctx, rec } = context();
  const tool = {
    name: 'node',
    install: { default: 'true' },
    check: { about: 'never returns', files: { 'hang.js': 'setInterval(() => {}, 1000)' }, cmd: 'node "{tmp}/hang.js"', expect: /never matches/, timeoutMs: 500 },
  };
  const realRm = fs.rmSync;
  let tmp;
  fs.rmSync = (p, ...rest) => {
    if (String(p).includes('-check-')) {
      tmp = p;
      throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${p}'`), { code: 'EBUSY' });
    }
    return realRm(p, ...rest);
  };
  try {
    assert.equal(await ctx.step('node', () => ctx.ensureTool(tool)), undefined);
  } finally {
    fs.rmSync = realRm;
    if (tmp) realRm(tmp, { recursive: true, force: true });
  }
  assert.equal(rec.failures.length, 1);
  assert.match(rec.failures[0], /check timed out after 0\.5s/);
  assert.doesNotMatch(rec.failures[0], /EBUSY/);
  assert.ok(rec.warnings.some((w) => /could not remove the temporary folder.*EBUSY/.test(w)), 'the cleanup failure is a warning');
});

// Replays a tool's real output through its real check spec, with node standing in for the tool.
const replay = (key, output) => ({
  name: 'node',
  install: { default: 'true' },
  check: { ...TOOLS[key].check, files: { 'out.js': `process.stdout.write(${JSON.stringify(output)})` }, cmd: 'node "{tmp}/out.js"' },
});

// The version check most CLIs share has to accept the shapes they really print — a bare
// number, a v-prefix, a whole sentence — and still fail when the command yields no version.
test('the shared version check accepts what the CLIs print', async () => {
  const printed = [
    ['quota-axi', '0.1.51\n'],
    ['treehouse', 'v2.3.0\n'],
    ['no-mistakes', 'no-mistakes version v1.72.0 (9fcc865) 2026-09-08T13:12:43Z\n'],
    ['herdr', 'herdr 0.9.1\n'],
    ['codex', 'codex-cli 0.156.0\n'],
    ['agent-device', '0.21.22\n'],
    ['gws', 'gws 0.22.5\nThis is not an officially supported Google product.\n'],
  ];
  for (const [key, output] of printed) {
    const { ctx, rec } = context();
    assert.equal(await ctx.step(key, () => ctx.ensureTool(replay(key, output))), 'present');
    assert.deepEqual(rec.failures, [], `${key} should accept ${JSON.stringify(output)}`);
  }
});

test('the shared version check fails when the tool prints no version', async () => {
  const { ctx, rec } = context();
  assert.equal(await ctx.step('quota-axi', () => ctx.ensureTool(replay('quota-axi', 'not a version\n'))), undefined);
  assert.equal(rec.failures.length, 1);
  assert.match(rec.failures[0], /quota-axi: installed, but its check failed \(reports its version\)/);
});

// Some CLIs (llama-cli) print their version to stderr, so a check reads stdout and stderr
// together. A nonzero exit still fails, even when the text matches.
const stderrTool = (script) => ({
  name: 'node',
  install: { default: 'true' },
  check: { about: 'reports its version', files: { 'out.js': script }, cmd: 'node "{tmp}/out.js"', expect: /version: \d/ },
});

test('a check passes when the tool prints its version to stderr', async () => {
  const { ctx, rec } = context();
  const tool = stderrTool('console.error("version: 0.3.0-dev (build 1)")');
  assert.equal(await ctx.step('node', () => ctx.ensureTool(tool)), 'present');
  assert.deepEqual(rec.failures, []);
});

test('a check still fails on a nonzero exit when the text matches', async () => {
  const { ctx, rec } = context();
  const tool = stderrTool('console.error("version: 0.3.0-dev (build 1)"); process.exit(1)');
  assert.equal(await ctx.step('node', () => ctx.ensureTool(tool)), undefined);
  assert.equal(rec.failures.length, 1);
  assert.match(rec.failures[0], /node: installed, but its check failed \(reports its version\)/);
});

// The tasks-axi check has to prove the listing, not only the add: `add` echoes the id it was
// given, so an expectation that only looks for the id passes even when the queued list comes
// back empty — the regression (add filing the task elsewhere, or --state filtering breaking)
// the check exists to catch. Replays the real command's combined output through the real spec.
const ADD_ECHO = 'ok: added installer-check -> Queued\ntask:\n  id: installer-check\n  state: queued\nhelp[2]:\n  - Run `tasks-axi start installer-check --file=./backlog.md` to move it to in flight\n';

test('the tasks-axi check passes when the queued list holds the task it added', async () => {
  const { ctx, rec } = context();
  assert.equal(await ctx.step('tasks-axi', () => ctx.ensureTool(replay('tasks-axi', ADD_ECHO + 'count: 1\ntasks[1]{id,state,kind,repo,title}:\n  installer-check,queued,task,\"-\",installer check\n'))), 'present');
  assert.deepEqual(rec.failures, []);
});

test('the tasks-axi check fails when the list came from a backlog with other tasks in it', async () => {
  const { ctx, rec } = context();
  const other = 'count: 10\ntasks[10]{id,state,kind,repo,title}:\n  something-else,queued,task,"-",someone else\n';
  assert.equal(await ctx.step('tasks-axi', () => ctx.ensureTool(replay('tasks-axi', ADD_ECHO + other))), undefined);
  assert.equal(rec.failures.length, 1);
  assert.match(rec.failures[0], /tasks-axi: installed, but its check failed \(adds and lists a task in a scratch backlog\)/);
});

test('the tasks-axi check fails when the add echoes the id but the queued list is empty', async () => {
  const { ctx, rec } = context();
  assert.equal(await ctx.step('tasks-axi', () => ctx.ensureTool(replay('tasks-axi', ADD_ECHO + 'count: 0\ntasks: 0 queued tasks in this backlog\n'))), undefined);
  assert.equal(rec.failures.length, 1);
  assert.match(rec.failures[0], /tasks-axi: installed, but its check failed \(adds and lists a task in a scratch backlog\)/);
});

// The Codex install script prompts at the end and stalled a --yes restore. The
// script reads CODEX_NON_INTERACTIVE, so every command ctx.run starts gets it when unattended.
const runAndRead = (ctx, opts) => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cni-')), 'v');
  ctx.run(`node -e "require('fs').writeFileSync(process.argv[1], process.env.CODEX_NON_INTERACTIVE || 'unset')" "${out}"`, opts);
  return fs.readFileSync(out, 'utf8');
};

test('the Codex install route is the vendor script piped to sh, which run() starts', () => {
  assert.match(TOOLS.codex.install.unix, /chatgpt\.com\/codex\/install\.sh \| sh$/);
});

for (const [name, interactive, terminal, want] of [
  ['--yes at a terminal', false, true, '1'],
  ['no terminal', true, false, '1'],
  ['--yes without a terminal', false, false, '1'],
  ['a person at a terminal', true, true, 'unset'],
]) {
  test(`run() gives CODEX_NON_INTERACTIVE=${want} for ${name}`, () => {
    delete process.env.CODEX_NON_INTERACTIVE;
    const { ctx } = context();
    Object.assign(ctx, { interactive, terminal });
    assert.equal(runAndRead(ctx), want);
  });
}

test('an env passed to run() overrides the unattended default', () => {
  delete process.env.CODEX_NON_INTERACTIVE;
  const { ctx } = context();
  Object.assign(ctx, { interactive: false, terminal: false });
  assert.equal(runAndRead(ctx, { env: { CODEX_NON_INTERACTIVE: '0' } }).trim(), '0');
});

// DOTF-53: on a restored machine Composio's installer exits 1 after installing the CLI because a
// "composio" marketplace from another source is already registered. Real message from the restore log.
const CONFLICT = "Composio setup was unsuccessful. Adding the codex marketplace failed: Error: marketplace 'composio' is already added from a different source; remove it before adding this source.";
const { runComposio } = await import('../modules/agent-clis/tools.mjs');

// A node script prints and exits the same way under bash and PowerShell, which Windows runs commands in.
const fake = (stderr, code) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'composio-fake-')), 'installer.js');
  fs.writeFileSync(file, `process.stderr.write(${JSON.stringify(stderr)}); process.exit(${code});`);
  return `node "${file}"`;
};

test('composio: the already-registered marketplace conflict is a to-do, not a failed step', async () => {
  const { ctx, rec } = context();
  await ctx.step('composio', () => runComposio(ctx, fake(CONFLICT, 1)));
  assert.deepEqual(rec.failures, []);
  assert.equal(rec.todos.length, 1);
  assert.match(rec.todos[0], /marketplace from another source is already registered/);
});

test('composio: any other installer failure still fails the step', async () => {
  const { ctx, rec } = context();
  await ctx.step('composio', () => runComposio(ctx, fake('network unreachable', 1)));
  assert.equal(rec.failures.length, 1);
  assert.deepEqual(rec.todos, []);
});

test('composio: a clean run adds no to-do', async () => {
  const { ctx, rec } = context();
  await ctx.step('composio', () => runComposio(ctx, fake('done', 0)));
  assert.deepEqual([rec.failures, rec.todos], [[], []]);
});
