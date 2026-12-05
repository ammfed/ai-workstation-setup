#!/bin/sh
# One script under each client-side hook name in git's global hooks folder (core.hooksPath).
# Installed by ai-workstation-setup (claude-code module, CLAUDE_SECRET_SCAN, off unless you say yes).
#
# pre-commit scans the staged changes for secrets with gitleaks (its documented pre-commit
# command) and stops the commit when it finds one. Every hook name then runs the repository's
# own hook of the same name, so this folder takes no repository hook away.
# A false positive: mark the line with a "gitleaks:allow" comment, or commit with --no-verify.
name=$(basename "$0")

if [ "$name" = pre-commit ]; then
  if command -v gitleaks >/dev/null 2>&1; then
    if ! gitleaks git --pre-commit --redact --staged --verbose; then
      echo "Secret scan: gitleaks found what looks like a secret in the staged changes (above). Take it out, or mark a false positive with a gitleaks:allow comment." >&2
      exit 1
    fi
  else
    echo "Secret scan: gitleaks is not on PATH, so this commit was not scanned." >&2
  fi
fi

# The repository's own hook lives in its common git folder (shared by every worktree).
common=$(git rev-parse --git-common-dir 2>/dev/null) || exit 0
own="$common/hooks/$name"
if [ -x "$own" ]; then
  exec "$own" "$@"
fi
exit 0
