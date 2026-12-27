#!/usr/bin/env node
// The installer behind install.sh and install.ps1: selects modules, asks every
// question up front, then installs module by module and prints a summary.
// It uses only Node built-ins, so a fresh clone runs with nothing but Node 20+.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Context, OSES, Skip, c, detectPlatform, parseAnswersFile, testHomeProblem } from './context.mjs';
import { claudeDir, useClaudeDir } from './claude.mjs';
import { Prompter } from './prompt.mjs';
import { GROUPS, recordedSelection, selectModules, unsupportedReason } from './plan.mjs';
import { allSetLines, notesSummary } from './allset.mjs';
import { askPassword } from './password.mjs';
import { Progress, openNotes, progressGroups } from './progress.mjs';
import { laterLines, runKeys, runSignIns } from './signin.mjs';
import { WSL_SIDES, cloneLocationProblem, leftoverSudoCleanup } from './wsl.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Your answers from earlier runs. Gitignored, so it is yours alone and updates never touch it.
const SAVED_ANSWERS = path.join(repoRoot, 'answers.env');

const HELP = `Usage: ./install.sh [options]        (Linux, macOS, WSL)
       .\\install.ps1 [options]       (native Windows)

Options:
  --dry-run               Show what would happen; change nothing.
  --list                  List modules and the platforms they support.
  --modules a,b           Modules to run ("default", "all", or names). Skips the module question.
  --answers FILE          Read answers from a KEY=value file (see answers.example.env).
                          Without it, answers.env is read when present and a real run
                          saves your answers back to it, so a re-run (for example after
                          ./update.sh) asks only questions you have not answered yet.
  --yes, --non-interactive
                          Never prompt: use answers, then defaults. Secrets come from env vars only.
  --save-answers FILE     Also write the answers (never secrets) to FILE for reuse.
  --platform OS           Pretend to be linux|macos|wsl|windows. Only with --dry-run (for testing).
  -h, --help              Show this help.`;

async function loadModules() {
  const dir = path.join(repoRoot, 'modules');
  const modules = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name, 'module.mjs');
    if (!fs.existsSync(file)) continue;
    const m = (await import(pathToFileURL(file).href)).default;
    const problems = [];
    if (m?.name !== name) problems.push(`name must be "${name}"`);
    for (const k of ['title', 'description']) if (typeof m?.[k] !== 'string') problems.push(`${k} must be a string`);
    if (!Number.isFinite(m?.order)) problems.push('order must be a number');
    if (!Array.isArray(m?.platforms) || !m.platforms.every((p) => OSES.includes(p))) {
      problems.push(`platforms must be a list drawn from ${OSES.join(', ')}`);
    }
    if (typeof m?.install !== 'function') problems.push('install must be a function');
    if (!Object.hasOwn(GROUPS, m?.group)) problems.push(`group must be one of ${Object.keys(GROUPS).join(', ')}`);
    if (typeof m?.summary !== 'string' || !m.summary) problems.push('summary must be a short plain phrase');
    if (problems.length) throw new Error(`modules/${name}/module.mjs: ${problems.join('; ')}`);
    modules.push({ requires: [], default: false, unsupported: {}, questions: [], ...m });
  }
  return modules.sort((a, b) => a.order - b.order);
}

function questionsOf(m, ctx) {
  return typeof m.questions === 'function' ? m.questions(ctx) : m.questions;
}

function printList(modules, platform) {
  console.log(`Modules (this machine: ${platform.os}):\n`);
  for (const m of modules) {
    const mark = unsupportedReason(m, platform.os) ? c.yellow('–') : c.green('✓');
    console.log(`  ${mark} ${m.name.padEnd(13)} ${m.description}`);
    console.log(`    ${c.dim(`platforms: ${m.platforms.join(', ')}  default: ${m.default ? 'yes' : 'no'}${m.requires.length ? `  requires: ${m.requires.join(', ')}` : ''}`)}`);
  }
}

// Read from the answers file only, never asked: most people have only ~/.claude.
const CLAUDE_DIR = { key: 'CLAUDE_DIR', type: 'text', path: true };

// Only a real run writes this line, so a preset copied to answers.env does not carry it.
const SAVED_HEADER = '# Answers saved by ai-workstation-setup. Secrets are never saved here.';

// An install record, or answers this installer saved: either means someone ran it here before.
// A ZIP download leaves no record, so the answers' first line counts too.
const ranBefore = (ctx, answersFile) =>
  fs.existsSync(ctx.installRecord) || (Boolean(answersFile) && fs.readFileSync(answersFile, 'utf8').startsWith(SAVED_HEADER));

