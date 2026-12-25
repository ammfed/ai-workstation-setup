#!/usr/bin/env node
// backup - an encrypted, incremental backup of the files GitHub does not already hold, and the
// way back: restore them byte for byte, re-clone the git checkouts among them at the same commit,
// reinstall the pinned tool versions, and verify the result.
//
// Each file is gzipped and encrypted with age to the public keys in config.json, and stored in a
// git repository (`store`, pushed to a private remote) as blobs/<id>.age, where <id> is a salted
// SHA-256 of the content. An unchanged file keeps its blob, so a daily run pushes only what
// changed, and file names never leave the machine in plain text: the list of paths, modes,
// times, links and checkouts is encrypted too (index.age and its shards under index/).
//
// Keys: the files are encrypted to one data key. The store keeps that key only wrapped, in
// keys/data-key.age, for its holders (keys/holders.txt lists their public keys): YubiKeys through
// age-plugin-yubikey, or an interim software key until they arrive. A daily run needs only the
// data key's public half, so it never asks for a YubiKey; a restore opens the data key once.
//
// What never goes in, encrypted or not: files whose names say they hold keys, tokens or sign-ins
// (SECRET_NAMES and SECRET_WORDS below, which config.json cannot switch off), and any file that
// gitleaks or the built-in patterns flag. A flagged file is held back and only its path is reported.
//
// A database an app writes while this runs (SQLite in WAL mode: a copy of the file alone misses
// what still sits in its -wal file) is listed in config.json `databases`. Each run first makes a
// consistent snapshot of it with SQLite's own VACUUM INTO, backs up the snapshot under the
// database's own path, and never the live file or its -wal, -shm and -journal files.
//
// A folder that is a git checkout with a remote is not copied: its remote, branch and commit
// are recorded, plus its changed and untracked files, so a restore clones it again at the same
// commit. A checkout whose commit is on no remote branch is copied whole, .git included. A
// repository inside a checkout that git lists as one folder (untracked, or a changed submodule)
// is treated the same way on its own. An unchanged submodule is recorded with its commit, and a
// restore fetches it again at the commit its checkout records; one whose commit no remote has is
// copied whole with its git data instead.
//
// A folder copied whole whose .git is a pointer file to git data the backup does not hold (a
// linked worktree, whose commits live in the checkout it was added from, or a submodule whose
// .git/modules folder is outside the source) comes back as a repository of its own: its remote,
// branch and commit are recorded, the refs step below packs the commits its remote lacks (all of
// HEAD's history when it has none), and a restore makes a new .git folder there from them. A
// copied .git folder leaves out its list of linked worktrees, so a restored checkout does not
// claim one.
//
// A clone brings back only what the remote has. So for each checkout, unchanged submodule and
// `repos` entry with a remote, the git refs that are only here (unpushed branches and tags, the
// stash, and any other namespace such as refs/infinitary/*) are recorded with a pack of the
// commits the remote does not have, and a restore puts them back. A ref whose own commits add what looks like a secret is
// left out and named. See docs/restore.md, "Refs that are only on this machine".
//
// Usage:
//   node backup.mjs run [--dry-run]           back up now (daily-sync runs this); silent when all is well
//   node backup.mjs manifest                  print the pinned tool manifest (JSON)
//   node backup.mjs keygen <file>             make a new age key in <file> (mode 600); prints only the public key
//   node backup.mjs init-key --holder <age1...> [--holder ...]   make the data key, wrapped for its holders
//   node backup.mjs add-holder|remove-holder --identity <key> --holder <age1...> [--check-identity <new key>]
//   node backup.mjs plan     --identity <key> print the restore plan stored in the backup (JSON)
//                                             [--paths <folder> ...] also name the backed-up files under each folder
//   node backup.mjs restore  --identity <key> [--root <dir>] [--only <path>] [--dry-run]
//   node backup.mjs tools    --identity <key> [--dry-run]   reinstall the pinned tool versions
//   node backup.mjs verify   --identity <key> [--root <dir>] compare files with the backup, byte for byte
//                                             [--changed-on-purpose <path> ...] list these and do not compare them
// Common options: --config <file> (default: config.json next to this script), --store <dir>.
//
// Installed by ai-workstation-setup (daily-sync module). Needs git and age; `run` also needs gitleaks.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const gzip = promisify(zlib.gzip);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (name) => argv.includes(name);
const option = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const HOME = os.homedir();
// A clone or push that needs a sign-in fails at once instead of waiting for a password nobody types.
process.env.GIT_TERMINAL_PROMPT = '0';
const expandHome = (p) => path.resolve(String(p).replace(/^~(?=$|[\\/])/, HOME));
const tilde = (p) => (p === HOME || p.startsWith(HOME + path.sep) ? `~${p.slice(HOME.length)}` : p);
const dryRun = flag('--dry-run');
// Temporary folders (the scan's copies, the unwrapped data key); removed when the process ends,
// also after die() or a signal.
const tempDirs = [];
process.on('exit', () => tempDirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(130));
const MB = 1024 * 1024;

// Never backed up, whatever config.json says: keys, tokens, sign-in and session files.
export const SECRET_NAMES = [
  '.env', '.env.*', '*.env', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.kdbx', '*.gpg', '*.asc',
  'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*',
  '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.claude.json', '.claude.json.*', '.credentials.json',
  'auth.json', 'hosts.yml', 'Cookies', 'Cookies-journal', 'Login Data*', 'Web Data*', 'Local State',
  'secure-keys/', '.ssh/', '.gnupg/', 'keyrings/', '.aws/', '.azure/', '.kube/', '.password-store/',
];
// Names that say a file may hold a secret, but that ordinary source files and design systems use
// too: a design system's tokens/ folder, a SecretsTab component, a PasswordField. A data file
// (token.json, credentials, api-token.txt) with one of these words anywhere in its name is left out,
// and so is every data file in a folder named with one. Source code, markup and documents
// (READABLE) are left out only when the word stands alone in their own name (secrets.md,
// api-token.js), never for their folder. Stylesheets (STYLESHEET) are never left out for these
// words: a design system names them tokens.css. The content scan still reads every file that goes in.
export const SECRET_WORDS = ['*credential*', '*secret*', '*token*', '*password*', 'auth/'];
const STYLESHEET = /\.(css|scss|sass|less)$/i;
const READABLE = /\.(md|mdx|markdown|rst|adoc|html?|svg|jsx?|mjs|cjs|tsx?|mts|cts|vue|svelte|astro|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|ps1)$/i;
// A word stands alone between the name's start or end and a character that is not a letter or
// digit, so SecretsTab.prompt.md and tokenizer.py are not caught.
const SECRET_WORD = /(^|[^a-z0-9])(credentials?|secrets?|tokens?|passwords?)([^a-z0-9]|$)/i;
// Where the Secrets backup file of Infinitary is saved (docs/restore.md), relative to home. The
// app names it Secrets.infinitary-recovery, which the name filter above would drop ("secrets").
// In this one folder, top level only, the only files kept are *.infinitary-recovery: the archive
// the app encrypts with the recovery key. Everything else there is refused, the key file the app
// saves beside it (Secrets.infinitary-recovery-key) first of all. The content scan still reads
// the archive.
export const EXPORT_DIR = '.config/ai-workstation-setup/backup/infinitary-export';
export const EXPORT_KEPT = '*.infinitary-recovery';
// Branch names are file and folder names under .git/refs (a submodule's under .git/modules/<name>/refs);
// a branch called "secrets" is not a secret.
const GIT_REFS = /(^|\/)\.git\/(modules\/.+\/)?(refs\/|logs\/refs\/|packed-refs$)/;
// A copied git folder's record of its linked worktrees. Each linked worktree in the backup comes
// back as a repository of its own, so a restored checkout must not still list it: git would
// refuse to check out a branch that worktree has.
const GIT_WORKTREES = /(^|\/)\.git\/(modules\/.+\/)?worktrees$/;
// A SQLite database's side files; backed up only through its snapshot.
const SQLITE_SIDE = /-(wal|shm|journal)$/;

