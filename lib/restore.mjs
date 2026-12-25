// restore - bring a workstation back from its encrypted backup, in one order:
//
//   1 template   this clone, git and age, and the newest version of the backup cloned next to it
//   2 dotfiles   your dotfiles repository at its backed-up commit, then its own setup script
//   3 vault      your notes vault and any raw-files mirror, at their backed-up commits
//   4 installer  your installer answers from the backup, then ./install.sh --yes with them
//   5 infinitary the Infinitary app, the backed-up version or a newer one (before its data comes back)
//   6 records    every backed-up file put back byte for byte, git checkouts cloned again, and the
//                git refs no remote has put back; in a different home, the old home's paths in user
//                units and setup files are rewritten
//   7 tools      the pinned tool versions from the backup's manifest
//   8 sign-ins   the list of what you sign in to again (nothing that signs in is backed up)
//   9 verify     every restored file compared with the backup
//
// The repositories and paths come from the backup itself (written by the daily backup), so the
// only inputs are the backup repository and a key that opens it: a YubiKey identity file or your
// interim key file. Each step can be run again on its own; a file that is already right is left
// alone, and one in the way is moved to a set-aside folder, never deleted. See docs/restore.md.
//
// Usage: ./restore.sh --backup <repo URL or path> --identity <key file> [--dry-run]
//                     [--step <name>] [--from <name>] [--store <dir>] [--skip-installer]

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MOVED_DIRS, moveRestoredHome, rewriteHomeInFile, stillMoved } from './home-paths.mjs';
import { DOWNLOADS_PAGE, chooseDeb, listDebs } from './infinitary-release.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engine = path.join(repoRoot, 'templates', 'backup', 'bin', 'backup.mjs');
const HOME = os.homedir();
// A private repository without a GitHub sign-in fails at once instead of waiting for a password.
process.env.GIT_TERMINAL_PROMPT = '0';
const STEPS = ['template', 'dotfiles', 'vault', 'installer', 'infinitary', 'records', 'tools', 'sign-ins', 'verify'];

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const option = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};
const expandHome = (p) => path.resolve(String(p).replace(/^~(?=$|[\\/])/, HOME));
const dryRun = flag('--dry-run');
const tty = process.stdin.isTTY && process.stdout.isTTY;

