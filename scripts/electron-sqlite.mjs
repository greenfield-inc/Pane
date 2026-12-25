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
// Both keep a copy of what they compile. A copy carries the mark
// @electron/rebuild leaves on its own builds, and a checksum.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BINARY = 'better_sqlite3.node';
const MARK = '.forge-meta';
const CHECKSUM = 'sha256';
const COMPILER_VARIABLES = ['CC', 'CXX', 'CPPFLAGS', 'CFLAGS', 'CXXFLAGS', 'LDFLAGS'];

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function read(...parts) {
  const file = path.join(...parts);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

/** This computer's copy, or null when there is none or it is damaged. */
function readCopy(cacheDir) {
  try {
    const [binary, mark, checksum] = [BINARY, MARK, CHECKSUM].map((name) => read(cacheDir, name));
    return binary && mark && checksum?.toString() === sha256(binary) ? { binary, mark } : null;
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
function restore({ releaseDir, cacheDir, log }) {
  const copy = readCopy(cacheDir);
  if (!copy) return false;
  if (read(releaseDir, BINARY)?.equals(copy.binary) && read(releaseDir, MARK)?.equals(copy.mark)) return true;
  fs.mkdirSync(releaseDir, { recursive: true });
  try {
    replaceFile(path.join(releaseDir, BINARY), copy.binary);
    replaceFile(path.join(releaseDir, MARK), copy.mark);
  } catch (error) {
    // Windows does not replace a module that a running program has loaded.
    if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
    throw new Error("A running program has this checkout's SQLite open. Stop the app and the tests of this checkout, then run this again.", { cause: error });
  }
  log(`put this computer's copy in place, from ${cacheDir}`);
  return true;
}

/** Keeps a copy for the other worktrees. Without one, the next worktree compiles its own, so a failure is only a note. */
function save({ releaseDir, cacheDir, log }) {
  let partial;
  try {
    const [binary, mark] = [BINARY, MARK].map((name) => read(releaseDir, name));
    if (!binary || !mark) return;
    // Other worktrees may install at the same time: they see the whole folder or none.
    fs.mkdirSync(path.dirname(cacheDir), { recursive: true });
    partial = fs.mkdtempSync(`${cacheDir}-`);
    for (const [name, data] of [[BINARY, binary], [MARK, mark], [CHECKSUM, sha256(binary)]]) fs.writeFileSync(path.join(partial, name), data);
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.renameSync(partial, cacheDir);
    log(`kept a copy for other worktrees in ${cacheDir}`);
  } catch (error) {
    if (partial) fs.rmSync(partial, { recursive: true, force: true });
    if (!readCopy(cacheDir)) log(`no copy kept for other worktrees: ${error.message}`);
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
  const copy = readCopy(place.cacheDir);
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
  const root = createRequire(import.meta.url);
  try {
    const moduleDir = path.dirname(main.resolve('better-sqlite3-multiple-ciphers/package.json'));
    const key = cacheKey({
      platform: process.platform,
      arch: process.arch,
      electron: root('electron/package.json').version,
      // pnpm's folder name carries the version and the patch, so a patched SQLite gets its own copy.
      sqlite: path.basename(path.resolve(moduleDir, '../..')),
      env: process.env,
    });
    return {
      releaseDir: path.join(moduleDir, 'build', 'Release'),
      cacheDir: path.join(userCacheDir(), 'pane-dev', 'electron-sqlite', key),
      log: (message) => console.log(`SQLite for Electron: ${message}`),
    };
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

/** Runs a package's own script with this Node, from the repository root. */
function run(script, args = []) {
  const { status, error } = spawnSync(process.execPath, [script, ...args], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit', windowsHide: true });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [command, ...flags] = process.argv.slice(2);
  if (!['install', 'rebuild'].includes(command) || flags.some((flag) => command !== 'rebuild' || flag !== '--force')) {
    console.error('Usage: node scripts/electron-sqlite.mjs install | rebuild [--force]');
    process.exit(2);
  }
  const { resolve } = createRequire(import.meta.url);
  const installAppDeps = () => run(resolve('electron-builder/install-app-deps.js'));
  const electronRebuild = () => run(path.join(path.dirname(resolve('@electron/rebuild')), 'cli.js'), ['--force', '--only', 'better-sqlite3-multiple-ciphers', '--module-dir', './main']);
  try {
    const place = locate();
    if (command === 'install') place ? install(place, installAppDeps) : installAppDeps();
    else place ? rebuild(place, electronRebuild, { force: flags.includes('--force') }) : electronRebuild();
  } catch (error) {
    console.error(`SQLite for Electron: ${error.message}`);
    process.exit(1);
  }
}
