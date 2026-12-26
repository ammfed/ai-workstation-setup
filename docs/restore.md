# Restoring on a new machine

One command brings a workstation back from its encrypted backup, in this order: this setup,
your dotfiles, your vault and raw files, your installer answers and the install, the Infinitary
app, every backed-up record byte for byte, the pinned tool versions, and last the sign-ins. Nothing that signs in
is ever in the backup, so the sign-ins are the part you do by hand.

```sh
git clone https://github.com/<your-github-user>/ai-workstation-setup ~/ai-workstation-setup
cd ~/ai-workstation-setup
./restore.sh --backup https://github.com/<your-github-user>/<backup-repo> --identity <key file> --dry-run
./restore.sh --backup https://github.com/<your-github-user>/<backup-repo> --identity <key file>
```

Clone this setup to the same path it had before: the backup records it there, with your
`answers.env`. Inside WSL, keep the clone in the Linux home, never under `/mnt/c`.

## Before you start

1. **git, age and GitHub.** Install git and age from your system's packages
   (`sudo apt-get install git age`, or `brew install git age`). Sign in to GitHub in a terminal
   window: `gh auth login`, then `gh auth setup-git`. The backup and your private repositories
   cannot be cloned before this.
2. **A keyring.** Infinitary keeps the key that opens your Secrets in the system keyring (GNOME
   Keyring, KDE Wallet or KeePassXC on Linux, the Keychain on macOS). Sign in to a normal desktop
   session on the new laptop first, so a keyring exists and is unlocked. Without one, the app
   cannot open the Secrets you restore later.
3. **Your Secrets recovery key file.** When you save a Secrets backup, Infinitary also saves a
   small recovery key file (a 32-byte file, `Secrets.infinitary-recovery-key`) and asks where.
   Keep that file off the laptop, for example on a USB stick or in a password manager that holds
   files. You pick it in a dialog on the new laptop; you cannot type or scan it. It is the only
   thing besides the archive that opens your Secrets, and the backup never holds it.
