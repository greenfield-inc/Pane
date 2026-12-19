#!/usr/bin/env bash
# Idempotent systemd service setup.

[[ -n "${_SCRIPTS_COMMON_SYSTEMD:-}" ]] && return 0
readonly _SCRIPTS_COMMON_SYSTEMD=1

# shellcheck source=console.sh
source "$(dirname "${BASH_SOURCE[0]}")/console.sh"
# shellcheck source=user.sh
source "$(dirname "${BASH_SOURCE[0]}")/user.sh"

# Enables a service and starts it, skipping each step that is already done.
function systemd_ensure_started {
  local -r svc="$1"
  if ! user_run_root systemctl is-enabled "$svc" >/dev/null 2>&1; then
    console_info "Enabling service: $svc"
    user_run_root systemctl enable "$svc"
  fi
  if user_run_root systemctl is-active "$svc" >/dev/null 2>&1; then
    console_info "Service already active: $svc"
    return 0
  fi
  console_info "Starting service: $svc"
  user_run_root systemctl start "$svc"
}
