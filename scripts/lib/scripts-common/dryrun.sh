#!/usr/bin/env bash
# Runs commands, or only prints them when DRY_RUN is 1 or true.

[[ -n "${_SCRIPTS_COMMON_DRYRUN:-}" ]] && return 0
readonly _SCRIPTS_COMMON_DRYRUN=1

# Succeeds when DRY_RUN is 1 or true.
function dryrun_enabled {
  [[ "${DRY_RUN:-}" == "1" || "${DRY_RUN:-}" == "true" ]]
}

# Prints "+ <command>" and runs it, unless dryrun_enabled, when it only prints. Usage: dryrun_run <command>...
function dryrun_run {
  echo "+ $*"
  dryrun_enabled && return 0
  "$@"
}
