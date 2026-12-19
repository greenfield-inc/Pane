#!/usr/bin/env bash
# Idempotent snap installs.

[[ -n "${_SCRIPTS_COMMON_SNAP:-}" ]] && return 0
readonly _SCRIPTS_COMMON_SNAP=1

# shellcheck source=console.sh
source "$(dirname "${BASH_SOURCE[0]}")/console.sh"
# shellcheck source=user.sh
source "$(dirname "${BASH_SOURCE[0]}")/user.sh"

# Installs a snap unless it is already installed. Extra args (such as --classic) go to snap install.
function snap_ensure {
  local -r name="$1"
  shift
  if snap list "$name" >/dev/null 2>&1; then
    console_info "Snap already installed: $name"
    return 0
  fi
  console_info "Installing snap: $name"
  user_run_root snap install "$name" "$@"
}
