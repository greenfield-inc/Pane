#!/usr/bin/env bash
# Writes whole files with a given owner and mode, creating parent directories.

[[ -n "${_SCRIPTS_COMMON_FILE:-}" ]] && return 0
readonly _SCRIPTS_COMMON_FILE=1

# shellcheck source=user.sh
source "$(dirname "${BASH_SOURCE[0]}")/user.sh"

# Writes content to a root-owned file. Usage: file_write_root <path> <mode> <content>
function file_write_root {
  local -r path="$1" mode="$2" content="$3"
  local tmp
  tmp="$(mktemp)"
  printf '%s' "$content" >"$tmp"
  user_run_root install -D -m "$mode" "$tmp" "$path"
  rm -f "$tmp"
}

# Writes content to a file owned by a user. Usage: file_write_user <user> <path> <mode> <content>
function file_write_user {
  local -r target_user="$1" path="$2" mode="$3" content="$4"
  local tmp
  tmp="$(mktemp)"
  printf '%s' "$content" >"$tmp"
  user_run_root install -D -o "$target_user" -g "$target_user" -m "$mode" "$tmp" "$path"
  rm -f "$tmp"
}
