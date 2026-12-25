// Opens the packaged Infinitary app on a restored home and takes a screenshot
// (scripts/restore-proof.mjs --screenshot). Linux only.
//
// The restored database names files by full path, so pointing the app at a scratch folder is not
// enough: it would follow those paths back into the live data. The app therefore runs in its own
// mount, network and process namespaces, where the restored home is mounted over the live one,
// only a loopback network exists, and /run/user (the live session bus and keyring) is empty.
//
// Run with `drive`, this file is the part inside: it starts the app under a private D-Bus session
// and asks it for the screenshot over Chromium's debugging port, which only that namespace reaches.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PORT = 9222;
const DIR = '.restore-proof';

// $1 restored home, $2 live home, $3 app. The restored home is also mounted at its own path again,
// because the restore pointed moved links there. The shell stays as process 1 of the namespace:
// xvfb-run waits for a signal that process 1 would not receive.
const SANDBOX = `set -e
mount --bind "$1" "$2"
mount -t tmpfs -o mode=1777 tmpfs /tmp
if [ -d /run/user ]; then mount -t tmpfs -o mode=755 tmpfs /run/user; fi
mkdir -p "$1"
mount --bind "$2" "$1"
mkdir -m 700 /tmp/session
ip link set lo up
setpriv --inh-caps=-all --ambient-caps=-all -- env -i PATH=/usr/local/bin:/usr/bin:/bin SHELL=/bin/bash LANG=C.UTF-8 HOME="$2" XDG_RUNTIME_DIR=/tmp/session xvfb-run -a -s "-screen 0 1440x900x24" "$2/${DIR}/node" "$2/${DIR}/restore-app.mjs" drive "$3"
`;

/** Returns null when the screenshot was written to `png`, else why not. */
export function screenshotRestoredApp({ restored, live = os.homedir(), app = '/usr/bin/infinitary', png }) {
  if (process.platform !== 'linux') return 'the screenshot works on Linux only';
  const missing = ['unshare', 'mount', 'ip', 'setpriv', 'xvfb-run', 'dbus-run-session'].filter((bin) => spawnSync('sh', ['-c', `command -v ${bin}`]).status !== 0);
  if (missing.length) return `install ${missing.join(', ')} first`;
  if (!fs.existsSync(app)) return `Infinitary is not installed at ${app}; name it with --app`;
  const dir = path.join(restored, DIR);
  fs.mkdirSync(dir, { recursive: true });
  // Copies: the live home, and a Node installed in it, are hidden inside.
  fs.copyFileSync(process.execPath, path.join(dir, 'node'));
  fs.chmodSync(path.join(dir, 'node'), 0o755);
  fs.copyFileSync(fileURLToPath(import.meta.url), path.join(dir, 'restore-app.mjs'));
  const r = spawnSync(
    'unshare',
    ['--user', '--map-current-user', '--keep-caps', '--mount', '--net', '--pid', '--fork', '--mount-proc', '--kill-child', 'sh', '-c', SANDBOX, 'sh', restored, live, app],
    { encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL' },
  );
  const shot = path.join(dir, 'shot.png');
  let why = null;
  if (fs.existsSync(shot)) {
    fs.mkdirSync(path.dirname(path.resolve(png)), { recursive: true });
    fs.copyFileSync(shot, png);
    process.stdout.write(r.stdout);
  } else why = `no screenshot: ${`${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-3).join(' | ') || r.error?.code}`;
  fs.rmSync(dir, { recursive: true, force: true });
  return why;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function drive(app) {
  const interfaces = Object.keys(os.networkInterfaces()).filter((n) => n !== 'lo');
  if (interfaces.length) throw new Error(`the network is not cut: ${interfaces.join(', ')}`);
  const child = spawn('dbus-run-session', ['--', app, '--start-here', '--password-store=basic', `--remote-debugging-port=${PORT}`], { stdio: 'ignore' });
  let ended = null;
  child.on('exit', (code) => (ended = code ?? 'a signal'));
  let page = null;
  for (const end = Date.now() + 90_000; !page && Date.now() < end && ended === null; await sleep(1000)) {
    try {
      page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page');
    } catch {
      // not listening yet
    }
  }
  if (!page) throw new Error(ended === null ? 'the app opened no window in 90 seconds' : `the app ended (${ended}) before it opened a window`);
  // The window exists before its content has been read from the database and drawn.
  await sleep(15_000);
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = () => fail(new Error('could not reach the window')))));
  const reply = new Promise((done) => (socket.onmessage = (m) => done(JSON.parse(m.data))));
  socket.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }));
  const { result } = await reply;
  fs.writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'shot.png'), Buffer.from(result.data, 'base64'));
  console.log('  the app ran with loopback as its only network');
}

if (process.argv[2] === 'drive' && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  drive(process.argv[3]).then(
    // Ending this process ends the namespace, and the app with it.
    () => process.exit(0),
    (err) => (console.log(err.message), process.exit(1)),
  );
}
