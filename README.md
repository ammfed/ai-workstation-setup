# ai-workstation-setup

One command that sets up an AI-assisted development workstation: Claude Code and
its settings, agent-ergonomic CLIs, MCP servers, skills, the
agent-fleet workflow (Infinitary, the desktop app the template's author runs, is covered
by the optional encrypted daily backup and by restore; the installer itself sets up the upstream
[Firstmate](https://github.com/kunchenguid/firstmate) fleet supervisor, see
[docs/firstmate.md](docs/firstmate.md)), an Obsidian second brain, ClickUp, an optional
terminal theme, and your working preferences (how agents report, ask, merge and
research) as a rules file.

It is a template: it installs tools and writes starter configuration, and asks you
for everything personal (paths, preferences, tokens). It contains no one's data.

## Two ways to install

**Let your AI assistant do it.** Paste this to Claude (Claude Code, or the Code tab of the
Claude desktop app) or another assistant that can run commands:

> Set up this computer with https://github.com/ammfed/ai-workstation-setup. Follow
> docs/install-with-ai.md in that repository: show me the plan before you change anything,
> and tell me exactly when I need to click, restart, type a password or sign in.

It shows you the plan, runs the install, and tells you the few moments it needs you: an
administrator prompt and maybe a restart on Windows, your password, and signing in.
[docs/install-with-ai.md](docs/install-with-ai.md) is its guide.

**Do it yourself.** One command and a few questions: see [Quick start](#quick-start). No
assistant yet? This way also installs Claude for you.

## What's in this setup

Everything below is installed from its own official source by the module named in
brackets; nothing is vendored. Items marked optional are off until you pick them.

**Agents and their settings**
- [Claude Code](https://code.claude.com/docs) with model and effort (Opus 5.5 at medium by default, also per model), permission mode, theme, view, Remote Control and auto-compact settings, plus optional phone push notifications, feedback drafts, forced session persistence, spinner tips, skipping the bypass-permissions confirmation, and (off by default) letting agents merge pull requests without asking (claude-code); the Claude desktop app on Windows.
- Models: a map of which model and effort fits each kind of work, which the defaults follow ([docs/model-map.md](docs/model-map.md)), the model and effort picked for each task when it starts: Opus 5.5 at high effort for slides, games, look and front-end design, plans, specs, architecture, judging other work and bug hunts with an unknown cause (research that runs many steps too, as one orchestrator with cheap Haiku fetchers in parallel), Opus 5.5 at medium for routine work and pull request reviews, Fable and extra-high or max effort only when you name them, and a read-only `reader` subagent on Haiku at medium effort for reading, lookup and summaries (claude-code).
- Status line: a built-in gauges line with context, 5-hour and weekly bars and their reset times (the default, nothing extra to install), or [ccstatusline](https://github.com/sirmalloc/ccstatusline) (claude-code).
- Plugins: [diagram-design](https://github.com/cathrynlavery/diagram-design); optional [compact-adviser](https://github.com/kunchenguid/compact-adviser), which says when a session is at a safe point to compact (claude-code).
- Hooks: session-start briefings from gh-axi and chrome-devtools-axi, a one-line count of your review pages (answered, waiting) in place of lavish-axi's list of every open page, and reminders to save notes before and after a compaction, with the save point following the auto-compact window and checked on prompts and during long tool runs, and an opt-in gate that refuses tool calls past that point until the stow skill runs (claude-code, agent-clis). Three guards, off unless you say yes: a hook that refuses an Infinitary card or reply that breaks the writing rules (open text over 120 words, a sentence over 20 words, more than one question, a recommended checkbox left unticked, em dashes, arrows, internal ids, padding words) and names the fix, a hook that blocks force-push, `git reset --hard`, `git clean` and deleting a branch when an agent runs them (an ordinary push stays free), and a [gitleaks](https://github.com/gitleaks/gitleaks) secret scan before every commit on the computer, through git's global hooks folder, which still runs each repository's own hooks (claude-code).
- Skills, all installed by default except the video and image picks listed below: [kun](https://github.com/kunchenguid/kun), [vision](https://github.com/kunchenguid/vision), grilling, teach, tdd, codebase-design, to-spec, to-tickets, to-questionnaire, setup-matt-pocock-skills, triage, diagnosing-bugs and wayfinder (with its helpers domain-modeling, research and prototype) from [mattpocock/skills](https://github.com/mattpocock/skills), find-docs from [Context7](https://github.com/upstash/context7), no-mistakes (at the version of the installed no-mistakes tool; kun is pinned the same way, to a reviewed commit, with a copy of its root files in `~/.config/ai-workstation-setup/kun` that the Kun rule reads), ask-matt, matt-code-review (his code-review, renamed), improve-codebase-architecture, implement, pr and wizard from mattpocock/skills, the `emil-skills` and `pstack-skills` packs listed below (all of these pinned to reviewed commits), stow from [Firstmate](https://github.com/kunchenguid/firstmate), retro (with its helper writing-for-agents) from mattpocock/skills, which looks back at a session and suggests changes to the agent's environment ([how it sits beside stow and backpass](docs/route.md#stow-retro-and-backpass)), composio-cli, motion-designer from [dylantarre/animation-principles](https://github.com/dylantarre/animation-principles) (MIT licence; use it with a video tool such as HyperFrames to plan and review motion), workflow-playbook-6-0-b, a working method for long projects run with AI agents, which the install downloads from the public [infinitary-workflow](https://github.com/ammfed/infinitary-workflow) repository (its `skills/workflow-playbook-6-0-b` folder: phases from capturing an idea to improving the way of working, owner gates, evidence and review rules, and companion files for slides, video, film, building and stakeholder documents), with this setup adding the principle checker in its `principles/bin` folder and `stage-board.sh` beside `stage-board.md`, which opens and moves a project's GitHub board and phase issues (`--build NAME` before the command gives each of several builds in one repository its own; it needs bash, `gh` with the `project` scope, `jq` and `awk`). It also adds government-build-style, an opt-in style for government and public-sector work that loads only when you say "use the government build style", for the current project only, and shot-prompts, which writes prompts for AI video models and backs the generated-film workflow in `film.md` (skills). Only government-build-style and shot-prompts are stored in this repo. The install downloads every other skill from its upstream, the pinned packs with git and the rest with the [skills CLI](https://github.com/vercel-labs/skills), and lets the model start each one, including those published for a person to start. no-mistakes and composio-cli need their tool first; without it they are skipped with a note, and the run still succeeds. The end of the install lists the skills installed, skipped and failed; restart Claude Code so they load. To add one later, rerun `./install.sh --modules skills` and tick it, or add any public skill with `npx skills add <owner>/<repo> --skill <name> -g -a claude-code`. A rerun updates the chosen skills you already have to their latest upstream version (it asks once; `--yes` updates); pinned skills stay at their pin. An old 6.0.a playbook folder (`~/.claude/skills/workflow-playbook`) is backed up file by file and removed on the next run, and one line says so. [docs/route.md](docs/route.md) shows where each one fits in a software project.
  - `emil-skills`, from [emilkowalski/skills](https://github.com/emilkowalski/skills): ask-emil, ui-research, emil-prototype, emil-design-eng, apple-design, mobile-native, animation-vocabulary, pick-ui-library, animate, choreograph, gestures, animate-expo, break-ui, interrupt-ui, fix-layout-shift, review-animations, animation-performance, learn-taste, remove-animations, improve-animations, find-animation-opportunities, write-swift, ask-sonner.
  - `higgsfield-skills`, off by default, from [higgsfield-ai/skills](https://github.com/higgsfield-ai/skills), pinned: higgsfield-generate, higgsfield-brandkit, higgsfield-faceless-video, higgsfield-marketplace-cards, higgsfield-product-photoshoot, higgsfield-soul-id, higgsfield-video-explainer, higgsfield-websites, higgsfield-youtube-thumbnail. They need a Higgsfield account, and they tell the agent to install Higgsfield's own CLI from its main branch when it is missing.
  - `hyperframes-skills`, off by default, from [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes), pinned: hyperframes, hyperframes-cli, hyperframes-registry and media-use. The pin covers the skills, not the HyperFrames CLI: they run its newest release from npm, and need Node.js 22.19+ and FFmpeg, which this setup does not ensure.
  - `pstack-skills`, from [pstack](https://github.com/cursor/plugins/tree/main/pstack): poteto-help, poteto-mode, how, why, architect, arena, interrogate, blast-radius, benchmark-checklist, create-verification-skill, maintain-verification-skill, correct, reflect, no-prose, no-comments, in-your-own-words, reframe, unslop, technical-writing, typescript-best-practices, figure-it-out, show-me-your-work, swarm, pstack-tdd, pstack-teach, and its 24 principle skills ([listed here](docs/route.md#skills-the-workflow-playbook-adds)). It also writes a `~/.claude/rules/pstack-models.md` that runs pstack's helpers on the session's model.
- Optional other agents: [Codex](https://github.com/openai/codex), [Pi](https://github.com/earendil-works/pi), [Antigravity CLI](https://antigravity.google) (agent-clis).
- Working preferences as a short rules file every session loads (tone, decisions, priorities, safety) plus five skills that load when their work comes up (writing for others, status and away mode, review pages, running workers, models and research); one question takes the recommended set, or you go through each one, with an optional taste preset of screen taste and review habits, off by default. Also optional, off by default: tracking work in GitHub Issues the way [the Home Repo pattern](https://www.aihero.dev/the-home-repo-pattern) does, with code repos keeping their own issues and everything else in one private Home Repo that the installer fills with what it lacks (AGENTS.md with a pointer line per repo, CLAUDE.md, GLOSSARY.md, the setup skill's docs/agents files, and on yes the private GitHub repo and its triage, type and priority labels) (preferences; [guide](docs/working-preferences.md)).

**Agent fleet**
- [Infinitary](https://getinfinitary.com), the desktop app that supervises agents in their own worktrees. The installer does not install it. It adds an optional card voice hook (claude-code), includes Infinitary's data in the optional encrypted daily backup, and `restore.sh` installs it on Debian and Ubuntu ([restore guide](docs/restore.md)).
- [Firstmate](https://github.com/kunchenguid/firstmate), cloned from upstream, with its backend, harnesses, permission mode, example dispatch profiles after the [model map](docs/model-map.md), a home kept apart from the code, and one persistent second mate per domain (firstmate; [notes](docs/firstmate.md)).
- [tasks-axi](https://github.com/kunchenguid/tasks-axi) backlog, [quota-axi](https://github.com/kunchenguid/quota-axi) plan limits, [no-mistakes](https://github.com/kunchenguid/no-mistakes) validation pipeline (reviews on Opus 5.5 at medium, with design review rules for interface files), [treehouse](https://github.com/kunchenguid/treehouse) worktree pool; optional [herdr](https://github.com/ogulcancelik/herdr) workspace backend, with starter settings (theme, agents grouped by space, names on pane borders, desktop notifications), or tmux (agent-clis, firstmate).
- Optional [gnhf](https://github.com/kunchenguid/gnhf) overnight loop and [pixel-agents](https://github.com/pixel-agents-hq/pixel-agents) live office view, with its view settings and, off by default, characters named after their herdr agent (agent-clis; [guide](docs/pixel-agents.md)).
- Optional reminder for the main Firstmate session to run `/stow` once its context gets large (firstmate).
- Worker and second-mate sessions named after their task instead of "Firstmate operational input" (firstmate).
- A standing weekly improvement item in each Firstmate backlog, held until each Monday, with no timer (firstmate).
- Optional [backpass](https://github.com/kunchenguid/backpass) behind a privacy gate (backpass). The gate skips a whole project when any of its sessions holds a word from your denylist, so with a word that every session holds it never runs; leave its schedule off (`BACKPASS_SCHEDULE=none`, which also takes away an earlier schedule) until that is not the case.

**Command-line tools for agents**
- [git](https://git-scm.com), [GitHub CLI](https://github.com/cli/cli), jq, and Node.js through nvm (core).
- [gh-axi](https://github.com/kunchenguid/gh-axi) for GitHub and [ctx7](https://github.com/upstash/context7) for current library docs (agent-clis).
- Optional [notion-axi](https://github.com/maximebrmd/notion-axi), Notion's own [ntn](https://developers.notion.com/cli/get-started/overview), [gws-axi](https://github.com/JarvusInnovations/gws-axi), Google's [Workspace CLI](https://github.com/googleworkspace/cli), [agent-device](https://github.com/callstack/agent-device) for phone, tablet and desktop app automation, [Composio](https://github.com/ComposioHQ/composio), [mermaid-ascii](https://github.com/AlexanderGrooff/mermaid-ascii), [claude-swap](https://github.com/realiti4/claude-swap) for several Claude accounts (optionally with `cswap auto` as a background service that switches accounts near a usage limit you set, or at cswap's own default), [notebooklm-mcp-cli](https://github.com/jacob-bd/notebooklm-mcp-cli), the [CLI for Microsoft 365](https://github.com/pnp/cli-microsoft365) and the [Vercel CLI](https://github.com/vercel/vercel) (agent-clis).
- Optional MCP servers: Context7, [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp), TickTick's official server, and [REA](https://github.com/morluto/rea) for reverse engineering shipped apps, binaries, packages and web pages, with its skill (mcp-servers).

**Browser and review**
- [chrome-devtools-axi](https://github.com/kunchenguid/chrome-devtools-axi) and `research-browser`, a visible Chrome with its own profile and debugging port that belongs to your agents (agent-clis).
- [lavish-axi](https://github.com/kunchenguid/lavish-axi) review pages that never open tabs on their own, a one-decision-at-a-time card page template, and a hide tray for marking what to remove: pick parts of a prototype, slide or doc page, see them go faint, and send the list to the agent, plus a comment-card template for pages shared with invited colleagues as private Claude artifacts (agent-clis, preferences; [review pages](docs/review-pages.md)).
- By hand, if you want it: the [Claude in Chrome](https://code.claude.com/docs/en/chrome) extension for your own browser, claude.ai connectors (such as Claude Docs) turned on in your claude.ai settings, and plugins from the Anthropic plugin directory (such as Refero for design references) picked with `/plugin` in Claude Code.

**Notes and tasks**
- A Markdown second brain for [Obsidian](https://obsidian.md) with templates, map, checker and ingest scripts, and [obsidian-axi](https://github.com/AndersHoffmann/obsidian-axi), a short always-loaded rules file for agents, and the Obsidian app itself; optional ranked search, quick capture, a bookmark converter, a small agent tidy-up pass (garden) and timers for housekeeping and garden (second-brain; [design](docs/second-brain.md)).
- [clickup-axi](https://github.com/JanSuthacheeva/clickup-axi) with its skill and session hook (clickup; [structure](docs/clickup-structure.md)).

**Always-on helpers (opt-in)**
- Daily sync: fast-forwards clean repos, runs the vault ingest, checks tool updates, reads ClickUp and TickTick for drift, lists review-page answers nobody collected and backlog items held past their date, and can back up your records encrypted to a private repository (daily-sync; [guide](docs/daily-sync.md), [restore](docs/restore.md)).
- Ledger: one record of what you say and decide and of every status line, a live Now page and a read-only board, and an optional task sync that keeps linked items the same across your homes, TickTick, ClickUp and your vault (ledger; [guide](docs/ledger.md)).
- Voice mode: talk with your assistant through OpenAI Realtime or Gemini Live, with desktop and browser actions chosen by a fast decision model (voice-mode; [guide](docs/voice-mode.md)).
- News digest: every few hours, new items from the feeds and pages you list, in one Markdown digest, summarised only by a model you name (news-digest; [guide](docs/news-digest.md)).
- One [OpenRouter](https://openrouter.ai) key and decision model you choose (no default; [Jev](https://openrouter.ai/typesafe/jev-1.13) is one listed choice), kept in a local env file and used where a tool documents it (openrouter; [notes](docs/openrouter.md)).

**Desktop extras (optional)**
- [docling](https://github.com/docling-project/docling) documents to Markdown, [MarkItDown](https://github.com/microsoft/markitdown) Word, PowerPoint and Excel to Markdown offline ([rules](docs/markitdown-offline.md)), [OpenWhispr](https://github.com/OpenWhispr/openwhispr) dictation, [llama.cpp](https://github.com/ggml-org/llama.cpp) for local models (extras); [WezTerm](https://wezterm.org) with a translucent theme and [JetBrainsMono Nerd Font](https://github.com/ryanoasis/nerd-fonts) (terminal); WSL with Ubuntu on Windows (wsl).
- Optional desktop fixes: a guard against duplicate browser tabs from repeated link opens, a font cache repair after Chrome, and a lavish-axi wrapper that never opens tabs (extras, agent-clis; [notes](docs/desktop-fixes.md)).

## Use it with Infinitary

[Infinitary](https://getinfinitary.com) runs the workflow itself. This setup gives your machine the rules and tools, and the [infinitary-workflow](https://github.com/ammfed/infinitary-workflow) repository gives Infinitary the workflow: its runbook, standing directions, hooks and settings checklist.

1. Download Infinitary from [getinfinitary.com](https://getinfinitary.com) and install it.
2. Install this setup with the Infinitary preset, `answers.infinitary.env`: the recommended set without Firstmate, with the four hooks the workflow asks for. The preset's `skills` module also installs the workflow playbook.

   **Linux, macOS** (and Infinitary inside WSL):

   ```sh
   git clone https://github.com/ammfed/ai-workstation-setup
   cd ai-workstation-setup
   cp answers.infinitary.env answers.env
   ./install.sh --dry-run
   ./install.sh
   ```

   **Windows** (PowerShell, with `--yes` so it does not move into WSL):

   ```powershell
   git clone https://github.com/ammfed/ai-workstation-setup
   cd ai-workstation-setup
   copy answers.infinitary.env answers.env
   powershell -ExecutionPolicy Bypass -File .\install.ps1 --dry-run --yes
   powershell -ExecutionPolicy Bypass -File .\install.ps1 --yes
   ```

   Already have an `answers.env` here? Do not copy over it; set the preset's lines in it instead.
3. Open Infinitary and tell the first mate: `Add the runbook from https://github.com/ammfed/infinitary-workflow`.
4. Then tell it: `Apply the workflow setup`.
5. In Infinitary, open Settings, General, turn the Hooks row on, then press Turn on for git-guard, helper-model-gate, context-reminder and card-voice.

The workflow repository holds no private projects. [docs/route.md](docs/route.md) shows where each skill fits in a software project.

## Quick start

```sh
git clone https://github.com/ammfed/ai-workstation-setup
cd ai-workstation-setup
```

**Linux, macOS, WSL**

```sh
./install.sh --dry-run   # see the plan, change nothing
./install.sh             # see what will be set up, Enter to go ahead, install
```

**Windows (PowerShell)** (no Git yet? download the ZIP from GitHub and unpack it)

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

It asks one question. **Linux inside Windows** (recommended) asks which Windows apps to
add (Enter keeps the Claude desktop app, Chrome, Obsidian, WezTerm and its font), installs
them with winget, checks the Windows version and virtualization, installs WSL and Ubuntu the
way Microsoft documents it (`wsl --install`), carries on by itself after a restart if Windows
needs one, switches on systemd, and then runs the whole setup inside Ubuntu, Firstmate
included. **Windows only** installs Claude Code (command line and desktop app) and every
module that runs on Windows. Either way, every dependency is installed without asking again;
Windows asks once to allow the WSL install, and Ubuntu asks for your new Linux password.
What runs inside WSL, what runs on Windows, and how the two sides connect (links, review
pages, the vault, the browser tools, systemd, PATH, DNS, GPU) is in
[docs/windows-wsl.md](docs/windows-wsl.md).

The only prerequisite is Node.js 20+; when it is missing the entry script installs it
without asking (per-user with nvm on Linux/macOS, with winget on Windows), saying so in two
plain lines at a terminal. Before anything is installed,
the setup shows one short screen: what you get, in a few plain lines, starting from the
recommended picks (`./install.sh --list` shows them as `default: yes`). Press Enter to start:
every question then takes its recommended answer. On Linux (and Linux inside Windows) your
computer password is asked once, just before the install starts, and kept fresh until the
end, so nothing stops halfway to ask for it again. Type `c` to choose for yourself: you
tick the parts you want in a plain list, the recommended ones first and "More you can add"
below (the arrow keys move, Space ticks or unticks, Enter goes on). Then "Keep the
recommended settings for what you picked?": Enter keeps them, so nothing more is asked
(except which outside connections, when you ticked those), and `d` asks every question of
the picked parts up front (in a list, Space ticks; typed numbers tick or untick those items;
the CLI list starts with the tools already on your machine ticked). Your saved answers always win over
the recommended ones. With `--yes` the lines still print and the install goes ahead. At a
terminal no sign-in or key interrupts the install: they all wait for one screen at the end,
where Claude's sign-in opens your browser and any key a picked part needs (ClickUp,
OpenRouter, Context7) is pasted hidden, or left for later with Enter. GitHub and Context7 are listed there under "Later,
when you want them" (pick them under `c` to sign in at the end of the first run); running
the setup again offers them. While it installs, a terminal shows one line per group with a
word for its state (done, now, did not work) and nothing to answer, except whether to replace
a file you changed yourself (a backup is kept); the step-by-step detail
and command output go to `setup-notes.md` in your home folder (a dry run writes it to a
temporary folder and names it). At a terminal the last screen says "All set! Claude is
ready." and how to start it, or "Nearly all set." naming what did not work; the summary and
what is left for you go into `setup-notes.md`, worded so Claude can read it and help you
finish. With `--yes` the install ends with a printed summary of what was done, skipped,
failed, and what is left for you (every sign-in is listed there). When a tool
lands in a folder your shell does not have on PATH yet (such as `~/.local/bin`), the setup
adds one PATH line to your shell profile, so a new terminal finds it.

Re-running is safe: installed tools are detected and skipped (tools that can prove
they work without a sign-in are also given a quick real check), config edits only
happen when something differs, and a changed file you own is never replaced
without asking (a timestamped `.bak-*` copy is kept when it is, in one folder,
`~/.config/ai-workstation-setup/backups/`, never beside the file: Claude Code reads every
file in a skill folder, and a search of the skills or rules folders must not find old
wording. The last three copies of each file are kept). With `--yes`, and at a
terminal while the install runs, a
script or file the setup shipped is refreshed without asking when your copy is an older version it
shipped (known from a hash list in `~/.config/ai-workstation-setup/shipped.json` and
from this clone's git history); a copy you edited is left alone under `--yes` and asked
about at a terminal. A file that an older
version of this setup built in code rather than from a template, such as the working
preferences files, refreshes this way only after one interactive install run has
recorded it. Your answers are
saved to `answers.env` (gitignored), so a re-run keeps them. At a terminal a re-run opens
with "Welcome back! Your earlier choices are kept.", says how many new settings take their
recommended answers, and Enter updates (type `c` to change your picks, then `d` to answer the new
questions yourself).

## Getting updates

### Update an existing install

1. `./update.sh` (Windows: `.\update.ps1`). It moves your clone forward to the latest
   template, like a `git pull` that refuses when your clone has local changes.
2. `./install.sh --dry-run`, then `./install.sh` (Windows: `.\install.ps1`). Add `--yes` to
   take the default for every new question.
3. Restart Claude Code, so the new skills, hooks and settings load.

What the rerun does:

- It reuses your answers in `answers.env`. New questions take their recommended answer when
  you press Enter (or run with `--yes`); type `c` to answer them yourself.
- It installs the skills that are new since your last run, and updates the skills you have to
  their latest upstream version (it asks once, `--yes` updates, and an update replaces local
  edits to those skills). A skill you removed from `SKILLS` in `answers.env` stays off.
- It replaces a file it wrote earlier (a hook, the status line, the reader subagent, a
  bundled skill) with the new version, and keeps the old one as `<file>.bak-<time>` in that backups folder. A file
  you edited is left untouched with a note; at a terminal it asks first, and no is the default.
  The exception is a JSON file with an overlay `merge` (see `docs/full-workflow.md`): the merge is laid over
  it as it is, your other keys stay, and a backup is kept.
- It edits only its own keys in Claude Code's `settings.json`, from your answers, and keeps
  your other settings.
- A new module is not switched on for you: the installer lists it, and you add it to
  `MODULES` in `answers.env`.

To bring only the Claude Code part of an existing machine up to the template (hooks, status
line, reader subagent, hook registrations, missing default tools, and the default model and
effort where you have not set them) without a full re-run, run
`scripts/apply-to-machine.sh --dry-run`, then `scripts/apply-to-machine.sh` (Linux, macOS,
WSL). It keeps every other setting, asks y/N before it replaces a file you edited, changes
your status line or installs a tool, keeps one backup set per run, and `--undo` restores the
latest set. It is the way to update a settings file you protect from agent edits.

`update` fast-forwards your clone (or fork) to the template's latest version and never
touches your answers or other gitignored files. If your clone has local changes or has
diverged, it stops, explains, and changes nothing. See
[how to get updates without losing your setup](docs/updating.md).

You do not have to remember to look: at the start of a Claude Code session, at most once a
day, a hook checks the template and shows one line such as
`ai-workstation-setup: 4 updates available. Run ./update.sh, then ./install.sh (in ~/ai-workstation-setup).`
It shows nothing when you are up to date or offline. Turn it off with
`CLAUDE_UPDATE_REMINDER=no` in `answers.env` (then re-run the installer), or silence it with
the environment variable `AI_WORKSTATION_SETUP_NO_UPDATE_CHECK=1`.

Versions are dates. Every merge to main gets a tag such as `2026.12.12` (a second merge that
day is `2026.12.12.2`) and a line in [CHANGELOG.md](CHANGELOG.md), written by CI. Each real
install records the version it installed in `~/.config/ai-workstation-setup/installed.json`,
and with the daily-sync module the session-start check shows a line such as
`setup: machine 2026.12.08 < GitHub 2026.12.12 (2 behind)` ([details](docs/daily-sync.md#version-lines)).

## Modules

| Module | What it sets up | Linux | macOS | WSL | Windows |
| --- | --- | :-: | :-: | :-: | :-: |
| `core` | git, Node.js check, GitHub CLI (and sign-in), jq; inside WSL also the checks and bridges in [docs/windows-wsl.md](docs/windows-wsl.md) (clone location, Windows programs on PATH, systemd, line endings, links opening in Windows, DNS, memory, GPU) | ✓ | ✓ | ✓ | ✓ |
| `claude-code` | Claude Code (and the Claude desktop app on Windows); model (Opus by default, including the 1M-context Opus), effort (medium by default, also per model, Opus 5.5 at medium), a read-only `reader` subagent on Haiku, permission mode, theme, thinking summaries, Remote Control, view, auto-compact, push notifications, feedback drafts, session persistence, spinner tips, the bypass-permissions confirmation, an opt-in rule letting agents merge pull requests; usage-gauges (default) or ccstatusline status line; diagram-design and optional compact-adviser plugins; context and after-compaction reminders; an opt-in stow gate that stops tool calls until the agent saves its notes; a helper model gate that refuses to start a helper with no model named, on the call or in its agent definition; three guards that are off unless you say yes: a card voice guard that refuses an Infinitary card or reply over the writing limits, a git guard that blocks force-push, `git reset --hard`, `git clean` and deleting a branch, and a [gitleaks](https://github.com/gitleaks/gitleaks) secret scan before every commit through git's global hooks folder; a once-a-day reminder when the template has updates | ✓ | ✓ | ✓ | ✓ |
| `agent-clis` | gh-axi, chrome-devtools-axi, lavish-axi, tasks-axi, quota-axi, ctx7, no-mistakes (with its Claude review model, Opus 5.5 at medium, and design review rules for interface files), treehouse; optional notion-axi, ntn, gws-axi, Google Workspace CLI, agent-device, herdr (starter settings), Codex, Pi, Antigravity, claude-swap (optional `cswap auto` service), notebooklm-mcp-cli, CLI for Microsoft 365, Vercel CLI, Composio (not native Windows), mermaid-ascii, pixel-agents (view settings; optional office names), gnhf; session hooks; `research-browser` launcher and optional lavish-axi no-open wrapper (not native Windows); inside WSL, Google Chrome for Linux for the browser tools | ✓ | ✓ | ✓ | ✓ |
| `mcp-servers` | Optional context7, chrome-devtools, TickTick and REA (with its reverse-engineer-anything skill) MCP servers for Claude Code | ✓ | ✓ | ✓ | ✓ |
| `skills` | Claude Code skills, downloaded at install, all by default except higgsfield-skills (needs a Higgsfield account) and hyperframes-skills: kun, vision, grilling, teach, tdd, codebase-design, to-spec, to-tickets, to-questionnaire, setup-matt-pocock-skills, triage, diagnosing-bugs, wayfinder (also installs domain-modeling, research and prototype), ask-matt, matt-code-review, improve-codebase-architecture, implement, pr, wizard, emil-skills, pstack-skills, workflow-playbook-6-0-b (downloaded from the workflow repository; also installs the opt-in government-build-style and shot-prompts), find-docs, no-mistakes, stow, retro (also installs writing-for-agents), motion-designer, composio-cli; updates installed ones | ✓ | ✓ | ✓ | ✓ |
| `backpass` | Opt-in [backpass](https://github.com/kunchenguid/backpass) behind a privacy gate: project allowlist (with the other folders that hold copies of those projects), denylist check before any model call, one pinned model, never auto-applies; optional schedule (cron), which `none` also takes away | ✓ | ✓ | ✓ | ✓ |
| `firstmate` | Upstream Firstmate clone plus its local config: an operational home apart from the code (FM_HOME, a shell default plus a pin on each standalone second mate), backend, harnesses, permission mode, backlog, example dispatch profiles ([model map](docs/model-map.md)), Herdr presentation, startup memory budget, tool update watch, optional /stow reminder for the main session, session names after each task, a standing weekly improvement backlog item; [notes](docs/firstmate.md) | ✓ | ✓ | ✓ | via `wsl` |
| `preferences` | How your agents work, as a short core rules file plus five on-demand skills: language and tone, everyday habits, reporting, decisions, review pages, fleet workflow, building, ideas, model use, research, safety; the recommended set in one answer or each question in turn; standing rules and the principle checker in Firstmate worker briefs; an optional taste preset, off by default; an optional timer that wakes the agent that made a review page you answered, off by default; optional work tracking in GitHub Issues with a private Home Repo; your own rules from a private file outside the clone; [guide](docs/working-preferences.md), [review pages](docs/review-pages.md) | ✓ | ✓ | ✓ | ✓ |
| `second-brain` | Markdown vault: life-area and fixed-type entity folders, note contract, provenance rules, eight note templates, map/checker/ingest/housekeeping scripts; optional search, capture, garden and bookmarks tools and housekeeping and garden timers (cron when no systemd user session runs); obsidian-axi wiring, a short Claude Code rules file that points agents at the vault; the Obsidian app (flatpak on Linux, Homebrew on macOS, winget on Windows, the Windows side under WSL); [design notes](docs/second-brain.md) | ✓ | ✓ | ✓ | ✓ |
| `clickup` | clickup-axi (checksum-verified release binary), skill, session hook, default list; [structure guide](docs/clickup-structure.md) | ✓ | ✓ | ✓ | ✓ |
| `extras` | Optional docling (documents to markdown), markitdown (Office files to markdown, offline), OpenWhispr (voice dictation), llama.cpp (local models; Homebrew or winget), and the Linux desktop fixes open-guard and fontcache-guard | ✓ | ✓ | app on Windows side | ✓ |
| `daily-sync` | Opt-in daily job: fast-forwards clean repos, runs the vault ingest (failing loudly on a missing raw folder), checks tool updates, reads ClickUp and TickTick for drift, lists review-page answers nobody collected and backlog items held past their date; optional encrypted daily backup of your records (Linux, macOS, WSL); model calls only for new drift; one short report, FAILED when a run fails or is missed; [guide](docs/daily-sync.md) | ✓ | ✓ | ✓ | schedule by hand |
| `voice-mode` | Opt-in speech-to-speech with your assistant: OpenAI Realtime or Gemini Live (one config line), answers from your records read-only and a live briefing of your assistant's current conversation and work (redacted), hands deeper questions and real work to your assistant and speaks the answer when it comes back, controls the PC mid-sentence via a fast decision model choosing from a fixed list (open apps, sites, folders and records; switch and arrange windows; volume, media, brightness, screenshot, lock; notes, web search, typing through ydotool, which it installs and starts on Linux; hands-free keys, shortcuts, mouse clicks and scrolling, windows, tabs and moving files by name, where a move or a delete to the trash waits for a spoken yes; pressing a named button in any window and reading the window in front aloud through the desktop's accessibility interface, with local OCR as the fallback; several steps in one sentence, done in order; never deleting for good or sending); optional browser control of a Chrome started for the assistant (click, type into a field, scroll, back, tabs, read the page; anything that sends, deletes, pays or signs in waits for a spoken yes, and password, payment and identity fields are never typed into); records looked up before anything is handed off, and a conversation that stays open until a handed-off answer is spoken; `voice-mode do` and `voice-mode say` let your assistant use the same desktop actions and voice; while a conversation runs it speaks up when something new waits on you or a worker stopped or failed (the ledger board); a rehearsal mode (`voice-mode rehearse`) that listens while you practise a talk from one material file, answers with short reactions, audience questions and one suggestion at a time, and saves notes locally; this computer's status and today's tasks when asked; notes-vault questions answered by agy under a read-only check; your own exclude patterns keep files out of everything; one conversation per hotkey press (on, then off), talk over a reply to cut in (echo cancellation), a floating orb that moves with the voices, measured latency; [guide](docs/voice-mode.md) | ✓ | ✓ | – | – |
| `ledger` | Opt-in always-on service: one append-only record of your messages, rulings and every Firstmate status line and inbox note, with secrets redacted, and a live Now page (waiting on you, in flight, latest words, latest status) rebuilt within seconds, plus an optional read-only live board on 127.0.0.1 (a cron `@reboot` line when no systemd user session runs), and an optional task sync service: linked items stay the same across the homes, TickTick (official `ticktick-cli`), ClickUp and the vault, both ways, with clashes as cards; [guide](docs/ledger.md#the-task-sync) | ✓ | ✓ | ✓ | – (inside WSL) |
| `news-digest` | Opt-in scheduled collector: new items from the feeds and pages you list, written as one Markdown digest every few hours; a summary only from a model command you give; [guide](docs/news-digest.md) | ✓ | ✓ | ✓ | schedule by hand |
| `openrouter` | Opt-in OpenRouter key (environment, or pasted on the last screen; stored in a local env file) and decision model, wired into voice mode and, when you opt in, Firstmate's dispatch resolver; [notes](docs/openrouter.md) | ✓ | ✓ | ✓ | ✓ |
| `dotfiles` | Opt-in edit-in-place links into your own dotfiles clone: `~/.dotfiles` points at the clone, the files you list under its `home/` folder link into your home folder, and one shared agent-instructions file links into Claude Code, Codex, opencode and Gemini CLI (each only when installed). A live file with the same text is backed up and linked; one with different text is kept and listed to merge first | ✓ | ✓ | ✓ | – (inside WSL) |
| `wsl` | Opt-in on Windows (the recommended first choice): Windows version and virtualization checks, the Windows apps you pick (Claude desktop app, Chrome, Obsidian, WezTerm opening Ubuntu, JetBrainsMono Nerd Font, optional OpenWhispr), WSL with Ubuntu via Microsoft's `wsl --install` (and `wsl --update` when needed), a Linux user, resuming after a restart, systemd on, then this whole setup inside Ubuntu; [map](docs/windows-wsl.md) | – | – | – | ✓ |
| `terminal` | Optional WezTerm, JetBrainsMono Nerd Font (for your user on Windows too) and a translucent theme with a configurable cursor blink in `~/.wezterm.lua` | ✓ | ✓ | Windows side (`wsl`) | ✓ |

`./install.sh --list` prints the same from the modules themselves. A module that
does not support your system is skipped with the reason printed, never silently.

## Unattended runs

```sh
cp answers.example.env answers.env        # gitignored; edit it
./install.sh --yes --answers answers.env  # no prompts
```

Without `--answers`, a run reads and saves `answers.env` itself; `--save-answers FILE`
also records a run's answers elsewhere. Secrets are
never read from or written to answers files: export `CLICKUP_TOKEN`,
`CONTEXT7_API_KEY` or `OPENROUTER_API_KEY`, or sign in afterwards. See `./install.sh --help`.
An AI assistant installing for someone follows [docs/install-with-ai.md](docs/install-with-ai.md).

## Restoring on a new machine

`./restore.sh` brings a machine back from the encrypted daily backup, in order: this setup,
your dotfiles, your vault, the install with your saved answers, the Infinitary app, every record byte for byte, the
pinned tool versions, then the sign-ins: [docs/restore.md](docs/restore.md).

## Sharing this setup

- Send the repository link, not files. The other person runs `./install.sh` (or
  `./update.sh` then `./install.sh` on an existing clone); new questions are asked with
  their defaults.
- A working habit you want others to have belongs here as a generic rule, not in an
  exported bundle.
- To give someone the whole workflow the template's author runs (Infinitary and Firstmate fleets, daily sync,
  ledger, voice mode and more), point them to `answers.full-workflow.env` and
  [docs/full-workflow.md](docs/full-workflow.md), which lists the accounts and the Claude plan
  it needs. Your own changes stay in a private overlay (same page, "Your private overlay").

## Privacy

Tokens you enter go only to the tool's own local config (for example
`claude mcp add` or `clickup-axi auth login`), never into this repository.
`scripts/privacy-scan.sh` checks the tree and history (commit authors and committers
included) for secrets, email addresses other than GitHub noreply ones, and terms in
a local denylist, one per line, kept in `~/.config/ai-workstation-setup/privacy-denylist.txt`
(or `.privacy-denylist.txt` in the clone, which git ignores). CI runs it and gitleaks on
every pull request.

## Contributing

See [AGENTS.md](AGENTS.md) for the module contract and how to add a module.

## License

[MIT](LICENSE)
