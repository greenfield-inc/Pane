#!/usr/bin/env bash
# Temporary directories and files removed when the script exits.

[[ -n "${_SCRIPTS_COMMON_TEMPDIR:-}" ]] && return 0
readonly _SCRIPTS_COMMON_TEMPDIR=1

_tempdir_paths=()

function _tempdir_cleanup {
  local path
  for path in "${_tempdir_paths[@]}"; do rm -rf -- "$path"; done
}

# Adds a path to remove on exit. The EXIT trap is chained onto any EXIT trap set earlier instead of replacing
# it.
function _tempdir_track {
  if [[ ${#_tempdir_paths[@]} -eq 0 ]]; then
    local prev
    prev="$(trap -p EXIT | sed -e "s/^trap -- '\(.*\)' EXIT$/\1/")"
    # shellcheck disable=SC2064
    trap "_tempdir_cleanup${prev:+; $prev}" EXIT
  fi
  _tempdir_paths+=("$1")
}

# Creates a temp directory and stores its path in the variable named by $1 (default TMP_DIR).
function tempdir_make {
  local -r var="${1:-TMP_DIR}"
  local dir
  dir="$(mktemp -d)"
  _tempdir_track "$dir"
  printf -v "$var" '%s' "$dir"
}

# Creates an empty temp file and stores its path in the variable named by $1 (default TMP_FILE).
function tempdir_make_file {
  local -r var="${1:-TMP_FILE}"
  local file
  file="$(mktemp)"
  _tempdir_track "$file"
  printf -v "$var" '%s' "$file"
}
