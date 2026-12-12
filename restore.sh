#!/usr/bin/env bash
# restore.sh - bring a workstation back from its encrypted backup (Linux, macOS, WSL).
#
# Makes sure Node.js 20+ exists the same way install.sh does (per user, with nvm), then hands
# every argument to lib/restore.mjs, which runs the steps in order. See docs/restore.md.
#   ./restore.sh --backup <repo URL or path> --identity <key file> [--dry-run] [--step <name>]

set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# install.sh installs Node.js when it is missing and then runs the installer; with --help the
# installer only prints its usage, so this is the same bootstrap with nothing else installed.
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' 2>/dev/null; then
  "$here/install.sh" --yes --help >/dev/null
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  # shellcheck source=/dev/null
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
fi

exec node "$here/lib/restore.mjs" "$@"
