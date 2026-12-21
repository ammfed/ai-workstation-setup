# The full workflow preset

`answers.full-workflow.env` installs the setup the way the template's author runs it every day:
every module they use and every choice they made, with nothing of theirs in it. The recommended
set (`MODULES=default`) is a good start for most people. Pick this preset when you want the
whole fleet workflow: Firstmate on Herdr with second mates, Gemini helpers, the daily sync, the
ledger, voice mode, ClickUp and TickTick, the backup and the taste preset.

```sh
cp answers.full-workflow.env answers.env       # answers.env is gitignored
./install.sh --dry-run --yes --answers answers.env
./install.sh --yes --answers answers.env
```

Read the dry run's plan before the real run, and edit `answers.env` for anything you do not
want. Every line in the preset is a normal answer, explained in `answers.example.env`.

## What it turns on beyond the recommended set

| Part | What you get | Turn it off with |
| --- | --- | --- |
| Herdr backend | Firstmate runs its crew in Herdr panes instead of tmux | `FIRSTMATE_BACKEND=tmux` |
| Gemini helpers (agy) | Bulk reading and sweeps go to `agy` on a Gemini model | `PREFS_DELEGATE_RETRIEVAL=` |
| Extra agent CLIs | Codex, Pi, Notion, Google Workspace, Vercel, Microsoft 365, NotebookLM, Composio and more | edit `AGENT_CLIS` |
| MCP servers | Context7, Chrome DevTools, REA | `MCP_SERVERS=` |
| ClickUp | The ClickUp skill and session hook | drop `clickup` from `MODULES` |
| Daily sync | A morning check of tools, the vault ingest, ClickUp and TickTick, plus the encrypted backup | drop `daily-sync` |
| Ledger | A running record of what you decide, with a live page | drop `ledger` |
| Voice mode | Talk to your assistant with a hotkey | drop `voice-mode` |
| OpenRouter | The decision model voice actions use | drop `openrouter` |
| News digest, terminal, extras, backpass | A news digest every few hours, WezTerm with a Nerd Font, extra desktop tools, fixes learned from past sessions | drop each from `MODULES` |
| Review page pickup | A timer every few minutes wakes the Firstmate home that made a review page you answered | `PREFS_PAGE_PICKUP=no` |
| Taste preset | Screen taste, review and workflow habits as generic rules | `PREFS_TASTE_PRESET=no` |

## What you need first

| Need | Why | How |
| --- | --- | --- |
| git and curl | The first command clones this repository; `install.sh` fetches Node with curl | Your system's package manager |
| Google Chrome | chrome-devtools-axi, the research browser and voice actions drive it | Installed for you inside WSL only; elsewhere install it yourself |
| sudo once (Linux, macOS) | System packages (gh, jq, tmux) | Run `./install.sh` yourself at a terminal; an AI assistant cannot type the password |
| A Claude plan | Every agent runs on Claude Code | See "Which Claude plan" below |

The installer installs everything else: Node.js 20+, Claude Code, the agent CLIs, the skills,
Firstmate, the notes vault and its scripts.

## Accounts and keys

Keys are never read from an answers file. Export them before the run, or sign in afterwards; the
installer's last screen lists what is left.

| Account | Used by | Needed? |
| --- | --- | --- |
| Claude (Anthropic) | Claude Code, Firstmate, every helper | Yes |
| GitHub | `gh`, pull requests, Firstmate, the vault and backup repositories | Yes |
| Google (for Gemini through agy) | Bulk reading helpers | Yes for this preset; set `PREFS_DELEGATE_RETRIEVAL=` to skip |
| Context7 (`CONTEXT7_API_KEY`) | Current library docs | Optional: works with a browser sign-in or a free key |
| ClickUp (`CLICKUP_TOKEN`) | The ClickUp skill and daily-sync surface | Only with the clickup module |
| TickTick (`ticktick-cli` sign-in) | Daily sync and voice tasks | Only if you keep `ticktick` in `DAILY_SYNC_SURFACES` |
| OpenAI or Gemini key | Voice mode's speech | Only with voice-mode |
| OpenRouter (`OPENROUTER_API_KEY`) | Voice actions' decision model, image models | Only with openrouter |
| Composio | 1,000+ app connections | Only with `composio` in `AGENT_CLIS` |
| Each extra CLI's own service (Notion, Vercel, Microsoft 365, Google Workspace) | That CLI | Only for the CLIs you keep |
| A private GitHub repository for the backup | `DAILY_SYNC_BACKUP_REMOTE` | Only if you keep `DAILY_SYNC_BACKUP=yes` |

## Which Claude plan

Plans and their limits change; check [claude.com/pricing](https://claude.com/pricing) and
[Use Claude Code with your Pro, Max, or Ultra plan](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan).
Claude Code and Claude chat share one usage pool.

| How you work | Plan | How sure |
| --- | --- | --- |
| One Claude Code session at a time, the recommended set | Pro can work; expect to hit the five-hour limit on long days | Reasoned, not measured |
| This preset: a Firstmate main session, a few second mates and workers in parallel, most of them on Opus | Max or Ultra | Reasoned from the default routing (Opus for most work); which of the two is not yet known |
| Several second mates running all day with high-effort work | Ultra, or Max with work paused when a limit is reached | Not yet known |

`quota-axi` shows how much of each window is left, and the preferences tell agents to schedule a
resume when a limit stops them.

## Your private overlay

Your own machine is the public template plus a small overlay of your own. Every run renders a
file from the template and your answers, then lays your overlay over it, so a fix to the
template reaches you and your own changes stay. Keep the overlay in a private repository, such
as your dotfiles.

- `SETUP_OVERLAY` names the folder (default `~/.dotfiles/setup-overlay`, used only when it
  exists). A folder you name that is missing stops every write, so a run never puts the public
  text over your own.
- One overlay file per target: the target's path below your home folder plus `.overlay.json`.
  For `~/.config/ai-workstation-setup/voice/config.json` that is
  `setup-overlay/.config/ai-workstation-setup/voice/config.json.overlay.json`.
- The file holds `merge` and `edits`:

```json
{
  "merge": { "provider": "gemini", "board": { "enabled": true } },
  "edits": [{ "find": "text the template writes", "replace": "your text" }]
}
```

- `merge` (JSON files only) is a JSON Merge Patch (RFC 7396): objects merge key by key, `null`
  removes a key, and a list or a value replaces the old one whole.
- `edits` replace text, in order. Each `find` must occur exactly once in what the template
  writes. When the template changes under an edit, that step fails and names the edit, so your
  change is never dropped silently: update the edit and run again.
- A file with no overlay is written as the template renders it.
- A rerun without a terminal replaces a file that already exists only when it is a version this
  setup shipped. That includes an older template with an older overlay laid over it (the
  overlay folder's git history is read). A JSON file that is none of those, and whose overlay has
  a `merge`, gets the merge laid over it as it is: keys the overlay does not name stay, the
  overlay's keys win (a list is replaced whole), and a backup is kept. At a terminal it asks
  first, and no is the default. `edits` never apply to
  a file this setup did not write.

Firstmate's `data/captain.md` and `data/captain-shared.md` are your agents' own memory: Firstmate
and `/stow` add to them every day. The installer writes them on a first install; once they hold
your own lines it leaves them alone (at a terminal it asks first), so they take no overlay and
stay yours.
