#!/usr/bin/env node
// card-voice - a Claude Code PreToolUse hook on Infinitary's emit_card and reply tools that
// refuses a card whose words break the writing rules, and names each fault and its fix. Installed
// by ai-workstation-setup (claude-code module, CLAUDE_CARD_VOICE, off unless you say yes) into
// ~/.claude/hooks. Once the person has pressed Turn on for it under Settings, General, Hooks in Infinitary, the app
// runs it before each crewmate call it covers, on every model; until then it does nothing.
//
// Why a hook and not a rule: the rules sat among dozens of directions and used judgment words
// ("minimal", "plain"), and nothing checked a card before it showed. A hook is enforced, and the
// limits below are numbers.
//
// Read from tool_input: body, or the file named by body_file, plus title, reply and (reply tool)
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
// A card with no body (a prepared change story) has no body to check. It never denies on its own
// errors: an unreadable payload, an unreadable body file or a late payload allows the call.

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

/** Body text of the card: the body, else the file named by body_file, else null. */
function bodyOf(input, cwd, readFile) {
  if (typeof input.body === 'string') return input.body;
  if (typeof input.body_file !== 'string' || !input.body_file) return null;
  const file = input.body_file;
  try {
    if (path.isAbsolute(file)) return readFile(file);
    // Infinitary reads a relative body_file only from the task's own card body folder. The task's
    // working copy is <data>/worktrees/<id> and that folder is <data>/crewmates/<id>/card-bodies.
    if (typeof cwd !== 'string' || path.basename(path.dirname(cwd)) !== 'worktrees') return null;
    const folder = path.join(path.dirname(path.dirname(cwd)), 'crewmates', path.basename(cwd), 'card-bodies');
    const full = path.resolve(folder, file);
    if (path.relative(folder, full).startsWith('..')) return null;
    return readFile(full);
  } catch {
    return null;
  }
}

/** The deny reason for one PreToolUse payload, or '' when the call may run. */
export function refusal(input, readFile = (p) => fs.readFileSync(p, 'utf8')) {
  if (!input || !/^mcp__infinitary__(emit_card|reply)$/.test(String(input.tool_name))) return '';
  const t = input.tool_input;
  if (!t || typeof t !== 'object') return '';
  const found = faults({
    title: typeof t.title === 'string' ? t.title : '',
    reply: [t.reply, t.text].filter((x) => typeof x === 'string').join('\n'),
    body: bodyOf(t, input.cwd, readFile),
  });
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
