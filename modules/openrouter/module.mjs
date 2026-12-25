import fs from 'node:fs';
import path from 'node:path';
import { Skip } from '../../lib/context.mjs';

// One OpenRouter key and one decision model you choose for the tools that can reach a model
// through OpenRouter by their own documented settings. The key is taken from OPENROUTER_API_KEY or
// pasted on the last screen and stored only in a local env file (mode 600), outside this clone. Tools are
// wired only through settings they document; where a tool offers none, it is named, not patched.
// See docs/openrouter.md.

const NAME = 'openrouter';

// Ids confirmed on OpenRouter's live model list on 2026-11-06. There is no default: the person picks.
export const MODEL_CHOICES = [
  { value: 'typesafe/jev-1.13', label: 'typesafe/jev-1.13 (Jev, TypeSafe fast structured decision model)' },
  { value: 'anthropic/claude-haiku-5.5', label: 'anthropic/claude-haiku-5.5 (Claude Haiku 5.5)' },
  { value: 'google/gemini-3.8-flash', label: 'google/gemini-3.8-flash (Gemini 3.8 Flash)' },
];
// A versioned id is owner/name with a number in the name. Moving aliases such as "-latest" do not match.
export const MODEL_ID = /^[a-z0-9][\w.-]*\/(?=[^/]*\d)[\w.:-]+$/i;

export function keyFile(ctx) {
  return path.join(ctx.home, '.config', 'ai-workstation-setup', NAME, '.env');
}

// Replace or add a KEY=value line for each entry, keeping every other line of the file.
export function withEnv(text, entries) {
  const lines = String(text || '').split('\n').filter((l, i, all) => !(i === all.length - 1 && l === ''));
  for (const [name, value] of Object.entries(entries)) {
    const line = `${name}=${value}`;
    const i = lines.findIndex((l) => new RegExp(`^\\s*${name}=`).test(l));
    if (i >= 0) lines[i] = line;
    else lines.push(line);
  }
  return `${lines.join('\n')}\n`;
}

export function withKey(text, key) {
  return withEnv(text, { OPENROUTER_API_KEY: key });
}

function storeKey(ctx, file, current, key) {
  const next = withKey(current, key);
  if (current === next) return ctx.ok(`${file} already holds this key`);
  if (ctx.dryRun) return ctx.say(`  ~ would store the key in ${file} (mode 600)`);
  ctx.backup(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  ctx.ok(`stored the key in ${file} (mode 600)`);
}

export default {
  name: NAME,
  title: 'OpenRouter key (optional)',
  description: 'Opt-in: one OpenRouter key and a decision model you pick (Jev is one choice) for the tools that support it, kept in a local env file',
  // Before voice-mode, which reads the key file and model from these answers.
  order: 85,
  group: 'tools',
  summary: 'one OpenRouter key for the tools that use it',
  platforms: ['linux', 'macos', 'wsl', 'windows'],
  default: false,
  questions: [
    {
      key: 'OPENROUTER_API_KEY',
      type: 'secret',
      env: 'OPENROUTER_API_KEY',
      message: 'OpenRouter API key from https://openrouter.ai/settings/keys (empty to add it to the key file later)',
    },
    {
      key: 'OPENROUTER_MODEL',
      type: 'choice',
      message: 'Decision model on OpenRouter for tools that ask one (voice mode actions). There is no default.',
      choices: MODEL_CHOICES,
      custom: MODEL_ID,
      customLabel: 'Another model (you type its versioned id)',
      customPrompt: 'Versioned model id, as on openrouter.ai/models',
      customHint: 'a versioned OpenRouter model id such as typesafe/jev-1.13, not a moving alias',
      allowEmpty: true,
      default: '',
      alwaysAsk: true,
    },
  ],

  async install(ctx) {
    const file = keyFile(ctx);
    await ctx.step('key file', async () => {
      const key = ctx.get('OPENROUTER_API_KEY');
      const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (key) return storeKey(ctx, file, current, key);
      if (/^\s*OPENROUTER_API_KEY=\S/m.test(current || '')) return ctx.ok(`${file} already holds a key; left as it is`);
      if (current === null) await ctx.writeFile(file, 'OPENROUTER_API_KEY=\n', { mode: 0o600 });
      ctx.keyAtEnd({
        name: 'OpenRouter',
        label: 'OpenRouter key (on openrouter.ai: Keys)',
        apply: (v) => storeKey(ctx, file, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, v),
        todo: `put your OpenRouter key in ${file} (mode 600; never commit it or paste it in chat)`,
      });
    });

    const model = ctx.get('OPENROUTER_MODEL');
    if (!model) {
      ctx.todo('choose an OpenRouter model: set OPENROUTER_MODEL (for example typesafe/jev-1.13 for Jev, or any versioned id from openrouter.ai/models) and rerun with --modules openrouter');
    }

    await ctx.step('tools', () => {
      const voice = (ctx.values.MODULES || []).includes('voice-mode');
      ctx.info(
        voice && model
          ? `voice mode reads this key file and uses ${model} for its actions`
          : voice
            ? 'voice mode reads this key file for its actions and keeps its own model setting until you choose an OpenRouter model'
            : 'voice mode, when you install it, reads this key file for its actions',
      );
      ctx.info('compact-adviser calls TypeSafe directly and documents no OpenRouter setting; it uses TYPESAFE_API_KEY (see docs/openrouter.md)');
    });
  },
};