// Earlier answers are kept, even for modules or conditions not in play this run; this
// run's answers replace them; keys no question asks any more (and secrets) are dropped.
function saveAnswers(file, previous, values, keep, quiet = false) {
  const merged = new Map();
  for (const [k, v] of previous) if (keep(k)) merged.set(k, v);
  for (const [k, v] of Object.entries(values)) {
    if (!keep(k)) continue;
    merged.set(k, Array.isArray(v) ? v.join(',') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : v);
  }
  const lines = [SAVED_HEADER];
  for (const [k, v] of merged) lines.push(`${k}=${v}`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  if (!quiet) console.log(`\nSaved answers to ${file}`);
}

function printSummary(ctx, results, missed) {
  console.log(`\n${c.bold(`Summary${ctx.dryRun ? ' (dry run: nothing was changed)' : ''}`)}`);
  const paint = { done: c.green, failed: c.red, unsupported: c.yellow };
  for (const r of results) {
    let note = '';
    if (r.status === 'unsupported') note = r.rec.skips[0];
    else if (r.rec.failures.length) note = `${r.rec.failures.length} step(s) failed`;
    else if (r.rec.skips.length) note = `${r.rec.skips.length} step(s) skipped`;
    console.log(`  ${r.m.name.padEnd(13)} ${paint[r.status](r.status.padEnd(11))} ${c.dim(note || '')}`);
  }
  // Modules a default run would include elsewhere, named here so their absence is never silent.
  if (missed.length) {
    console.log(`\n${c.yellow(`Not set up on ${ctx.platform.os}:`)}`);
    for (const m of missed) console.log(`  – ${m.name}: ${unsupportedReason(m, ctx.platform.os)}`);
  }
  const failures = results.flatMap((r) => r.rec.failures.map((f) => `${r.m.name}: ${f}`));
  const todos = results.flatMap((r) => r.rec.todos.map((t) => `${r.m.name}: ${t}`));
  // Inside WSL, name the pieces that belong on the Windows side, so none is silently missing.
  const windowsSide = ctx.platform.os === 'wsl' ? results.filter((r) => ['windows', 'both'].includes(WSL_SIDES[r.m.name]?.side)) : [];
  if (windowsSide.length) {
    console.log(`\n${c.cyan('On the Windows side')} (.\\install.ps1 --modules wsl from Windows sets these up; see docs/windows-wsl.md):`);
    for (const r of windowsSide) console.log(`  – ${r.m.name}: ${WSL_SIDES[r.m.name].note}`);
  }
  if (failures.length) {
    console.log(`\n${c.red('Failed:')}`);
    for (const f of failures) console.log(`  ✗ ${f}`);
  }
  if (todos.length) {
    console.log(`\n${c.cyan('Left for you to do:')}`);
    for (const t of todos) console.log(`  → ${t}`);
  }
  const later = laterLines(ctx.signIns);
  if (later.length) console.log(`\n${later.join('\n')}`);
  if (failures.length) console.log('\nFix the failures above and re-run: steps that already succeeded are skipped.');
  // A module's own recap comes last, where it is seen (the skills module lists its skills).
  for (const r of results.filter((x) => x.rec.report.length)) {
    console.log(`\n${c.bold(`${r.m.title}:`)}`);
    for (const line of r.rec.report) console.log(`  ${line}`);
  }
}

async function main() {
  const { values: opts } = parseArgs({
    options: {
      'dry-run': { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      'non-interactive': { type: 'boolean' },
      answers: { type: 'string' },
      modules: { type: 'string' },
      'save-answers': { type: 'string' },
      platform: { type: 'string' },
      list: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (opts.help) {
    console.log(HELP);
    return 0;
  }

  const platform = detectPlatform(opts.platform);
  const modules = await loadModules();
  if (opts.list) {
    printList(modules, platform);
    return 0;
  }
  const dryRun = Boolean(opts['dry-run']);
  // Inside WSL a clone on a Windows drive is slow, loses permissions and can get CRLF endings.
  const misplaced = platform.os === 'wsl' && !platform.simulated && cloneLocationProblem(repoRoot);
  if (misplaced) throw new Error(misplaced);
  if (platform.simulated && !dryRun) {
    throw new Error(`--platform ${platform.os} is not this machine (${platform.host}); it is only allowed with --dry-run`);
  }
  const interactive = !(opts.yes || opts['non-interactive']);
  if (interactive && !process.stdin.isTTY) {
    throw new Error('no interactive terminal: pass --yes (with --answers FILE) to run unattended');
  }

  const answersFile = opts.answers || (fs.existsSync(SAVED_ANSWERS) ? SAVED_ANSWERS : null);
  const usingSaved = !opts.answers || path.resolve(opts.answers) === SAVED_ANSWERS;
  const loaded = answersFile ? parseAnswersFile(answersFile) : new Map();
  const answers = new Map(loaded);
  if (opts.modules) answers.set('MODULES', opts.modules);
  const prompter = interactive ? new Prompter() : null;
  const ctx = new Context({ platform, dryRun, interactive, answers, prompter, repoRoot });
  // A re-run offers again the sign-ins the first run left for later.
  ctx.firstRun = !ranBefore(ctx, answersFile);
  ctx.rerun = usingSaved && loaded.has('MODULES') && !ctx.firstRun;

  // At a terminal the first screen speaks for itself; the system line is for an assistant reading.
  if (!interactive) console.log(c.bold('ai-workstation-setup'));
  else if (dryRun) console.log(c.cyan('  [dry run: nothing is changed]'));
  // Inside WSL, before anything else: a passwordless sudo rule left by a setup run that was
  // cut off is removed (the Windows-driven run that holds it on purpose says so in its env).
  const cleanup = platform.os === 'wsl' && !platform.simulated && leftoverSudoCleanup();
  if (cleanup) {
    try {
      ctx.run(cleanup);
    } catch {
      console.log(`  ${c.yellow('!')} a leftover passwordless sudo rule is in place; remove it from Windows: wsl.exe -u root rm -f /etc/sudoers.d/ai-workstation-setup-install`);
    }
  }
  if (!interactive) console.log(
    `  platform: ${platform.os} (${platform.arch})  package manager: ${platform.pkg || 'none found'}  shell: ${platform.shell}` +
      `${dryRun ? c.cyan('  [dry run]') : ''}${platform.simulated ? c.yellow(`  [simulated on ${platform.host}]`) : ''}`,
  );

  if (answersFile && usingSaved && !interactive) console.log(`  using your saved answers from ${path.basename(answersFile)} (${loaded.size}); only new questions are asked`);
  const selected = await selectModules(ctx, modules, { named: Boolean(opts.modules) });
  // At a terminal the welcome back screen speaks for itself; customise lists every part.
  if (!interactive && usingSaved && loaded.has('MODULES') && !opts.modules) {
    const others = modules.filter((m) => !selected.includes(m) && !unsupportedReason(m, platform.os)).map((m) => m.name);
    if (others.length) console.log(`  ${c.dim('•')} not in your saved selection: ${others.join(', ')} (add them to MODULES in answers.env)`);
  }

  // Before the questions: their defaults and every module read the Claude folder.
  const passedOver = useClaudeDir(ctx, answers.get(CLAUDE_DIR.key) && ctx.normalize(CLAUDE_DIR, answers.get(CLAUDE_DIR.key)));
  if (passedOver) console.log(`  ${c.yellow('!')} CLAUDE_CONFIG_DIR is ${passedOver}; this run uses ${claudeDir(ctx)} instead (set ${CLAUDE_DIR.key} in the answers to choose a folder)`);

  // Phase 1: every question up front, so the install can then run unattended.
  const known = new Set(['MODULES', CLAUDE_DIR.key]);
  const secretKeys = new Set();
  for (const m of modules) {
    for (const q of questionsOf(m, ctx)) (q.type === 'secret' ? secretKeys : known).add(q.key);
  }
  const saveTo = [...new Set([opts['save-answers'], usingSaved && !dryRun && SAVED_ANSWERS].filter(Boolean).map((f) => path.resolve(f)))];
  for (const key of answers.keys()) {
    if (known.has(key)) continue;
    const why = secretKeys.has(key) ? 'secrets come from environment variables only' : 'no question uses it any more';
    console.log(`  ${c.yellow('!')} answers file: ignoring ${key} (${why})${saveTo.length ? '; it is dropped when answers are saved' : ''}`);
  }

  for (const m of selected) {
    if (unsupportedReason(m, platform.os)) continue;
    const qs = questionsOf(m, ctx);
    if (!qs.length) continue;
    if (interactive && !(ctx.acceptPlan && qs.every((q) => !q.alwaysAsk && !ctx.askAnyway.has(q.key)))) console.log(`\n${c.bold(m.title)}`);
    for (const q of qs) {
      if (q.when && !q.when(ctx)) continue;
      const isNew = loaded.size > 0 && !answers.has(q.key) && q.type !== 'secret';
      const v = await ctx.ask(q);
      if (isNew && !interactive) console.log(`  ${c.dim('•')} new question ${q.key}: using the default "${v}"`);
    }
  }
  // A test HOME with full paths in the answers would still change the real files: refuse (exit 2).
  // Every module's path answers count, because a module can read another module's saved answer
  const paths = [CLAUDE_DIR, ...modules.flatMap((m) => questionsOf(m, ctx).filter((q) => q.path))]
    .map((q) => [q.key, q.key in ctx.values ? ctx.values[q.key] : answers.get(q.key) && ctx.path(answers.get(q.key))])
    .filter(([, v]) => v);
  const testHome = testHomeProblem({ dryRun, paths });
  if (testHome) throw new Error(testHome);
  // --modules on the command line replaces a saved selection only when --save-answers asks for
  // this run to be recorded. Otherwise the modules it installs are added to the earlier
  // selection, so a restore from the saved answers still brings them back. Only the saved copy
  // changes: modules read ctx.values.MODULES as what this run installs.
  const recorded = { ...ctx.values, MODULES: recordedSelection(ctx, modules, loaded, ctx.values.MODULES, { named: Boolean(opts.modules), saveAnswers: Boolean(opts['save-answers']) }) };
  const keep = (k) => known.has(k);
  for (const file of saveTo) saveAnswers(file, loaded, recorded, keep, interactive);
  if (!saveTo.length && dryRun && usingSaved && !interactive) console.log(`\n${c.dim('A real run saves your answers to answers.env.')}`);

  // The computer password once, right before the install, so nothing stops halfway.
  if (selected.some((m) => !unsupportedReason(m, platform.os))) await askPassword(ctx);

  // Phase 2: install.
  // At a terminal: one line per group on screen (screen 3), the detail in the setup notes file.
  const notes = interactive ? openNotes(ctx) : null;
  if (notes) {
    ctx.sink = notes.fd;
    ctx.progress = new Progress(progressGroups(selected.filter((m) => !unsupportedReason(m, platform.os))));
    ctx.progress.start();
  }
  const results = [];
  for (const m of selected) {
    ctx.say(`\n${c.bold(`[${m.name}]`)} ${m.title}`);
    const rec = ctx.beginModule(m.name);
    const reason = unsupportedReason(m, platform.os);
    if (reason) {
      ctx.skip(`not supported on ${platform.os}: ${reason}`);
      results.push({ m, rec, status: 'unsupported' });
      continue;
    }
    ctx.progress?.set(m.name, 'now');
    try {
      await m.install(ctx);
    } catch (err) {
      if (err instanceof Skip) ctx.skip(err.message);
      else ctx.fail(err.message);
    }
    results.push({ m, rec, status: rec.failures.length ? 'failed' : 'done' });
    ctx.progress?.set(m.name, rec.failures.length ? 'did not work' : 'done');
  }
  // Which version of this clone the machine now has, for the daily-sync status line.
  try {
    ctx.recordInstall();
  } catch (err) {
    ctx.warn(`could not write ${ctx.installRecord}: ${err.message}`);
  }
  // Every sign-in and key waits for here, Claude's sign-in first, so the install never stops halfway.
  let missedSignIns = [];
  if (interactive) {
    const first = !ctx.signIns.some((s) => s.wanted);
    missedSignIns = await runSignIns(ctx);
    await runKeys(ctx, { first });
    for (const r of results) if (r.status === 'done' && r.rec.failures.length) r.status = 'failed';
  }
  prompter?.release();
  // The wsl module installs what Windows cannot run, so nothing is missed when it runs.
  const viaWsl = selected.some((m) => m.name === 'wsl');
  const missed = viaWsl ? [] : modules.filter((m) => m.default && !selected.includes(m) && unsupportedReason(m, platform.os));
  const failed = results.some((r) => r.status === 'failed');
  if (!notes) {
    printSummary(ctx, results, missed);
    return failed ? 1 : 0;
  }
  // Screen 5: the outcome, how to start and where the notes are; the rest goes into the notes.
  const windowsSide = platform.os === 'wsl' ? results.filter((r) => ['windows', 'both'].includes(WSL_SIDES[r.m.name]?.side)).map((r) => ({ m: r.m, note: WSL_SIDES[r.m.name].note })) : [];
  fs.writeSync(notes.fd, notesSummary({ results, missed: missed.map((m) => ({ name: m.name, reason: unsupportedReason(m, platform.os) })), windowsSide }));
  ctx.sink = null;
  ctx.progress = null;
  fs.closeSync(notes.fd);
  const groups = progressGroups(results.map((r) => r.m));
  const didNotWork = groups.filter((g) => g.modules.some((n) => results.find((r) => r.m.name === n)?.status === 'failed')).map((g) => g.line);
  if (missedSignIns.some((s) => s.name === 'Claude')) didNotWork.push('signing in to Claude');
  console.log(`\n${allSetLines({
    os: platform.os,
    failed: didNotWork,
    home: ctx.home,
    signIns: ctx.signIns,
    notesFile: dryRun ? notes.file : null,
  }).join('\n')}`);
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`${c.red('error:')} ${err.message}`);
    process.exit(2);
  },
);