if (flag('--help') || flag('-h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
const backup = option('--backup');
const identity = option('--identity') && expandHome(option('--identity'));
const store = expandHome(option('--store') || '~/.local/share/ai-workstation-setup/backup-store');
if (!backup || !identity) {
  console.error('usage: ./restore.sh --backup <repo URL or path> --identity <key file> [--dry-run] [--step <name>] [--from <name>]');
  process.exit(2);
}
const only = option('--step');
const from = option('--from');
for (const s of [only, from]) if (s && !STEPS.includes(s)) (console.error(`unknown step "${s}"; the steps are: ${STEPS.join(', ')}`), process.exit(2));
const wanted = (s) => (only ? s === only : !from || STEPS.indexOf(s) >= STEPS.indexOf(from));

const todo = [];
let failed = 0;
const say = (line) => console.log(line);
function run(cmd, args, opts = {}) {
  say(`  $ ${[cmd, ...args].join(' ')}`);
  if (dryRun && !opts.always) return { status: 0, stdout: '' };
  // A large backup's plan is far over spawnSync's 1 MB default, which would kill the command.
  const r = spawnSync(cmd, args, { stdio: opts.capture ? ['inherit', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8', cwd: opts.cwd, maxBuffer: 256 << 20 });
  if (r.status !== 0) {
    failed += 1;
    say(`  FAILED (exit ${r.status ?? r.error?.code})`);
  }
  return r;
}
const has = (bin) => spawnSync('sh', ['-c', `command -v ${bin}`], { stdio: 'ignore' }).status === 0;
const eng = (args, opts) => run(process.execPath, [engine, ...args, '--store', store, '--identity', identity], opts);
const isEmpty = (dir) => !fs.existsSync(dir) || fs.readdirSync(dir).length === 0;

/** Clone a planned repository at its backed-up commit, unless a clone is already there. */
function cloneAt(r) {
  const dir = path.join(HOME, r.p);
  if (r.missing || !r.url) return say(`  ${r.name || r.p}: the backup has no clone for it (it was missing when the backup ran)`);
  if (fs.existsSync(path.join(dir, '.git'))) return say(`  ${r.name || r.p}: already cloned at ~/${r.p}`);
  if (!isEmpty(dir)) {
    failed += 1;
    return say(`  ${r.name || r.p}: ~/${r.p} exists and is not empty; move it aside and run this step again`);
  }
  if (run('git', ['clone', r.url, dir]).status !== 0 || dryRun || !r.head) return;
  // A commit that never reached the remote is not in the clone; the records step brings it back
  // when the backup holds a ref that points at it.
  if (spawnSync('git', ['-C', dir, 'cat-file', '-e', `${r.head}^{commit}`]).status !== 0) {
    const saved = plan.refs?.some((b) => b.p === r.p && b.refs.some((x) => x.sha === r.head));
    return say(`  note: ${r.name || r.p}: commit ${r.head.slice(0, 12)} was never pushed, so it is not on the remote; ${saved ? 'the records step puts it back from the backup' : 'you have the newest commit the remote has'}`);
  }
  run('git', ['-C', dir, 'checkout', '-q', ...(r.branch ? ['-B', r.branch, r.head] : ['--detach', r.head])]);
}

/**
 * A `repos` entry whose commit was never pushed was cloned at an older one. With its refs back, its
 * commit is checked out, unless the clone holds changes, or a detached commit no remote has.
 * Leaving a branch drops no commit, and the records step may just have moved that branch itself.
 */
function checkOutUnpushed() {
  for (const r of plan.repos.filter((x) => !x.missing && x.head && x.pushed === false)) {
    const dir = path.join(HOME, r.p);
    const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    const out = (...args) => git(...args).stdout.trim();
    const holds = (rev) => git('merge-base', '--is-ancestor', r.head, rev).status === 0;
    // Without the commit there is nothing to check out; the clone step has said so.
    if (!fs.existsSync(path.join(dir, '.git')) || git('cat-file', '-e', `${r.head}^{commit}`).status !== 0) continue;
    if (out('symbolic-ref', '--short', '-q', 'HEAD') === r.branch && holds('HEAD')) continue;
    const keeps = out('symbolic-ref', '-q', 'HEAD') || out('for-each-ref', '--contains', out('rev-parse', 'HEAD'), '--count=1', 'refs/remotes');
    const free = !out('status', '--porcelain', '--untracked-files=no') && keeps;
    const what = `${r.head.slice(0, 12)}${r.branch ? ` on ${r.branch}` : ''}`;
    if (!free || (r.branch && !holds(`refs/heads/${r.branch}`))) {
      say(`  ${r.name || r.p}: left as it is, because ~/${r.p} has work of its own; the backed-up commit is ${what}`);
    } else if (run('git', ['-C', dir, 'checkout', '-q', ...(r.branch ? [r.branch] : ['--detach', r.head])]).status === 0) {
      say(`  ${r.name || r.p}: checked out ${what}. Its setup command and copied files ran on an older commit; run them again if they matter`);
    }
  }
}

/** Install Infinitary: the backed-up version or a newer one, from the downloads page, checked against its published SHA-256. */
async function installInfinitary() {
  const pinned = plan.infinitary?.version;
  const have = spawnSync('dpkg-query', ['-W', '-f=${Version}', 'infinitary'], { encoding: 'utf8' });
  const installed = have.status === 0 ? have.stdout.trim() : null;
  if (!pinned) say('  the backup recorded no Infinitary version (it was not installed as a .deb when the backup ran)');
  if (process.platform !== 'linux' || !has('dpkg')) {
    todo.push(`install Infinitary ${pinned ? `${pinned} or newer` : ''} from ${DOWNLOADS_PAGE} (this step installs a .deb on Debian and Ubuntu only), then do not open it until the restore ends`);
    return say(`  not a Debian or Ubuntu system: install it by hand from ${DOWNLOADS_PAGE}`);
  }
  const arch = spawnSync('dpkg', ['--print-architecture'], { encoding: 'utf8' }).stdout.trim();
  let page;
  try {
    const res = await fetch(DOWNLOADS_PAGE, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    page = await res.text();
  } catch (err) {
    failed += 1;
    return say(`  could not read ${DOWNLOADS_PAGE} (${err.message}); install Infinitary ${pinned || ''} or newer by hand`);
  }
  const pick = chooseDeb({ pinned, have: installed, arch, debs: listDebs(page) });
  if (pick.action === 'keep') return say(`  Infinitary ${pick.version} is installed, which is ${pinned} or newer`);
  if (pick.action === 'none') {
    failed += 1;
    return say(`  Infinitary was not installed: ${pick.reason}`);
  }
  say(`  Infinitary ${pick.version} (${installed ? `installed: ${installed}` : 'not installed'})${pick.note ? `; ${pick.note}` : ''}`);
  const dir = path.join(os.tmpdir(), `infinitary-install-${process.pid}`);
  const file = path.join(dir, path.basename(new URL(pick.url).pathname));
  say(`  download ${pick.url}`);
  if (dryRun) return say(`  would check its SHA-256 (${pick.sha256}) and run: sudo apt-get install -y ${file}`);
  fs.mkdirSync(dir, { recursive: true });
  try {
    const res = await fetch(pick.url, { signal: AbortSignal.timeout(30 * 60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    const sum = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if (sum !== pick.sha256) throw new Error(`SHA-256 is ${sum}, the page says ${pick.sha256}`);
    say('  SHA-256 matches the downloads page');
    // apt-get asks for a password, so without a terminal the exact command is left for you.
    if (tty && !flag('--yes')) run('sudo', ['apt-get', 'install', '-y', file]);
    else {
      const keep = path.join(HOME, 'Downloads', path.basename(file));
      fs.mkdirSync(path.dirname(keep), { recursive: true });
      fs.copyFileSync(file, keep);
      todo.push(`in a terminal window (it asks for your password): sudo apt-get install -y ${keep}`);
      say(`  left for you (it asks for your password): sudo apt-get install -y ${keep}`);
    }
  } catch (err) {
    failed += 1;
    say(`  Infinitary was not installed: ${err.message}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

say(`restore${dryRun ? ' (dry run: nothing changes)' : ''}: from ${backup}\n`);

/** Bring an earlier copy of the backup to its newest version. */
function updateStore() {
  const git = (...args) => spawnSync('git', ['-C', store, ...args], { encoding: 'utf8' }).stdout.trim();
  // A full copy already holds the history, so there is nothing to leave out.
  if (git('rev-parse', '--is-shallow-repository') !== 'true') return run('git', ['-C', store, 'pull', '-q', '--ff-only'], { always: true });
  // The empty refmap keeps origin/main at what this copy last saw, which tells a backup made here and never pushed.
  if (run('git', ['-C', store, 'fetch', '-q', '--depth', '1', '--refmap=', 'origin', 'main'], { always: true }).status !== 0) return;
  const [tip, head, seen] = ['FETCH_HEAD', 'HEAD', 'origin/main'].map((ref) => git('rev-parse', ref));
  if (head !== tip && head !== seen) {
    if (tip === seen) return;
    failed += 1;
    return say(`  FAILED: ${store} holds a backup that was never pushed, so the newer one was not taken. Move that folder aside, then run this again.`);
  }
  // A depth-1 fetch shares no history with HEAD, so a fast-forward pull would refuse it.
  if (head !== tip && run('git', ['-C', store, 'reset', '-q', '--keep', tip], { always: true }).status !== 0) return;
  git('update-ref', 'refs/remotes/origin/main', tip);
}

// 1 template: this clone, the tools a restore needs, and the backup itself.
let plan = null;
if (wanted('template') || STEPS.slice(1).some(wanted)) {
  say('1 template: this setup, git, age and the backup repository');
  for (const bin of ['git', 'age']) {
    if (!has(bin)) {
      console.error(`  ${bin} is missing. Install it first (Ubuntu: sudo apt-get install ${bin}; macOS: brew install ${bin}), then run this again.`);
      process.exit(1);
    }
  }
  if (fs.readFileSync(identity, 'utf8').includes('AGE-PLUGIN-YUBIKEY') && !has('age-plugin-yubikey')) {
    console.error('  The key is a YubiKey identity, and age-plugin-yubikey is missing. Install it and pcscd (docs/restore.md, "Keys"), plug in the YubiKey, then run this again.');
    process.exit(1);
  }
  // Depth 1: the repository keeps every version, and a restore needs only the newest.
  if (fs.existsSync(path.join(store, '.git'))) updateStore();
  else run('git', ['clone', '-q', '--depth', '1', backup, store], { always: true });
  const r = eng(['plan', ...MOVED_DIRS.flatMap((d) => ['--paths', d])], { always: true, capture: true });
  if (r.status !== 0) {
    console.error('  The backup could not be opened with that key. Nothing was changed.');
    process.exit(1);
  }
  plan = JSON.parse(r.stdout);
  say(`  backup of ${plan.at} from ${plan.host}: ${plan.files} file(s), ${plan.checkouts.length} checkout(s), ${plan.repos.length} repositor(ies)`);
  if (plan.home !== HOME) say(`  note: the backed-up home was ${plan.home}; files go to the same places under ${HOME}`);
}
const repo = (name) => plan.repos.filter((r) => r.name === name);
const answersPath = () => {
  const tpl = repo('template')[0];
  return tpl ? `${tpl.p}/answers.env` : path.relative(HOME, path.join(repoRoot, 'answers.env'));
};
// The answers hold full paths such as SETUP_OVERLAY; under another home they name folders that do not exist.
const moveAnswersHome = () => {
  if (plan.home === HOME) return;
  const n = rewriteHomeInFile(path.join(HOME, answersPath()), plan.home, HOME, { dryRun });
  if (n) say(`  ${dryRun ? 'would change' : 'changed'} ${n} line(s) of the answers from ${plan.home} to ${HOME}`);
};

// What the records step rewrote for this home, kept for a later verify.
const movedRecord = path.join(HOME, '.local', 'state', 'ai-workstation-setup', 'restore', 'moved-home.json');
const moveRecordsHome = () => {
  if (plan.home === HOME) return;
  if (dryRun) return say(`  would change ${plan.home} to ${HOME} in the restored files under ${MOVED_DIRS.map((d) => `~/${d}`).join(' and ')}`);
  const { changed, errors } = moveRestoredHome({ home: HOME, files: plan.paths, oldHome: plan.home, recordFile: movedRecord });
  for (const e of errors) (failed += 1), say(`  FAILED to change the home in ${e}`);
  if (!changed.length) return;
  say(`  changed ${plan.home} to ${HOME} in ${changed.length} restored file(s):`);
  for (const p of changed) say(`    ~/${p}`);
  // systemd keeps running the units as it last read them until it reloads.
  if (process.platform !== 'linux' || !changed.some((p) => p.startsWith('.config/systemd/user/'))) return;
  if (spawnSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore' }).status === 0) run('systemctl', ['--user', 'daemon-reload']);
  else todo.push('in a desktop session: systemctl --user daemon-reload');
};

// 2 dotfiles: clone, then its own setup script, which asks for sudo and so needs a terminal.
if (wanted('dotfiles')) {
  say('\n2 dotfiles');
  for (const r of repo('dotfiles')) {
    cloneAt(r);
    if (!r.setup) continue;
    const dir = path.join(HOME, r.p);
    if (tty && !flag('--yes')) run('sh', ['-c', r.setup], { cwd: dir });
    else todo.push(`in a terminal window: cd ~/${r.p} && ${r.setup}`), say(`  left for you (it asks for your password): cd ~/${r.p} && ${r.setup}`);
  }
  if (!repo('dotfiles').length) say('  no dotfiles repository in the backup plan; skipped');
}

// 3 vault and raw files, before the installer, so it finds your vault instead of making a new one.
if (wanted('vault')) {
  say('\n3 vault and raw files');
  for (const r of plan.repos.filter((x) => !['dotfiles', 'template'].includes(x.name))) {
    cloneAt(r);
    if (!r.copyTo) continue;
    const to = path.join(HOME, r.copyTo);
    if (!isEmpty(to)) say(`  ~/${r.copyTo} is not empty; left as it is`);
    else {
      if (!dryRun) fs.mkdirSync(to, { recursive: true });
      run('rsync', ['-a', '--exclude=.git', '--exclude=.gitleaksignore', `${path.join(HOME, r.p)}/`, `${to}/`]);
    }
  }
}

// 4 installer: your answers from the backup, then the setup itself.
if (wanted('installer') && !flag('--skip-installer')) {
  say('\n4 installer');
  const answers = answersPath();
  eng(['restore', '--only', answers]);
  const file = path.join(HOME, answers);
  if (path.dirname(file) !== repoRoot) say(`  note: the answers were backed up at ~/${answers}; this clone is ${repoRoot}`);
  moveAnswersHome();
  run(path.join(repoRoot, 'install.sh'), ['--yes', ...(fs.existsSync(file) || dryRun ? ['--answers', file] : [])], { cwd: repoRoot });
  // Dotfile links that wait for a folder the installer makes (~/.claude, ~/.codex) are made now.
  for (const r of repo('dotfiles').filter((x) => x.relink && !x.missing)) run('sh', ['-c', r.relink], { cwd: path.join(HOME, r.p) });
}

// 5 infinitary: before the records, so the data folder is only ever opened by an app that is new enough.
// Nothing opens the app until the restore ends: a first launch would make an empty data folder.
if (wanted('infinitary')) {
  say('\n5 infinitary');
  await installInfinitary();
}

// 6 records: every backed-up file, byte for byte, and checkouts cloned again.
if (wanted('records')) {
  say('\n6 live records');
  // A running app holds its databases open and rewrites them; restoring under it corrupts them.
  // --scratch is restore-proof's: it fills a home no app has open, beside the one you are using.
  const scratch = flag('--scratch') && HOME !== os.userInfo().homedir;
  if (!dryRun && !scratch && spawnSync('pgrep', ['-x', 'infinitary']).status === 0) {
    failed += 1;
    say('  Infinitary is running. Quit it (and its tray icon), then run: ./restore.sh ... --step records');
    todo.push('quit Infinitary, then run the records step again (--step records)');
  } else {
    eng(['restore', ...(dryRun ? ['--dry-run'] : [])], { always: true });
    // This pass puts every backed-up file back, the answers included, with the old home's text.
    moveAnswersHome();
    moveRecordsHome();
    if (!dryRun) checkOutUnpushed();
  }
}

// 7 tools: the versions the manifest pinned.
if (wanted('tools')) {
  say('\n7 pinned tools');
  eng(['tools', ...(dryRun ? ['--dry-run'] : [])], { always: true });
}

// 8 sign-ins: nothing that signs in is in a backup, so each is done again by hand.
if (wanted('sign-ins')) {
  say('\n8 sign in again');
  for (const s of plan.signins || []) say(`  - ${s}`), todo.push(`sign in: ${s}`);
  if (plan.held?.length) say(`  - ${plan.held.length} file(s) were held back as possible secrets and are not restored; \`node ${engine} plan --identity <key>\` lists them`);
}

// 9 verify: every restored file against the backup.
if (wanted('verify') && !dryRun) {
  say('\n9 verify');
  // The answers were rewritten for this home and then saved back by the installer, so they cannot match the backup.
  const onPurpose = plan.home !== HOME ? [answersPath(), ...stillMoved({ home: HOME, recordFile: movedRecord })] : [];
  const moved = onPurpose.flatMap((p) => ['--changed-on-purpose', p]);
  const r = spawnSync(process.execPath, [engine, 'verify', '--store', store, '--identity', identity, ...moved], { stdio: 'inherit' });
  if (r.status !== 0) say('  differences are listed above; a file changed since the restore (a running tool) is expected');
}

say(`\n${failed ? `FAILED: ${failed} command(s) failed (see above)` : 'done'}${todo.length ? '\nLeft for you:' : ''}`);
for (const t of todo) say(`  - ${t}`);
process.exitCode = failed ? 1 : 0;
