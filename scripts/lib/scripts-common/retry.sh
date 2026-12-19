#!/usr/bin/env bash
# Polls a command until it succeeds or a time limit passes.

[[ -n "${_SCRIPTS_COMMON_RETRY:-}" ]] && return 0
readonly _SCRIPTS_COMMON_RETRY=1

# Runs a command every <interval> seconds until it succeeds (returns 0) or <timeout> seconds have passed
# (returns 1). The command always runs at least once. Usage: retry_until <timeout> <interval> <command>...
function retry_until {
  local -r timeout="$1" interval="$2"
  shift 2
  local -r deadline=$((SECONDS + timeout))
  while true; do
    "$@" && return 0
    ((SECONDS + interval <= deadline)) || return 1
    sleep "$interval"
  done
}
