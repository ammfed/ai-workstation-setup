#!/usr/bin/env node
// card-voice - a Claude Code PreToolUse hook on Infinitary's card calls that refuses a card whose
// words break the writing rules, and names each fault and its fix. Installed by
// ai-workstation-setup (claude-code module, CLAUDE_CARD_VOICE, off unless you say yes) into
// ~/.claude/hooks. Once the person has pressed Turn on for it under Settings, General, Hooks in Infinitary, the app
// runs it before each crewmate call it covers, on every model; until then it does nothing.
//
// Why a hook and not a rule: the rules sat among dozens of directions and used judgment words
// ("minimal", "plain"), and nothing checked a card before it showed. A hook is enforced, and the
// limits below are numbers.
//
// Where a card arrives (Infinitary's docs/hooks.md, "The wire"): a crewmate served the app's tools
// as commands runs `infinitary-card-axi emit` or `reply` in its shell, which a hook sees as Bash
// with the line in tool_input.command; under a sandbox policy or with no task channel the same
// line comes as mcp__infinitary__app_command. A build that serves the tools as tools gives
// mcp__infinitary__emit_card or reply with the fields themselves.
//
// Read from each card call: body, or the file named by body_file, plus title, reply and (reply)
// text. script, style and svg are ignored. Text inside <details> is folded, all other text is open.
// Denied when:
//   - open text is over 120 words, or folded text is over 300 words
//   - any sentence is over 20 words
//   - the body asks more than one question (distinct control names, hidden fields excluded)
//   - there is an em dash
//   - a checkbox carries data-inf-recommended without being checked (a tick the reader must
//     notice is not a choice; offer a radio such as "Use the recommended set" beside "Choose items
//     myself"). Radios, plain checkboxes and checked recommended checkboxes are fine.
//   - open text has arrow shorthand (an arrow character, ->, => or an arrow made of =)
//   - open text has a task code (ABC-12), a d: direction id, a card id or a commit hash
//   - a padding word or phrase is used (leverage, robust, seamless, delve, comprehensive, utilize,
//     in order to, it's worth noting, essentially, basically)
// A card with no body (a prepared change story) has no body to check. A value the shell computes
// when the line runs (a variable, a substitution other than $(cat <<'TAG' ... TAG)) is not
// guessed, and a file the same line also names is not read, since the line may write it first.
// It never denies on its own errors: an unreadable payload, line, body file or a late payload
// allows the call.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIMITS = { open: 120, folded: 300, sentence: 20 };

const BLOCK = 'address|article|aside|blockquote|body|br|button|caption|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|html|label|legend|li|main|nav|ol|option|p|pre|section|select|summary|table|tbody|td|textarea|tfoot|th|thead|tr|ul';
const BLOCK_TAG = new RegExp(`^</?(?:${BLOCK})\\b`, 'i');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '\u2014', ndash: '\u2013', rarr: '\u2192', rArr: '\u21d2', larr: '\u2190', hellip: '\u2026' };
function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

