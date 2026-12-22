#!/usr/bin/env bash
# install.sh - entry point on Linux, macOS and WSL.
#
# The installer itself is lib/installer.mjs and needs Node.js 20+. This script
# only makes sure Node exists (installing it per-user with nvm when missing, so no
# sudo and no root-owned npm globals), then hands every argument over.
# Run ./install.sh --help for the options.

set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
node_min=20
# The Node.js major nvm installs. Not --lts: the Node 26 build needs libatomic.so.1, which a
# fresh Ubuntu (WSL) image does not ship, so it installs but does not run.
node_install=24
nvm_version=v0.40.7

dry_run=0
assume_yes=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    -y | --yes | --non-interactive) assume_yes=1 ;;
  esac
done

in_wsl=0
if [ -n "${WSL_DISTRO_NAME:-}" ] || grep -qi microsoft /proc/version 2>/dev/null; then in_wsl=1; fi

# Inside WSL the clone must live in the Linux file system: /mnt/<drive> is Windows (slow,
# no Linux permissions, CRLF line endings). See docs/windows-wsl.md.
if [ "$in_wsl" -eq 1 ]; then
  case "$here" in
    /mnt/[a-zA-Z] | /mnt/[a-zA-Z]/*)
      echo "This clone is on a Windows drive ($here). Inside WSL, clone it into Linux and run it there:" >&2
      echo "  git clone https://github.com/ammfed/ai-workstation-setup ~/ai-workstation-setup && cd ~/ai-workstation-setup && ./install.sh" >&2
      exit 2
      ;;
  esac
fi

# The Node.js on PATH, never the Windows one WSL appends to PATH (node.exe under /mnt/c).
node_major() {
  local bin
  bin=$(command -v node 2>/dev/null) || { echo 0; return; }
  case "$bin" in /mnt/[a-zA-Z]/*) echo 0; return ;; esac
  "$bin" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

load_nvm() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  # shellcheck source=/dev/null
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
  return 0
}

if [ "$(node_major)" -lt "$node_min" ]; then
  load_nvm
fi

install_node() {
  curl -o- "https://raw.githubusercontent.com/nvm-sh/nvm/${nvm_version}/install.sh" | bash && load_nvm && nvm install "$node_install"
}

# Node.js is installed without a question when missing: nothing else can be shown without it,
# and it is for this user only. At a terminal two plain lines say so and nvm's own output goes
# to a log that is shown only when it fails; with --yes the output prints as it happens.
if [ "$(node_major)" -lt "$node_min" ]; then
  install_cmd="curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/${nvm_version}/install.sh | bash && nvm install ${node_install}"
  if [ "$assume_yes" -eq 0 ] && [ -t 0 ] && [ -t 1 ]; then
    echo "  Getting ready: installing Node.js, a small helper this setup runs on."
    echo "  It is for your user only and takes a minute or two."
    quiet=1
  else
    echo "The installer needs Node.js ${node_min}+ (found: $(node --version 2>/dev/null || echo none))."
    quiet=0
  fi
  if [ "$dry_run" -eq 1 ]; then
    echo "  ~ would run: $install_cmd"
    echo "No plan yet: the plan shows after Node.js is installed."
    echo "Install Node.js ${node_min}+ and repeat the dry run, or run without --dry-run."
    exit 0
  fi
  if ! command -v curl >/dev/null 2>&1; then
    echo "curl is needed to install Node.js. Install curl with your package manager, or install Node.js ${node_min}+ yourself, then re-run." >&2
    exit 1
  fi
  if [ "$assume_yes" -eq 0 ] && [ ! -t 0 ]; then
    echo "No terminal to ask on. Re-run with --yes to install Node.js with nvm, or install Node.js ${node_min}+ first." >&2
    exit 1
  fi
  if [ "$quiet" -eq 1 ]; then
    log=$(mktemp "${TMPDIR:-/tmp}/node-install.XXXXXX")
    if ! install_node >"$log" 2>&1; then
      tail -n 20 "$log" >&2
      echo "Node.js did not install. The whole log is in $log" >&2
      exit 1
    fi
    rm -f "$log"
  else
    install_node
  fi
  load_nvm
  if [ "$(node_major)" -lt "$node_min" ]; then
    echo "Node.js is still not available. Open a new terminal and re-run ./install.sh." >&2
    exit 1
  fi
fi

exec node "$here/lib/installer.mjs" "$@"
