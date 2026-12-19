#!/usr/bin/env bash
# Docker install and container replacement on Debian and Ubuntu.

[[ -n "${_SCRIPTS_COMMON_DOCKER:-}" ]] && return 0
readonly _SCRIPTS_COMMON_DOCKER=1

_docker_lib_dir="$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=apt.sh
source "$_docker_lib_dir/apt.sh"
# shellcheck source=systemd.sh
source "$_docker_lib_dir/systemd.sh"
# shellcheck source=user.sh
source "$_docker_lib_dir/user.sh"

# Installs Docker, enables and starts its service, and adds the given user to the docker group.
function docker_ensure {
  apt_ensure_pkg docker.io
  systemd_ensure_started docker
  user_ensure_group "$1" docker
}

# Replaces a container: removes any existing one with this name, then runs it detached with the remaining
# args. Usage: docker_recreate_container <name> [docker run args...]
function docker_recreate_container {
  local -r name="$1"
  shift
  if user_run_root docker ps -a --format '{{.Names}}' | grep -Fxq "$name"; then
    user_run_root docker rm -f "$name" >/dev/null || true
  fi
  user_run_root docker run -d --name "$name" "$@" >/dev/null
}