/** Open and folded text of an HTML fragment, plus its named questions. Blocks break sentences. */
export function readBody(html) {
  const src = String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const open = [];
  const folded = [];
  const names = new Set();
  let unticked = 0;
  let depth = 0;
  const tag = /<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
  let last = 0;
  let m;
  const emit = (text) => {
    if (text) (depth > 0 ? folded : open).push(text);
  };
  while ((m = tag.exec(src))) {
    emit(src.slice(last, m.index));
    last = tag.lastIndex;
    const name = m[2].toLowerCase();
    if (name === 'details') {
      if (m[1]) depth = Math.max(0, depth - 1);
      else depth += 1;
    }
    if (BLOCK_TAG.test(`<${m[1]}${name}`) || name === 'br') emit('\n');
    if (!m[1] && ['input', 'select', 'textarea'].includes(name)) {
      // Tokenized once so a quoted value such as title="not checked" is never read as an attribute.
      const attrs = new Map();
      for (const t of m[3].matchAll(/([^\s"'=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        const key = t[1].toLowerCase();
        if (!attrs.has(key)) attrs.set(key, t[2] ?? t[3] ?? t[4] ?? '');
      }
      const kind = (attrs.get('type') ?? '').toLowerCase();
      const hidden = kind === 'hidden';
      const writeIn = attrs.has('data-inf-write-in');
      const n = attrs.get('name');
      if (name === 'input' && kind === 'checkbox' && attrs.has('data-inf-recommended') && !attrs.has('checked')) unticked += 1;
      if (n && !hidden && !writeIn) names.add(decode(n));
    }
  }
  emit(src.slice(last));
  const clean = (parts) => decode(parts.join('')).replace(/[ \t\f\v\u00a0]+/g, ' ');
  return { open: clean(open), folded: clean(folded), questions: [...names], unticked };
}

export const countWords = (text) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** Sentences of a text: split after . ! ? and at line breaks. */
export function sentences(text) {
  return text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
}

const PADDING = [
  /\bleverag(?:e|es|ed|ing)\b/i,
  /\brobust(?:ly|ness)?\b/i,
  /\bseamless(?:ly)?\b/i,
  /\bdelv(?:e|es|ed|ing)\b/i,
  /\bcomprehensive(?:ly)?\b/i,
  /\butili[sz](?:e|es|ed|ing)\b/i,
  /\bin order to\b/i,
  /\bit[’']s worth noting\b/i,
  /\bessentially\b/i,
  /\bbasically\b/i,
];

// Standards that look like a task code (UTF-8, SHA-256) are not one.
const NOT_CODES = new Set(['UTF', 'SHA', 'ISO', 'RFC', 'AES', 'RSA', 'MD', 'ES', 'TLS', 'HTTP', 'WCAG', 'CVE', 'IPV', 'X', 'H', 'MP', 'GPT', 'PDF', 'EN', 'AR', 'ASCII', 'BASE']);

function identifiers(text) {
  const found = new Set();
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9]{1,7})-\d+\b/g)) if (!NOT_CODES.has(m[1])) found.add(m[0]);
  for (const m of text.matchAll(/(?<![\w-])d:[a-z][a-z0-9-]*[a-z0-9]/g)) found.add(m[0]);
  for (const m of text.matchAll(/\bcard-(?:fm-|[0-9a-f]{6,}|[a-z0-9]*\d[a-z0-9-]*)[a-z0-9-]*/g)) found.add(m[0]);
  for (const m of text.matchAll(/\b[0-9a-f]{7,40}\b/g)) if (/\d/.test(m[0]) && /[a-f]/.test(m[0])) found.add(m[0]);
  return [...found];
}

const clip = (s) => (s.length > 70 ? `${s.slice(0, 67)}...` : s);

/** Faults in one card or reply, each "what is wrong. How to fix it." */
export function faults(parts) {
  const out = [];
  const { title = '', reply = '', body = null } = parts;
  const doc = body === null ? { open: '', folded: '', questions: [], unticked: 0 } : readBody(body);
  const openAll = [doc.open, reply].filter(Boolean).join('\n');
  const everything = [title, reply, doc.open, doc.folded].join('\n');

  const openWords = countWords(doc.open);
  if (openWords > LIMITS.open) out.push(`The open text is ${openWords} words, over the ${LIMITS.open} limit. Cut it to the answer, the figures and the one question, and move the rest into a <details> block.`);
  const replyWords = countWords(reply);
  if (replyWords > LIMITS.open) out.push(`The reply is ${replyWords} words, over the ${LIMITS.open} limit. Cut it to one to three short sentences.`);
  const foldedWords = countWords(doc.folded);
  if (foldedWords > LIMITS.folded) out.push(`The folded text is ${foldedWords} words, over the ${LIMITS.folded} limit. Keep only what the reader needs to check the answer.`);

  const long = [];
  for (const [where, text] of [['title', title], ['reply', reply], ['open text', doc.open], ['folded text', doc.folded]]) {
    for (const s of sentences(text)) {
      const n = countWords(s);
      if (n > LIMITS.sentence) long.push(`${where}, ${n} words: "${clip(s)}"`);
    }
  }
  if (long.length) out.push(`${long.length} sentence${long.length > 1 ? 's are' : ' is'} over ${LIMITS.sentence} words (${long.slice(0, 3).join('; ')}). Split each into short sentences with one fact each.`);

  if (doc.questions.length > 1) out.push(`The body asks ${doc.questions.length} questions (${doc.questions.join(', ')}). Ask one question per card and file the rest as separate cards or decide them yourself.`);

  if (doc.unticked) out.push(`${doc.unticked} checkbox${doc.unticked > 1 ? 'es are' : ' is'} marked data-inf-recommended but not checked, so the reader must guess the recommendation. Offer a radio choice such as "Use the recommended set" and "Choose items myself", and keep data-inf-recommended off the individual checkboxes.`);

  if (/\u2014/.test(everything)) out.push('There is an em dash. Use a period, a comma or a plain conjunction instead.');

  if (/[\u2192\u21d2]|->|=>/.test(openAll)) out.push('There is arrow shorthand in the open text (an arrow, -> or =>). Write the step as a sentence.');

  const ids = identifiers(openAll);
  if (ids.length) out.push(`The open text holds internal ids (${ids.slice(0, 4).join(', ')}). Name the work in plain words; put ids in a <details> block only when the reader needs them.`);

  const padding = [...new Set(PADDING.flatMap((re) => everything.match(new RegExp(re.source, 'gi')) ?? []).map((w) => w.toLowerCase()))];
  if (padding.length) out.push(`Padding words: ${padding.join(', ')}. Delete them or use the plain word (use, strong, smooth, full, to).`);
  return out;
}

