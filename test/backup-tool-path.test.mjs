// Tests for the PATH the backup engine gives the tools it installs and probes (templates/backup/
// bin/backup.mjs: `manifest` and `tools`, which `lib/restore.mjs` step 7 runs). A restore starts
// where no shell profile has run, so the PATH it inherits has neither ~/.local/bin nor the node
// nvm selects; uv, claude and gitleaks read as missing and the bootstrap node reads as current.
// Intent: the restore fix for "put ~/.local/bin and the selected nvm node first on PATH".
// Stand-ins: uv and node are small scripts in a throwaway home; nvm.sh is a function that logs.
// The tools test needs age (skipped without). Run: node --test test/backup-tool-path.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'templates', 'backup', 'bin', 'backup.mjs');
const posix = process.platform !== 'win32';
const age = spawnSync('age', ['--version']).status === 0 && spawnSync('age-keygen', ['--version']).status === 0;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-path-'));
const home = path.join(tmp, 'home');
// What a restore inherits before any profile runs: system folders only.
const bareEnv = { PATH: '/usr/bin:/bin', HOME: home, NVM_DIR: path.join(home, '.nvm'), GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const exe = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o755 });
};

// nvm's default alias is "9.9", which selects v9.9.9, not the older v8.0.0 or the newest, v10.0.0.
const nvmDir = path.join(home, '.nvm');
for (const v of ['v8.0.0', 'v9.9.9']) exe(path.join(nvmDir, 'versions', 'node', v, 'bin', 'node'), `#!/bin/sh\necho ${v}\n`);
exe(path.join(nvmDir, 'versions', 'node', 'v10.0.0', 'bin', 'node'), '#!/bin/sh\necho v10.0.0\n');
fs.mkdirSync(path.join(nvmDir, 'alias'), { recursive: true });
fs.writeFileSync(path.join(nvmDir, 'alias', 'default'), '9.9\n');
const log = path.join(tmp, 'calls.log');
fs.writeFileSync(path.join(nvmDir, 'nvm.sh'), `nvm() { echo "nvm $* node=$(command -v node)" >> "${log}"; }\n`);
exe(path.join(home, '.local', 'bin', 'uv'), `#!/bin/sh\nif [ "$1 $2" = "tool list" ]; then echo "sometool v1.2.3"; echo "- sometool"; elif [ "$1" = "--version" ]; then echo "uv 0.0.1"; else echo "uv $*" >> "${log}"; fi\n`);

const noLeaks = path.join(tmp, 'no-leaks.sh');
exe(noLeaks, '#!/bin/sh\necho "[]" > "$(echo "$@" | sed "s/.*--report-path \\([^ ]*\\).*/\\1/")"\n');
const config = path.join(tmp, 'config.json');
const writeConfig = (extra = {}) =>
  fs.writeFileSync(config, JSON.stringify({ store: path.join(tmp, 'store'), state: path.join(tmp, 'state'), sources: ['~/data'], versionCommands: { node: 'node --version', uv: 'uv --version' }, skipMetered: false, ...extra }));
const restoreScript = path.join(repoRoot, 'lib', 'restore.mjs');
const engine = (args, env = bareEnv) => spawnSync(process.execPath, [script, ...args, '--config', config], { env, encoding: 'utf8' });

test('manifest on a bare PATH sees the uv tools in ~/.local/bin and the node nvm selects', { skip: !posix }, () => {
  writeConfig();
  const r = engine(['manifest']);
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(r.stdout);
  assert.equal(m.versions.node, 'v9.9.9');
  assert.equal(m.versions.uv, 'uv 0.0.1');
  assert.deepEqual(m.uvTools, { sometool: '1.2.3' });
});

test('tools, run by the engine and by restore step 7, installs with ~/.local/bin and the selected node first on a bare PATH', { skip: !posix || !age }, () => {
  const sh = (cmd) => {
    const r = spawnSync('sh', ['-c', cmd], { cwd: tmp, env: { ...process.env, HOME: home }, encoding: 'utf8' });
    assert.equal(r.status, 0, `${cmd}\n${r.stderr}`);
    return r.stdout.trim();
  };
  const agePath = sh('command -v age');
  sh('age-keygen -o holder.txt 2>/dev/null');
  const holder = sh('age-keygen -y holder.txt');
  fs.mkdirSync(path.join(home, 'data'), { recursive: true });
  fs.writeFileSync(path.join(home, 'data', 'a.txt'), 'x\n');
  writeConfig({ age: agePath, gitleaks: noLeaks });
  // The backup runs where the profile has run, so its manifest pins uv, the nvm node and its alias.
  const full = { ...bareEnv, PATH: `${path.join(home, '.local', 'bin')}:${path.dirname(agePath)}:${bareEnv.PATH}` };
  assert.equal(engine(['init-key', '--holder', holder], full).status, 0);
  const ran = engine(['run'], full);
  assert.equal(ran.status, 0, ran.stderr);
  const selectedNode = path.join(nvmDir, 'versions', 'node', 'v9.9.9', 'bin', 'node');
  // The restore script's first step pulls the store, which has no remote here, so its exit status
  // is not asserted; only the tools step's own output is.
  const assertInstalled = (r, fromStep = '') => {
    if (!fromStep) assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const out = fromStep ? r.stdout.slice(r.stdout.indexOf(fromStep)) : r.stdout;
    assert.ok(out.length > 0 && r.stdout.includes(fromStep), r.stdout);
    assert.doesNotMatch(out, /FAILED \(exit/);
    const calls = fs.readFileSync(log, 'utf8');
    assert.match(calls, /^uv tool install --force sometool==1\.2\.3$/m);
    assert.match(calls, new RegExp(`^nvm install v9\\.9\\.9 node=${selectedNode.replaceAll('.', '\\.')}$`, 'm'));
    fs.rmSync(log, { force: true });
  };
  fs.rmSync(log, { force: true });

  assertInstalled(engine(['tools', '--identity', path.join(tmp, 'holder.txt')]));
  // restore.mjs step 7 runs the same engine with the restore process's own bare PATH; the script
  // refuses to start without age, so a folder holding only age joins it.
  const ageOnly = path.join(tmp, 'age-only');
  fs.mkdirSync(ageOnly);
  fs.symlinkSync(agePath, path.join(ageOnly, 'age'));
  const store = path.join(tmp, 'store');
  assertInstalled(spawnSync(process.execPath, [restoreScript, '--backup', store, '--store', store, '--identity', path.join(tmp, 'holder.txt'), '--step', 'tools'], { env: { ...bareEnv, PATH: `${bareEnv.PATH}:${ageOnly}` }, encoding: 'utf8' }), '7 pinned tools');
});