// The installer's own answers files match '*.env' but by design never hold a secret (secrets come
// only from environment variables). They are backed up, and the secret scan still reads them.
export const PLAIN_NAMES = ['answers.env', 'answers.example.env'];
// Rebuilt by their own tools; config.json `exclude` replaces this list.
export const DEFAULT_EXCLUDE = [
  'node_modules/', '.venv/', 'venv/', '__pycache__/', '*.pyc', '.cache/', '.pytest_cache/', '.mypy_cache/',
  '.ruff_cache/', '.next/', '.turbo/', '.DS_Store', '*.swp', '*.sock',
];
// Files gitleaks is not given: binary media it would skip anyway.
const MEDIA = /\.(png|jpe?g|gif|webp|avif|heic|ico|bmp|tiff?|mp4|mov|webm|mkv|avi|ogv|mp3|wav|ogg|m4a|flac|aac|opus|ttf|otf|woff2?|pdf)$/i;
// The built-in second check after gitleaks: the forms that would hurt most if they leaked.
const SECRET_PATTERN =
  /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----|AGE-SECRET-KEY-1[0-9A-Z]{50,}|(^|[^A-Za-z0-9_-])(sk-(ant|proj|or-v1|svcacct)-[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{20,}|xox[abeprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|ya29\.[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|sk_live_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{36})/;

// ---------------------------------------------------------------- config

const configFile = expandHome(option('--config') || path.join(HERE, 'config.json'));
function loadConfig({ required = true } = {}) {
  let c = {};
  try {
    c = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch (err) {
    if (required) die(`${tilde(configFile)} is missing or not valid JSON (${err.message})`);
  }
  return {
    store: expandHome(option('--store') || c.store || '~/.local/share/ai-workstation-setup/backup-store'),
    state: expandHome(c.state || '~/.local/state/ai-workstation-setup/backup'),
    remote: c.remote || '',
    recipients: [].concat(c.recipients || []),
    sources: c.sources || [],
    databases: c.databases || [],
    exclude: c.exclude || DEFAULT_EXCLUDE,
    maxFileMB: Number(c.maxFileMB) || 100,
    chunkMB: Number(c.chunkMB) || 48,
    pushBatchMB: Number(c.pushBatchMB) || 1024,
    gitleaks: c.gitleaks ?? 'gitleaks',
    checkouts: c.checkouts || 'reclone',
    repos: c.repos || [],
    signins: c.signins || DEFAULT_SIGNINS,
    versionCommands: c.versionCommands || DEFAULT_VERSION_COMMANDS,
    age: c.age || 'age',
    skipMetered: c.skipMetered ?? true,
  };
}

function die(msg, code = 1) {
  console.error(`backup: ${msg}`);
  process.exit(code);
}

// ---------------------------------------------------------------- small helpers

function run(bin, args, opts = {}) {
  const r = spawnSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * MB, ...opts });
  return { code: r.error ? r.error.code : r.status, out: r.stdout || '', err: r.stderr || '' };
}
const sh = (line, opts = {}) => run('sh', ['-c', line], { timeout: 30_000, ...opts });
const has = (bin) => sh(`command -v ${bin}`).code === 0;
const git = (dir, args, opts) => run('git', ['-C', dir, ...args], opts);

// Files read from somewhere other than their own path: a database's snapshot, keyed by the
// database's path relative to home.
const snapshotSrc = new Map();
// Files of a source that sets `keepAll`: backed up whatever their name or content, and up to the
// source's own `maxFileMB`. For material that may only leave this machine inside the encrypted
// backup (a folder of emails and transcripts), where a file held back would have no copy at all.
const keepAllPaths = new Set();
const srcOf = (p) => snapshotSrc.get(p) || path.join(HOME, p);

/**
 * Glob for one name: `*` is any run of characters, a trailing `/` means folders only, and a
 * leading `/` anchors the pattern to the source's root (`/logs/` is the source's own logs folder,
 * not a logs folder further down).
 */
export function nameMatcher(patterns) {
  const compiled = patterns.map((p) => {
    const dirOnly = p.endsWith('/');
    const anchored = p.startsWith('/');
    const body = p.slice(anchored ? 1 : 0, dirOnly ? -1 : undefined);
    const re = new RegExp(`^${body.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
    return { re, dirOnly, fromRoot: anchored || body.includes('/') };
  });
  return (rel, name, isDir) =>
    // A pattern with a slash is a path from the source's root; the walk stops at a match, so its
    // contents are never visited.
    compiled.some((c) => (c.dirOnly && !isDir ? false : c.re.test(c.fromRoot ? rel : name)));
}

/**
 * The name filter. `leftOut(rel, name, isDir, inWordFolder)`: whether a path is left out for its
 * name, a folder with all it holds. `inWordFolder` says a folder above it in the walk is a
 * `wordFolder`. `wordFolder(name)`: a folder named with a SECRET_WORDS word, which is walked, not
 * left out, so its source files can go in. In the Infinitary export folder (EXPORT_DIR) a top-level
 * file is left out unless it matches EXPORT_KEPT.
 */
export function secretNameTest() {
  const secret = nameMatcher(SECRET_NAMES);
  const word = nameMatcher(SECRET_WORDS);
  const kept = nameMatcher([EXPORT_KEPT]);
  const leftOut = (rel, name, isDir, inWordFolder = false) => {
    if (rel === EXPORT_DIR) return false;
    if (path.posix.dirname(rel) === EXPORT_DIR) return isDir || !kept(rel, name, false);
    if (secret(rel, name, isDir)) return true;
    if (isDir || STYLESHEET.test(name)) return false;
    if (READABLE.test(name)) return SECRET_WORD.test(name);
    return inWordFolder || word(rel, name, false);
  };
  return { leftOut, wordFolder: (name) => word(name, name, true) };
}

/** Expand `*` in path segments (`~/.claude/projects/*\/memory`). */
function expandGlob(pattern) {
  const abs = expandHome(pattern);
  const parts = abs.split(path.sep).filter(Boolean);
  let found = [path.sep];
  for (const part of parts) {
    const next = [];
    for (const base of found) {
      if (!part.includes('*')) {
        const p = path.join(base, part);
        if (fs.existsSync(p)) next.push(p);
        continue;
      }
      const re = new RegExp(`^${part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
      let names = [];
      try {
        names = fs.readdirSync(base);
      } catch {
        // not a folder
      }
      for (const n of names.sort()) if (re.test(n)) next.push(path.join(base, n));
    }
    found = next;
  }
  return found;
}


/**
 * The folders and files to back up, each { abs, exclude }. A source is a path (with `*`
 * segments), or { path, parts?, when?, exclude? }: `parts` are sub-paths taken from each match,
 * `when` a file that must exist in a match.
 */
export function resolveSources(sources) {
  const out = [];
  for (const src of sources) {
    const s = typeof src === 'string' ? { path: src } : src;
    let roots = expandGlob(s.path);
    if (s.when) roots = roots.filter((r) => fs.existsSync(path.join(r, s.when)));
    for (const root of roots) {
      for (const part of s.parts || ['']) {
        const abs = path.join(root, part);
        if (!fs.existsSync(abs)) continue;
        if (!(abs === HOME || abs.startsWith(HOME + path.sep))) die(`source ${abs} is outside your home folder; only home folders are backed up`, 2);
        out.push({ abs, exclude: s.exclude || [], keepAll: s.keepAll === true, maxFileMB: Number(s.maxFileMB) || 0 });
      }
    }
  }
  // A path listed twice (a glob and a second spec naming it) is walked once; the first spec wins.
  const seen = new Set();
  return out.filter((s) => (seen.has(s.abs) ? false : seen.add(s.abs)));
}

// ---------------------------------------------------------------- database snapshots

const SNAPSHOT_PY = 'import sqlite3,sys\nsrc=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True)\ndst=sqlite3.connect(sys.argv[2])\nsrc.backup(dst)\ndst.close()\nsrc.close()';
const SNAPSHOT_NODE =
  "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});" +
  "db.exec(\"VACUUM INTO '\"+process.argv[2].replace(/'/g,\"''\")+\"'\");db.close();";

/**
 * Write a consistent copy of one SQLite database at `dest`, safe while its app writes: SQLite's
 * VACUUM INTO (the node:sqlite module, else the sqlite3 program), else its online backup API
 * (python3). Returns the name of the method that worked, or null.
 */
export function snapshotDatabase(src, dest) {
  const quoted = dest.replace(/'/g, "''");
  const tries = [
    ['node:sqlite VACUUM INTO', () => run(process.execPath, ['--no-warnings', '-e', SNAPSHOT_NODE, src, dest])],
    ['sqlite3 VACUUM INTO', () => (has('sqlite3') ? run('sqlite3', ['-readonly', src, `VACUUM INTO '${quoted}'`]) : { code: 127 })],
    ['python3 backup API', () => (has('python3') ? run('python3', ['-I', '-c', SNAPSHOT_PY, src, dest]) : { code: 127 })],
  ];
  for (const [name, attempt] of tries) {
    fs.rmSync(dest, { force: true });
    if (attempt().code === 0 && fs.existsSync(dest)) return name;
  }
  fs.rmSync(dest, { force: true });
  return null;
}

/** Snapshot every database in config.databases that exists; a database that cannot be snapshotted fails the run, never a raw copy. */
function snapshotDatabases(config, log) {
  snapshotSrc.clear();
  const dir = path.join(config.state, 'snapshots');
  fs.rmSync(dir, { recursive: true, force: true });
  for (const entry of config.databases) {
    const abs = expandHome(entry);
    if (!fs.existsSync(abs)) continue;
    if (!abs.startsWith(HOME + path.sep)) die(`database ${abs} is outside your home folder; only home folders are backed up`, 2);
    const p = path.relative(HOME, abs).split(path.sep).join('/');
    const dest = path.join(dir, p);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const how = snapshotDatabase(abs, dest);
    if (!how) die(`could not take a consistent snapshot of ${tilde(abs)} (needs node 22.5+, the sqlite3 program or python3); the backup stops rather than copy a file that is being written`);
    log(`snapshot of ${tilde(abs)} by ${how}`);
    snapshotSrc.set(p, dest);
  }
}

// ---------------------------------------------------------------- the walk

/**
 * Walk the sources: returns { entries, checkouts, rebuilt, excluded, roots } where entries are
 * files, links and folders relative to home. Checkouts with a remote are recorded instead of
 * copied; `rebuilt` lists the folders copied whole whose git folder a restore makes anew; `roots`
 * are the sources' paths.
 */
function walk(config, log) {
  const nameFilter = secretNameTest();
  keepAllPaths.clear();
  const isBulk = nameMatcher(config.exclude);
  const entries = new Map();
  const checkouts = [];
  const rebuilt = [];
  const excluded = { secretName: [], tooLarge: [], other: 0 };
  const rel = (abs) => path.relative(HOME, abs).split(path.sep).join('/');
  const addDirChain = (abs) => {
    for (let d = abs; d !== HOME && d.startsWith(HOME + path.sep); d = path.dirname(d)) {
      const r = rel(d);
      if (entries.has(r)) break;
      const st = fs.lstatSync(d);
      entries.set(r, { p: r, t: 'd', m: st.mode & 0o7777, mt: Math.floor(st.mtimeMs) });
    }
  };

  // `only`: inside a checkout that is cloned again, the paths git lists as changed or untracked,
  // as a tree of folder name to the names under it (null for a listed file or folder). The walk goes down
  // through each folder on their way, so folder rules (secret names, word folders, excludes) apply
  // to them as anywhere else.
  const visit = (abs, src, st, inWordFolder = false, only = null) => {
    const r = rel(abs);
    const name = path.basename(abs);
    const isDir = st.isDirectory();
    const inSrc = path.relative(src.abs, abs).split(path.sep).join('/');
    if (!isDir && SQLITE_SIDE.test(name) && snapshotSrc.has(r.replace(SQLITE_SIDE, ''))) return (excluded.other += 1);
    if (!src.keepAll && !(!isDir && PLAIN_NAMES.includes(name)) && !GIT_REFS.test(r) && nameFilter.leftOut(r, name, isDir, inWordFolder)) return excluded.secretName.push(r);
    if (inSrc && (isBulk(inSrc, name, isDir) || nameMatcher(src.exclude)(inSrc, name, isDir))) return (excluded.other += 1);
    if (isDir && GIT_WORKTREES.test(r)) return (excluded.other += 1);
    if (st.isSymbolicLink()) {
      entries.set(r, { p: r, t: 'l', l: fs.readlinkSync(abs), mt: Math.floor(st.mtimeMs) });
      return;
    }
    if (st.isFile()) {
      if (st.size > (src.maxFileMB || config.maxFileMB) * MB) return excluded.tooLarge.push({ p: r, size: st.size });
      entries.set(r, { p: r, t: 'f', m: st.mode & 0o7777, mt: Math.floor(st.mtimeMs), s: st.size, ino: st.ino, dev: st.dev });
      if (src.keepAll) keepAllPaths.add(r);
      return;
    }
    if (!isDir) return; // sockets, pipes, devices
    entries.set(r, { p: r, t: 'd', m: st.mode & 0o7777, mt: Math.floor(st.mtimeMs) });
    const nextInWordFolder = inWordFolder || nameFilter.wordFolder(name);
    let names;
    if (only) {
      names = [...only.keys()];
    } else {
      try {
        names = fs.readdirSync(abs);
      } catch (err) {
        log(`cannot read ${tilde(abs)}: ${err.code}`);
        return;
      }
      if (names.includes('.git') && config.checkouts === 'reclone') {
        const found = checkoutOf(abs, r);
        if (found) {
          checkouts.push(found.co);
          only = changedTree([...found.co.changed, ...found.alone]);
          names = [...only.keys()];
        } else {
          // Copied whole, but its .git may be a pointer file to git data elsewhere, which the
          // backup may not hold: an outer checkout's .git is cloned again, not copied.
          const behind = gitDirBehind(abs, src.abs);
          if (behind?.own && behind.inSource) {
            // A submodule's own git folder (the outer checkout's .git/modules/<name>) inside the
            // source is walked too, and the restore writes it where the relative pointer expects it.
            if (!entries.has(rel(behind.inSource))) visit(behind.inSource, src, fs.lstatSync(behind.inSource), inWordFolder);
          } else if (behind) {
            // A linked worktree, whose commits live in the checkout it was added from, or a git
            // folder outside the source: the restore makes a git folder of its own there instead,
            // so the pointer is left out.
            rebuilt.push(rebuildOf(abs, r, behind.own));
            names = names.filter((n) => n !== '.git');
          }
        }
      }
    }
    for (const n of names.sort()) {
      let cst;
      try {
        cst = fs.lstatSync(path.join(abs, n));
      } catch {
        continue; // removed while walking
      }
      const below = only ? only.get(n) : null;
      // A folder on the way to a listed file that is no longer one changed while walking.
      if (below && !cst.isDirectory()) continue;
      // A listed folder is one git lists whole: a nested repository (untracked, or added as a
      // gitlink) or a changed submodule. Without `below` it is walked like any other folder, so it
      // is recorded as a checkout of its own or copied whole.
      visit(path.join(abs, n), src, cst, nextInWordFolder, below);
    }
  };

  const roots = resolveSources(config.sources);
  for (const s of roots) {
    addDirChain(path.dirname(s.abs));
    visit(s.abs, s, fs.lstatSync(s.abs));
  }
  for (const [p, snap] of snapshotSrc) {
    const live = path.join(HOME, p);
    const st = fs.statSync(snap);
    addDirChain(path.dirname(live));
    entries.set(p, { p, t: 'f', m: fs.statSync(live).mode & 0o7777, mt: Math.floor(st.mtimeMs), s: st.size, ino: st.ino, dev: st.dev });
  }
  return { entries, checkouts, rebuilt, excluded, roots: roots.map((s) => rel(s.abs)) };
}

/**
 * Whether the commit is on a branch the remote still has. The checkout's own remote-tracking refs
 * can be stale (a branch merged and deleted upstream), so the remote is asked; a branch it has
 * that moved on counts when that tip is not here to compare. No answer means no.
 */
function onRemote(abs, head) {
  const ls = git(abs, ['ls-remote', '--heads', 'origin'], { timeout: 60_000 });
  if (ls.code !== 0) return false;
  const tips = new Map(ls.out.split('\n').filter(Boolean).map((l) => l.split('\t')).map(([sha, ref]) => [ref.replace(/^refs\/heads\//, ''), sha]));
  const mine = git(abs, ['for-each-ref', '--contains', head, '--format=%(refname:lstrip=3)', 'refs/remotes/origin']).out.split('\n').filter(Boolean);
  return mine.some((name) => {
    const tip = tips.get(name);
    if (!tip) return false;
    if (git(abs, ['cat-file', '-e', `${tip}^{commit}`]).code !== 0) return true;
    return git(abs, ['merge-base', '--is-ancestor', head, tip]).code === 0;
  });
}

/**
 * The git folder a .git pointer file in `abs` leads to: { inSource, own }. `inSource` is its path
 * under `root`, or null when it lies outside. `own` is false for a linked worktree's git folder,
 * which holds only its HEAD and index: its commits and branches are in the checkout it was added
 * from (its `commondir`). Null when .git is a folder or git cannot follow the pointer. git answers
 * with the real path, so both sides are compared as real paths.
 */
function gitDirBehind(abs, root) {
  try {
    if (!fs.lstatSync(path.join(abs, '.git')).isFile()) return null;
  } catch {
    return null;
  }
  const dir = git(abs, ['rev-parse', '--absolute-git-dir']).out.trim();
  if (!dir || !fs.existsSync(dir)) return null;
  const realRoot = fs.realpathSync(root);
  const inside = path.relative(realRoot, fs.realpathSync(dir));
  const inSource = inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? path.join(root, inside) : null;
  return { inSource, own: !fs.existsSync(path.join(dir, 'commondir')) };
}

/**
 * The record of a folder copied whole whose git folder the restore makes anew: { p, url, head,
 * branch, own }. `url` is '' when its remote is a local path or missing, which a new machine
 * would not have; the refs step then packs all of HEAD's history. `own` (false for a linked
 * worktree, whose branches are those of another checkout) is for the refs step only.
 */
function rebuildOf(abs, r, own) {
  return {
    p: r,
    url: remoteUrl(abs),
    head: git(abs, ['rev-parse', '--verify', '-q', 'HEAD']).out.trim(),
    branch: git(abs, ['symbolic-ref', '--short', '-q', 'HEAD']).out.trim(),
    own,
  };
}

/** Paths relative to a checkout as a tree: folder name to the names under it, null for a listed file or folder. */
function changedTree(files) {
  const root = new Map();
  for (const f of files) {
    const parts = f.replace(/\/$/, '').split('/');
    let node = root;
    for (const [i, part] of parts.entries()) {
      if (i === parts.length - 1) {
        if (!node.has(part)) node.set(part, null);
      } else {
        if (!node.get(part)) node.set(part, new Map());
        node = node.get(part);
      }
    }
  }
  return root;
}

/**
 * A git checkout that can be cloned again: it has a remote URL and its commit is on a remote
 * branch. Returns { co, alone }: the checkout's record, and the paths of unchanged submodules the
 * walk must copy whole (see unchangedSubmodules). Returns null for one that cannot, so it is copied whole.
 */
function checkoutOf(abs, r) {
  const head = git(abs, ['rev-parse', '--verify', '-q', 'HEAD']).out.trim();
  const url = cloneUrl(abs, head);
  if (!url) return null;
  const branch = git(abs, ['symbolic-ref', '--short', '-q', 'HEAD']).out.trim();
  // A submodule.<name>.ignore setting would hide a changed submodule, which would then be taken
  // for an unchanged one and restored at the older commit the checkout records.
  const st = run('git', ['-C', abs, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none']);
  if (st.code !== 0) return null;
  const changed = [];
  const deleted = [];
  for (const item of st.out.split('\0').filter(Boolean)) {
    const code = item.slice(0, 2);
    const file = item.slice(3);
    if (code.includes('D')) deleted.push(file);
    else changed.push(file);
  }
  const { submodules, alone } = unchangedSubmodules(abs, r, changed);
  return { co: { p: r, url, head, branch, changed, deleted, submodules }, alone };
}

/** The origin URL of the repository at `abs`, or '' when it has none or a local path, which a new machine would not have. */
function remoteUrl(abs) {
  const url = git(abs, ['config', '--get', 'remote.origin.url']).out.trim();
  return url && !/^(\/|\.|file:)/.test(url) ? url : '';
}

/** The remote URL a fresh clone of the repository at `abs` can come from with `head`, or null. */
function cloneUrl(abs, head) {
  const url = remoteUrl(abs);
  if (!url || !head) return null;
  return onRemote(abs, head) ? url : null;
}

/**
 * The initialized submodules of a checkout that are unchanged, nested ones included: a clone
 * brings them back only as empty folders. Each one whose commit its remote has goes in
 * `submodules` ({ p, head }, p relative to the checkout, parents before children), for the restore
 * to fetch again. One whose commit is on no remote, or that git status missed as changed, goes in
 * `alone`, for the walk to clone again or copy whole like a changed one. Submodules never
 * initialized here are left as they are.
 */
function unchangedSubmodules(abs, r, changed) {
  const submodules = [];
  const alone = [];
  if (!fs.existsSync(path.join(abs, '.gitmodules'))) return { submodules, alone };
  // foreach visits only checked-out submodules, and lists a submodule before the ones inside it.
  // $sha1 is the commit its parent records.
  const list = git(abs, ['submodule', 'foreach', '--quiet', '--recursive', 'printf "%s\\0%s\\0%s\\0" "$displaypath" "$sha1" "$(git rev-parse HEAD)"']);
  if (list.code !== 0) {
    console.log(`backup: ${r}: could not list its submodules, so a restore brings them back empty: ${list.err.trim().split('\n').at(-1)}`);
    return { submodules, alone };
  }
  const fields = list.out.split('\0');
  const listed = changed.map((f) => f.replace(/\/$/, ''));
  const under = (p, dirs) => dirs.some((d) => p === d || p.startsWith(`${d}/`));
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [p, recorded, head] = [fields[i], fields[i + 1], fields[i + 2]];
    // A changed submodule, and anything inside it or inside one copied whole, is the walk's.
    if (!p || under(p, listed) || under(p, alone)) continue;
    // The checkout's status reads its own submodules whatever their ignore setting, but a nested
    // one is read by its parent's status, which keeps the parent's setting. So each submodule is
    // checked here: one moved off its recorded commit, or with changed files, is the walk's too.
    const sub = path.join(abs, p);
    const own = run('git', ['-C', sub, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all']);
    if (head !== recorded || own.code !== 0 || own.out) alone.push(p);
    else if (cloneUrl(sub, head)) submodules.push({ p, head });
    else alone.push(p);
  }
  return { submodules, alone };
}

// ---------------------------------------------------------------- blobs

const blobPath = (store, id) => path.join(store, 'blobs', id.slice(0, 2), `${id}.age`);

/** The salted ids of a file's chunks, read in chunkMB pieces. */
/**
 * The ids of a file's chunks, read up to `size`, the size it had when it was listed: bytes added
 * later are not part of this backup, so the index size and the blobs always agree.
 */
export function chunkIds(abs, size, salt, chunkMB) {
  const chunk = chunkMB * MB;
  const ids = [];
  const fd = fs.openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(Math.min(chunk, size));
    let pos = 0;
    do {
      const want = Math.min(chunk, size - pos);
      const n = want ? fs.readSync(fd, buf, 0, want, pos) : 0;
      if (n < want) throw Object.assign(new Error('shrank while being read'), { code: 'ECHANGED' });
      ids.push(crypto.createHash('sha256').update(salt).update(buf.subarray(0, n)).digest('hex'));
      pos += n;
    } while (pos < size);
  } finally {
    fs.closeSync(fd);
  }
  return ids;
}

/** Chunk `index` of a file, `length` bytes long; the caller checks it still has its id. */
export function readChunk(abs, index, chunkMB, length) {
  const fd = fs.openSync(abs, 'r');
  try {
    const buf = Buffer.allocUnsafe(length);
    const n = length ? fs.readSync(fd, buf, 0, length, index * chunkMB * MB) : 0;
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/** Run an async job per item, `limit` at a time. */
async function pool(items, limit, job) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await job(items[next++]);
  });
  await Promise.all(workers);
}

function ageEncrypt(config, input, out) {
  return new Promise((resolve, reject) => {
    const args = ['-e', ...config.recipients.flatMap((r) => ['-r', r]), '-o', out];
    const p = spawn(config.age, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`age failed (${code}): ${err.trim()}`))));
    p.stdin.end(input);
  });
}

function ageDecrypt(config, identity, file) {
  return new Promise((resolve, reject) => {
    const p = spawn(config.age, ['-d', '-i', identity, file], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let err = '';
    p.stdout.on('data', (d) => chunks.push(d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`age could not decrypt ${path.basename(file)}: ${err.trim()}`))));
  });
}

const decryptJson = async (config, identity, file) => JSON.parse(zlib.gunzipSync(await ageDecrypt(config, identity, file)).toString('utf8'));

/** The whole index: index.age, with the entries of every shard it names in `entries`. */
export async function readIndex(config, identity) {
  const file = path.join(config.store, 'index.age');
  if (!fs.existsSync(file)) die(`no index.age in ${tilde(config.store)}; clone the backup repository there first (--store)`, 2);
  const index = await decryptJson(config, identity, file);
  index.entries = [];
  // Never spread a shard into push(): a shard past the engine's argument limit throws a RangeError.
  for (const s of index.shards) {
    for (const e of await decryptJson(config, identity, path.join(config.store, 'index', `${s.name}.age`))) index.entries.push(e);
  }
  return index;
}

/**
 * The index shard an entry belongs to: its source root plus the first folder under it (one
 * project or job), so a daily run rewrites only the shards of the folders that changed.
 */
function shardOf(p, roots) {
  const root = roots.filter((r) => p === r || p.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
  if (root === undefined) return '';
  const rest = p.slice(root.length + 1);
  return rest ? `${root}/${rest.split('/')[0]}` : root;
}

// ---------------------------------------------------------------- secret scan

/**
 * Paths (relative to home) that gitleaks or the built-in patterns flag, among `files`. A file
 * that is gone by the time it is read is flagged too, so it is left out of this run.
 */
function secretScan(config, files, log) {
  const flagged = new Set();
  for (const f of files) {
    if (f.s > 8 * MB) continue;
    let buf;
    try {
      buf = fs.readFileSync(f.abs || srcOf(f.p));
    } catch {
      flagged.add(f.p);
      continue;
    }
    if (buf.includes(0)) continue; // binary
    if (SECRET_PATTERN.test(buf.toString('utf8'))) flagged.add(f.p);
  }
  const gone = flagged.size;
  if (!files.length) return flagged;
  if (!config.gitleaks) die('config.json sets no gitleaks command; the backup does not run without its secret scan', 2);
  // gitleaks scans a folder, so the files to scan are COPIED into a scratch folder. Never linked:
  // a second hard link to a live file is itself a change other tools check for and refuse.
  // Pictures, audio and video are not copied (gitleaks skips binary files anyway), nor files over
  // the 64 MB gitleaks reads. The scratch folder goes when the scan ends, however it ends.
  const tmp = fs.mkdtempSync(path.join(config.state, 'scan-'));
  tempDirs.push(tmp);
  try {
    const stage = path.join(tmp, 'files');
    // Made even when every file was flagged above: gitleaks fails on a folder that is not there.
    fs.mkdirSync(stage);
    for (const f of files) {
      if (flagged.has(f.p) || f.s > 64 * MB || MEDIA.test(f.p)) continue;
      const to = path.join(stage, f.p);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      try {
        fs.copyFileSync(f.abs || srcOf(f.p), to);
      } catch {
        flagged.add(f.p); // removed since the walk
      }
    }
    const report = path.join(tmp, 'report.json');
    const r = run(config.gitleaks, ['dir', stage, '--no-banner', '--redact', '--exit-code', '0', '--report-format', 'json', '--report-path', report, '--max-target-megabytes', '64'], {
      timeout: 2 * 3600_000,
    });
    if (r.code !== 0) throw new Error(`gitleaks failed (${r.code}): ${(r.err || r.out).trim().split('\n').at(-1)}`);
    for (const finding of JSON.parse(fs.readFileSync(report, 'utf8') || '[]')) {
      const p = path.relative(stage, path.resolve(stage, finding.File)).split(path.sep).join('/');
      flagged.add(p);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (flagged.size) log(`held back ${flagged.size} file(s) that look like they hold a secret or were removed during the run (${gone} before the scan)`);
  return flagged;
}

// ---------------------------------------------------------------- refs that are only here

// Committed on purpose, to be filled in elsewhere: `.env.example`, `prod.env.sample`, and the
// installer's answers files (`answers.<name>.env`). Judged by their content alone.
const TEMPLATE_NAME = /(^|\.)(example|sample|template|dist)(\.|$)|^answers(\.[a-z0-9_-]+)?\.env$/i;

// The name filter for committed files is SECRET_NAMES alone: SECRET_WORDS also match ordinary
// source files, and holding a ref back for one would lose the work; the content scan still reads
// them all.
const committedSecretName = (file) => {
  const match = nameMatcher(SECRET_NAMES);
  const parts = file.split('/');
  return parts.some((name, i) => !TEMPLATE_NAME.test(name) && match(name, name, i < parts.length - 1));
};

const isAncestor = (dir, a, b) => git(dir, ['merge-base', '--is-ancestor', a, b]).code === 0;
const hasObject = (dir, sha) => git(dir, ['cat-file', '-e', sha]).code === 0;
const tableOf = (text) => new Map(text.split('\n').filter(Boolean).map((l) => l.split(/\s+/)).map(([sha, ref]) => [ref, sha]));

/**
 * The refs of one clone that a fresh clone of its origin would not bring back ({ name, sha }), and
 * the commits that clone would have (`haves`), so only what is missing is packed. When the remote
 * does not answer, its remote-tracking refs stand in for it. With `remote` false the restore has
 * no remote to fetch from, so nothing counts as there. With `headOnly`, only the branch HEAD names
 * (or a detached HEAD) is listed: a linked worktree shares the other branches with its checkout.
 */
export function localRefs(dir, { remote: useRemote = true, headOnly = false } = {}) {
  const list = git(dir, ['for-each-ref', '--format=%(objectname) %(refname) %(symref)']);
  if (list.code !== 0) throw new Error(list.err.trim().split('\n').at(-1));
  const tracking = new Map();
  let local = [];
  for (const line of list.out.split('\n').filter(Boolean)) {
    const [sha, name, symref] = line.split(' ');
    if (symref) continue;
    if (name.startsWith('refs/remotes/')) {
      if (name.startsWith('refs/remotes/origin/')) tracking.set(`refs/heads/${name.slice('refs/remotes/origin/'.length)}`, sha);
    } else local.push({ name, sha });
  }
  if (headOnly) {
    const mine = git(dir, ['symbolic-ref', '-q', 'HEAD']).out.trim();
    local = local.filter((r) => r.name === mine);
  }
  const ls = useRemote ? git(dir, ['ls-remote', 'origin'], { timeout: 60_000 }) : null;
  const remote = !useRemote ? new Map() : ls.code === 0 ? tableOf(ls.out) : tracking;
  // A branch the remote moved past what was fetched is not here to compare: its remote-tracking
  // ref is the newest commit of it this clone knows.
  const known = (name) => (hasObject(dir, remote.get(name)) ? remote.get(name) : tracking.get(name));
  const haves = new Set();
  for (const name of remote.keys()) {
    if (name.startsWith('refs/heads/') && known(name)) haves.add(known(name));
    if (name.startsWith('refs/tags/') && hasObject(dir, remote.get(name))) haves.add(remote.get(name));
  }
  // A detached HEAD the remote lacks may be on no ref at all, so it is saved under one of its own.
  const head = git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).out.trim();
  const headRef = `refs/restored/HEAD-${head.slice(0, 12)}`;
  if (head && git(dir, ['symbolic-ref', '-q', 'HEAD']).code !== 0 && !local.some((r) => r.name === headRef) && revList(dir, [head], [...haves]).length) local.push({ name: headRef, sha: head });
  const refs = local.filter(({ name, sha }) => {
    // Only branches and tags come with a clone; every other namespace is kept even if pushed.
    if (name.startsWith('refs/heads/')) return !(remote.has(name) && known(name) && isAncestor(dir, sha, known(name)));
    if (name.startsWith('refs/tags/')) return remote.get(name) !== sha;
    return true;
  });
  return { refs, haves: [...haves] };
}

/** `git rev-list` over `wants` without what `haves` reach, the revisions on stdin (no length limit). */
function revList(dir, wants, haves, args = []) {
  const r = run('git', ['-C', dir, 'rev-list', ...args, '--stdin'], { stdio: ['pipe', 'pipe', 'pipe'], input: [...wants, ...haves.map((h) => `^${h}`)].join('\n') + '\n' });
  if (r.code !== 0) throw new Error(`git rev-list failed: ${r.err.trim().split('\n').at(-1)}`);
  return r.out.split('\n').filter(Boolean);
}

/** The refs whose own commits add a secret-named file or one the secret scan flags. */
function refsWithSecrets(config, dir, refs, haves, log) {
  // Each line is "<sha>" or "<sha> <path>".
  const listed = revList(dir, refs.map((r) => r.sha), haves, ['--objects']).map((l) => [l.split(' ')[0], l.split(' ').slice(1).join(' ')]);
  const types = run('git', ['-C', dir, 'cat-file', '--batch-check=%(objecttype) %(objectsize)'], { stdio: ['pipe', 'pipe', 'pipe'], input: listed.map(([sha]) => sha).join('\n') + '\n' }).out.split('\n');
  const flagged = new Set();
  const files = [];
  const scratch = fs.mkdtempSync(path.join(config.state, 'refs-scan-'));
  tempDirs.push(scratch);
  try {
    listed.forEach(([sha, file], i) => {
      const [type, size] = (types[i] || '').split(' ');
      if (type !== 'blob') return;
      if (committedSecretName(file)) return flagged.add(sha);
      if (Number(size) > 64 * MB || MEDIA.test(file)) return;
      const abs = path.join(scratch, sha);
      const fd = fs.openSync(abs, 'w', 0o600);
      const r = spawnSync('git', ['-C', dir, 'cat-file', 'blob', sha], { stdio: ['ignore', fd, 'pipe'] });
      fs.closeSync(fd);
      if (r.status !== 0) throw new Error(`git cat-file failed for ${sha}`);
      // Under its own name, so the scanner's rules for that kind of file apply.
      files.push({ p: `${sha}/${path.basename(file) || 'file'}`, s: Number(size), abs });
    });
    for (const p of secretScan(config, files, log)) flagged.add(p.split('/')[0]);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  if (!flagged.size) return [];
  return refs.filter((r) => revList(dir, [r.sha], haves, ['--objects']).some((l) => flagged.has(l.split(' ')[0])));
}

/**
 * The refs to put back in each cloned checkout, unchanged submodule, `repos` entry and folder
 * whose git folder is made anew: [{ p, refs, held, pack }]. `options` holds localRefs options by
 * path. `pack` names a file in state/refs with the git objects the remote does not have. It is
 * kept and reused while the same commits are missing from the remote, because packing again can
 * give other bytes, which a later run would upload as new.
 */
function refBundles(config, paths, log, options = new Map()) {
  const dir = path.join(config.state, 'refs');
  fs.mkdirSync(dir, { recursive: true });
  const used = new Set();
  const bundles = [];
  for (const p of [...new Set(paths)].sort()) {
    const repo = path.join(HOME, p);
    try {
      const { refs, haves } = localRefs(repo, options.get(p));
      if (!refs.length) continue;
      const wants = refs.map((r) => r.sha);
      // Commits and tag objects: with the wanted refs, they say what the pack has to hold.
      const missing = [...revList(repo, wants, haves), ...wants.filter((w) => git(repo, ['cat-file', '-t', w]).out.trim() === 'tag')].sort();
      const named = refs.map((r) => `${r.name} ${r.sha}`).sort();
      const key = crypto.createHash('sha256').update(JSON.stringify([p, named, missing])).digest('hex');
      const pack = path.join(dir, `${key}.pack`);
      const note = path.join(dir, `${key}.json`);
      let done;
      try {
        done = JSON.parse(fs.readFileSync(note, 'utf8'));
        if (done.packed && !fs.existsSync(pack)) done = null;
      } catch {
        done = null;
      }
      if (!done) {
        const held = missing.length ? refsWithSecrets(config, repo, refs, haves, log).map((r) => r.name) : [];
        const keep = refs.filter((r) => !held.includes(r.name));
        const packed = keep.length > 0 && revList(repo, keep.map((r) => r.sha), haves, ['--objects']).length > 0;
        if (packed) {
          const fd = fs.openSync(`${pack}.tmp`, 'w', 0o600);
          const input = [...keep.map((r) => r.sha), ...haves.map((h) => `^${h}`)].join('\n') + '\n';
          const r = spawnSync('git', ['-C', repo, 'pack-objects', '-q', '--revs', '--stdout'], { input, stdio: ['pipe', fd, 'pipe'] });
          fs.closeSync(fd);
          if (r.status !== 0) throw new Error(`git pack-objects failed: ${String(r.stderr).trim().split('\n').at(-1)}`);
          fs.renameSync(`${pack}.tmp`, pack);
        }
        done = { held, packed };
        fs.writeFileSync(note, JSON.stringify(done));
      }
      used.add(key);
      bundles.push({ p, refs: refs.filter((r) => !done.held.includes(r.name)), held: done.held, ...(done.packed ? { pack } : {}) });
    } catch (err) {
      console.log(`backup: ${p}: could not bundle the refs that are only here: ${err.message}`);
    }
  }
  for (const n of fs.readdirSync(dir)) if (!used.has(n.replace(/\.(pack|json|pack\.tmp)$/, ''))) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
  return bundles;
}

/** Whether `ref` in the clone at `dir` is the backed-up commit, or has moved on from it with it inside. */
function holdsRef(dir, ref, sha) {
  const now = git(dir, ['rev-parse', '--verify', '-q', ref]).out.trim();
  return now === sha || (Boolean(now) && isAncestor(dir, sha, now));
}

/** Set one ref of a restored clone, never dropping a commit the clone alone has. Returns a line when it went elsewhere. */
function putRef(dir, { name, sha }) {
  const now = git(dir, ['rev-parse', '--verify', '-q', name]).out.trim();
  if (holdsRef(dir, name, sha)) return null;
  const set = (ref) => git(dir, ['update-ref', ref, sha]);
  if (!now) {
    // `git stash list` reads the ref's log, which update-ref does not write for refs/stash.
    const r = name === 'refs/stash' ? git(dir, ['stash', 'store', '-m', 'restored from the backup', sha]) : set(name);
    return r.code === 0 ? null : `${name} could not be set: ${r.err.trim().split('\n').at(-1)}`;
  }
  // A branch still at a commit the remote has (a fresh clone's default branch) can move.
  if (name.startsWith('refs/heads/') && git(dir, ['for-each-ref', '--contains', now, '--count=1', 'refs/remotes']).out.trim()) {
    const checkedOut = git(dir, ['symbolic-ref', '-q', 'HEAD']).out.trim() === name;
    // --keep refuses when a changed file would be overwritten.
    if ((checkedOut ? git(dir, ['reset', '-q', '--keep', sha]) : set(name)).code === 0) return null;
  }
  const aside = `refs/restored/${name.slice('refs/'.length)}`;
  if (holdsRef(dir, aside, sha)) return `${name} has other work here; the backed-up one is at ${aside}`;
  return set(aside).code === 0 ? `${name} has other work here; the backed-up one is at ${aside}` : `${name} could not be put back`;
}

async function restoreRefs(config, identity, index, root, inScope, counts) {
  const subs = new Set(index.checkouts.flatMap((c) => (c.submodules || []).map((s) => `${c.p}/${s.p}`)));
  for (const b of (index.refs || []).filter((x) => inScope(x.p))) {
    const dir = path.join(root, b.p);
    // In an empty submodule folder git would act on the checkout around it.
    if (!fs.existsSync(path.join(dir, '.git'))) {
      if (dryRun) console.log(`would put back ${b.refs.length} ref(s) in ${b.p}`);
      else if (subs.has(b.p)) console.log(`${b.p}: ${b.refs.length} ref(s) not put back, because the submodule is not fetched; run the restore again once it can be`);
      else console.log(`${b.p}: ${b.refs.length} ref(s) not put back, because there is no clone there; clone it, then run the restore again`);
      continue;
    }
    const wanted = b.refs.filter((r) => !holdsRef(dir, r.name, r.sha));
    if (!wanted.length) continue;
    if (dryRun) {
      console.log(`would put back ${wanted.length} ref(s) in ${b.p}`);
      continue;
    }
    if (b.pack && wanted.some((r) => !hasObject(dir, r.sha))) {
      const parts = [];
      for (const id of b.pack.b) parts.push(zlib.gunzipSync(await ageDecrypt(config, identity, blobPath(config.store, id))));
      const r = spawnSync('git', ['-C', dir, 'index-pack', '--stdin'], { input: Buffer.concat(parts), stdio: ['pipe', 'ignore', 'pipe'] });
      if (r.status !== 0) console.log(`${b.p}: the saved commits could not be read: ${String(r.stderr).trim().split('\n').at(-1)}`);
    }
    for (const ref of wanted) {
      // A ref must not be set on a history with holes: git would fail on it later.
      if (git(dir, ['rev-list', '--objects', '--quiet', ref.sha]).code !== 0) {
        console.log(`${b.p}: ${ref.name} not put back: part of its history is neither in the backup nor on the remote`);
        continue;
      }
      const line = putRef(dir, ref);
      if (line) console.log(`${b.p}: ${line}`);
      else counts.refs += 1;
    }
  }
}

// ---------------------------------------------------------------- the restore plan

// What a restore asks you to sign in to again: nothing that signs in is ever in the backup.
export const DEFAULT_SIGNINS = [
  'GitHub: gh auth login, then gh auth setup-git (before the restore, to clone the private repositories)',
  'Claude Code: run claude once and sign in; open the Claude desktop app once',
  'Every MCP server and CLI that holds its own sign-in or key (the installer lists them under "Left for you to do")',
  'API keys in environment variables (CLICKUP_TOKEN, CONTEXT7_API_KEY, OPENROUTER_API_KEY and any of your own)',
  'SSH and GPG keys: from your own safe copy, never from this backup',
];

/**
 * The repositories a restore clones before anything else (dotfiles, the vault, a raw-files mirror,
 * this setup's own clone): each one's remote, branch and commit as they are now. `setup` is a
 * command run in the clone afterwards, `relink` one run again after the installer (for links
 * that wait for a folder the installer makes), `copyTo` a folder its files are copied to.
 */
function repoPlan(config) {
  return config.repos.map((r) => {
    const abs = expandHome(r.path);
    const out = { ...r, p: path.relative(HOME, abs).split(path.sep).join('/') };
    delete out.path;
    if (!fs.existsSync(path.join(abs, '.git'))) return { ...out, missing: true };
    out.url = git(abs, ['config', '--get', 'remote.origin.url']).out.trim();
    out.head = git(abs, ['rev-parse', 'HEAD']).out.trim();
    out.branch = git(abs, ['symbolic-ref', '--short', '-q', 'HEAD']).out.trim();
    out.pushed = Boolean(out.head && onRemote(abs, out.head));
    if (r.copyTo) out.copyTo = path.relative(HOME, expandHome(r.copyTo)).split(path.sep).join('/');
    return out;
  });
}

// ---------------------------------------------------------------- manifest

export const DEFAULT_VERSION_COMMANDS = {
  node: 'node --version',
  npm: 'npm --version',
  git: 'git --version',
  gh: 'gh --version',
  claude: 'claude --version',
  uv: 'uv --version',
  age: 'age --version',
  gitleaks: 'gitleaks version',
};

const sha256File = (abs) => crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');

/**
 * PATH for every tool this engine installs or probes: ~/.local/bin (uv tools, the Claude
 * installer, hand-placed programs), then the bin folder of the node nvm's default alias selects,
 * then the PATH the process was started with. A restore starts on a fresh machine whose shell
 * profile has not run, so the inherited PATH has neither and a probe sees the bootstrap node.
 */
export function toolPath(basePath = process.env.PATH || '') {
  const nvmDir = process.env.NVM_DIR || path.join(HOME, '.nvm');
  const versions = path.join(nvmDir, 'versions', 'node');
  const dirs = [path.join(HOME, '.local', 'bin')];
  let installed = [];
  try {
    installed = fs.readdirSync(versions);
  } catch {
    // nvm is not installed yet
  }
  const newest = () => installed.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  let want = 'default';
  for (let hop = 0; hop < 5; hop++) {
    let next;
    try {
      next = fs.readFileSync(path.join(nvmDir, 'alias', ...want.split('/')), 'utf8').trim();
    } catch {
      break;
    }
    want = next;
  }
  const bare = want.replace(/^v/, '');
  const pick = installed.filter((v) => v.replace(/^v/, '') === bare || v.replace(/^v/, '').startsWith(`${bare}.`)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  const version = pick || (['node', 'stable', 'default', 'lts/*'].includes(want) || want.startsWith('lts/') ? newest() : undefined);
  if (version) dirs.push(path.join(versions, version, 'bin'));
  const seen = new Set(dirs);
  return [...dirs, ...basePath.split(path.delimiter).filter((d) => d && !seen.has(d))].join(path.delimiter);
}

/** Make every later child process see toolPath(); called before each step that reads tools. */
function useToolPath() {
  process.env.PATH = toolPath();
}

/** Every tool and version this machine has, as a restore can pin it. */
export function manifest(config) {
  useToolPath();
  const m = { at: new Date().toISOString(), platform: process.platform, arch: process.arch, release: os.release() };
  try {
    m.os = /PRETTY_NAME="?([^"\n]+)/.exec(fs.readFileSync('/etc/os-release', 'utf8'))?.[1];
  } catch {
    // not Linux
  }
  m.versions = {};
  for (const [name, line] of Object.entries(config.versionCommands)) {
    if (!has(line.split(/\s+/)[0])) continue;
    const r = sh(line, { timeout: 15_000 });
    if (r.code === 0) m.versions[name] = (r.out || r.err).trim().split('\n')[0];
  }
  // Infinitary is a .deb installed by hand. A restore installs this version or a newer one: an
  // older app refuses a data folder a newer one wrote.
  if (has('dpkg-query')) {
    const r = sh("dpkg-query -W -f='${Version}' infinitary");
    if (r.code === 0 && r.out.trim()) m.infinitary = { version: r.out.trim(), format: 'deb', arch: sh('dpkg --print-architecture').out.trim() };
  }
  // Node versions installed with nvm, the default alias, and each one's global npm packages.
  const nvmDir = process.env.NVM_DIR || path.join(HOME, '.nvm');
  const versionsDir = path.join(nvmDir, 'versions', 'node');
  if (fs.existsSync(versionsDir)) {
    m.nvm = { default: fs.existsSync(path.join(nvmDir, 'alias', 'default')) ? fs.readFileSync(path.join(nvmDir, 'alias', 'default'), 'utf8').trim() : null, node: {} };
    for (const v of fs.readdirSync(versionsDir).sort()) {
      const npm = path.join(versionsDir, v, 'bin', 'npm');
      const r = run(npm, ['ls', '-g', '--depth=0', '--json'], { env: { ...process.env, PATH: `${path.join(versionsDir, v, 'bin')}:${process.env.PATH}` }, timeout: 60_000 });
      let deps = {};
      try {
        deps = JSON.parse(r.out).dependencies || {};
      } catch {
        // npm missing or broken for this version
      }
      m.nvm.node[v] = Object.fromEntries(Object.entries(deps).map(([k, d]) => [k, d.version]));
    }
  }
  if (has('uv')) {
    m.uvTools = {};
    for (const line of sh('uv tool list', { timeout: 30_000 }).out.split('\n')) {
      const t = /^(\S+) v(\S+)/.exec(line);
      if (t) m.uvTools[t[1]] = t[2];
    }
  }
  if (has('pipx')) {
    try {
      const venvs = JSON.parse(sh('pipx list --json', { timeout: 60_000 }).out).venvs || {};
      m.pipx = Object.fromEntries(Object.entries(venvs).map(([k, v]) => [k, v.metadata?.main_package?.package_version]));
    } catch {
      // pipx without --json
    }
  }
  if (has('cargo')) {
    m.cargo = {};
    for (const line of sh('cargo install --list', { timeout: 30_000 }).out.split('\n')) {
      const t = /^(\S+) v(\S+):/.exec(line);
      if (t) m.cargo[t[1]] = t[2];
    }
  }
  // Standalone programs and scripts in ~/.local/bin: what each is, so a restore can tell what differs.
  const localBin = path.join(HOME, '.local', 'bin');
  if (fs.existsSync(localBin)) {
    m.localBin = {};
    for (const n of fs.readdirSync(localBin).sort()) {
      const abs = path.join(localBin, n);
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) m.localBin[n] = { link: fs.readlinkSync(abs) };
      else if (st.isFile()) m.localBin[n] = { size: st.size, sha256: sha256File(abs) };
    }
  }
  if (process.platform === 'linux' && has('apt-mark')) m.aptManual = sh('apt-mark showmanual', { timeout: 60_000 }).out.split('\n').filter(Boolean);
  if (has('snap')) m.snap = sh('snap list', { timeout: 30_000 }).out.split('\n').slice(1).filter(Boolean).map((l) => l.split(/\s+/).slice(0, 2).join(' '));
  return m;
}

// ---------------------------------------------------------------- run: the backup

function loadCache(config) {
  try {
    return JSON.parse(fs.readFileSync(path.join(config.state, 'cache.json'), 'utf8'));
  } catch {
    return null;
  }
}

function ensureStore(config) {
  const { store } = config;
  if (!fs.existsSync(path.join(store, '.git'))) {
    // Depth 1: the repository keeps every version, and a run needs only the newest to push on top of it.
    if (config.remote && run('git', ['ls-remote', config.remote], { timeout: 120_000 }).code === 0 && run('git', ['clone', '-q', '--depth', '1', config.remote, store], { timeout: 3 * 3600_000 }).code === 0) return;
    fs.mkdirSync(store, { recursive: true });
    git(store, ['init', '-q', '-b', 'main']);
    if (config.remote) git(store, ['remote', 'add', 'origin', config.remote]);
  }
  // A clone of an empty repository has no branch yet: the backup always uses main.
  if (git(store, ['rev-parse', '-q', '--verify', 'HEAD']).code !== 0) git(store, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  // Half-written files from a run that was stopped.
  for (const sub of ['blobs', 'index', 'keys']) {
    const d = path.join(store, sub);
    if (!fs.existsSync(d)) continue;
    for (const e of fs.readdirSync(d, { recursive: true })) if (String(e).endsWith('.tmp')) fs.rmSync(path.join(d, String(e)), { force: true });
  }
  if (fs.existsSync(path.join(store, 'index.age.tmp'))) fs.rmSync(path.join(store, 'index.age.tmp'));
  const attrs = path.join(store, '.gitattributes');
  if (!fs.existsSync(attrs)) fs.writeFileSync(attrs, '*.age binary -delta\n');
}

function commitAndPush(config, message) {
  const { store } = config;
  git(store, ['add', '-A']);
  if (git(store, ['diff', '--cached', '--quiet']).code !== 0) {
    const c = git(store, ['-c', 'user.name=backup', '-c', 'user.email=backup@localhost', 'commit', '-q', '--no-verify', '-m', message]);
    if (c.code !== 0) die(`git commit failed: ${c.err.trim()}`);
  }
  if (!config.remote) return;
  const p = git(store, ['push', '-q', '-u', 'origin', 'main'], { timeout: 3 * 3600_000 });
  if (p.code !== 0) die(`push failed: ${(p.err || p.out).trim().split('\n').at(-1)}`);
}

// A run still going after this long is taken as stuck (or its process number as reused).
const LOCK_STALE_MS = 6 * 3600_000;

/** Whether the run that wrote `lock` may still be going: written since the last boot, not too long ago, by a process that is there. */
function lockHeld(lock) {
  try {
    const at = fs.statSync(lock).mtimeMs;
    // A minute of slack: the boot time is worked out from a clock that network time may still move.
    if (at < Date.now() - os.uptime() * 1000 - 60_000 || Date.now() - at >= LOCK_STALE_MS) return false;
    process.kill(Number(fs.readFileSync(lock, 'utf8')), 0);
    return true;
  } catch (err) {
    // Another user's process: it is there.
    return err.code === 'EPERM';
  }
}

/** Two runs would rewrite each other's snapshots and store; the lock goes when the process ends. */
function takeRunLock(config) {
  const lock = path.join(config.state, 'run.lock');
  for (let again = 0; again < 2; again++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      tempDirs.push(lock);
      return true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    if (lockHeld(lock)) return false;
    fs.rmSync(lock, { force: true });
  }
  return false;
}

async function backupRun() {
  const config = loadConfig();
  const log = (line) => (flag('--verbose') || dryRun ? console.error(`backup: ${line}`) : undefined);
  if (!config.recipients.length) die('config.json lists no recipients (age public keys); nothing can be encrypted', 2);
  if (config.recipients.some((r) => /SECRET/i.test(r))) die('a recipient in config.json is a private key; put only the public key (age1...) there', 2);
  for (const bin of ['git', config.age, ...(config.gitleaks ? [config.gitleaks] : [])]) if (!has(bin)) die(`${bin} is not installed`, 2);
  fs.mkdirSync(config.state, { recursive: true });
  // A first upload is gigabytes, so a metered connection (a phone hotspot) waits for the next run.
  if (config.skipMetered && !dryRun && has('nmcli')) {
    const devices = sh("nmcli -t -f DEVICE,STATE dev | awk -F: '$2==\"connected\"{print $1}'").out.split('\n').filter(Boolean);
    if (devices.some((d) => /^yes/.test(sh(`nmcli -g GENERAL.METERED dev show ${d}`).out.trim()))) {
      console.log('backup: skipped, the connection is metered; the next run tries again');
      return 0;
    }
  }

  const started = Date.now();
  if (!takeRunLock(config)) {
    log('another backup run is in progress; this one does nothing');
    return 0;
  }
  snapshotDatabases(config, log);
  const { entries, checkouts, rebuilt, excluded, roots } = walk(config, log);
  const repos = repoPlan(config);
  // An unchanged submodule comes back as a fresh clone too, so its refs that are only here are
  // packed like a checkout's.
  const subs = checkouts.flatMap((c) => c.submodules.map((s) => `${c.p}/${s.p}`));
  const cloned = [...checkouts.map((c) => c.p), ...subs, ...repos.filter((r) => !r.missing && r.url).map((r) => r.p), ...rebuilt.map((r) => r.p)];
  const refOptions = new Map(rebuilt.map((r) => [r.p, { remote: Boolean(r.url), headOnly: !r.own }]));
  const cache = loadCache(config) || {};
  const salt = cache.salt || crypto.randomBytes(32).toString('hex');
  const known = cache.files || {};
  const files = [...entries.values()].filter((e) => e.t === 'f');

  // Unchanged files (same size, time and inode) keep their ids; the rest are hashed again.
  const fresh = [];
  for (const f of files) {
    const k = known[f.p];
    if (k && k.s === f.s && k.mt === f.mt && k.ino === f.ino && !(k.held && keepAllPaths.has(f.p))) {
      if (k.held) f.held = true;
      else f.b = k.b;
      continue;
    }
    try {
      f.b = chunkIds(srcOf(f.p), f.s, salt, config.chunkMB);
      fresh.push(f);
    } catch (err) {
      log(`skipped ${f.p}: ${err.code || err.message}`);
      entries.delete(f.p);
    }
  }
  const flagged = secretScan(config, fresh.filter((f) => !keepAllPaths.has(f.p)), log);
  for (const f of fresh) if (flagged.has(f.p)) f.held = true;
  const held = files.filter((f) => f.held).map((f) => f.p);
  for (const p of held) entries.delete(p);

  // Blobs to write: chunks no stored blob has yet.
  const stored = new Set();
  if (fs.existsSync(path.join(config.store, 'blobs'))) {
    for (const d of fs.readdirSync(path.join(config.store, 'blobs'))) for (const n of fs.readdirSync(path.join(config.store, 'blobs', d))) stored.add(n.replace(/\.age$/, ''));
  }
  const todo = [];
  const want = new Set();
  for (const e of entries.values()) {
    if (e.t !== 'f') continue;
    e.b.forEach((id, i) => {
      want.add(id);
      if (!stored.has(id)) todo.push({ id, p: e.p, i, size: Math.min(config.chunkMB * MB, e.s - i * config.chunkMB * MB) });
    });
  }
  const unique = [...new Map(todo.map((t) => [t.id, t])).values()];
  const newBytes = unique.reduce((n, t) => n + t.size, 0);
  const summary = `${files.length - held.length} file(s), ${checkouts.length} checkout(s) to re-clone, ${unique.length} new blob(s) (${(newBytes / MB).toFixed(1)} MB), ${held.length} held back, ${excluded.secretName.length} secret-named, ${excluded.tooLarge.length} over ${config.maxFileMB} MB`;
  if (dryRun) {
    console.log(`dry run: ${summary}`);
    if (flag('--list')) {
      for (const p of held) console.log(`held back (secret pattern): ${p}`);
      for (const p of excluded.secretName) console.log(`left out (secret name): ${p}`);
      for (const t of excluded.tooLarge) console.log(`left out (${(t.size / MB).toFixed(0)} MB): ${t.p}`);
      for (const c of checkouts) console.log(`re-clone: ${c.p} ${c.url} ${c.head.slice(0, 12)} (${c.changed.length} changed, ${c.deleted.length} deleted, ${c.submodules.length} unchanged submodule(s) to fetch)`);
      for (const r of rebuilt) console.log(`new git folder: ${r.p} ${r.url || '(no remote)'} ${r.head.slice(0, 12)}`);
      for (const p of new Set(cloned)) for (const r of localRefs(path.join(HOME, p), refOptions.get(p)).refs) console.log(`ref only here: ${p} ${r.name} ${r.sha.slice(0, 12)}`);
      // Where the new bytes are: by folder (index shard) and by file kind.
      const byShard = new Map();
      const byKind = new Map();
      for (const t of unique) {
        const k = shardOf(t.p, roots);
        byShard.set(k, (byShard.get(k) || 0) + t.size);
        const ext = path.extname(t.p).slice(1).toLowerCase() || '(none)';
        byKind.set(ext, (byKind.get(ext) || 0) + t.size);
      }
      const top = (m) => [...m].sort((x, y) => y[1] - x[1]).slice(0, 20);
      for (const [k, n] of top(byShard)) console.log(`size by folder: ${(n / MB).toFixed(0).padStart(6)} MB  ${k}`);
      for (const [k, n] of top(byKind)) console.log(`size by kind: ${(n / MB).toFixed(0).padStart(6)} MB  .${k}`);
    }
    return 0;
  }

  ensureStore(config);
  const bundles = refBundles(config, cloned, log, refOptions);
  for (const bundle of bundles) {
    if (!bundle.pack) continue;
    const s = fs.statSync(bundle.pack).size;
    const b = chunkIds(bundle.pack, s, salt, config.chunkMB);
    b.forEach((id, i) => {
      want.add(id);
      if (!stored.has(id) && !unique.some((t) => t.id === id)) unique.push({ id, abs: bundle.pack, i, size: Math.min(config.chunkMB * MB, s - i * config.chunkMB * MB) });
    });
    bundle.pack = { b, s };
  }
  // Write new blobs in batches that stay under GitHub's 2 GB push limit.
  const batches = [[]];
  let batchBytes = 0;
  for (const t of unique) {
    if (batchBytes > config.pushBatchMB * MB) batches.push([]), (batchBytes = 0);
    batches.at(-1).push(t);
    batchBytes += t.size;
  }
  const parallel = Math.max(2, os.cpus().length);
  for (const [n, batch] of batches.entries()) {
    await pool(batch, parallel, async (t) => {
      const out = blobPath(config.store, t.id);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      let data;
      try {
        data = readChunk(t.abs || srcOf(t.p), t.i, config.chunkMB, t.size);
      } catch {
        return; // removed since it was hashed
      }
      // The file changed between hashing and reading: leave the blob out, the next run takes it.
      if (crypto.createHash('sha256').update(salt).update(data).digest('hex') !== t.id) return;
      await ageEncrypt(config, await gzip(data), `${out}.tmp`);
      fs.renameSync(`${out}.tmp`, out);
      stored.add(t.id);
    });
    if (batches.length > 1 && n < batches.length - 1) commitAndPush(config, `backup ${new Date().toISOString().slice(0, 10)} part ${n + 1} of ${batches.length}`);
  }
  // A file whose blob is missing (it changed while being read) is left out of this index.
  for (const e of [...entries.values()]) if (e.t === 'f' && !e.b.every((id) => stored.has(id))) entries.delete(e.p);

  // Shards whose entries did not change keep their file, so they add nothing to the history.
  const shardDir = path.join(config.store, 'index');
  fs.mkdirSync(shardDir, { recursive: true });
  const groups = new Map();
  for (const { ino, dev, held: _h, ...e } of entries.values()) {
    const key = shardOf(e.p, roots);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const shards = [];
  const shardHashes = {};
  for (const [key, list] of groups) {
    const name = crypto.createHash('sha256').update(salt).update(`shard:${key}`).digest('hex').slice(0, 32);
    const json = JSON.stringify(list);
    const hash = crypto.createHash('sha256').update(json).digest('hex');
    const file = path.join(shardDir, `${name}.age`);
    if (cache.shards?.[name] !== hash || !fs.existsSync(file)) {
      await ageEncrypt(config, zlib.gzipSync(json), `${file}.tmp`);
      fs.renameSync(`${file}.tmp`, file);
    }
    shards.push({ name, count: list.length });
    shardHashes[name] = hash;
  }
  for (const n of fs.readdirSync(shardDir)) if (!shardHashes[n.replace(/\.age$/, '')]) fs.rmSync(path.join(shardDir, n), { force: true });

  const index = {
    version: 1,
    at: new Date().toISOString(),
    host: os.hostname(),
    home: HOME,
    salt,
    chunkMB: config.chunkMB,
    shards,
    checkouts,
    rebuilt: rebuilt.map(({ own: _o, ...r }) => r),
    databases: [...snapshotSrc.keys()],
    held,
    leftOut: { secretName: excluded.secretName, tooLarge: excluded.tooLarge },
    repos,
    refs: bundles,
    signins: config.signins,
    manifest: manifest(config),
  };
  await ageEncrypt(config, zlib.gzipSync(JSON.stringify(index)), path.join(config.store, 'index.age.tmp'));
  fs.renameSync(path.join(config.store, 'index.age.tmp'), path.join(config.store, 'index.age'));
  // Blobs no file uses any more leave the tip (git history keeps them for an older restore).
  for (const id of stored) if (!want.has(id)) fs.rmSync(blobPath(config.store, id), { force: true });
  commitAndPush(config, `backup ${index.at.slice(0, 10)}`);

  const nextCache = { salt, shards: shardHashes, files: {} };
  for (const f of files) {
    if (f.held) nextCache.files[f.p] = { s: f.s, mt: f.mt, ino: f.ino, held: true };
    else if (entries.has(f.p)) nextCache.files[f.p] = { s: f.s, mt: f.mt, ino: f.ino, b: f.b };
  }
  fs.writeFileSync(path.join(config.state, 'cache.json'), JSON.stringify(nextCache));
  const lastFile = path.join(config.state, 'last.json');
  let heldBefore = [];
  try {
    heldBefore = JSON.parse(fs.readFileSync(lastFile, 'utf8')).refsHeld || [];
  } catch {
    // no earlier run
  }
  const refsHeld = bundles.flatMap((b) => b.held.map((name) => `${b.p} ${name}`));
  const refCount = bundles.reduce((n, b) => n + b.refs.length, 0);
  fs.writeFileSync(lastFile, JSON.stringify({ at: index.at, seconds: Math.round((Date.now() - started) / 1000), summary: `${summary}, ${refCount} ref(s) only here`, held, refsHeld, leftOut: index.leftOut }, null, 2));
  // daily-sync reports any output; a quiet backup prints nothing.
  // A repository the restore clones must have its commit on its remote, or a restore cannot get it.
  const newlyHeldRefs = refsHeld.filter((r) => !heldBefore.includes(r));
  if (newlyHeldRefs.length) console.log(`backup: not backed up, because their commits add what looks like a secret: ${newlyHeldRefs.slice(0, 5).join(', ')}${newlyHeldRefs.length > 5 ? ', ...' : ''} (all ${refsHeld.length} in ${tilde(lastFile)})`);
  for (const r of index.repos) {
    if (r.missing) console.log(`backup: ${r.name || r.p}: no git clone at ~/${r.p}, so a restore cannot clone it`);
    else if (!r.pushed && !bundles.some((b) => b.p === r.p && b.refs.some((x) => x.sha === r.head))) console.log(`backup: ${r.name || r.p}: commit ${r.head.slice(0, 12)} is on no remote branch; push it, or a restore gets an older one`);
  }
  // Only files held back for the first time are news; the full list stays in last.json.
  const newlyHeld = held.filter((p) => !known[p]?.held);
  if (newlyHeld.length) console.log(`backup: held back ${newlyHeld.length} new file(s) that look like they hold a secret: ${newlyHeld.slice(0, 5).join(', ')}${newlyHeld.length > 5 ? ', ...' : ''} (all ${held.length} in ${tilde(path.join(config.state, 'last.json'))})`);
  return 0;
}

// ---------------------------------------------------------------- restore


const wrappedKey = (config) => path.join(config.store, 'keys', 'data-key.age');
const holdersFile = (config) => path.join(config.store, 'keys', 'holders.txt');
const readHolders = (config) => (fs.existsSync(holdersFile(config)) ? fs.readFileSync(holdersFile(config), 'utf8').split('\n').map((l) => l.split('#')[0].trim()).filter(Boolean) : []);

/** The holder identity given with --identity: a YubiKey identity file or a software age key. */
function holderIdentity() {
  const id = option('--identity');
  if (!id || !fs.existsSync(expandHome(id))) die('give the private key file with --identity <file> (a YubiKey identity file or an age key)', 2);
  return expandHome(id);
}

/**
 * The identity that opens the blobs. The blobs are encrypted to one data key, and the store
 * keeps that key only wrapped (keys/data-key.age) for its holders: YubiKeys, or an interim
 * software key. The holder opens it once (one PIN and touch on a YubiKey); the open key lives in a
 * private temporary file (RAM where /dev/shm exists) for this run only.
 */
async function needIdentity(config) {
  const holder = holderIdentity();
  if (!fs.existsSync(wrappedKey(config))) return holder;
  const key = await ageDecrypt(config, holder, wrappedKey(config));
  const dir = fs.mkdtempSync(path.join(fs.existsSync('/dev/shm') ? '/dev/shm' : os.tmpdir(), 'backup-key-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'data-key.txt');
  fs.writeFileSync(file, key, { mode: 0o600 });
  return file;
}

const isRecipient = (r) => /^age1[0-9a-z]+$/.test(r);

/** Wrap the data key for `holders` and commit it; the open key is only ever in memory. */
async function wrapFor(config, key, holders) {
  if (!holders.length || !holders.every(isRecipient)) die('every --holder must be a public age recipient (age1...)', 2);
  fs.mkdirSync(path.dirname(wrappedKey(config)), { recursive: true });
  const tmp = `${wrappedKey(config)}.tmp`;
  await ageEncrypt({ ...config, recipients: holders }, key, tmp);
  fs.renameSync(tmp, wrappedKey(config));
  fs.writeFileSync(holdersFile(config), `# Public keys that can open keys/data-key.age (never a private key)\n${holders.join('\n')}\n`);
}

/** init-key: make the data key, wrap it for the holders, and point config.json at its public key. */
async function initKey() {
  const config = loadConfig();
  const holders = argv.flatMap((a, i) => (argv[i - 1] === '--holder' ? [a] : []));
  ensureStore(config);
  if (fs.existsSync(wrappedKey(config))) die(`${tilde(wrappedKey(config))} already exists; it is never replaced (use add-holder or remove-holder)`, 2);
  const r = run('age-keygen', []);
  const pub = /public key: (age1[0-9a-z]+)/i.exec(`${r.out}\n${r.err}`)?.[1];
  if (r.code !== 0 || !pub) die(`age-keygen failed: ${r.err.trim()}`);
  await wrapFor(config, Buffer.from(r.out), holders);
  const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  raw.recipients = [pub];
  fs.writeFileSync(configFile, `${JSON.stringify(raw, null, 2)}\n`);
  commitAndPush(config, 'data key: wrapped for its first holders');
  console.log(pub);
  return 0;
}

/** add-holder / remove-holder: open the data key with --identity and wrap it again for the new set. */
async function changeHolder(add) {
  const config = loadConfig();
  const change = option('--holder');
  if (!change || !isRecipient(change)) die('give the public key with --holder age1...', 2);
  const key = await ageDecrypt(config, holderIdentity(), wrappedKey(config));
  const now = readHolders(config);
  const next = add ? [...new Set([...now, change])] : now.filter((h) => h !== change);
  if (!next.length) die('that would leave no holder, and nobody could open the backup', 2);
  // A new holder is proven before it counts: --check-identity opens the new wrap with it.
  const check = option('--check-identity');
  await wrapFor(config, key, next);
  if (check && (await ageDecrypt(config, expandHome(check), wrappedKey(config))).toString() !== key.toString()) {
    await wrapFor(config, key, now);
    die('the new holder could not open the data key; nothing was changed', 1);
  }
  commitAndPush(config, `data key: ${add ? 'added' : 'removed'} a holder`);
  console.log(`holders now: ${next.length}`);
  return 0;
}

const sameContent = (abs, e, salt, chunkMB) => {
  try {
    const st = fs.lstatSync(abs);
    return st.isFile() && st.size === e.s && chunkIds(abs, e.s, salt, chunkMB).join() === e.b.join();
  } catch {
    return false;
  }
};

/** Move a file that is in the way to the set-aside folder, keeping its path. */
function setAside(abs, asideRoot) {
  const to = path.join(asideRoot, path.relative(HOME, abs));
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(abs, to);
  return to;
}

// An absolute link into the backed-up home points into the folder the files are restored to; a
// relative link, or one to anywhere else, is kept as it was.
function moveLink(text, oldHome, root) {
  if (!oldHome || oldHome === root) return text;
  const base = oldHome.replace(/\/+$/, '');
  if (text === base) return root;
  return text.startsWith(`${base}/`) ? path.join(root, text.slice(base.length)) : text;
}

async function restore() {
  const config = loadConfig({ required: false });
  const identity = await needIdentity(config);
  const root = expandHome(option('--root') || HOME);
  const only = option('--only');
  const index = await readIndex(config, identity);
  const target = (p) => path.join(root, p);
  const inScope = (p) => !only || p === only || p.startsWith(`${only.replace(/\/$/, '')}/`);
  const aside = path.join(config.state, 'set-aside', new Date().toISOString().replace(/[:.]/g, '-'));
  const counts = { written: 0, same: 0, setAside: 0, links: 0, cloned: 0, submodules: 0, rebuilt: 0, refs: 0 };
  // Inside a checkout cloned just now, a file from the backup replaces the clone's own copy.
  const cloned = [];
  const inClone = (abs) => cloned.some((d) => abs.startsWith(d + path.sep));

  // Checkouts first, so their changed files from the backup land on top of the clone.
  for (const c of index.checkouts.filter((c) => inScope(c.p))) {
    const dir = target(c.p);
    if (fs.existsSync(path.join(dir, '.git'))) {
      // At its commit already, as after a restore whose submodule fetch failed: fetch what is still missing.
      if (git(dir, ['rev-parse', 'HEAD']).out.trim() === c.head) restoreSubmodules(dir, c, counts);
      else console.log(`checkout ${c.p}: already there at another commit; left as it is`);
      continue;
    }
    if (dryRun) {
      console.log(`would clone ${c.url} into ${c.p} at ${c.head.slice(0, 12)}`);
      restoreSubmodules(dir, c, counts);
      continue;
    }
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) setAside(dir, aside), (counts.setAside += 1);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const cl = run('git', ['clone', '-q', '--no-checkout', c.url, dir], { timeout: 3600_000 });
    if (cl.code !== 0) {
      console.log(`checkout ${c.p}: clone failed: ${cl.err.trim().split('\n').at(-1)}`);
      continue;
    }
    const co = c.branch ? git(dir, ['checkout', '-q', '-B', c.branch, c.head]) : git(dir, ['checkout', '-q', '--detach', c.head]);
    if (co.code !== 0) console.log(`checkout ${c.p}: could not check out ${c.head.slice(0, 12)}: ${co.err.trim()}`);
    if (c.branch) git(dir, ['branch', '-q', '--set-upstream-to', `origin/${c.branch}`, c.branch]);
    if (co.code === 0) restoreSubmodules(dir, c, counts);
    for (const f of c.deleted) fs.rmSync(path.join(dir, f), { force: true });
    cloned.push(dir);
    counts.cloned += 1;
  }

  // A folder copied whole whose git data stayed elsewhere gets a git folder of its own, filled
  // from its remote and the refs step, before its files land.
  const rebuilt = (index.rebuilt || []).filter((r) => inScope(r.p));
  for (const r of rebuilt) {
    const dir = target(r.p);
    const made = fs.existsSync(path.join(dir, '.git'));
    // One with an index is done; one without is from a restore whose fetch failed.
    if (made && hasIndex(dir)) continue;
    if (dryRun) {
      console.log(`would make a git folder in ${r.p} at ${r.head.slice(0, 12) || 'no commit'}${r.url ? ` from ${r.url}` : ''}`);
      counts.rebuilt += 1;
      continue;
    }
    if (!made) {
      fs.mkdirSync(dir, { recursive: true });
      const init = git(dir, ['init', '-q']);
      if (init.code !== 0) {
        console.log(`${r.p}: no git folder made: ${init.err.trim().split('\n').at(-1)}`);
        continue;
      }
      if (r.url) git(dir, ['remote', 'add', 'origin', r.url]);
    }
    if (r.url) {
      const f = git(dir, ['fetch', '-q', 'origin'], { timeout: 3600_000 });
      if (f.code !== 0) console.log(`${r.p}: fetch from ${r.url} failed: ${f.err.trim().split('\n').at(-1)}; run the restore again once it can be`);
    }
  }

  // Before the changed files land, so a branch that moves finds a clean worktree.
  await restoreRefs(config, identity, index, root, inScope, counts);

  if (!dryRun) {
    for (const r of rebuilt) {
      const line = checkOutRebuilt(target(r.p), r, counts);
      if (line) console.log(`${r.p}: ${line}`);
    }
  }

  // A -wal or -shm file left by an earlier launch of the app would be replayed onto the restored
  // database; the snapshots are whole without them.
  for (const db of (index.databases || []).filter(inScope)) {
    for (const side of ['-wal', '-shm', '-journal']) {
      const abs = target(db + side);
      if (fs.existsSync(abs) && !dryRun) setAside(abs, aside), (counts.setAside += 1);
    }
  }

  const entries = index.entries.filter((e) => inScope(e.p));
  const files = entries.filter((e) => e.t === 'f');
  const parallel = Math.max(2, os.cpus().length);
  for (const d of entries.filter((e) => e.t === 'd')) if (!dryRun) fs.mkdirSync(target(d.p), { recursive: true });
  await pool(files, parallel, async (e) => {
    const abs = target(e.p);
    if (sameContent(abs, e, index.salt, index.chunkMB)) {
      counts.same += 1;
      if (!dryRun) fs.chmodSync(abs, e.m), fs.utimesSync(abs, e.mt / 1000, e.mt / 1000);
      return;
    }
    if (dryRun) return (counts.written += 1);
    const parts = [];
    for (const id of e.b) {
      const part = zlib.gunzipSync(await ageDecrypt(config, identity, blobPath(config.store, id)));
      if (crypto.createHash('sha256').update(index.salt).update(part).digest('hex') !== id) throw new Error(`a blob of ${e.p} does not match its id; the store is damaged`);
      parts.push(part);
    }
    const data = Buffer.concat(parts);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if ((fs.existsSync(abs) || isLink(abs)) && !inClone(abs)) setAside(abs, aside), (counts.setAside += 1);
    const tmp = `${abs}.restore-tmp`;
    fs.writeFileSync(tmp, data, { mode: e.m });
    fs.chmodSync(tmp, e.m);
    fs.renameSync(tmp, abs);
    fs.utimesSync(abs, e.mt / 1000, e.mt / 1000);
    counts.written += 1;
  });
  for (const l of entries.filter((e) => e.t === 'l')) {
    const abs = target(l.p);
    const to = moveLink(l.l, index.home, root);
    if (isLink(abs) && fs.readlinkSync(abs) === to) continue;
    if (dryRun) {
      counts.links += 1;
      continue;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (fs.existsSync(abs) || isLink(abs)) setAside(abs, aside), (counts.setAside += 1);
    fs.symlinkSync(to, abs);
    try {
      fs.lutimesSync(abs, l.mt / 1000, l.mt / 1000);
    } catch {
      // a link's own time cannot be set on every system
    }
    counts.links += 1;
  }
  // Folder modes and times last, deepest first, since writing into a folder changes its time.
  if (!dryRun) {
    for (const d of entries.filter((e) => e.t === 'd').sort((a, b) => b.p.length - a.p.length)) {
      fs.chmodSync(target(d.p), d.m);
      fs.utimesSync(target(d.p), d.mt / 1000, d.mt / 1000);
    }
  }
  // Prime the local cache, so the next backup from this machine reuses the stored blobs.
  if (!dryRun && root === HOME && !only) {
    fs.mkdirSync(config.state, { recursive: true });
    const cache = { salt: index.salt, files: {} };
    for (const e of files) {
      const st = fs.lstatSync(target(e.p));
      cache.files[e.p] = { s: e.s, mt: Math.floor(st.mtimeMs), ino: st.ino, b: e.b };
    }
    fs.writeFileSync(path.join(config.state, 'cache.json'), JSON.stringify(cache));
  }
  console.log(
    `${dryRun ? 'would restore' : 'restored'}: ${counts.written} file(s) written, ${counts.same} already the same, ${counts.links} link(s), ${counts.cloned} checkout(s) cloned, ${counts.submodules} submodule(s), ${counts.rebuilt} git folder(s) made anew, ${counts.refs} ref(s) put back` +
      (counts.setAside ? `, ${counts.setAside} older file(s) set aside in ${tilde(aside)}` : ''),
  );
  if (index.held.length) console.log(`not in the backup (held back as possible secrets): ${index.held.length} file(s); run \`plan\` to list them`);
}

/**
 * Fetch and check out the unchanged submodules the backup recorded for checkout `c`, cloned at
 * `dir`, each at the commit its parent records; one already there is left as it is. A parent
 * comes before the submodules inside it, so each is set up from its own parent's .gitmodules.
 */
function restoreSubmodules(dir, c, counts) {
  for (const s of c.submodules || []) {
    if (fs.existsSync(path.join(dir, s.p, '.git'))) continue;
    if (dryRun) {
      console.log(`would fetch submodule ${c.p}/${s.p} at ${s.head.slice(0, 12)}`);
      continue;
    }
    const parent = c.submodules.map((x) => x.p).filter((q) => s.p.startsWith(`${q}/`)).sort((a, b) => b.length - a.length)[0];
    const top = parent ? path.join(dir, parent) : dir;
    // Its parent's failed fetch is named already; in an empty folder git would act on the checkout around it.
    if (!fs.existsSync(path.join(top, '.git'))) continue;
    // --checkout overrides an `update = none` in .gitmodules: the submodule was checked out here.
    const r = git(top, ['submodule', 'update', '--init', '--checkout', '-q', '--', parent ? s.p.slice(parent.length + 1) : s.p], { timeout: 3600_000 });
    if (r.code === 0) counts.submodules += 1;
    else console.log(`checkout ${c.p}: submodule ${s.p} could not be fetched: ${r.err.trim().split('\n').at(-1)}; run the restore again once it can be`);
  }
}

/**
 * Whether the git folder at `dir` has an index: a folder made anew gets one only once its commit
 * is checked out. HEAD alone cannot tell, since the refs step may set the branch git init
 * started on (master, or init.defaultBranch).
 */
function hasIndex(dir) {
  const r = git(dir, ['rev-parse', '--git-path', 'index']);
  return r.code === 0 && Boolean(r.out.trim()) && fs.existsSync(path.resolve(dir, r.out.trim()));
}

/**
 * Point the HEAD of a git folder made anew at its backed-up commit and branch, and fill its index
 * from that commit, leaving the files as the backup restores them. One with an index already (a
 * restore run again, or a live checkout) is left as it is. Returns a line when it could not.
 */
function checkOutRebuilt(dir, r, counts) {
  if (!fs.existsSync(path.join(dir, '.git'))) return null;
  if (hasIndex(dir)) {
    const now = git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).out.trim();
    return !now || now === r.head ? null : `already a git folder at ${now.slice(0, 12)}; left as it is`;
  }
  const ref = r.branch && `refs/heads/${r.branch}`;
  if (!r.head) return ref && git(dir, ['symbolic-ref', 'HEAD', ref]).code !== 0 ? `branch ${r.branch} could not be set` : null;
  // HEAD must not name a history with holes: git would fail on it later.
  if (git(dir, ['rev-list', '--objects', '--quiet', r.head]).code !== 0) return `no commit checked out: part of the history of ${r.head.slice(0, 12)} is neither in the backup nor on the remote`;
  let set;
  if (ref) {
    // A branch the remote holds at this commit comes back as origin's only.
    if (!git(dir, ['rev-parse', '--verify', '-q', ref]).out.trim()) git(dir, ['update-ref', ref, r.head]);
    set = git(dir, ['symbolic-ref', 'HEAD', ref]);
    if (r.url && git(dir, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${r.branch}`]).code === 0) git(dir, ['branch', '-q', '--set-upstream-to', `origin/${r.branch}`, r.branch]);
  } else set = git(dir, ['update-ref', '--no-deref', 'HEAD', r.head]);
  if (set.code !== 0) return `HEAD could not be set: ${set.err.trim().split('\n').at(-1)}`;
  // A mixed reset writes the index and never touches a file.
  const reset = git(dir, ['reset', '-q']);
  if (reset.code !== 0) return `its index could not be written: ${reset.err.trim().split('\n').at(-1)}`;
  counts.rebuilt += 1;
  return null;
}

const isLink = (abs) => {
  try {
    return fs.lstatSync(abs).isSymbolicLink();
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------- verify

async function verify() {
  const config = loadConfig({ required: false });
  const index = await readIndex(config, await needIdentity(config));
  const root = expandHome(option('--root') || HOME);
  const diffs = [];
  const say = (p, what) => diffs.push(`${p}: ${what}`);
  // A file the restore changed on purpose (moved to the new home; one flag each) must still exist as the same type; its content and metadata are not compared.
  const changedOnPurpose = new Set(argv.flatMap((a, i) => (a === '--changed-on-purpose' ? [argv[i + 1]] : [])));
  const onPurpose = [];
  for (const e of index.entries) {
    const abs = path.join(root, e.p);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      say(e.p, 'missing');
      continue;
    }
    const type = st.isSymbolicLink() ? 'l' : st.isDirectory() ? 'd' : st.isFile() ? 'f' : '?';
    if (type !== e.t) {
      say(e.p, `is a ${type}, was a ${e.t}`);
      continue;
    }
    if (changedOnPurpose.has(e.p)) {
      onPurpose.push(e.p);
      continue;
    }
    if (e.t === 'l') {
      const want = moveLink(e.l, index.home, root);
      const have = fs.readlinkSync(abs);
      if (have !== want) say(e.p, `link points to ${have}, was ${e.l}${want === e.l ? '' : ` (expected ${want})`}`);
      // Pointing where the backup said is not enough: a link to a folder the restore never made is broken.
      else if (!fs.existsSync(abs)) say(e.p, `link to ${have} is broken`);
      continue;
    }
    if ((st.mode & 0o7777) !== e.m) say(e.p, `mode ${(st.mode & 0o7777).toString(8)}, was ${e.m.toString(8)}`);
    if (e.t === 'f') {
      if (st.size !== e.s) say(e.p, `size ${st.size}, was ${e.s}`);
      else if (chunkIds(abs, e.s, index.salt, index.chunkMB).join() !== e.b.join()) say(e.p, 'content differs');
    }
    if (Math.floor(st.mtimeMs) !== e.mt) say(e.p, `time ${new Date(st.mtimeMs).toISOString()}, was ${new Date(e.mt).toISOString()}`);
  }
  for (const c of index.checkouts) {
    const head = git(path.join(root, c.p), ['rev-parse', 'HEAD']).out.trim();
    if (head !== c.head) say(c.p, head ? `checkout at ${head.slice(0, 12)}, was ${c.head.slice(0, 12)}` : 'checkout missing');
    for (const s of c.submodules || []) {
      const dir = path.join(root, c.p, s.p);
      // Without its own .git, git would answer for the checkout around it.
      const now = fs.existsSync(path.join(dir, '.git')) ? git(dir, ['rev-parse', 'HEAD']).out.trim() : '';
      if (now !== s.head) say(`${c.p}/${s.p}`, now ? `submodule at ${now.slice(0, 12)}, was ${s.head.slice(0, 12)}` : 'submodule missing');
    }
  }
  for (const r of index.rebuilt || []) {
    const dir = path.join(root, r.p);
    // Without its own .git, git would answer for the checkout around it.
    const head = fs.existsSync(path.join(dir, '.git')) ? git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).out.trim() : null;
    if (head === null) say(r.p, 'git folder missing');
    else if (head !== r.head) say(r.p, head ? `git folder at ${head.slice(0, 12)}, was ${r.head.slice(0, 12)}` : `git folder has no commit, was ${r.head.slice(0, 12)}`);
  }
  let refs = 0;
  for (const b of index.refs || []) {
    const dir = path.join(root, b.p);
    // Without its own .git, git would answer for the checkout around it.
    const there = fs.existsSync(path.join(dir, '.git'));
    for (const r of b.refs) {
      refs += 1;
      if (!there) say(b.p, `ref ${r.name} missing (was ${r.sha.slice(0, 12)})`);
      else if (!holdsRef(dir, r.name, r.sha)) {
        const now = git(dir, ['rev-parse', '--verify', '-q', r.name]).out.trim();
        say(b.p, now ? `ref ${r.name} at ${now.slice(0, 12)}, was ${r.sha.slice(0, 12)}` : `ref ${r.name} missing (was ${r.sha.slice(0, 12)})`);
      }
    }
  }
  const kinds = {};
  for (const d of diffs) {
    const k = d.replace(/^.*?: /, '').split(' ')[0];
    kinds[k] = (kinds[k] || 0) + 1;
  }
  console.log(`checked ${index.entries.length} entr(ies) and ${index.checkouts.length} checkout(s) and ${(index.rebuilt || []).length} git folder(s) made anew and ${refs} ref(s) from the backup of ${index.at}: ${diffs.length} difference(s)${diffs.length ? ` (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ')})` : ''}`);
  for (const d of diffs.slice(0, Number(option('--max')) || 200)) console.log(`  ${d}`);
  if (onPurpose.length) console.log(`changed on purpose, so not compared: ${onPurpose.length} file(s)`);
  for (const p of onPurpose) console.log(`  ${p}`);
  return diffs.length ? 1 : 0;
}

// ---------------------------------------------------------------- tools: the pinned versions

async function tools() {
  const config = loadConfig({ required: false });
  const index = await readIndex(config, await needIdentity(config));
  const m = index.manifest;
  const steps = [];
  const nvm = `. "${process.env.NVM_DIR || path.join(HOME, '.nvm')}/nvm.sh"`;
  if (m.nvm) {
    for (const [v, pkgs] of Object.entries(m.nvm.node)) {
      steps.push(`${nvm} && nvm install ${v}`);
      const wanted = Object.entries(pkgs).filter(([n]) => !['npm', 'corepack'].includes(n));
      if (wanted.length) steps.push(`${nvm} && nvm exec ${v} npm install -g ${wanted.map(([n, ver]) => `${n}@${ver}`).join(' ')}`);
    }
    if (m.nvm.default) steps.push(`${nvm} && nvm alias default ${m.nvm.default}`);
  }
  for (const [n, v] of Object.entries(m.uvTools || {})) steps.push(`uv tool install --force ${n}==${v}`);
  for (const [n, v] of Object.entries(m.pipx || {})) if (v) steps.push(`pipx install --force ${n}==${v}`);
  for (const [n, v] of Object.entries(m.cargo || {})) steps.push(`cargo install ${n} --version ${v}`);
  const claude = /(\d+\.\d+\.\d+)/.exec(m.versions?.claude || '')?.[1];
  if (claude) steps.push(`curl -fsSL https://claude.ai/install.sh | bash -s ${claude}`);
  let failed = 0;
  for (const s of steps) {
    if (dryRun) {
      console.log(`would run: ${s}`);
      continue;
    }
    console.log(`run: ${s}`);
    useToolPath();
    const r = spawnSync('bash', ['-c', s], { stdio: 'inherit' });
    if (r.status !== 0) (failed += 1), console.log(`  FAILED (exit ${r.status})`);
  }
  // What a package manager cannot pin: report every program in ~/.local/bin that differs.
  const now = manifest(config);
  for (const [n, want] of Object.entries(m.localBin || {})) {
    const have = now.localBin?.[n];
    if (!have) console.log(`~/.local/bin/${n}: missing${want.link ? ` (was a link to ${want.link})` : ''}`);
    else if (want.sha256 && have.sha256 !== want.sha256) console.log(`~/.local/bin/${n}: a different build than the backup's`);
    else if (want.link && have.link !== moveLink(want.link, index.home, HOME)) console.log(`~/.local/bin/${n}: links to ${have.link}, was ${want.link}`);
  }
  for (const [n, v] of Object.entries(m.versions || {})) if (now.versions[n] !== v) console.log(`${n}: ${now.versions[n] || 'missing'}, was ${v}`);
  // System packages need your password and may not exist on another release, so they are listed, not installed.
  const installed = has('dpkg-query') ? new Set(sh("dpkg-query -W -f '${Package}\\n'", { timeout: 60_000 }).out.split('\n')) : new Set(now.aptManual || []);
  const apt = (m.aptManual || []).filter((n) => !installed.has(n));
  if (apt.length && now.aptManual) console.log(`apt packages the backed-up machine had (check each, then): sudo apt-get install ${apt.join(' ')}`);
  const snapName = (l) => l.split(' ')[0];
  const snaps = (m.snap || []).map(snapName).filter((n) => !(now.snap || []).map(snapName).includes(n));
  if (snaps.length && now.snap) console.log(`snaps the backed-up machine had: ${snaps.map((n) => `sudo snap install ${n}`).join('; ')}`);
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------- main

async function main() {
  switch (cmd) {
    case 'run':
      return backupRun();
    case 'manifest':
      console.log(JSON.stringify(manifest(loadConfig({ required: false })), null, 2));
      return 0;
    case 'keygen': {
      const file = argv[1] && expandHome(argv[1]);
      if (!file) die('give the file for the new private key: keygen <file>', 2);
      if (fs.existsSync(file)) die(`${tilde(file)} already exists; it is never overwritten`, 2);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const r = run('age-keygen', ['-o', file]);
      if (r.code !== 0) die(`age-keygen failed: ${r.err.trim()}`);
      fs.chmodSync(file, 0o600);
      console.log(/age1[0-9a-z]+/.exec(r.err)?.[0] || '');
      return 0;
    }
    case 'plan': {
      const config = loadConfig({ required: false });
      const index = await readIndex(config, await needIdentity(config));
      const { entries, manifest: _m, salt: _s, ...rest } = index;
      // --paths names only the files the restore asks about: every path of a large backup is tens of MB.
      const under = argv.flatMap((a, i) => (a === '--paths' ? [`${argv[i + 1]}/`] : []));
      const paths = under.length ? entries.filter((e) => e.t === 'f' && under.some((d) => e.p.startsWith(d))).map((e) => e.p) : undefined;
      console.log(JSON.stringify({ ...rest, paths, infinitary: index.manifest?.infinitary || null, files: entries.filter((e) => e.t === 'f').length, checkouts: index.checkouts.map((c) => ({ p: c.p, url: c.url, head: c.head, submodules: c.submodules || [] })) }, null, 2));
      return 0;
    }
    case 'init-key':
      return initKey();
    case 'add-holder':
      return changeHolder(true);
    case 'remove-holder':
      return changeHolder(false);
    case 'restore':
      return restore();
    case 'verify':
      return verify();
    case 'tools':
      return tools();
    default:
      console.error('usage: backup.mjs run|manifest|keygen|init-key|add-holder|remove-holder|plan|restore|verify|tools (see the top of this file)');
      return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => (process.exitCode = code || 0),
    (err) => {
      console.error(`backup: ${err.message}`);
      process.exitCode = 1;
    },
  );
}
