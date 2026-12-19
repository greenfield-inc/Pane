#!/usr/bin/env bash
# Sources every scripts-common module, for scripts that want all of them after one source line.

# shellcheck source=console.sh
source "$(dirname "${BASH_SOURCE[0]}")/console.sh"
# shellcheck source=cmd.sh
source "$(dirname "${BASH_SOURCE[0]}")/cmd.sh"
# shellcheck source=path.sh
source "$(dirname "${BASH_SOURCE[0]}")/path.sh"
# shellcheck source=user.sh
source "$(dirname "${BASH_SOURCE[0]}")/user.sh"
# shellcheck source=tempdir.sh
source "$(dirname "${BASH_SOURCE[0]}")/tempdir.sh"
# shellcheck source=file.sh
source "$(dirname "${BASH_SOURCE[0]}")/file.sh"
# shellcheck source=dryrun.sh
source "$(dirname "${BASH_SOURCE[0]}")/dryrun.sh"
# shellcheck source=prompt.sh
source "$(dirname "${BASH_SOURCE[0]}")/prompt.sh"
# shellcheck source=retry.sh
source "$(dirname "${BASH_SOURCE[0]}")/retry.sh"
# shellcheck source=usage.sh
source "$(dirname "${BASH_SOURCE[0]}")/usage.sh"
# shellcheck source=apt.sh
source "$(dirname "${BASH_SOURCE[0]}")/apt.sh"
# shellcheck source=systemd.sh
source "$(dirname "${BASH_SOURCE[0]}")/systemd.sh"
# shellcheck source=snap.sh
source "$(dirname "${BASH_SOURCE[0]}")/snap.sh"
# shellcheck source=git.sh
source "$(dirname "${BASH_SOURCE[0]}")/git.sh"
# shellcheck source=gh.sh
source "$(dirname "${BASH_SOURCE[0]}")/gh.sh"
# shellcheck source=docker.sh
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
