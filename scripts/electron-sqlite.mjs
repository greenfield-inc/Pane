#!/usr/bin/env node
// Compiles SQLite for Electron once per computer, not once per worktree. No
// build for this Electron version can be downloaded, so @electron/rebuild
// compiles it from source, which takes minutes.
//
//   restore  before @electron/rebuild: puts this computer's copy in place with
//            the mark @electron/rebuild leaves on its own builds, so it skips it
//   save     after it: keeps a copy of a new build, if Electron can load it
//
// `postinstall` and `electron:rebuild` run both. Delete the folder `restore`
// names to compile again.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BINARY = 'better_sqlite3.node';
const MARK = '.forge-meta';

/** Whether Electron loads this module, or null when Electron cannot run here. */
export function loadsInElectron(file) {
  const probe = "let ok = true; try { process.dlopen({ exports: {} }, process.argv[1]); } catch { ok = false; } console.log(ok ? 'loads' : 'fails');";
  try {
    const electron = createRequire(import.meta.url)('electron');
    const { stdout } = spawnSync(electron, ['-e', probe, file], {
      encoding: 'utf8', timeout: 60_000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    return stdout?.includes('loads') ? true : stdout?.includes('fails') ? false : null;
  } catch {
    return null;
  }
}

function sameFile(a, b) {
  return fs.existsSync(a) && fs.existsSync(b) && fs.readFileSync(a).equals(fs.readFileSync(b));
}

/** Copies the binary and its mark. Removes the old ones first: pnpm may share them with its store through a hard link. */
function copyBuild(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of [MARK, BINARY]) fs.rmSync(path.join(to, name), { force: true });
  for (const name of [BINARY, MARK]) fs.copyFileSync(path.join(from, name), path.join(to, name));
}

/** Returns what it did: 'restored', 'in place', 'in use', or without a copy 'built' (this checkout has a build) or 'missing'. */
export function restore({ releaseDir, cacheDir, loads = loadsInElectron }) {
  const binary = path.join(releaseDir, BINARY);
  const mark = path.join(releaseDir, MARK);
  if (!fs.existsSync(path.join(cacheDir, MARK))) {
    if (!fs.existsSync(mark)) return 'missing';
    if (loads(binary) !== false) return 'built';
    // `npm rebuild` swaps in a build for Node and leaves the mark, and then @electron/rebuild would skip it.
    fs.rmSync(mark);
    return 'missing';
  }
  if (sameFile(binary, path.join(cacheDir, BINARY)) && sameFile(mark, path.join(cacheDir, MARK))) return 'in place';
  try {
    copyBuild(cacheDir, releaseDir);
  } catch (error) {
    // Windows does not replace a module a running app has loaded.
    if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
    if (loads(binary) !== true) throw new Error('A running program has a build for Node open. Stop the tests of this worktree, then run this again.', { cause: error });
    fs.copyFileSync(path.join(cacheDir, MARK), mark);
    return 'in use';
  }
  return 'restored';
}

/** Returns whether it kept a new copy. */
export function save({ releaseDir, cacheDir, loads = loadsInElectron }) {
  const built = [BINARY, MARK].every((name) => fs.existsSync(path.join(releaseDir, name)));
  if (!built || fs.existsSync(path.join(cacheDir, MARK)) || loads(path.join(releaseDir, BINARY)) !== true) return false;
  // Other worktrees may install at the same time: they see the whole folder or none.
  fs.mkdirSync(path.dirname(cacheDir), { recursive: true });
  const partial = fs.mkdtempSync(`${cacheDir}-`);
  try {
    copyBuild(releaseDir, partial);
    fs.renameSync(partial, cacheDir);
    return true;
  } catch (error) {
    fs.rmSync(partial, { recursive: true, force: true });
    if (fs.existsSync(path.join(cacheDir, MARK))) return false;
    throw error;
  }
}

function userCacheDir() {
  if (process.platform === 'win32') return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches');
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}

/** Where this checkout builds SQLite and where its copy lives, or null when SQLite or Electron is not installed. */
function locate() {
  const main = createRequire(new URL('../main/package.json', import.meta.url));
  const root = createRequire(import.meta.url);
  try {
    const manifest = main.resolve('better-sqlite3-multiple-ciphers/package.json');
    const moduleDir = path.dirname(manifest);
    const { version } = main(manifest);
    const electron = root('electron/package.json').version;
    // pnpm's folder name also carries a patch, so a patched SQLite gets its own copy.
    const folder = path.basename(path.resolve(moduleDir, '../..'));
    const key = [process.platform, process.arch, `electron-${electron}`, version, folder].join('-').replace(/[^\w.@+-]/g, '_');
    return { releaseDir: path.join(moduleDir, 'build', 'Release'), cacheDir: path.join(userCacheDir(), 'pane-dev', 'electron-sqlite', key) };
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const command = process.argv[2];
  if (command !== 'restore' && command !== 'save') {
    console.error(`Usage: node ${path.relative(process.cwd(), fileURLToPath(import.meta.url))} restore|save`);
    process.exit(2);
  }
  const place = locate();
  if (place && command === 'restore') {
    let result;
    try {
      result = restore(place);
    } catch (error) {
      console.error(`SQLite for Electron: ${error.message}`);
      process.exit(1);
    }
    if (result === 'missing') console.log('SQLite for Electron: no copy on this computer yet, so it is compiled now. This takes a few minutes, once.');
    else if (result === 'in use') console.log('SQLite for Electron: kept the build a running app has open.');
    else if (result !== 'built') console.log(`SQLite for Electron: ${result}, from ${place.cacheDir}`);
  } else if (place) {
    try {
      if (save(place)) console.log(`SQLite for Electron: kept a copy for other worktrees in ${place.cacheDir}`);
    } catch (error) {
      // The build is in place. Without a copy, the next worktree compiles its own.
      console.log(`SQLite for Electron: no copy kept for other worktrees: ${error.message}`);
    }
  }
}
