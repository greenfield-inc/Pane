#!/usr/bin/env bash
# Installs or updates a copy of the scripts-common Bash modules from GitHub.
#
#   update.sh [--ref <tag|branch|commit>] [--dest <dir>]
#
# --ref defaults to the latest GitHub release, or main when there is none. --dest defaults to the folder this
# script is in, so a vendored copy updates itself. The folder's contents are replaced as a whole, and its
# VERSION file records the ref and commit that were installed. Needs curl and tar. Self-contained (sources no
# module) so it can also run piped from curl for the first install.

set -o errexit -o nounset -o pipefail

readonly REPO="awalsh128/scripts-common"
readonly API="https://api.github.com/repos/${REPO}"

function fail {
  echo "update.sh: error: $*" >&2
  exit 1
}

function usage {
  echo "Usage: update.sh [--ref <tag|branch|commit>] [--dest <dir>]" >&2
  exit "$1"
}

# Prints the latest release tag, or main when the repo has no release yet.
function latest_ref {
  local tag
  tag="$(curl -fsSL "${API}/releases/latest" 2>/dev/null | sed -n 's/^ *"tag_name": *"\([^"]*\)".*/\1/p')" || true
  echo "${tag:-main}"
}

# Prints the full commit SHA that a ref points to.
function resolve_commit {
  curl -fsSL -H "Accept: application/vnd.github.sha" "${API}/commits/$1" ||
    fail "Could not resolve ref '$1' in ${REPO}."
}

# Downloads the repo at a commit and copies its bash/lib files into the given folder.
function fetch_lib {
  local -r commit="$1" out="$2"
  local archive_dir
  archive_dir="$(mktemp -d)"
  curl -fsSL "https://codeload.github.com/${REPO}/tar.gz/${commit}" |
    tar -xz -C "$archive_dir" --strip-components=1 ||
    {
      rm -rf "$archive_dir"
      fail "Could not download ${REPO} at ${commit}."
    }
  [[ -f "$archive_dir/bash/lib/all.sh" ]] || {
    rm -rf "$archive_dir"
    fail "${REPO} at ${commit} has no bash/lib/all.sh."
  }
  cp -p "$archive_dir"/bash/lib/* "$out"/
  rm -rf "$archive_dir"
}

function main {
  local ref="" dest=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
    --ref) ref="${2:?--ref needs a value}" && shift 2 ;;
    --dest) dest="${2:?--dest needs a value}" && shift 2 ;;
    -h | --help) usage 0 ;;
    *) usage 2 ;;
    esac
  done
  if [[ -z "$dest" ]]; then
    [[ -f "${BASH_SOURCE[0]:-}" ]] || fail "Pass --dest when running from a pipe."
    dest="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  fi
  command -v curl >/dev/null || fail "curl is required."
  command -v tar >/dev/null || fail "tar is required."

  [[ -n "$ref" ]] || ref="$(latest_ref)"
  local commit
  commit="$(resolve_commit "$ref")"

  # Build the new copy beside the old one, then swap folders, so a failed download leaves the old copy intact.
  mkdir -p "$(dirname "$dest")"
  local staged
  staged="$(mktemp -d "$(dirname "$dest")/.scripts-common.XXXXXX")"
  fetch_lib "$commit" "$staged"
  printf 'ref=%s\ncommit=%s\n' "$ref" "$commit" >"$staged/VERSION"
  chmod 755 "$staged"
  if [[ -d "$dest" ]]; then
    mv "$dest" "${staged}.old"
    mv "$staged" "$dest"
    rm -rf "${staged}.old"
  else
    mv "$staged" "$dest"
  fi
  echo "update.sh: installed ${REPO} ${ref} (${commit:0:7}) into ${dest}"
}

main "$@"
