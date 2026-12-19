#!/usr/bin/env bash
# Reads repository facts with the GitHub CLI (gh), which must be installed and signed in.

[[ -n "${_SCRIPTS_COMMON_GH:-}" ]] && return 0
readonly _SCRIPTS_COMMON_GH=1

# Prints the owner/name of the GitHub repository for the current directory.
function gh_current_repo {
  gh repo view --json nameWithOwner --jq .nameWithOwner
}

# Prints a repository's default branch. Usage: gh_default_branch [owner/name] (default: the current repo)
function gh_default_branch {
  local repo="${1:-}"
  [[ -n "$repo" ]] || repo="$(gh_current_repo)"
  gh api "repos/${repo}" --jq .default_branch
}
