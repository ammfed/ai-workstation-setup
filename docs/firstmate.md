# Firstmate

Infinitary is a desktop app that supervises background agents in their own worktrees and
brings you only the decisions that are yours, the same job as Firstmate. The installer does
not install it, but `restore.sh` does on Debian and Ubuntu (see [restore.md](restore.md)).
The setup also includes Infinitary's data in the optional encrypted daily backup (off by default) and offers an optional card voice
hook in the `claude-code` module. Everything below describes the `firstmate` module, which still
installs the upstream Firstmate clone.

[Firstmate](https://github.com/kunchenguid/firstmate) supervises a fleet of coding agents:
it writes briefs, launches workers in their own worktrees, watches their status lines and
brings you only the decisions that are yours. The `firstmate` module installs it as an
upstream clone (never a copy) and writes its local, gitignored configuration. Firstmate's own
`docs/configuration.md` is the reference for every file named here.

## Code and home

Firstmate keeps its code in the clone (`FIRSTMATE_DIR`, default `~/firstmate`) and its
private files (`config/`, `state/`, `data/`, `projects/`) in an operational home. By default
the home is the clone itself. Set `FIRSTMATE_HOME` (for example `~/.firstmate`) to keep them
apart: the clone then stays a clean checkout that updates with a fast-forward, and the module
writes the config there. It also adds a default to your shell startup file,
`: "${FM_HOME:=<home>}"`, which never overrides an `FM_HOME` a shell or a per-directory rule
already set. Older runs added an unconditional `export FM_HOME=...` line (marked
`# ai-workstation-setup`); a re-run removes it.

With `FIRSTMATE_PIN_HOME=yes` the module writes `env.FM_HOME` into the
`.claude/settings.local.json` (gitignored) of each standalone second-mate home. A Claude Code
session does not always inherit `FM_HOME`, and scripts such as `fm-send.sh` refuse to guess a
home, so a session without it fails its first steer to a worker (upstream issue
[#5713](https://github.com/kunchenguid/firstmate/issues/5713)).

The module never pins the clone, and never pins a second-mate home that is a git worktree.
In a worktree, Claude Code applies the `env` of the main worktree root's
`settings.local.json` over the worktree's own settings and over the launch environment, so a
pin on the clone would send every worktree home back to the main home. Those homes rely on
the `FM_HOME` they are launched with. A re-run removes the `FM_HOME` key an older run wrote
into the clone and leaves every other setting alone.

## Choices the module writes

| Answer | File | Notes |
| --- | --- | --- |
| `FIRSTMATE_BACKEND` | `config/backend` | Where workers run: tmux (upstream default), herdr, zellij, cmux, orca. |
| `FIRSTMATE_CREW_HARNESS` | `config/crew-harness` | The agent CLI workers use. |
| `FIRSTMATE_SECONDMATE_HARNESS` | `config/secondmate-harness` | `<harness> [model] [effort]` for second mates. Defaults to `claude claude-opus-5-5 medium` with the `capable` dispatch profiles on Claude, otherwise `default` (no file, so they follow the harness's own default). |
| `FIRSTMATE_PERMISSION_MODE` | `config/claude-permission-mode` | `bypass` (upstream default) or `auto`, Claude Code's classifier-reviewed mode. |
| `FIRSTMATE_BACKLOG` | `config/backlog-backend` | Only written for `manual`; tasks-axi is the default. |
| `FIRSTMATE_DISPATCH` | `config/crew-dispatch.json` | A starting example to change. `capable` (default, after [model-map.md](model-map.md)): each task gets its model and effort when it starts. Opus 5.5 at high effort for slides or a deck, a game, any look or front-end design work (settled or not), a plan, a spec, an architecture decision, judging the quality of other work, a security audit, a code bug hunt whose cause is unknown, and research that runs many steps (one orchestrator that plans, splits and judges the work, with Haiku 5.5 subagents at medium running fetch-and-report tasks in parallel, agy for bulk sweeps, and Sonnet 5.5 at medium for drafting and for a weak fetcher's re-run). Opus 5.5 at medium for routine work: supervision, building or fixing to a settled spec, scout reports, ordinary audits, documents, pages and polish of a settled look (spacing, copy, states, small layout fixes); a weak result re-runs once at high. No profile uses Fable; it runs only when you name it. Sonnet 5.5 at medium for small, clear tasks (a bug with a clear repro, a docs edit, a version bump, a config tweak), re-run on Opus 5.5 at medium after a failed check. `starter`: the strongest model for builds, more effort for planning, a light default. |
| `FIRSTMATE_HERDR_SPACES` | `config/herdr-presentation-spaces` | With herdr: `off` keeps every task in the flat layout instead of its own disposable workspace. |
| `FIRSTMATE_MEMORY_BUDGET` | `config/startup-memory-budget` | Estimated tokens allowed for preferences and learnings loaded at session start (upstream default 7500). |
| `FIRSTMATE_WATCH_UPDATES` | `config/watched-tools.json` | Firstmate announces new releases of itself, quota-axi and lavish-axi. |
| `FIRSTMATE_STOW_REMINDER` | `.claude/settings.local.json` in the clone and in each second-mate home | On by default. Once the session's context passes `FIRSTMATE_STOW_REMINDER_TOKENS`, its next prompt carries one reminder to run `/stow` (save its state) before anything else; it fires again only after the context drops back below 90% of that. The default `auto` reminds at seven eighths of that home's auto-compact window (175000 for a 200000 window, 350000 for 400000), so a home that compacts earlier is reminded earlier. Workers start in their own worktrees and get the claude-code module's general reminder instead. It reuses that module's context-reminder hook script. |
| `FIRSTMATE_SESSION_NAMES` | `~/.claude/settings.json` and `~/.claude/hooks/firstmate-session-name.mjs` | On by default. Firstmate starts every worker and second mate with the same line, so Claude Code would title each session "Firstmate operational input" in the terminal title, the herdr panel and remote sessions. This hook names a session after its task instead, from the status file the launch brief names (`ai-workstation-mate` becomes "AI workstation mate"). It acts only on that first launch line, and never renames a session that already has a name (`--name`, `/rename`). `no` removes the hook. |
| `FIRSTMATE_WEEKLY_ITEM` | `data/backlog.md` in the main home and in each second-mate home | On by default. Adds one standing item, `weekly-improvement`, through tasks-axi: once a week, look back at the work, pick the one or two changes to the setup that would have helped most, and add each as its own item for you to approve. It is a backlog item, not a timer: tasks-axi holds it until next Monday, and after each pass Firstmate holds it again for the week after instead of closing it. A backlog that already has the item, open or closed, is left alone, so a re-run adds no second one. Needs tasks-axi on PATH. |
| `FIRSTMATE_MATE_HOMES` | every second-mate home this setup writes into | `all` by default: every local home in `data/secondmates.md`. `none`, or a comma-separated list of home folder names or paths, limits the setup to those homes. A home left out is never touched: no FM_HOME pin, stow reminder, weekly item or worker brief, and the run lists it as skipped. The preferences module reads the same answer for the worker briefs. |

The preferences module adds two more with the `firstmate` target. `config/brief-include.md`,
which Firstmate appends to every worker brief (its docs/configuration.md, "Home brief
include"), carries the standing worker rules that apply ([what it holds](working-preferences.md)).
The same rules go into each local second-mate home's `config/brief-include.md` as a marked
block, keeping that home's own lines. The block is the one copy of each generated section: a
section of the home's own on the same topic (the same heading, alone or with a note in brackets,
such as a copy of the main home's file or a hand-written "Helper models (ours)") gives way to it,
so a worker never reads two helper rules that disagree.
`data/captain-shared.md` gets that file's Everywhere and Second mates lines,
only when there are any ([Your private rules](working-preferences.md#your-private-rules)).

Each file is written only when it differs, and a changed file is never replaced without asking.
The one exception is the generated block in a second-mate home's include: a re-run refreshes
that block without asking and keeps a backup of the file.

## Second mates

A second mate is a Firstmate of its own, in its own home, that owns one domain (a product, a
client, a line of work) and supervises that domain's workers. The main Firstmate routes work to
it and hears back only through the second mate's parent channel, so nothing it reports depends
on anyone reading its chat. The working pattern:

- One persistent home per domain, created by Firstmate itself with `bin/fm-home-seed.sh` and
  listed in the main home's `data/secondmates.md`. Nothing in this repository creates homes.
- Idle by default: a second mate wakes when work is routed to it, finishes, reports up, and
  goes quiet again.
- Configuration flows down from the main home (`bin/fm-config-push.sh`); preferences you want
  everywhere go in the main home's `data/captain-shared.md`, which the preferences module writes
  from your private rules file.
- Each standalone home gets its own `FM_HOME` pin (a home that is a git worktree gets none, see
  above). The module reads the registry on every run and pins every local standalone second-mate
  home it finds, so re-run it after adding one:
  `./install.sh --modules firstmate`.

## Updating

Firstmate updates itself from its clone (its `updatefirstmate` skill, or `git pull` in the
clone while no fleet is running). This repository's `update.sh` updates only this template.
