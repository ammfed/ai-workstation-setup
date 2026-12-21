import fs from 'node:fs';
import path from 'node:path';
import { Skip } from '../../lib/context.mjs';
import { versionCheck, warnPathOrder } from '../agent-clis/tools.mjs';

// Optional desktop and document tools that sit next to an agent setup. Nothing is
// selected unless you pick it.
//   docling: docs "pip install docling" (github.com/docling-project/docling); installed
//     as an isolated CLI with uv or pipx when one is available.
//   markitdown: PyPI "markitdown" (github.com/microsoft/markitdown); Office extras only,
//     installed as an isolated CLI with uv or pipx. Offline rules: see docs/markitdown-offline.md.
//   OpenWhispr: docs quickstart downloads a release (github.com/OpenWhispr/openwhispr);
//     the same app is packaged as a Homebrew cask and a winget package.
//   llama.cpp: docs/install.md (github.com/ggml-org/llama.cpp): Homebrew or winget.
//   open-guard and fontcache-guard: small Linux desktop fixes written here, no third-party code.

// Linux user-service check shared by the guards: real systemd, or a reasoned skip.
function needSystemd(ctx, what) {
  if (ctx.capture('systemctl --user show-environment') === null) {
    const hint = ctx.os === 'wsl' ? ' (in WSL, turn on systemd in /etc/wsl.conf)' : '';
    throw new Skip(`no systemd user session found${hint}; ${what}`);
  }
}

// Chrome ships its own, newer fontconfig. On some distributions it leaves links named
// "*-le64.cache-9" in the user font cache that the system fontconfig then misreads, and
// fonts go missing or turn to boxes in other apps. A path unit watches the cache and a
// one-shot service removes those links and rebuilds the cache.
const FONTCACHE_PATH = `[Unit]
Description=Watch the user font cache for links left by Chrome's bundled fontconfig (ai-workstation-setup extras)

[Path]
PathChanged=%h/.cache/fontconfig
Unit=fontcache-guard.service
TriggerLimitIntervalSec=0

[Install]
WantedBy=default.target
`;
const FONTCACHE_SERVICE = `[Unit]
Description=Remove font cache links left by Chrome's bundled fontconfig and rebuild the cache (ai-workstation-setup extras)
StartLimitIntervalSec=0

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'sleep 3; n=$$(find "%h/.cache/fontconfig" -maxdepth 1 -type l -name "*-le64.cache-9" -print -delete 2>/dev/null | wc -l); if [ "$$n" -gt 0 ]; then fc-cache >/dev/null 2>&1; echo "fontcache-guard: removed $$n links and rebuilt the font cache"; fi'
`;

async function installFontcacheGuard(ctx) {
  if (ctx.os !== 'linux') throw new Skip('a Linux desktop fix; not needed here');
  if (ctx.platform.simulated) return ctx.info('would add fontcache-guard.path and fontcache-guard.service as systemd user units');
  if (!ctx.has('fc-cache')) throw new Skip('fc-cache (fontconfig) is not installed');
  needSystemd(ctx, 'the guard runs as a user service');
  const units = path.join(ctx.home, '.config', 'systemd', 'user');
  const a = await ctx.writeFile(path.join(units, 'fontcache-guard.path'), FONTCACHE_PATH, { onConflict: 'ask' });
  const b = await ctx.writeFile(path.join(units, 'fontcache-guard.service'), FONTCACHE_SERVICE, { onConflict: 'ask' });
  const active = ctx.capture('systemctl --user is-active fontcache-guard.path') === 'active';
  if (a || b || !active) ctx.run('systemctl --user daemon-reload && systemctl --user enable --now fontcache-guard.path');
  else ctx.ok('fontcache-guard.path is enabled and watching');
  ctx.info('logs: journalctl --user -u fontcache-guard; stop it with: systemctl --user disable --now fontcache-guard.path');
}

