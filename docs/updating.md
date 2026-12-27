# Getting updates without losing your setup

Your clone holds two kinds of things:

- **The template**: the installer, its modules, templates and docs. Everyone shares it, and
  it improves over time upstream.
- **Your own material**: your answers (`answers.env`), anything in `local/`, and any other
  gitignored file. It never goes upstream, and updates never touch it.

Everything the installer sets up for you (tools, settings, your vault, your rules file)
lives outside the clone, in your home folder. The installer refuses a folder answer that
points inside the clone, so none of it can be caught up in an update.

## Update

```sh
./update.sh --dry-run    # see what would change, change nothing
./update.sh              # take the update
./install.sh             # apply it
```

On Windows: `powershell -ExecutionPolicy Bypass -File .\update.ps1` (add `--dry-run` to
look first), then `.\install.ps1`.

`update` only ever moves your clone forward to the template's latest version. When that is
not possible it stops, says why, and changes nothing. It never forces, never merges, never
rebases, never stashes and never throws anything away.

Running the installer again reuses your saved answers. At a terminal it says how many settings
are new since your last run; Enter gives them their recommended answers, and `c` lets you
answer them yourself. It drops answers to questions that no longer exist, and never asks again
or resets something you already answered. One answer grows: skills added to the default set
since your last run are added to `SKILLS` (the installer keeps the list it offered in
`SKILLS_OFFERED`), while a skill you removed stays off. To change an answer, edit that line in
`answers.env` (or delete it to be asked again). A new module is not switched on for you;
the installer lists modules you have not selected, and you add one by putting its name in
`MODULES` in `answers.env`. Without a `MODULES` line, a module whose own answers are saved
(`DAILY_SYNC_*` for daily sync) is selected with the recommended set, which is what a restore
relies on. A `--modules` run adds its modules to the saved selection unless `--save-answers` is given.

The installer writes to `~/.claude`, or to the folder `CLAUDE_DIR` names in `answers.env`.
It does not follow `CLAUDE_CONFIG_DIR`, because apps that run sessions under their own accounts
set it. If you keep your Claude folder elsewhere with that variable, add `CLAUDE_DIR` once.
Scheduled jobs get your `PATH` without the folders under `~/.claude-infinitary-*`.

To update only the Claude Code part (shipped hooks, status line, reader subagent, hook
registrations and the default agent tools), run `scripts/apply-to-machine.sh --dry-run` to
see the plan, then `scripts/apply-to-machine.sh` yourself (Linux, macOS, WSL). It sets the
default model and effort from `docs/model-map.md` only where you have not set them, leaves out
a reminder hook you answered no to in `answers.env`, leaves your
other settings alone, asks y/N before it replaces a file you edited, changes a status line you
set or installs a tool, and keeps one backup set per run in
`~/.config/ai-workstation-setup/apply-backups/`. `--undo` restores the latest set (tools it
installed stay installed). Running it again changes nothing.

## Knowing when there is an update

The `claude-code` module adds a Claude Code session-start hook (on by default; the
question is `CLAUDE_UPDATE_REMINDER`). At most once every 24 hours it fetches the
template's default branch, from `upstream` when your clone has one (a fork) and from
`origin` otherwise, and counts the commits your clone does not have yet. When there are
any, the session opens with one line:

```text
ai-workstation-setup: 4 updates available. Run ./update.sh, then ./install.sh (in ~/ai-workstation-setup).
```

It only fetches; it never changes your branch or your files. When you are up to date,
offline, or the fetch takes more than a few seconds, it shows nothing and the session
starts as usual. The time of the last check is kept in
`~/.config/ai-workstation-setup/update-check.json`; delete that file to check again at the
next session.

To turn it off, set `CLAUDE_UPDATE_REMINDER=no` in `answers.env` and re-run the installer,
which removes the hook. To silence it without the installer, for example on one machine,
set the environment variable `AI_WORKSTATION_SETUP_NO_UPDATE_CHECK=1`.

## If you forked the template

A fork's `origin` is your fork, not the template. The first time you run `update` it offers
to add the template as a second remote called `upstream` and asks before doing it. Say yes
and every later update comes from there. You can also add it yourself:

```sh
git remote add upstream https://github.com/ammfed/ai-workstation-setup
```

## When update says no

| It says | What happened | What to do |
| --- | --- | --- |
| local changes | You edited a tracked file or added an untracked one | Commit it, or move your own files into `local/` (gitignored), then run update again |
| diverged | You have commits the template does not, and it has commits you do not | Your choice, done by you: `git merge upstream/main` (or `origin/main`) to combine them, `git rebase` to replay yours on top, or propose yours to the template as a pull request |
| on branch "…" | You are on another branch | `git switch main`, then run update again |
| already exist here | The update adds a file with the same name as one of your own | Rename or move your file, then run update again |
| no upstream | A fork without the template as a remote | Say yes when asked, or pass `--add-upstream` |

Run `./update.sh --help` for every option.

## For agents

An agent that updates a person's clone follows these steps:

1. Run `./update.sh --dry-run --yes` (on Windows, `update.ps1`). It picks `upstream`, else
   `origin` when origin is the template, and fetches that remote's default branch.
2. On exit 0, run `./update.sh --yes`, then `./install.sh --dry-run --yes`. Show the plan
   (new questions are listed with their defaults) before a real install.
3. Exit 1 is a refusal: dirty, diverged, wrong branch, a fork without upstream, or upstream
   adding a path the person already has. Relay the reason and the options it printed; the
   person decides.
4. For a fork, add the template as `upstream` only with the person's consent
   (`--add-upstream`).
5. Never force, reset, stash, merge, rebase, delete or move the person's files or commits to
   make an update go through, and never edit or commit `answers.env`.
6. Before the real install, run `node ~/.config/ai-workstation-setup/rules-check.mjs` (written
   by the preferences module) and show its output. It lists the correction notes newer than the
   last setup update that no rule file holds yet, the size of each rule file, and whether the
   pinned Kun copy is behind upstream.
