const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'screen-helper', 'main.swift');
const TARGETS = { arm64: 'arm64-apple-macos12.3', x64: 'x86_64-apple-macos12.3' };

/**
 * Builds the macOS `pane-screen` helper (screen-helper/), which shows the Mac's screen on a phone,
 * for one Electron arch, and returns the binary's path. Needs Xcode's command line tools.
 */
function buildPaneScreen(arch = process.arch) {
  const target = TARGETS[arch];
  if (!target) throw new Error(`pane-screen has no Swift target for ${arch}, so the package was not built. Add it to TARGETS in scripts/build-pane-screen.js.`);
  const binary = path.join(ROOT, 'screen-helper', '.build', arch, 'pane-screen');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  console.log(`[pane-screen] Building for ${target}`);
  execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-target', target, '-o', binary, SOURCE], { stdio: 'inherit' });
  return binary;
}

module.exports = { buildPaneScreen };

if (require.main === module) console.log(buildPaneScreen(process.argv[2]));
