#!/usr/bin/env bash
# Finds the calling script's folder and its repository root, independent of the current directory.

[[ -n "${_SCRIPTS_COMMON_PATH:-}" ]] && return 0
readonly _SCRIPTS_COMMON_PATH=1

# Prints the absolute folder of the script that calls this function, following symlinks.
function path_script_dir {
  dirname "$(readlink -f "${BASH_SOURCE[1]}")"
}

# Prints the root of the git repository holding the given folder (default: the calling script's folder). Works
# from a git worktree. Fails outside a repository. Usage: path_repo_root [dir]
function path_repo_root {
  local dir="${1:-}"
  [[ -n "$dir" ]] || dir="$(dirname "$(readlink -f "${BASH_SOURCE[1]}")")"
  git -C "$dir" rev-parse --show-toplevel 2>/dev/null
}