/** An OpenWhispr AppImage in ~/.local/opt or ~/Applications, the usual homes for one; null when there is none. */
export function findOpenWhisprAppImage(home) {
  for (const dir of [path.join(home, '.local', 'opt'), path.join(home, 'Applications')]) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    const hit = names.find((n) => /^open-?whispr.*\.appimage$/i.test(n));
    if (hit) return path.join(dir, hit);
  }
  return null;
}

export function openGuardSeconds(text) {
  const n = Number(String(text ?? '').trim());
  if (!Number.isInteger(n) || n < 1 || n > 60) throw new Error(`OPEN_GUARD_SECONDS: "${text}" should be a whole number of seconds from 1 to 60`);
  return n;
}

async function installOpenGuard(ctx) {
  if (ctx.os !== 'linux') throw new Skip('wraps the Linux desktop xdg-open; not needed here');
  const seconds = openGuardSeconds(ctx.get('OPEN_GUARD_SECONDS'));
  const target = ctx.path('~/.local/bin/xdg-open');
  await ctx.writeFile(target, ctx.template('desktop/xdg-open.sh', { WINDOW_SECONDS: seconds }), { onConflict: 'ask', mode: 0o755 });
  warnPathOrder(ctx, target, 'xdg-open');
  ctx.info('repeats it dropped are logged in ~/.local/state/xdg-open-guard.log; delete ~/.local/bin/xdg-open to remove it');
}

// Pinned version with the Word, PowerPoint and Excel extras only. No pdf, audio,
// az-doc-intel or az-content-understanding extra and no plugin: they reach outside services.
export const MARKITDOWN_SPEC = 'markitdown[docx,pptx,xlsx]==0.1.9';

export function installMarkitdown(ctx) {
  return ctx.ensureTool({
    name: 'markitdown',
    install: {
      default: (c) => {
        if (c.dryRun && c.platform.simulated) return c.run(`uv tool install '${MARKITDOWN_SPEC}'   (or pipx install '${MARKITDOWN_SPEC}')`);
        if (c.has('uv')) return c.run(`uv tool install '${MARKITDOWN_SPEC}'`);
        if (c.has('pipx')) return c.run(`pipx install '${MARKITDOWN_SPEC}'`);
        throw new Skip(`needs uv or pipx for an isolated install; or run \`pip install '${MARKITDOWN_SPEC}'\` yourself`);
      },
    },
    pathHints: ['~/.local/bin'],
    check: versionCheck('markitdown'),
  });
}

