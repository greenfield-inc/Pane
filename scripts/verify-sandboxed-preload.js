const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const distDirectory = path.join(repoRoot, 'main', 'dist', 'main', 'src');

/**
 * A sandboxed preload may require only `electron`: anything else fails at runtime. `exposes` says
 * whether the bundle must expose an API to the page (Pane's window does; an approval page's
 * and a browser tab's preloads expose nothing to the page, D-680).
 */
const bundles = [
  { file: 'preload.js', exposes: true },
  { file: 'approvalPagePreload.js', exposes: false },
  { file: 'browserPagePreload.js', exposes: false },
];

for (const { file, exposes } of bundles) {
  const preloadPath = path.join(distDirectory, file);
  if (!fs.existsSync(preloadPath)) {
    throw new Error(`Sandboxed preload bundle was not created: ${preloadPath}`);
  }

  const source = fs.readFileSync(preloadPath, 'utf8');
  const requireCallCount = source.match(/\brequire\s*\(/g)?.length ?? 0;
  const runtimeRequires = [...source.matchAll(/\brequire\((['"])([^'"]+)\1\)/g)]
    .map((match) => match[2]);
  const unsupportedRequires = [...new Set(runtimeRequires.filter((specifier) => specifier !== 'electron'))];

  if (runtimeRequires.length !== requireCallCount) {
    throw new Error(`Sandboxed preload ${file} has a dynamic runtime require`);
  }

  if (unsupportedRequires.length > 0) {
    throw new Error(`Sandboxed preload ${file} has unsupported runtime requires: ${unsupportedRequires.join(', ')}`);
  }

  if (exposes && !source.includes('exposeInMainWorld')) {
    throw new Error(`Sandboxed preload bundle ${file} does not expose the renderer API`);
  }
  if (!exposes && source.includes('exposeInMainWorld')) {
    throw new Error(`Sandboxed preload bundle ${file} must not expose anything to the page`);
  }

  console.log(`Sandboxed preload bundle ${file} verified (${runtimeRequires.length} Electron require).`);
}
