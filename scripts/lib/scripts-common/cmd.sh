#!/usr/bin/env bash
# Checks for commands on PATH.

[[ -n "${_SCRIPTS_COMMON_CMD:-}" ]] && return 0
readonly _SCRIPTS_COMMON_CMD=1

# shellcheck source=console.sh
source "$(dirname "${BASH_SOURCE[0]}")/console.sh"

# Succeeds when the command exists.
function cmd_exists {
  command -v "$1" >/dev/null 2>&1
}

# Exits with an error when the command does not exist. An optional second argument is appended to the message,
# such as how to install it. Usage: cmd_require <command> [hint]
function cmd_require {
  local -r name="$1" hint="${2:-}"
  cmd_exists "$name" && return 0
  console_die "Required command not found: ${name}${hint:+. $hint}"
}

# Prints the first of the given commands that exists, or fails when none does. For alternatives such as
# sha256sum and shasum, or several browser names. Usage: cmd_first_of <command>...
function cmd_first_of {
  local name
  for name in "$@"; do
    if cmd_exists "$name"; then
      echo "$name"
      return 0
    fi
  done
  return 1
}
