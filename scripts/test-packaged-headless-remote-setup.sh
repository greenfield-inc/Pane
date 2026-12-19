#!/usr/bin/env bash
set -euo pipefail

# shellcheck source=lib/scripts-common/all.sh
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib/scripts-common/all.sh"


appimage="${1:-}"
if [[ -z "$appimage" || ! -f "$appimage" ]]; then
  DIE_STATUS=2 console_die "Usage: $0 <Pane.AppImage>"
fi
appimage_dir="$(cd "$(dirname "$appimage")" && pwd)"
appimage="$appimage_dir/$(basename "$appimage")"

declare pane_dir output_file extract_dir
tempdir_make pane_dir
tempdir_make_file output_file
tempdir_make extract_dir

(
  cd "$extract_dir"
  "$appimage" --appimage-extract >/dev/null
  test -x squashfs-root/pane
  test -L squashfs-root/Pane
  test "$(readlink squashfs-root/Pane)" = pane
)

# Exercise the actual packaged Electron/SQLite ABI on the native runner before
# accepting the print-only setup path as proof that the package can run.
case "$(uname -m)" in
  x86_64) expected_arch=x64 ;;
  aarch64|arm64) expected_arch=arm64 ;;
  *) DIE_STATUS=2 console_die 'Unsupported native runner architecture' ;;
esac
env ELECTRON_RUN_AS_NODE=1 PANE_DIR="$pane_dir" PANE_EXPECTED_ARCH="$expected_arch" \
  "$extract_dir/squashfs-root/pane" -e '
    const { createRequire } = require("node:module");
    const packed = createRequire(process.argv[1]);
    if (process.arch !== process.env.PANE_EXPECTED_ARCH) throw new Error("Packaged runtime architecture differs from runner");
    const db = new (packed("better-sqlite3-multiple-ciphers"))(":memory:");
    if (db.prepare("SELECT 42 AS value").get().value !== 42) throw new Error("Packaged SQLite round trip failed");
    db.close();
    console.log(JSON.stringify({ packagedVersion: packed("./package.json").version, electron: process.versions.electron, node: process.versions.node, arch: process.arch, sqliteRoundTrip: true }));
  ' "$extract_dir/squashfs-root/resources/app.asar/package.json"

# Bounded: remote setup is a print-and-exit path that takes seconds. Without a
# limit a packaged app that never exits hangs the release job until the runner
# times out, with the app's own output still trapped in $output_file and never
# printed, which leaves nothing to debug from.
timeout_seconds="${PANE_HEADLESS_SETUP_TIMEOUT:-180}"

set +e
timeout --kill-after=15s "$timeout_seconds" \
  env -u DISPLAY \
  "$appimage" \
  --appimage-extract-and-run \
  --no-sandbox \
  --ozone-platform=headless \
  --remote-setup \
  --label "Headless CI" \
  --pane-dir "$pane_dir" \
  --prefer-tunnel ssh \
  --no-install-service >"$output_file" 2>&1
exit_code=$?
set -e

echo "--- packaged Pane remote setup output (exit $exit_code) ---"
cat "$output_file"
echo "--- end output ---"

if [[ $exit_code -eq 124 || $exit_code -eq 137 ]]; then
  console_error "Packaged Pane remote setup did not exit within ${timeout_seconds}s."
  console_die "Setup is a print-and-exit path, so this means it blocked or threw without exiting."
fi

if [[ $exit_code -ne 0 ]]; then
  DIE_STATUS="$exit_code" console_die "Packaged Pane remote setup exited with code $exit_code."
fi

if grep -Eq 'Missing X server|platform failed to initialize' "$output_file"; then
  console_die "Packaged Pane attempted to initialize a display during remote setup."
fi

grep -q 'Pane remote daemon setup' "$output_file"
grep -q 'pane-remote://' "$output_file"
