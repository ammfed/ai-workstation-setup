# Restoring on a new machine

One command brings a workstation back from its encrypted backup, in this order: this setup,
your dotfiles, your vault and raw files, your installer answers and the install, every backed-up
record byte for byte, the pinned tool versions, and last the sign-ins. Nothing that signs in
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
2. **The key.** `--identity` is the file that opens the backup: a YubiKey identity file
   (plug the YubiKey in, see [Keys](#keys)) or your interim key file.

## What each step does

| Step | What happens | Run again |
| --- | --- | --- |
| 1 template | Checks git and age, clones the backup to `~/.local/share/ai-workstation-setup/backup-store`, and opens its plan with your key | safe |
| 2 dotfiles | Clones your dotfiles repository at the backed-up commit, then runs its setup script. That script asks for your password, so without a terminal it is listed for you to run instead | safe |
| 3 vault | Clones your vault and any raw-files mirror at their backed-up commits, and copies the mirror into your raw folder when that folder is empty | safe |
| 4 installer | Puts your `answers.env` back from the backup, then runs `./install.sh --yes` with it. It runs after the vault, so the installer finds your vault instead of making an empty one. Then it runs your dotfiles' `relink` command, for links that wait for a folder the installer makes | safe |
| 5 records | Puts every backed-up file back with its content, mode and time, and links as links. A git checkout found inside a record folder is cloned again at its commit, with its changed files on top | safe |
| 6 tools | Installs the pinned versions: Node versions and global npm packages, uv, pipx and cargo tools, and the Claude Code version. Then it lists every program in `~/.local/bin` that differs from the backup, and the apt packages and snaps the backed-up machine had that are missing here, with the command to install them (it needs your password, so you run it) | safe |
| 7 sign-ins | Lists what to sign in to again | safe |
| 8 verify | Compares every restored file with the backup, byte for byte, and each checkout's commit | safe |

`--step <name>` runs one step, and `--from <name>` runs from that step on. A file that is
already right is left alone. A file in the way is moved to
`~/.local/state/ai-workstation-setup/backup/set-aside/<time>/`, never deleted.

## Sign in again

The backup never holds a key, token, password, cookie or sign-in file, encrypted or not. After a
restore:

- GitHub (done before the restore).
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
already hold: Firstmate's `data/`, `state/` and `config/` in its home and in every second-mate
home its registry lists, Claude Code's memory folders, this setup's saved answers and state in
`~/.config/ai-workstation-setup`, and the folders and files you add to `sources` in
`~/.config/ai-workstation-setup/backup/config.json`. It also records the manifest of every tool
version on the machine.

The repositories a restore clones first are `repos` in the same file: each has a `name`
(`dotfiles`, `template`, `vault`, or your own), a `path`, and optionally `setup` (a command run
in the clone after step 2), `relink` (a command run after the installer, such as your dotfiles'
links-only mode) and `copyTo` (a folder the clone's files are copied into). Each daily run names
a repository whose commit is on no branch of its remote, because a restore cannot get that commit.

It always leaves out:

- files whose names say they hold secrets (`.env` (the installer's own `answers.env` is kept), `*.pem`, `*.key`, `id_*`, `*token*`,
  `*secret*`, `*credential*`, `.claude.json`, `auth/`, `.ssh/` and others), whatever the config says;
- any file gitleaks or the backup's own patterns flag. Only its path is reported;
- rebuildable folders (`node_modules`, `.venv`, caches) and files over `maxFileMB` (100 MB);
- the files of a git checkout whose commit is on its remote: the restore clones it again.

Each file is gzipped and encrypted with age before it leaves the machine. The repository holds
only `blobs/<id>.age` files named by a salted hash, an encrypted index, and the wrapped key, so
even file names stay private. A file that did not change keeps its blob, so a daily run pushes
only what changed.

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

## Check it

- `node ~/.config/ai-workstation-setup/backup/backup.mjs verify --identity <key file>` compares
  this machine with the last backup.
- Do one test restore into a throwaway virtual machine before you need it for real.
