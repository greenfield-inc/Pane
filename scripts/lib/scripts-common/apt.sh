#!/usr/bin/env bash
# Idempotent APT package installs for Debian and Ubuntu.

[[ -n "${_SCRIPTS_COMMON_APT:-}" ]] && return 0
readonly _SCRIPTS_COMMON_APT=1

# shellcheck source=console.sh
source "$(dirname "${BASH_SOURCE[0]}")/console.sh"
# shellcheck source=user.sh
source "$(dirname "${BASH_SOURCE[0]}")/user.sh"

_apt_updated=0

# Runs apt-get update the first time it is called in this script, and does nothing after that.
function apt_update_once {
  [[ "$_apt_updated" -eq 1 ]] && return 0
  console_info "Running apt-get update"
  user_run_root apt-get update -y
  _apt_updated=1
}

# Installs a package unless it is already installed.
function apt_ensure_pkg {
  local -r pkg="$1"
  if dpkg -s "$pkg" >/dev/null 2>&1; then
    console_info "Package already installed: $pkg"
    return 0
  fi
  apt_update_once
  console_info "Installing package: $pkg"
  user_run_root apt-get install -y "$pkg"
}