/** Where a body_file names: absolute, else inside the task's card body folder; null elsewhere. */
function bodyFilePath(file, cwd) {
  if (path.isAbsolute(file)) return file;
  // Infinitary reads a relative body_file only from the task's own card body folder. The task's
  // working copy is <data>/worktrees/<id> and that folder is <data>/crewmates/<id>/card-bodies.
  if (typeof cwd !== 'string' || path.basename(path.dirname(cwd)) !== 'worktrees') return null;
  const folder = path.join(path.dirname(path.dirname(cwd)), 'crewmates', path.basename(cwd), 'card-bodies');
  const full = path.resolve(folder, file);
  return path.relative(folder, full).startsWith('..') ? null : full;
}

/** Body text of the card: the body, else the file named by body_file, else null. */
function bodyOf(input, cwd, readFile) {
  if (typeof input.body === 'string') return input.body;
  if (typeof input.body_file !== 'string' || !input.body_file) return null;
  try {
    const full = bodyFilePath(input.body_file, cwd);
    return full === null ? null : readFile(full);
  } catch {
    return null;
  }
}

// ---- Card commands in a shell line ----------------------------------------------------------

/**
 * The commands of a shell line, read as a POSIX shell splits them: each { words, targets }, where
 * targets are the files its redirections name. A word is { text, known }; known is false when the
 * shell would compute part of it when the line runs, so its text is not what the program gets.
 * `"$(cat <<'TAG' ... TAG)"` is the here-document's body without its last newline, as
 * Infinitary's own command reader takes it. Throws on a line it cannot read (an open quote).
 */
export function shellCommands(src) {
  const commands = [];
  let cmd = { words: [], targets: [] };
  let word = null;
  let next = null; // the next word is a redirection 'target', or a here-document 'tag' / 'tag-'
  let docs = [];
  let i = 0;
  const add = (text, known = true) => {
    word ??= { text: '', known: true, quoted: false };
    word.text += text;
    if (!known) word.known = false;
  };
  const endWord = () => {
    if (!word) return;
    if (next === 'target') cmd.targets.push(word);
    else if (next) docs.push({ tag: word.text, strip: next === 'tag-' });
    else cmd.words.push(word);
    word = null;
    next = null;
  };
  const endCommand = () => {
    endWord();
    if (cmd.words.length || cmd.targets.length) commands.push(cmd);
    cmd = { words: [], targets: [] };
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      if (src[i + 1] !== '\n') add(src[i + 1] ?? '');
      i += 2;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) throw new Error('open quote');
      add(src.slice(i + 1, end));
      word.quoted = true;
      i = end + 1;
    } else if (c === '"') {
      add('');
      word.quoted = true;
      i = doubleQuoted(src, i + 1, add);
    } else if (c === '$') {
      i = dollar(src, i, add, false);
    } else if (c === '`') {
      add('', false);
      i = backquoted(src, i + 1);
    } else if (c === '#' && word === null) {
      while (i < src.length && src[i] !== '\n') i += 1;
    } else if (c === '\n') {
      endCommand();
      i = hereDocuments(src, i + 1, docs);
      docs = [];
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      i += 1;
    } else if (';&|()'.includes(c)) {
      endCommand();
      i += 1;
    } else if (c === '<' || c === '>') {
      if (word && word.known && !word.quoted && /^\d+$/.test(word.text)) word = null;
      else endWord();
      let op = c;
      i += 1;
      while (i < src.length && '<>&|'.includes(src[i]) && op.length < 3) op += src[i++];
      if (op === '<<' && src[i] === '-') {
        op = '<<-';
        i += 1;
      }
      next = op === '<<' ? 'tag' : op === '<<-' ? 'tag-' : 'target';
    } else {
      add(c);
      i += 1;
    }
  }
  endCommand();
  return commands;
}