4. **The key.** `--identity` is the file that opens the backup: a YubiKey identity file
   (plug the YubiKey in, see [Keys](#keys)) or your interim key file.

## What each step does

| Step | What happens | Run again |
| --- | --- | --- |
| 1 template | Checks git and age, clones only the newest version of the backup (a shallow clone) to `~/.local/share/ai-workstation-setup/backup-store`, and opens its plan with your key | safe |
| 2 dotfiles | Clones your dotfiles repository at the backed-up commit, then runs its setup script. That script asks for your password, so without a terminal it is listed for you to run instead | safe |
| 3 vault | Clones your vault and any raw-files mirror at their backed-up commits, and copies the mirror into your raw folder when that folder is empty | safe |
| 4 installer | Puts your `answers.env` back from the backup (into a different home folder, paths that name the old home are changed to the new one), then runs `./install.sh --yes` with it. It runs after the vault, so the installer finds your vault instead of making an empty one. Then it runs your dotfiles' `relink` command, for links that wait for a folder the installer makes | safe |
| 5 infinitary | Installs the Infinitary app on Debian and Ubuntu: the version the backup recorded, or a newer one when that release is no longer listed, never an older one (an older app refuses a data folder a newer app wrote). It reads the downloads page at getinfinitary.com, checks the file against the SHA-256 published there, then runs `sudo apt-get install`. That asks for your password, so without a terminal the exact command is left for you. On other systems it lists the download to install by hand. Do not open the app yet | safe |
| 6 records | Puts every backed-up file back with its content, mode and time, and links as links. A git checkout found inside a record folder is cloned again at its commit, with its changed files on top. A repository inside such a checkout that git lists as one folder (an untracked one, or a changed submodule) is cloned again or copied whole the same way, a submodule with its git data from the checkout's `.git/modules`. A folder copied whole whose `.git` file points at git data the backup does not hold (a linked worktree, or a submodule whose `.git/modules` folder is outside the backed-up folder) comes back as a repository of its own: the step makes a new `.git` folder there, fetches its remote, puts back the commits only that machine had, and checks out its branch or commit with its changed files as they were. A restored checkout does not list linked worktrees. An unchanged submodule that was set up on the old machine, nested ones included, is fetched again at the commit its checkout records; one whose commit is on no remote is copied whole with its git data instead. When a fetch fails, the step names the submodule and goes on; run it again once the submodule can be fetched. Then it puts back the [refs that are only on this machine](#refs-that-are-only-on-this-machine), and checks out the backed-up commit of a `repos` entry that was never pushed. Into a different home folder, paths that name the old home are changed to the new one in the restored files under `~/.config/systemd/user` and `~/.config/ai-workstation-setup`, state files included, and systemd reloads the user units. Logs, reports, the installer's kept `backups/` copies and binary files are left as they were | safe |
| 7 tools | Installs the pinned versions: Node versions and global npm packages, uv, pipx and cargo tools, and the Claude Code version. Then it lists every program in `~/.local/bin` that differs from the backup, and the apt packages and snaps the backed-up machine had that are missing here, with the command to install them (it needs your password, so you run it) | safe |
| 8 sign-ins | Lists what to sign in to again | safe |
| 9 verify | Compares every restored file with the backup, byte for byte, and each checkout's commit, that of each submodule step 6 fetched and that of each git folder step 6 made anew, and names every saved ref that is missing or at another commit (a ref that only moved on from it counts as there). Links into the old home are expected to point into the new one. When the home changed, the installer answers and the files step 6 rewrote are listed as changed on purpose and not compared; a rewritten file that changed again after step 6 is compared | safe |

`--step <name>` runs one step, and `--from <name>` runs from that step on. A file that is
already right is left alone. A file in the way is moved to
`~/.local/state/ai-workstation-setup/backup/set-aside/<time>/`, never deleted.

## Infinitary on the new laptop

Do these after `restore.sh` ends and before you use the app. Do not open Infinitary earlier: a
first launch makes an empty data folder, and step 6 would have to set it aside.

1. Open Infinitary. It finds your projects, tasks, directions, automations and knowledge, which
   came back with the records in its data folder (`~/.config/infinitary` on Linux). The two
   databases come from consistent snapshots, and a leftover `-wal` or `-shm` file beside them is
   set aside, never replayed. The records step stops while Infinitary is running.
2. Open Secrets, then Access, history & recovery, then Backup and restore, and choose to
   restore. Pick the archive the restore put in
   `~/.config/ai-workstation-setup/backup/infinitary-export/` (`Secrets.infinitary-recovery`),
   then pick the recovery key file that was saved with that archive. The app then stores its key
   in the new keyring. If it says there is no keyring, create one (Passwords and Keys, or KDE
   Wallet, and make the default keyring), then try again.
3. Sign in again to each model account the app lists (Claude, Codex, Grok, OpenRouter), and to
   each forge it asks for. Connect each integration again, and pair your other computers and
   your phone again: the home's pairing key is not in the backup, so pairing makes a new one.
   Sign-ins are never in the backup.

Keep the backup current. Each save in Secrets, Access, history & recovery, Backup and restore
makes a new recovery key and never overwrites an older archive, so an archive only opens with the
key that was saved with it. After you add or change a Secret, save a new archive into
`~/.config/ai-workstation-setup/backup/infinitary-export/` and keep its key file off the laptop,
with a note of which archive it belongs to. Use the newest pair on a restore. Never save the key
file into that folder: only `*.infinitary-recovery` files there are backed up, and the folder's
other files, `Secrets.infinitary-recovery-key` included, are left out on purpose.

Open tasks: a task's working folder is not in the backup. It is a linked copy of a repository that
a restore clones fresh. After a restore, each open
task starts again from its branch or saved ref, which the backup keeps even when it was never
pushed. Work a task had not committed is lost, so commit work you care about before the laptop is
at risk.

## Sign in again

The backup never holds a key, token, password, cookie or sign-in file, encrypted or not. The one
exception is the encrypted Secrets backup file above, which only the recovery key opens. After a
restore:

- GitHub (done before the restore).
- Infinitary: its Secrets, model sign-ins, integrations and paired devices (see above).
- Claude Code: run `claude` once and sign in, and open the Claude desktop app once.
- Every tool the installer lists under "Left for you to do" (ClickUp, Composio, Google
  Workspace, an agent CLI), and the keys you keep in environment variables (`CLICKUP_TOKEN`,
  `CONTEXT7_API_KEY`, `OPENROUTER_API_KEY`).
- SSH and GPG keys, from your own safe copy.
- Timers: the installer brings back the timers it owns. Your own systemd units come back with
  the records when you back up `~/.config/systemd/user`; switch each one on with
  `systemctl --user enable --now <name>.timer` after you check the paths it names.

## What is in the backup

The daily backup (the daily-sync module, `DAILY_SYNC_BACKUP`) keeps what GitHub does not
already hold: Infinitary's data folder (on Linux `~/.config/infinitary`, on macOS `~/Library/Application Support/infinitary`; without its sign-in, forge token, integration, device pairing, website sign-in, browser profile, key and Secrets folders, the record a past move set aside, the copies of another computer's record it keeps when it runs work, its models, its caches and the working folders of tasks), with `firstmate.db` and `knowledge.db` taken from a consistent snapshot, the
Secrets backup file in `backup/infinitary-export/`, Claude Code's memory folders, this setup's saved answers and state in
`~/.config/ai-workstation-setup`, and the folders and files you add to `sources` in
`~/.config/ai-workstation-setup/backup/config.json`. It also records the manifest of every tool
version on the machine.

`databases` in the same file lists SQLite databases an app writes while the backup runs. Each run
makes a copy with SQLite's `VACUUM INTO` (or its backup API) first, backs up that copy under the
database's own name, and never the live file or its `-wal` and `-shm` files. A listed database
that cannot be copied this way stops the run; it is never copied raw. The snapshot needs Node
22.5 or newer, the `sqlite3` program or `python3`.

The repositories a restore clones first are `repos` in the same file: each has a `name`
(`dotfiles`, `template`, `vault`, or your own), a `path`, and optionally `setup` (a command run
in the clone after step 2), `relink` (a command run after the installer, such as your dotfiles'
links-only mode) and `copyTo` (a folder the clone's files are copied into). Each run names a
repository whose commit is on no branch of its remote and at no saved ref, because a restore
cannot get that commit.

### Refs that are only on this machine

A clone brings back only what the remote has. So for every checkout, every unchanged submodule
the records step fetches again, and every `repos` entry with a remote, the backup also keeps the git refs the remote would not give back: unpushed branches and
tags, the latest stash, and every other ref, such as the `refs/infinitary/*` refs where Infinitary
saves a task's work. It packs only the commits the remote does not have. The records step puts each
ref back. It never drops work a clone already has: when a ref there holds other commits, the
backed-up one goes to `refs/restored/<name>` and the step says so. A submodule's refs go back once
it is fetched; when its fetch failed, run the step again. `plan` lists what is saved under
`refs`, and `run --dry-run --list` shows what would be.

A `repos` entry whose checked-out commit was never pushed is cloned at an older one first. The
records step then checks that commit out, on its branch or detached (a detached one is saved as
`refs/restored/HEAD-<commit>`), unless the clone has uncommitted changes or sits on a detached
commit no remote has. Its `setup` command and
`copyTo` files ran on the older commit, so run them again if they matter.

The secret scan reads the files those commits add. A ref that adds a secret-named key or sign-in
file (`.env`, `*.pem`, `id_*` and the like) or content the scan flags is left out, and the run
names it. A template such as `.env.example` or an `answers.<name>.env` file is judged by its
content alone. Commit messages are not scanned. Only the newest stash is a ref; older stash entries are
not kept, and neither are commits no ref points at.

It always leaves out:

- files whose names say they hold secrets (`.env` (the installer's own `answers.env` is kept), `*.pem`, `*.key`, `id_*`,
  `.claude.json`, `.ssh/` and others), whatever the config says;
- data files with `token`, `secret`, `password` or `credential` in their name (`token.json`,
  `client_secret.json`, `api-token.txt`), and every data file in a folder named with one of those
  words or `auth/`. Source code, markup and documents are judged by their own name alone, and only
  when the word stands on its own in it: `secrets.md` and `get-token.sh` are left out, while a
  `SecretsTab.prompt.md` is kept. Stylesheets are never left out for these words, so a design
  system's `tokens.css` and `tokens/colors.css` are kept. The secret scan still reads every kept
  file. Two names are not judged this way: the branch names
  under a git checkout's `.git/refs` (or a submodule's, under `.git/modules`), so a branch called `secrets` is kept, and the Secrets archive
  in `backup/infinitary-export/`;
- any file gitleaks or the backup's own patterns flag. Only its path is reported;
- rebuildable folders (`node_modules`, `.venv`, caches) and files over `maxFileMB` (100 MB);
- one exception, per source: a source with `keepAll: true` (and its own `maxFileMB`) skips the secret-name filter, the secret scan and the size cap above, for material that may leave the machine only inside this encrypted backup, such as a folder of emails and transcripts. Name only such a folder; every file in it is encrypted and stored;
- everything in `backup/infinitary-export/` except `*.infinitary-recovery` files (the recovery key file included);
- the files of a git checkout whose commit is on its remote: the restore clones it again, and
  fetches its unchanged submodules again at the commits it records;
- a copied git folder's list of its linked worktrees (`.git/worktrees`). A linked worktree in the
  backup comes back as a repository of its own instead, with the commits of its branch or
  detached HEAD (all of its history when its checkout has no remote), and so does a submodule
  whose `.git/modules` folder is outside the backed-up folder;
- a ref whose unpushed commits add what looks like a secret (see above).

Each file is gzipped and encrypted with age before it leaves the machine. The repository holds
only `blobs/<id>.age` files named by a salted hash, an encrypted index, and the wrapped key, so
even file names stay private. A file that did not change keeps its blob, so a daily run pushes
only what changed.

The repository keeps every version in its git history, so it grows with each change. A restore
downloads only the newest version, and so does a daily backup that finds no copy of the
repository in its `store` folder. Later daily backups push from that shallow clone as usual.

## Keys

The files are encrypted to one **data key**. The repository keeps that key only wrapped, in
`keys/data-key.age`, for its **holders**: a YubiKey, or an interim software key until the
YubiKey arrives. The daily backup needs only the data key's public half, so it never asks for
the YubiKey. A restore opens the data key once (one PIN and one touch) and uses it for every file.

First setup, before the first backup:

```sh
B=~/.config/ai-workstation-setup/backup/backup.mjs
node "$B" keygen ~/.config/ai-workstation-setup/backup/secure-keys/interim-key.txt   # prints its public key
node "$B" init-key --holder <that public key>
node "$B" run --verbose        # the first upload; later runs come from the daily pass
```

Copy the interim key file to a safe place off the machine at once (a USB stick in a drawer,
or a printout). If the machine is lost, that copy is the only way in until a YubiKey holds the key.

When the YubiKey arrives (YubiKey 5 series, with the newest age and age-plugin-yubikey from
[its releases](https://github.com/str4d/age-plugin-yubikey/releases) and `pcscd` running):

```sh
age-plugin-yubikey --generate --pin-policy once --touch-policy always   # prints the YubiKey's recipient
age-plugin-yubikey --identity > ~/.config/ai-workstation-setup/backup/secure-keys/yubikey-identity.txt
node "$B" add-holder --identity <interim key file> --holder <the YubiKey's recipient> \
  --check-identity ~/.config/ai-workstation-setup/backup/secure-keys/yubikey-identity.txt
node "$B" remove-holder --identity ~/.config/ai-workstation-setup/backup/secure-keys/yubikey-identity.txt \
  --holder <the interim key's public key>
```

`add-holder` proves the new holder opens the key before it keeps the change. Enroll a second
YubiKey the same way and keep it apart from the first: with only one, losing it loses the backup.
A YubiKey identity file is not secret (the key stays on the YubiKey), so keep a copy with your
restore notes. No file is encrypted again when holders change.

## Prove it

`scripts/restore-proof.mjs` tests a backup on the machine it came from, without touching what is
there. Run it right after a backup, because it compares with your data as it is now:

```sh
node scripts/restore-proof.mjs --backup ~/.local/share/ai-workstation-setup/backup-store \
  --identity <key file> --screenshot ~/restore-proof.png
```

It needs Node 22.13 or newer, git and age. It makes a scratch home under
`~/.cache/ai-workstation-setup/` (or `--home <new folder>`), clones your repositories into it and
runs the records step. Then it runs your dotfiles' `relink` command there, with the scratch home
as its home, so the links your dotfiles make (such as `~/.claude/settings.json` through
`~/.dotfiles`) lead somewhere. It runs no installer, no apt, no sign-ins and no other part of the
dotfiles setup. A private repository needs a token in the environment, such as `GH_TOKEN`. Then it
compares that home with yours:

- projects and their settings and tags, automations, app settings, which runbooks are on, panels
  and directions, row by row;
- how many knowledge entries, sources, revisions, assessments and relations there are;
- the personal workspace, installed runbooks and panels, the skills folders, and the Claude and
  Command Code config files, byte for byte;
- each project checkout's commit and refs.

It prints each difference by name, never a value from a file or a database, and exits 1 when there
is one, 0 when there is none and 2 when it could not run. A backup without Infinitary's app
database (`firstmate.db`) always fails, with the reason the backup recorded. Work done since the
backup shows as a difference, and so does a file the backup leaves out, named with the reason:
its name, its size, or the secret scan held it back. It reads your files,
copies the two databases before it opens them, and never reads `secrets/` or the keyring. The
scratch home holds your restored data, so it is deleted at the end; `--keep` keeps it.

`--screenshot` also opens the installed app on the restored home and saves a picture of its
window (Linux only; it needs `xvfb-run`, `dbus-run-session`, `unshare`, `setpriv` and `ip`, and
a system that allows unprivileged user namespaces). The app runs with the restored home mounted
over yours, with no network but loopback, under its own D-Bus session, so nothing in it can reach
your data, your keyring or the internet. `--app <command>` names the app when it is not
`/usr/bin/infinitary`.

## Check it

- `node ~/.config/ai-workstation-setup/backup/backup.mjs verify --identity <key file>` compares
  this machine with the last backup.
- The daily report asks you for a new Secrets backup when `backup/infinitary-export/` holds no
  `*.infinitary-recovery` file, or one older than the last change to your Secrets. After a restore
  it asks too, because restoring your Secrets writes them anew.
- Do one test restore into a throwaway virtual machine before you need it for real; `restore-proof` does
  not run the dotfiles setup beyond its `relink` command, the installer or the sign-ins.
