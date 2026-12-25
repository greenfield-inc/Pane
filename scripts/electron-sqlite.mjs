#!/usr/bin/env node
// Compiles SQLite for Electron once per computer, not once per worktree. No
// build for this Electron version can be downloaded, so @electron/rebuild
// compiles it from source, which takes minutes.
//
//   install            `postinstall`: electron-builder's install-app-deps, which
//                      skips SQLite when this computer's copy is in place
//   rebuild [--force]  `pnpm electron:rebuild`: puts the copy in place, or
//                      compiles without one. --force compiles again
//
// Both keep a copy of what they compile: one file with a checksum, the mark
// @electron/rebuild leaves on its own builds, and the build.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

const BINARY = 'better_sqlite3.node';
const MARK = '.forge-meta';
const COMPILER_VARIABLES = ['CC', 'CXX', 'CPPFLAGS', 'CFLAGS', 'CXXFLAGS', 'LDFLAGS'];

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function read(...parts) {
  const file = path.join(...parts);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

/** The text before the first line break, and what follows it. */
function firstLine(data) {
  const end = data.indexOf('\n');
  return [data.subarray(0, end).toString(), data.subarray(end + 1)];
}

/** This computer's copy, or null when there is none or it is damaged. */
function readCopy(cacheFile) {
  try {
    const [checksum, rest] = firstLine(fs.readFileSync(cacheFile));
    if (checksum !== sha256(rest)) return null;
    const [mark, binary] = firstLine(rest);
    return { mark: Buffer.from(mark), binary };
  } catch {
    return null;
  }
}

/** Replaces a file in one step. Never writes into the old one: pnpm may share it with its store through a hard link. */
function replaceFile(file, data) {
  const partial = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(partial, data);
    fs.renameSync(partial, file);
  } finally {
    fs.rmSync(partial, { force: true });
  }
}

/** Puts the copy in this checkout. Returns whether there is one. */
function restore({ releaseDir, cacheFile, log }) {
  const copy = readCopy(cacheFile);
  if (!copy) return false;
  if (read(releaseDir, BINARY)?.equals(copy.binary) && read(releaseDir, MARK)?.equals(copy.mark)) {
    log('already in place.');
    return true;
  }
  fs.mkdirSync(releaseDir, { recursive: true });
  try {
    replaceFile(path.join(releaseDir, BINARY), copy.binary);
    replaceFile(path.join(releaseDir, MARK), copy.mark);
  } catch (error) {
    throw new Error(`could not replace the build in ${releaseDir} (${error.code}). Most often the app or a test of this checkout has it open: stop it, then run this again.`, { cause: error });
  }
  log(`put this computer's copy in place, from ${cacheFile}`);
  return true;
}

/** Keeps a copy for the other worktrees. Without one, the next worktree compiles its own, so a failure is only a note. */
function save({ releaseDir, cacheFile, log }) {
  try {
    const build = Buffer.concat([fs.readFileSync(path.join(releaseDir, MARK)), Buffer.from('\n'), fs.readFileSync(path.join(releaseDir, BINARY))]);
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    replaceFile(cacheFile, Buffer.concat([Buffer.from(`${sha256(build)}\n`), build]));
    log(`kept a copy for other worktrees in ${cacheFile}`);
  } catch (error) {
    log(`could not keep this build for other worktrees: ${error.message}`);
  }
}

/** When and what @electron/rebuild last compiled here. A build for Node leaves this mark alone. */
function lastCompile(releaseDir) {
  const mark = path.join(releaseDir, MARK);
  return fs.existsSync(mark) ? `${fs.statSync(mark).mtimeMs} ${fs.readFileSync(mark, 'utf8')}` : null;
}

/** Leaves a checkout that already has a build for this Electron alone, also when `npm rebuild` put one for Node over it. */
export function install(place, compile) {
  const mark = read(place.releaseDir, MARK);
  const copy = readCopy(place.cacheFile);
  if (copy && !mark?.equals(copy.mark)) restore(place);
  const before = lastCompile(place.releaseDir);
  compile();
  if (!copy && lastCompile(place.releaseDir) !== before) save(place);
}

export function rebuild(place, compile, { force = false } = {}) {
  if (!force && restore(place)) return;
  place.log('compiling. This takes a few minutes, once per computer.');
  compile();
  save(place);
}

function userCacheDir() {
  if (process.platform === 'win32') return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches');
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}

/** What a build depends on. Compiler settings count: a release for older processors is compiled with its own. */
export function cacheKey({ platform, arch, electron, sqlite, env }) {
  const settings = COMPILER_VARIABLES.filter((name) => env[name]).map((name) => `${name}=${env[name]}`);
  const parts = [platform, arch, `electron-${electron}`, sqlite, ...(settings.length > 0 ? [sha256(settings.join('\n')).slice(0, 12)] : [])];
  return parts.join('-').replace(/[^\w.@+-]/g, '_');
}

/** Where this checkout builds SQLite and where its copy lives, or null when SQLite or Electron is not installed. */
function locate() {
  const main = createRequire(new URL('../main/package.json', import.meta.url));
  try {
    const moduleDir = path.dirname(main.resolve('better-sqlite3-multiple-ciphers/package.json'));
    const key = cacheKey({
      platform: process.platform,
      arch: process.arch,
      electron: require('electron/package.json').version,
      // pnpm's folder name carries the version and the patch, so a patched SQLite gets its own copy.
      sqlite: path.basename(path.resolve(moduleDir, '../..')),
      env: process.env,
    });
    return {
      releaseDir: path.join(moduleDir, 'build', 'Release'),
      cacheFile: path.join(userCacheDir(), 'pane-dev', 'electron-sqlite', key),
      log: (message) => console.log(`SQLite for Electron: ${message}`),
    };
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

/**
 * The tools behind the two commands, as arguments for Node. install-app-deps goes through
 * electron-builder's own command: its `install-app-deps.js` does nothing when another file loads it.
 */
export const TOOLS = {
  installAppDeps: [require.resolve('electron-builder/cli.js'), 'install-app-deps'],
  electronRebuild: [path.join(path.dirname(require.resolve('@electron/rebuild')), 'cli.js'), '--force', '--only', 'better-sqlite3-multiple-ciphers', '--module-dir', './main'],
};

/** Runs a tool from the repository root. */
function run(tool) {
  const { status, error } = spawnSync(process.execPath, tool, { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit', windowsHide: true });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [command, ...flags] = process.argv.slice(2);
  if (!['install', 'rebuild'].includes(command) || flags.some((flag) => command !== 'rebuild' || flag !== '--force')) {
    console.error('Usage: node scripts/electron-sqlite.mjs install | rebuild [--force]');
    process.exit(2);
  }
  try {
    const place = locate();
    if (!place) run(command === 'install' ? TOOLS.installAppDeps : TOOLS.electronRebuild);
    else if (command === 'install') install(place, () => run(TOOLS.installAppDeps));
    else rebuild(place, () => run(TOOLS.electronRebuild), { force: flags.includes('--force') });
  } catch (error) {
    console.error(`SQLite for Electron: ${error.message}`);
    process.exit(1);
  }
}