/** Reads a double-quoted part from i, just past its opening quote; returns the index past its close. */
function doubleQuoted(src, i, add) {
  while (i < src.length) {
    const c = src[i];
    if (c === '"') return i + 1;
    if (c === '\\') {
      const n = src[i + 1];
      if (n === '\n') {
        /* a line join */
      } else if (n !== undefined && '"\\$`'.includes(n)) add(n);
      else add(`\\${n ?? ''}`);
      i += 2;
    } else if (c === '$') {
      i = dollar(src, i, add, true);
    } else if (c === '`') {
      add('', false);
      i = backquoted(src, i + 1);
    } else {
      add(c);
      i += 1;
    }
  }
  throw new Error('open quote');
}

function backquoted(src, i) {
  while (i < src.length && src[i] !== '`') i += src[i] === '\\' ? 2 : 1;
  if (i >= src.length) throw new Error('open quote');
  return i + 1;
}

const CAT_HEREDOC = /\$\(\s*cat\s+<<(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([A-Za-z_][A-Za-z0-9_]*))[ \t]*\n/y;
const ANSI_C = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };

/** Reads what a `$` at i starts; returns the index past it. */
function dollar(src, i, add, inDouble) {
  const n = src[i + 1];
  if (n === '(') {
    CAT_HEREDOC.lastIndex = i;
    const m = CAT_HEREDOC.exec(src);
    if (m && src[i + 2] !== '(') {
      const tag = m[2] ?? m[3] ?? m[5];
      const lines = [];
      let at = CAT_HEREDOC.lastIndex;
      for (;;) {
        if (at > src.length) throw new Error('open here-document');
        const eol = src.indexOf('\n', at);
        const line = src.slice(at, eol < 0 ? src.length : eol);
        at = eol < 0 ? src.length + 1 : eol + 1;
        if ((m[1] ? line.replace(/^\t+/, '') : line) === tag) break;
        lines.push(m[1] ? line.replace(/^\t+/, '') : line);
      }
      const close = /^\s*\)/.exec(src.slice(Math.min(at, src.length)));
      if (close) {
        const body = lines.join('\n');
        // An unquoted tag expands the body, and an unquoted substitution splits it into words.
        const literal = m[5] === undefined || m[4] === '\\' || !/[$`\\]/.test(body);
        add(body, literal && inDouble);
        return Math.min(at, src.length) + close[0].length;
      }
    }
    add('', false);
    return closingParen(src, i + 2);
  }
  if (n === '{') {
    add('', false);
    const end = src.indexOf('}', i + 2);
    if (end < 0) throw new Error('open expansion');
    return end + 1;
  }
  if (n === "'" && !inDouble) {
    let j = i + 2;
    for (; j < src.length && src[j] !== "'"; j += 1) {
      if (src[j] === '\\' && j + 1 < src.length) {
        j += 1;
        add(ANSI_C[src[j]] ?? `\\${src[j]}`);
      } else add(src[j]);
    }
    if (j >= src.length) throw new Error('open quote');
    return j + 1;
  }
  if (n === '"' && !inDouble) return doubleQuoted(src, i + 2, add);
  const name = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(src.slice(i + 1));
  if (name) {
    add('', false);
    return i + 1 + name[0].length;
  }
  add('$');
  return i + 1;
}

/** The index past the `)` that closes a substitution whose text starts at i. */
function closingParen(src, i) {
  let depth = 1;
  let docs = [];
  let tag = false;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') i += 2;
    else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) throw new Error('open quote');
      i = end + 1;
    } else if (c === '"') {
      i = doubleQuoted(src, i + 1, () => {});
    } else if (c === '`') i = backquoted(src, i + 1);
    else if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      const m = /^<<(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([^\s;&|()<>]+))/.exec(src.slice(i));
      if (m) {
        docs.push({ tag: m[2] ?? m[3] ?? m[4], strip: m[1] === '-' });
        tag = true;
        i += m[0].length;
      } else i += 2;
    } else if (c === '\n') {
      i = hereDocuments(src, i + 1, docs);
      docs = [];
      tag = false;
    } else if (c === '(') {
      depth += 1;
      i += 1;
    } else if (c === ')') {
      depth -= 1;
      i += 1;
      if (depth === 0) return i;
    } else i += 1;
  }
  throw new Error(tag ? 'open here-document' : 'open substitution');
}