const EXTRAS = [
  {
    value: 'docling',
    label: 'docling - turns PDFs, Word, PowerPoint and HTML files into clean markdown agents can read',
    async install(ctx) {
      return ctx.ensureTool({
        name: 'docling',
        install: {
          default: (c) => {
            if (c.dryRun && c.platform.simulated) return c.run('uv tool install docling   (or pipx install docling)');
            if (c.has('uv')) return c.run('uv tool install docling');
            if (c.has('pipx')) return c.run('pipx install docling');
            throw new Skip('needs uv or pipx for an isolated install; or run `pip install docling` yourself');
          },
        },
        pathHints: ['~/.local/bin'],
        // The first run after install compiles docling's whole dependency tree: about 19s cold, 8.5s warm.
        check: { ...versionCheck('docling'), timeoutMs: 180_000 },
      });
    },
  },
  {
    value: 'markitdown',
    label: 'markitdown - a light, offline converter from Word, PowerPoint and Excel files to markdown (no PDF, no outside services)',
    install: installMarkitdown,
  },
  {
    value: 'openwhispr',
    label: 'openwhispr - desktop voice dictation: speak, and the text appears where your cursor is',
    // No check: see the list next to versionCheck in modules/agent-clis/tools.mjs.
    async install(ctx) {
      if (ctx.os === 'wsl') throw new Skip('a desktop app; install it on the Windows side (winget install --id OpenWhispr.OpenWhispr -e)');
      if (ctx.os === 'macos') {
        if (fs.existsSync('/Applications/OpenWhispr.app')) return ctx.ok('OpenWhispr already installed');
        if (!ctx.dryRun && !ctx.has('brew')) throw new Skip('needs Homebrew; or download it from https://github.com/OpenWhispr/openwhispr/releases/latest');
        ctx.run('brew install --cask openwhispr');
      } else if (ctx.os === 'windows') {
        if ((ctx.capture('winget list --id OpenWhispr.OpenWhispr -e') || '').includes('OpenWhispr')) return ctx.ok('OpenWhispr already installed');
        ctx.run('winget install --id OpenWhispr.OpenWhispr -e --accept-source-agreements --accept-package-agreements');
      } else {
        if (ctx.has('openwhispr')) return ctx.ok('OpenWhispr already installed');
        const appImage = !ctx.platform.simulated && findOpenWhisprAppImage(ctx.home);
        if (appImage) return ctx.ok(`OpenWhispr already installed (${appImage})`);
        ctx.todo('install OpenWhispr from https://github.com/OpenWhispr/openwhispr/releases/latest (.deb, .rpm, or an .AppImage kept in ~/.local/opt or ~/Applications so a rerun finds it); then turn on its launch-at-login setting if you want it ready at login (it starts hidden in the tray)');
        return;
      }
      ctx.todo('open OpenWhispr once: pick cloud, your own key, or a local model, and allow the microphone; to have it ready at login, turn on its launch-at-login setting (it starts hidden in the tray)');
    },
  },
  {
    value: 'llama-cpp',
    label: 'llama-cpp - run open models locally (llama-cli, llama-server); Homebrew on macOS and Linux, winget on Windows',
    // github.com/ggml-org/llama.cpp docs/install.md: Homebrew (macOS, Linux), winget (Windows).
    install(ctx) {
      return ctx.ensureTool({
        name: 'llama.cpp',
        bin: 'llama-cli',
        install: {
          windows: 'winget install llama.cpp --accept-source-agreements --accept-package-agreements',
          default: (c) => {
            if (!c.dryRun && !c.has('brew')) throw new Skip('needs Homebrew (brew.sh); or take a prebuilt release from https://github.com/ggml-org/llama.cpp/releases');
            c.run('brew install llama.cpp');
          },
        },
        check: { about: 'reports its version', cmd: 'llama-cli --version', expect: /version: \S+/ },
      });
    },
  },
  {
    value: 'open-guard',
    label: 'open-guard - Linux: opens the same link at most once every few seconds, so one click never becomes a pile of duplicate tabs',
    install: installOpenGuard,
  },
  {
    value: 'fontcache-guard',
    label: "fontcache-guard - Linux: repairs the font cache when Chrome's bundled fontconfig leaves links that make fonts vanish in other apps",
    install: installFontcacheGuard,
  },
];

export default {
  name: 'extras',
  title: 'Extra tools',
  description: 'Optional: docling and markitdown document converters, OpenWhispr voice dictation, llama.cpp local models',
  order: 90,
  group: 'tools',
  summary: 'extra desktop tools you pick',
  platforms: ['linux', 'macos', 'wsl', 'windows'],
  requires: ['core'],
  default: false,
  questions: [
    {
      key: 'EXTRAS',
      type: 'multi',
      message: 'Extra tools to install',
      default: [],
      choices: EXTRAS,
      retired: { 'lavish-library': '' },
    },
    {
      key: 'OPEN_GUARD_SECONDS',
      type: 'text',
      message: 'Drop repeat opens of the same link within how many seconds',
      default: '5',
      when: (ctx) => ctx.get('EXTRAS').includes('open-guard'),
    },
  ],

  async install(ctx) {
    const chosen = EXTRAS.filter((e) => ctx.get('EXTRAS').includes(e.value));
    if (!chosen.length) throw new Skip('no extras selected');
    for (const e of chosen) await ctx.step(e.value, () => e.install(ctx));
  },
};
