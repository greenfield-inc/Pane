#!/usr/bin/env bash
# Timestamped messages, section headings and step markers for scripts. Errors go to stderr, everything else to
# stdout. Colour is used only when that stream is a terminal and NO_COLOR is unset (https://no-color.org).

[[ -n "${_SCRIPTS_COMMON_CONSOLE:-}" ]] && return 0
readonly _SCRIPTS_COMMON_CONSOLE=1

readonly _CONSOLE_GREEN='\033[0;32m'
readonly _CONSOLE_BLUE='\033[0;34m'
readonly _CONSOLE_CYAN='\033[0;36m'
readonly _CONSOLE_YELLOW='\033[1;33m'
readonly _CONSOLE_RED='\033[0;31m'
readonly _CONSOLE_RESET='\033[0m'

# Prints text in a colour to a file descriptor, dropping the colour when it should not be used.
# Usage: _console_print <fd> <colour> <text>
function _console_print {
  local -r fd="$1" colour="$2" text="$3"
  if [[ -z "${NO_COLOR:-}" && -t "$fd" ]]; then
    printf '%b%s%b\n' "$colour" "$text" "$_CONSOLE_RESET" >&"$fd"
  else
    printf '%s\n' "$text" >&"$fd"
  fi
}

function console_info {
  _console_print 1 "$_CONSOLE_GREEN" "[$(date +%H:%M:%S)] $*"
}

# Prints something the reader should notice but that is not an error.
function console_note {
  _console_print 1 "$_CONSOLE_YELLOW" "[$(date +%H:%M:%S)] $*"
}

function console_error {
  _console_print 2 "$_CONSOLE_RED" "[$(date +%H:%M:%S)] $*"
}

# Prints an error and exits with DIE_STATUS (default 1).
function console_die {
  console_error "$*"
  exit "${DIE_STATUS:-1}"
}

# Prints a top-level heading.
function console_h1 {
  _console_print 1 "$_CONSOLE_BLUE" "================================================="
  _console_print 1 "$_CONSOLE_BLUE" "  ${1}"
  _console_print 1 "$_CONSOLE_BLUE" "================================================="
  echo ""
}

# Prints a second-level heading.
function console_h2 {
  echo ""
  _console_print 1 "$_CONSOLE_CYAN" "${1}"
  _console_print 1 "$_CONSOLE_CYAN" "-------------------------------------------------"
  echo ""
}

# Prints the start of a step in a longer procedure: "==> <title>".
function console_step {
  echo ""
  _console_print 1 "$_CONSOLE_BLUE" "==> $*"
}

# Prints a step that only a person can do, such as a change in a web console: "[MANUAL] <text>".
function console_manual {
  echo ""
  _console_print 1 "$_CONSOLE_YELLOW" "[MANUAL] $*"
}