/** Skips the bodies of the here-documents whose tags a line just named; returns the index after them. */
function hereDocuments(src, i, docs) {
  for (const doc of docs) {
    for (;;) {
      if (i >= src.length) throw new Error('open here-document');
      const eol = src.indexOf('\n', i);
      const line = src.slice(i, eol < 0 ? src.length : eol);
      i = eol < 0 ? src.length : eol + 1;
      if ((doc.strip ? line.replace(/^\t+/, '') : line) === doc.tag) break;
    }
  }
  return i;
}

const CARD_PROGRAM = 'infinitary-card-axi';
// Programs that run the next word as the command, so `env X=1 infinitary-card-axi emit` is a card.
const WRAPPERS = new Set(['env', 'command', 'exec', 'nohup', 'time', 'builtin']);
// Shell words that may lead a command, such as `if` or `{`, and are not its program.
const KEYWORDS = new Set(['{', '}', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until']);
// The boolean flags of each verb, from `infinitary-card-axi <verb> --help --full`. A boolean takes
// an optional true or false, so any other word after it is not its value.
const BOOLEANS = {
  emit: ['holds-place', 'answering', 'interim', 'asking', 'design-only', 'continues', 'browser-sign-in'],
  reply: ['interim', 'signs-off'],
};
// The fields this hook reads, by verb, and the flag that gives each from a file (read from the
// shell's folder, as the app reads --<field>-file and --input).
const FIELDS = {
  emit: { title: '--title-file', body: null, body_file: null, reply: '--reply-file' },
  reply: { text: '--text-file' },
};
const isAssignment = (w) => w.known && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text);
const programName = (text) => text.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|ps1)$/i, '');

/**
 * Each card call in a shell line, as the fields Infinitary's card command would read from it
 * ({ title, body, body_file, reply, text }, or a field left out when its value is not known), read
 * the way the app's command parser reads flags: a lone argument is the title, --flag=value and
 * --flag value, underscores as dashes, --input as one JSON object (inline, @file or a path) whose
 * fields the flags beside it replace. A call the app would refuse (an unknown verb, a repeated
 * field, a value missing, --help) shows no card and is left out.
 */
export function cardCalls(line, cwd, readFile) {
  const commands = shellCommands(line);
  const calls = [];
  let moved = false;
  for (const [index, { words }] of commands.entries()) {
    let k = 0;
    for (;;) {
      while (k < words.length && isAssignment(words[k])) k += 1;
      if (k < words.length && words[k].known && KEYWORDS.has(words[k].text) && !words[k].quoted) {
        k += 1;
        continue;
      }
      if (k < words.length && words[k].known && WRAPPERS.has(words[k].text)) {
        k += 1;
        while (k < words.length && words[k].text.startsWith('-')) k += 1;
        continue;
      }
      break;
    }
    const program = words[k];
    if (program && program.known && /^(cd|pushd|popd)$/.test(program.text)) moved = true;
    if (!program || !program.known || programName(program.text) !== CARD_PROGRAM) continue;
    const verb = words[k + 1]?.known ? words[k + 1].text : '';
    if (!Object.hasOwn(FIELDS, verb)) continue;
    // Words of the line's other commands and every redirection: a file named there may be
    // written by the line before the card is sent, so it is not read now.
    const elsewhere = new Set();
    for (const [j, other] of commands.entries()) {
      for (const w of other.targets) elsewhere.add(w.text);
      if (j !== index) for (const w of other.words) elsewhere.add(w.text);
    }
    const call = cardCall(verb, words.slice(k + 2), { cwd, readFile, moved, elsewhere });
    if (call) calls.push(call);
  }
  return calls;
}

