# Daily sync: one daily alignment pass

The `daily-sync` module (opt-in) schedules one job a day that keeps what you depend on
current and tells you only what changed or needs you. It is one plain Node script with no
dependencies, `daily-sync.mjs`, and one `config.json`, both in
`~/.config/ai-workstation-setup/daily-sync/`. There is no service or daemon: the system's own
scheduler starts it once a day.

## What a run does

Every step is plain scripting, in this order:

| Step | What it does | Never |
| --- | --- | --- |
| `pull` | Fetches each repo and fast-forwards it when it is on its default branch, clean and strictly behind. Dirty, diverged or off-branch repos are reported; a diverged one also says which files both sides change and whether `git merge-tree` finds a conflict, and names the merge command when it does not. | force, stash, reset, merge commit, rebase |
| `watch` | Repos another tool updates (for example a Firstmate clone): reported when their remote has moved on, with read-only probes. | fetch, pull or any other change |
| `vault` | Checks the raw folder exists and holds files, runs the vault's ingest in dry-run mode, and when there are new raw files runs the vault's command (the ingest, or its daily script) on at most `limit` of them a day (50 by default). A missing or empty raw folder is a failure, not "nothing new". | ingest into a vault with uncommitted changes (`requireClean`) |
| `commands` | Runs each command (such as Firstmate's tool-update check) and reports what it prints. The `sync` choice adds the ledger's task sync check (`sync.mjs check`), which fixes settled drift between linked items and prints one line ([task sync](ledger.md#the-task-sync)). `DAILY_SYNC_BACKUP` adds the encrypted backup (`backup.mjs run`), silent when all is well ([restore](restore.md#what-is-in-the-backup)). | install anything |
| `secretsBackup` | With `DAILY_SYNC_BACKUP`: lists under "Needs you" a missing Infinitary Secrets backup file, or one older than the last added, replaced or removed secret ([restore](restore.md#infinitary-on-the-new-laptop)). Reads file names and times only. | open a secret |
| `versions` | Compares the version you have on record (a note, a lock file) with the folder or command that holds the thing itself. | change either side |
| `clickup` | Reads a space's active lists with `clickup-axi` and compares them with the lists you expect. | write to ClickUp |
| `ticktick` | Runs your read-only command that prints your TickTick lists as JSON (by default the official CLI: `ticktick-cli project list --json`) and compares them with the lists you expect. | write to TickTick |

A model is called only for a **new** drift item a step could not settle itself (a diverged
repo, an unexpected or missing list, a version mismatch): one short call per item, at most
`model.maxCalls` per run, and its answer is folded into the report. Drift already reported
is not asked about again, so a quiet day makes no model call. The vault ingest runs your
vault's own agent, one run per new raw file; those runs are counted too. Every report and
the log say how many model calls were made.

## Reports and failures

Each run writes `reports/<date>-<time>.md` and `reports/latest.md` (the last 30 are kept) and
appends to `daily-sync.log` (rotated at 512 KB). A quiet run's report is one line:

```text
daily-sync 2026-01-05 07:30: all quiet (6 check(s), no model calls)
```

With a `vault` step, the report ends with one line that counts the agent sessions of the last 7
days that made a tool call naming the vault, such as
`vault use: 18 of 451 agent sessions in the last 7 days`. It reads the local Claude session logs
(`~/.claude/projects`, or `vault.sessionLogs`), keeps only the two counts and copies nothing
from a session. With no logs it says so instead of printing zero.

When you answered a Lavish review page in the last 14 days and no agent has collected the
answer yet, the report lists it under "Needs you", such as
`review pages: 2 answered and not collected ...`, and sends it (again only when the list
changes, or every `remindDays`). The sync reads this with the answered-pages
check that the `preferences` module installs (`reviewPages.check`, see
[Review pages](review-pages.md#the-loop)), which also sees pages you ended with Send & End.
Without the check it reads the plain `lavish-axi` list. It never polls, because a poll takes the
answer away from the agent that made the page. Set `reviewPages` to `null` in `config.json` to
turn the line off, `reviewPages.days` to look further back, or `reviewPages.run` to use another
list command.

It also lists under "Needs you" every open item in a Firstmate backlog whose hold date has
passed, such as the standing weekly improvement item (`backlog: weekly-improvement in ... was
held until 2026-01-05, a date that has passed`). A held item comes back only by its date, and
nothing runs it when that date passes unnoticed. `backlogs` in `config.json` lists the backlog
files; the installer fills it with the Firstmate home and each second-mate home in its
registry. It only reads them.

A registered second-mate home with no `config/brief-include.md` is listed too, with the path,
because its workers miss the standing rules. A home created after your last install starts
without that file. The sync reads the registry beside each listed backlog on every run, so it
finds a new home without a re-install. It writes nothing: re-run
`./install.sh --modules preferences` with the home in `FIRSTMATE_MATE_HOMES` (or `all`).

When something changed, something new needs you, or anything failed, the same report is
piped to your `notify` command (for example Firstmate's inbox: `fm-inbox.sh note -`). Drift
that was already reported is listed as `(still)` and sent again only every `remindDays`.

A report starts with `FAILED` when a step failed or when the previous run never finished. The
run then exits non-zero. When no run succeeded for `staleHours` (26 by default, so a machine
that was off or a timer that stopped is noticed at the next run), the report lists that under
"Needs you" once. If this run's own steps pass, it still counts as a success. The optional
Claude Code session-start check, `daily-sync.mjs --status`, prints one `FAILED` line after a
failed run and when no run has happened for a day at all. The first run that
passes after a FAILED one sends a short `recovered` note, so the failure does not look ongoing.

## Version lines

The same session-start check first prints one line for this setup and, when your dotfiles
clone is linked at `~/.dotfiles` (the dotfiles module), one for it:

```
setup: machine 2026.12.12 = GitHub 2026.12.12 (up to date)
dotfiles: machine 2026.12.08 < GitHub 2026.12.12 (2 behind)
```

A version is the date of a merge to main, `YYYY.MM.DD`, with `.2`, `.3` for later merges the
same day (UTC). The repo's release workflow tags every merge and adds a line to `CHANGELOG.md`,
so nobody bumps a number. "Behind" counts the releases on GitHub newer than yours. The
machine side of `setup` is what the installer last installed, from
`~/.config/ai-workstation-setup/installed.json` (version, commit, date and clone, written by
every real run); the machine side of `dotfiles` is the version of the clone itself, because its
files are linked live. A clone without its newest tag takes the version from the newest
line of its `CHANGELOG.md`, and a clone with neither uses the date of its last commit.
GitHub is read with `git ls-remote` at most once an hour per repo (`releases.json` next to
`config.json` keeps the result), and an offline machine says `GitHub not reachable`. The
`releases` key in `config.json` names the two paths.

## Scheduling

| System | How | A missed run |
| --- | --- | --- |
| Linux, WSL with systemd | `~/.config/systemd/user/daily-sync.timer`, `Persistent=true`, plus `daily-sync-catchup.timer` at 09:30 | runs at the next login (or boot, with `loginctl enable-linger`) |
| Linux or WSL without systemd | crontab lines marked `# ai-workstation-setup daily-sync`, the second one at 09:30 (in WSL, cron itself must be started: [docs/windows-wsl.md](windows-wsl.md#systemd-and-the-cron-fallback)) | the 09:30 run covers it; else reported as FAILED by the next run |
| macOS | `~/Library/LaunchAgents/local.ai-workstation-setup.daily-sync.plist` | runs on wake; after power-off, reported by the next run |
| Windows | the installer prints the `schtasks` command to add it | reported by the next run |

The 09:30 catch-up (systemd and cron, when the daily time is earlier than 09:30) runs
`daily-sync.mjs --catch-up`: it does nothing when a run already succeeded that day, so it only
starts when the morning run failed or never happened. A run waits first, for at most
`networkWaitSec` (600 by default; `0` turns it off), until the host of each repo it pulls,
watches or pushes resolves and, for an https remote, accepts a secure connection with a valid
certificate. A run at boot can start before DNS works, or while every https host shows the
wrong certificate. A systemd user timer cannot wait for the system's network-online target, so
the script does this wait itself, the same way on every platform.

After the wait the steps still run. When no step that needs the network worked, and either the
wait ended with the network still down or every such step failed with a network error (a name
that did not resolve, a refused or reset connection, a timeout, a certificate error), the report
gets one line, `network was down ...; the next run tries again`, instead of one failure per
step. That line does not make the run FAILED and does not send the report by itself. The run is
not a success either, so the 09:30 catch-up runs, and a network that stays down for `staleHours`
is reported as no successful run. One service that fails while another network step works is
still its own failure. On Linux, a system clock that is not synced to network time adds one
plain note to the report (`clockCommand` `""` turns that check off).

### Backing up more often

The daily run backs up once a day. `DAILY_SYNC_BACKUP_HOURS` (12, 8, 6, 4, 3, 2 or 1) adds runs of
`daily-sync.mjs --backup` that only run the backup, counted from the daily time: with `07:30` and
`6`, at 13:30, 19:30 and 01:30. They are a second timer (`daily-sync-backup.timer`), crontab line or
launchd agent; answering `24` and installing again removes it. Such a run sends what the backup
prints to `notify`, once until it changes, and the session-start check names one that failed. It
does not count as the daily pass. Two backups never run at once: the second does nothing. On
Windows there is no backup, so nothing is added.

## Pausing and removing it

- Pause: create an empty file named `off` next to `config.json`; delete it to resume.
- systemd: `systemctl --user disable --now daily-sync.timer daily-sync-catchup.timer`, and
  `daily-sync-backup.timer` when you back up more often
- cron: remove the marked line with `crontab -e`
- macOS: `launchctl bootout gui/$(id -u)/local.ai-workstation-setup.daily-sync`
- The session-start check is the `daily-sync.mjs --status` entry under `hooks.SessionStart` in
  `~/.claude/settings.json`.

## config.json

The installer writes a starter from your answers and never replaces one you changed.
Paths may start with `~`.

```json
{
  "staleHours": 26,
  "keepReports": 30,
  "remindDays": 7,
  "notify": "~/firstmate/bin/fm-inbox.sh note -",
  "model": { "command": "claude -p --model haiku ...", "maxCalls": 3, "timeoutSec": 180 },
  "pull": ["~/dotfiles", { "path": "~/notes", "ignoreDirty": [".obsidian/"] }],
  "watch": ["~/firstmate"],
  "vault": {
    "path": "~/second-brain",
    "rawDir": "~/raw-sources",
    "dryRun": "node bin/ingest.mjs --dry-run",
    "run": "node bin/ingest.mjs --limit {limit}",
    "limit": 50,
    "requireClean": true,
    "ignoreDirty": [".obsidian/"],
    "timeoutMin": 120
  },
  "commands": [{ "name": "tool updates", "run": "bin/fm-tool-update-check.sh check", "cwd": "~/firstmate", "env": {}, "timeoutSec": 180 }],
  "versions": [
    {
      "name": "design system",
      "recorded": { "file": ["~/notes/Design system - web.md", "~/notes/Design system.md"], "pattern": "Design System v(\\d+(?:\\.\\d+)*)" },
      "actual": { "dir": "~/design-systems", "pattern": "^v(\\d+(?:\\.\\d+)*)" },
      "evidence": "~/design-systems/CHANGELOG.md"
    }
  ],
  "secretsBackup": { "store": "~/.config/infinitary/secrets", "export": "~/.config/ai-workstation-setup/backup/infinitary-export" },
  "clickup": { "workspace": "<workspace id>", "space": "<space name or id>", "lists": ["<list id>", "<list id>"] },
  "ticktick": { "command": "ticktick-cli project list --json", "authCommand": "ticktick-cli auth status", "lists": ["Work", "Personal"] }
}
```

- A version source's `file` is one path, or a list of paths. With a list, the first path that
  exists is read and the report names that file, so a note that was split into smaller notes
  can be listed first with the old note as the fallback. When none exists, the check fails
  with a line that names every path tried.
- `vault.dryRun` must print one line starting `would ingest`, `would update` or `would retry`
  per pending file; the ingest the second-brain module installs does. The vault gets
  `RAW_DIR` from `rawDir`, so the schedule never depends on your shell profile.
- `vault.run` is the command run in the vault when files are pending, with `{limit}` replaced
  by `vault.limit`. The installer asks for it (`DAILY_SYNC_VAULT_RUN`) and defaults to the
  second-brain module's `node bin/ingest.mjs --limit {limit}`, which every vault made by this
  template has. A vault that ships its own daily script can use it instead, for example
  `bin/daily --limit {limit}`; only answer that when the vault has the script. Keep `{limit}`
  in the command, or the limit does not apply. The report counts the lines the command prints
  that start `ingesting:` or `ingest (` (for the model-call count), `<name> failed on:` or
  `ingest: FAILED <file>: <reason>` (for failed files, on stdout or stderr), so
  a daily script should pass the ingest's own output through.
- The vault's jobs share one lock, and timers that missed their time start together after a
  wake-up. When the dry run says another job holds the lock, it is asked again every
  `vault.lockPollSec` (30) seconds for at most `vault.lockWaitSec` (600) seconds. A lock that
  frees in time is only logged. A vault that stays busy adds a plain note, and only the third
  run in a row that finds it busy puts a line in "Needs you": one or two busy runs are timers
  catching up together, while three separate starts point to a job that is stuck.
- Each run also checks the vault read-only: a failing `bin/status` (a stuck run) or `bin/lint`
  (lint problems) puts one line in "Needs you". A vault without either script skips that check.
- When every ingest attempt of a run fails (no success, at least one attempt), the run is
  `FAILED` with one line, exits non-zero and does not count as a success. When only some fail,
  the line reads `ingested 3 of 5` and each failed file is listed under "Needs you".
- When the run command ends without an error but reads none of the waiting files (its time went
  to an earlier step, such as a long sort), "Needs you" gets one line with how long it ran and
  its last output line, instead of an `ingested 0` change.
- When the newest `.eml` file or the newest `bookmarks*.html` export in `vault.rawDir` is more
  than `vault.staleSourceDays` (14) days old, "Needs you" gets one line naming the source, its
  age and the action: export a fresh copy into that folder.
- `vault.limit` is the most raw files a run processes (`DAILY_SYNC_INGEST_LIMIT`, 50 by
  default). Each file is an agent run; the rest wait for the next day. The whole run is
  stopped after `vault.timeoutMin` minutes (120 by default), and the report then says how many
  files it got through and that the command's later steps (such as a commit or push) did not
  run. The command gets `INGEST_DEADLINE`, a Unix time a tenth of that limit (at most 10
  minutes) before it: the template's `bin/ingest.mjs` starts no file after it and leaves a file
  it cuts off for the next run, and the report then counts the files still waiting. A daily
  script that runs its own ingest should pass it on (`--deadline "$INGEST_DEADLINE"`).
  An ingest that stops on its own, with `ingest: stopped at the quota gate` or `ingest: stopped at
  the time budget`, is an expected skip: a run that ingested nothing then adds a plain note (the
  stop line, and the `quota-gate:` reason line before it) instead of "Needs you". A run that
  ingests nothing and prints no such stop line is still "Needs you".
- Every vault run's full output is kept in `reports/vault-run-latest.log` (the latest run only,
  overwritten each time), so the one line a report quotes can be read in context.
- A version source is `{ "file" | "dir" | "command", "pattern" }`; the highest version the
  pattern's first group matches on each side is compared.
- `clickup.lists` can also point at a JSON file you already keep:
  `{ "file": "~/notes/board.json", "key": "lists" }` (an object or list of `{ "id", "name" }`).
- `clickup.workspace` is passed to clickup-axi as `CLICKUP_AXI_WORKSPACE`; set it when your
  token sees more than one workspace, since a scheduled run does not read your shell profile.
- `ticktick.authCommand`, when set, is run first. A non-zero exit, or output that says "not
  signed in", is reported as signed out. Output such as `expires 86400 seconds` is warned about
  two weeks ahead. The official CLI's `ticktick-cli auth status` prints `Not signed in` and exits
  0 when no token is stored; it prints no expiry.
- Network reads (git fetch and ls-remote, ClickUp, TickTick) get a second try
  `retryWaitSec` (20) seconds later before they count as failed.
- `notify` and `model.command` are shell commands that read the report or prompt on stdin.
  An empty `model.command` means no model is ever called.
