#!/usr/bin/env bash
# Git checkout helpers: keeping a checkout at a ref, and checks on the current branch and working tree.

[[ -n "${_SCRIPTS_COMMON_GIT:-}" ]] && return 0
readonly _SCRIPTS_COMMON_GIT=1

# shellcheck source=console.sh
source "$(dirname "${BASH_SOURCE[0]}")/console.sh"

# Clones a repo into a directory if it is missing, then checks out a branch, tag or commit (detached).
# Re-running moves an existing checkout to the ref's current commit. Usage: git_sync_repo <dir> <url> <ref>
function git_sync_repo {
  local -r dir="$1" url="$2" ref="$3"
  if [[ ! -d "$dir/.git" ]]; then
    console_info "Cloning $url into $dir"
    mkdir -p "$(dirname "$dir")"
    git clone --quiet "$url" "$dir"
  fi
  if [[ "$(git -C "$dir" rev-parse HEAD)" != "$ref" ]]; then
    git -C "$dir" fetch --quiet origin "$ref"
    git -C "$dir" checkout --quiet --force --detach FETCH_HEAD
  fi
}

# Prints the current branch name. Fails on a detached HEAD, where there is no branch.
function git_current_branch {
  local branch
  branch="$(git branch --show-current)"
  [[ -n "$branch" ]] || return 1
  echo "$branch"
}

# Exits with an error when the working tree has uncommitted or untracked changes.
function git_require_clean {
  [[ -z "$(git status --porcelain)" ]] && return 0
  console_die "The working tree has uncommitted changes. Commit or stash them first."
}

# Exits with an error unless the given branch is checked out. Usage: git_require_branch <branch>
function git_require_branch {
  local -r expected="$1"
  local current
  current="$(git_current_branch)" || current="(detached HEAD)"
  [[ "$current" == "$expected" ]] && return 0
  console_die "Run this on $expected; $current is checked out."
}
