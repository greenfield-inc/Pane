#!/usr/bin/env bash
# Runs commands as root or as another user, and resolves the user a script acts for.

[[ -n "${_SCRIPTS_COMMON_USER:-}" ]] && return 0
readonly _SCRIPTS_COMMON_USER=1

# shellcheck source=console.sh
source "$(dirname "${BASH_SOURCE[0]}")/console.sh"

# Runs a command as root, through sudo unless already root.
function user_run_root {
  if [[ "${EUID}" -eq 0 ]]; then
    "$@"
  else
    sudo "$@"
  fi
}

# Runs a command string in a login shell as the given user. When not root, it runs as the current user.
function user_run_as {
  local -r target_user="$1"
  shift

  if [[ "${EUID}" -eq 0 ]]; then
    sudo -u "$target_user" -H bash -lc "$*"
  else
    bash -lc "$*"
  fi
}

# Sets USER_TARGET and USER_TARGET_HOME: TARGET_USER if set, else the user who ran sudo, else the current
# user. Pass --reject-root to refuse root as the target.
function user_resolve_target {
  USER_TARGET="${TARGET_USER:-${SUDO_USER:-$USER}}"
  if [[ "${1:-}" == "--reject-root" && "$USER_TARGET" == "root" ]]; then
    console_die "Run as a normal user (with sudo access), or set TARGET_USER to a non-root account."
  fi
  USER_TARGET_HOME="$(getent passwd "$USER_TARGET" | cut -d: -f6 || true)"
  if [[ -z "$USER_TARGET_HOME" || ! -d "$USER_TARGET_HOME" ]]; then
    console_die "Could not resolve home directory for user: $USER_TARGET"
  fi
}

# Runs a command string as the user chosen by user_resolve_target.
function user_run_as_target {
  user_run_as "$USER_TARGET" "$*"
}

# Adds a user to a group unless already a member. The change applies from the user's next login.
function user_ensure_group {
  local -r user="$1"
  local -r group="$2"
  if id -nG "$user" | tr ' ' '\n' | grep -Fxq "$group"; then
    console_info "User $user already in group $group"
    return 0
  fi
  console_info "Adding $user to group $group"
  user_run_root usermod -aG "$group" "$user"
  console_note "You may need to log out/in later for group membership to take effect."
}