function cardCall(verb, args, { cwd, readFile, moved, elsewhere }) {
  const booleans = new Set(BOOLEANS[verb].flatMap((b) => [`--${b}`, `--no-${b}`]));
  const flags = new Map();
  const positional = [];
  for (let k = 0; k < args.length; k += 1) {
    const w = args[k];
    if (w.text === '--') {
      positional.push(...args.slice(k + 1));
      break;
    }
    if (!w.text.startsWith('-')) {
      positional.push(w);
      continue;
    }
    const eq = w.text.startsWith('--') ? w.text.indexOf('=') : -1;
    const name = (eq > 2 ? w.text.slice(0, eq) : w.text).replace(/^(--?)(.*)$/, (m, dashes, rest) => dashes + rest.replaceAll('_', '-'));
    if (name === '--help') return null;
    const value = eq > 2 ? { text: w.text.slice(eq + 1), known: w.known } : undefined;
    if (booleans.has(name)) {
      if (!value && /^(true|false)$/.test(args[k + 1]?.text ?? '')) k += 1;
      continue;
    }
    const given = value ?? args[++k];
    if (!given || (!value && given.text.startsWith('--'))) return null;
    if (flags.has(name)) {
      if (isFieldFlag(verb, name)) return null;
      continue;
    }
    flags.set(name, given);
  }
  const fileOf = (w) => {
    // A path the shell computes, one read after an earlier cd moved the folder, or one the line
    // names elsewhere is not read.
    if (!w.known || elsewhere.has(w.text) || elsewhere.has(path.basename(w.text))) return undefined;
    if (!path.isAbsolute(w.text) && (moved || typeof cwd !== 'string')) return undefined;
    try {
      return readFile(path.resolve(typeof cwd === 'string' ? cwd : '/', w.text));
    } catch {
      return undefined;
    }
  };
  const fields = {};
  const input = flags.get('--input');
  if (input) {
    const inline = /^\s*[{[]/.test(input.text);
    const text = !input.known ? undefined : inline ? input.text : fileOf({ ...input, text: input.text.replace(/^@/, '') });
    let parsed;
    try {
      parsed = text === undefined ? undefined : JSON.parse(text);
    } catch {
      return null;
    }
    if (parsed !== undefined && (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))) return null;
    for (const [key, v] of Object.entries(parsed ?? {})) {
      const field = Object.keys(FIELDS[verb]).find((f) => f === key || f.replaceAll('_', '-') === key);
      if (field && typeof v === 'string') fields[field] = v;
    }
  }
  if (verb === 'emit' && positional.length > 1) return null;
  if (verb === 'reply' && positional.length > 0) return null;
  for (const [field, fileFlag] of Object.entries(FIELDS[verb])) {
    const flag = `--${field.replaceAll('_', '-')}`;
    const lead = field === 'title' ? positional[0] : undefined;
    const given = [lead, flags.get(flag), fileFlag && flags.get(fileFlag)].filter(Boolean);
    if (given.length > 1) return null;
    if (!given.length) continue;
    delete fields[field];
    const [w] = given;
    const text = w === flags.get(fileFlag) ? fileOf(w) : w.known ? w.text : undefined;
    if (text !== undefined) fields[field] = text;
  }
  if (typeof fields.body_file === 'string' && fields.body === undefined) {
    const full = bodyFilePath(fields.body_file, cwd);
    const named = [fields.body_file, path.basename(fields.body_file), full].some((p) => p && elsewhere.has(p));
    if (named || full === null) delete fields.body_file;
  }
  return fields;
}

function isFieldFlag(verb, name) {
  return Object.entries(FIELDS[verb]).some(([field, fileFlag]) => name === `--${field.replaceAll('_', '-')}` || name === fileFlag) || name === '--input';
}

const CARD_TOOL = /^mcp__infinitary__(emit_card|reply)$/;
const SHELL_TOOL = /^(Bash|mcp__infinitary__app_command)$/;

/** The deny reason for one PreToolUse payload, or '' when the call may run. */
export function refusal(input, readFile = (p) => fs.readFileSync(p, 'utf8')) {
  if (!input || typeof input !== 'object') return '';
  const t = input.tool_input;
  if (!t || typeof t !== 'object') return '';
  const tool = String(input.tool_name);
  let calls;
  if (CARD_TOOL.test(tool)) calls = [t];
  else if (SHELL_TOOL.test(tool) && typeof t.command === 'string' && t.command.includes(CARD_PROGRAM)) {
    try {
      calls = cardCalls(t.command, input.cwd, readFile);
    } catch {
      return '';
    }
  } else return '';
  const found = calls
    .map((c) => faults({
      title: typeof c.title === 'string' ? c.title : '',
      reply: [c.reply, c.text].filter((x) => typeof x === 'string').join('\n'),
      body: bodyOf(c, input.cwd, readFile),
    }))
    .map((list, n) => (calls.length > 1 ? list.map((f) => `Card ${n + 1} of ${calls.length}: ${f}`) : list))
    .flat();
  if (!found.length) return '';
  return `Card voice: not shown. Fix ${found.length > 1 ? 'these' : 'this'} and send it again.\n${found.map((f, i) => `${i + 1}. ${f}`).join('\n')}`;
}


// Read the hook payload without waiting for end-of-input (some sessions hand the hook a stdin
// that never closes; see git-guard.mjs). Allow the call if no payload arrives in 2 seconds.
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
