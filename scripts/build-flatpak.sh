#!/usr/bin/env bash

# Script to build Flatpak package from AppImage
# This should be run after the AppImage is built

set -e

# shellcheck source=lib/scripts-common/all.sh
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib/scripts-common/all.sh"

echo "Building Flatpak package for Pane..."

cmd_require flatpak-builder "Install it with: sudo apt install flatpak-builder"

# Check if AppImage exists
APPIMAGE=$(ls dist-electron/Pane-*-linux-x86_64.AppImage 2>/dev/null | head -n1)
if [ -z "$APPIMAGE" ]; then
    console_die "No AppImage found in dist-electron/. Build the x64 AppImage first on an x64 Linux host: pnpm run build:linux:x64"
fi

echo "Found AppImage: $APPIMAGE"

# Install required runtime and SDK if not present
echo "Installing Flatpak runtime and SDK..."
flatpak install -y flathub org.freedesktop.Platform//23.08 org.freedesktop.Sdk//23.08 org.electronjs.Electron2.BaseApp//23.08 || true

# Update the manifest with the actual AppImage path
sed -i "s|path: dist-electron/Pane-\*.AppImage|path: $APPIMAGE|" com.dcouple.pane.yml

# Build the Flatpak
echo "Building Flatpak..."
flatpak-builder --force-clean --repo=repo build-dir com.dcouple.pane.yml

# Create a single-file bundle
echo "Creating Flatpak bundle..."
flatpak build-bundle repo pane.flatpak com.dcouple.pane

# Restore the manifest
git checkout com.dcouple.pane.yml

echo "Flatpak bundle created: pane.flatpak"
echo ""
echo "To install locally:"
echo "  flatpak install pane.flatpak"
echo ""
echo "To run:"
echo "  flatpak run com.dcouple.pane"
