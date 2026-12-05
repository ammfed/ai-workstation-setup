#!/usr/bin/env node
// git-guard - a Claude Code PreToolUse hook on the Bash tool that blocks the git commands that
// destroy work. Installed by ai-workstation-setup (claude-code module, CLAUDE_GIT_GUARD, off
// unless you say yes) into ~/.claude/hooks.
//
// Why a hook and not a rule: "never force-push" and "never discard uncommitted changes" were
// sentences in the agent's instructions, and Claude Code's own docs say instructions shape what
// the model tries while hooks and permission rules are enforced (code.claude.com/docs/en/permissions).
//
// Blocked, and only these:
//   - force-push: git push with --force, -f, --force-with-lease, --mirror or a +refspec
//   - deleting a remote branch: git push with --delete, -d or a :refspec
//   - hard reset: git reset --hard
//   - clean: git clean, unless it is a dry run (-n, --dry-run)
//   - deleting a local branch: git branch -d, -D or --delete
// An ordinary push, commit, reset and every other git command stay free.
//
// The command is split on the shell's separators (; & | newline, subshells) outside quotes, so a
// commit message that mentions "git reset --hard" is not a git command. `sh -c '...'`, `bash -c`
// and `eval` are read inside. Global options before the subcommand (-C <dir>, -c <k=v>) are
// skipped. It never blocks on its own errors: an unreadable or late payload allows the call.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ADVICE = 'It can destroy work that is not saved anywhere else. If it is really needed, give the user the exact command to run themselves.';

/** Words and separators of a shell command, quotes removed; a separator is { sep: true }. */
export function shellWords(text) {
  const out = [];
  let word = null;
  const push = () => {
    if (word !== null) out.push(word);
    word = null;
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      word = (word ?? '') + text.slice(i + 1, end === -1 ? text.length : end);
      i = end === -1 ? text.length : end;
    } else if (ch === '"') {
      let j = i + 1;
      let part = '';
      for (; j < text.length && text[j] !== '"'; j += 1) {
        if (text[j] === '\\' && j + 1 < text.length) j += 1;
        part += text[j];
      }
      word = (word ?? '') + part;
      i = j;
    } else if (ch === '\\' && i + 1 < text.length) {
      word = (word ?? '') + text[i + 1];
      i += 1;
    } else if (/\s/.test(ch) && ch !== '\n') {
      push();
    } else if (';&|\n()`'.includes(ch) || (ch === '$' && text[i + 1] === '(')) {
      push();
      out.push({ sep: true });
      if (ch === '$') i += 1;
    } else {
      word = (word ?? '') + ch;
    }
  }
  push();
  return out;
}

/** The simple commands of a shell line, each a list of words. */
function commands(text, depth = 0) {
  const list = [];
  let cur = [];
  for (const w of shellWords(text)) {
    if (typeof w === 'object') {
      if (cur.length) list.push(cur);
      cur = [];
    } else cur.push(w);
  }
  if (cur.length) list.push(cur);
  if (depth > 3) return list;
  // A command run through a shell or eval is read as well.
  return list.flatMap((words) => {
    const name = path.basename(words[0] || '');
    if (['sh', 'bash', 'zsh', 'dash'].includes(name)) {
      const at = words.findIndex((w, k) => k > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(w));
      if (at !== -1 && words[at + 1]) return [words, ...commands(words[at + 1], depth + 1)];
    }
    if (name === 'eval') return [words, ...commands(words.slice(1).join(' '), depth + 1)];
    return [words];
  });
}

// Words that can stand before the program a simple command runs.
const WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'time', 'nice', 'nohup', 'then', 'do', 'else', '!']);

/** The git subcommand and its arguments, or null when the command is not git. */
export function gitCall(words) {
  let i = 0;
  while (i < words.length && (WRAPPERS.has(words[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) i += 1;
  // xargs runs the command after its own options: `... | xargs -n 1 git branch -d`.
  if (words[i] === 'xargs') i = words.findIndex((w, at) => at > i && /^git(\.exe)?$/.test(path.basename(w)));
  if (i < 0) return null;
  if (!words[i] || !/^git(\.exe)?$/.test(path.basename(words[i]))) return null;
  i += 1;
  while (i < words.length && words[i].startsWith('-')) {
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'].includes(words[i])) i += 2;
    else i += 1;
  }
  return words[i] ? { sub: words[i], args: words.slice(i + 1) } : null;
}

const shortFlag = (args, letter) => args.some((a) => /^-[A-Za-z]+$/.test(a) && a.includes(letter));

/** Why one git call is blocked, or ''. */
export function blockedGit({ sub, args }) {
  if (sub === 'push') {
    const refs = args.filter((a) => !a.startsWith('-'));
    if (args.some((a) => /^--(force|force-with-lease|mirror)(=|$)/.test(a)) || shortFlag(args, 'f') || refs.some((r) => r.startsWith('+'))) {
      return 'git push with force rewrites the remote history';
    }
    if (args.includes('--delete') || shortFlag(args, 'd') || refs.some((r) => r.startsWith(':'))) return 'git push --delete removes a remote branch';
  }
  if (sub === 'reset' && args.includes('--hard')) return 'git reset --hard throws away uncommitted changes';
  if (sub === 'clean' && !args.includes('--dry-run') && !shortFlag(args, 'n')) return 'git clean deletes untracked files';
  if (sub === 'branch' && (args.includes('--delete') || shortFlag(args, 'd') || shortFlag(args, 'D'))) return 'git branch --delete removes a local branch';
  return '';
}

/** The deny reason for one PreToolUse payload, or '' when the call may run. */
export function refusal(input) {
  if (!input || input.tool_name !== 'Bash') return '';
  const command = String(input.tool_input?.command || '');
  if (!/\bgit\b/.test(command)) return '';
  for (const words of commands(command)) {
    const call = gitCall(words);
    const why = call && blockedGit(call);
    if (why) return `Git guard: blocked, because ${why}. ${ADVICE}`;
  }
  return '';
}

// Read the hook payload without waiting for end-of-input (some sessions hand the hook a stdin
// that never closes; see stow-gate.mjs). Allow the call if no payload arrives in 2 seconds.
function readPayload() {
  return new Promise((resolve) => {
    let text = '';
    const done = (value) => {
      clearTimeout(timer);
      process.stdin.removeAllListeners();
      process.stdin.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => done(null), 2000);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      text += chunk;
      try {
        done(JSON.parse(text));
      } catch {
        // not complete yet
      }
    });
    process.stdin.on('end', () => {
      try {
        done(JSON.parse(text || '{}'));
      } catch {
        done(null);
      }
    });
    process.stdin.on('error', () => done(null));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    const reason = refusal(await readPayload());
    if (reason) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
    }
  } catch {
    // never block on our own errors
  }
  process.exit(0);
}
