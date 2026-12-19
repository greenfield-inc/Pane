#!/usr/bin/env bash
# Asks the person running the script to confirm. When stdin is not a terminal, nobody can answer, so each
# prompt takes its safe default instead of waiting.

[[ -n "${_SCRIPTS_COMMON_PROMPT:-}" ]] && return 0
readonly _SCRIPTS_COMMON_PROMPT=1

# Asks a yes/no question and succeeds on yes. The default (y or n, default n) applies to an empty answer and
# when stdin is not a terminal. Usage: prompt_confirm <question> [y|n]
function prompt_confirm {
  local -r question="$1" default="${2:-n}"
  local hint="[y/N]" reply=""
  [[ "$default" == "y" ]] && hint="[Y/n]"
  if [[ -t 0 ]]; then
    read -r -p "$question $hint " reply || reply=""
  fi
  reply="${reply:-$default}"
  [[ "$reply" =~ ^[Yy] ]]
}

# Asks the person to type a phrase exactly, for destructive steps, and succeeds only when they do. Fails when
# stdin is not a terminal. Usage: prompt_typed <phrase> [message]
function prompt_typed {
  local -r phrase="$1"
  local message="${2:-}" reply=""
  [[ -n "$message" ]] || message="Type '$phrase' to continue:"
  [[ -t 0 ]] || return 1
  read -r -p "$message " reply || return 1
  [[ "$reply" == "$phrase" ]]
}

# Waits for Enter, for a step the person does elsewhere. Returns at once when stdin is not a terminal.
# Usage: prompt_pause [message]
function prompt_pause {
  [[ -t 0 ]] || return 0
  read -r -p "${1:-Press Enter to continue.} " _ || true
}
