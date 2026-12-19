#!/usr/bin/env bash
# Prints a script's usage from its header comment, so the help text lives in one place.

[[ -n "${_SCRIPTS_COMMON_USAGE:-}" ]] && return 0
readonly _SCRIPTS_COMMON_USAGE=1

# Prints the comment block at the top of a file (default: the running script), skipping the shebang and
# stopping at the first line that is not a comment, with the leading "# " removed. Usage: usage_from_header [file]
function usage_from_header {
  local -r file="${1:-$0}"
  sed -n '1{/^#!/d}; /^#/!q; s/^# \{0,1\}//p' "$file"
}
