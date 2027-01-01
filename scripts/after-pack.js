const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Arch } = require('electron-builder');

const { verifyPackedApp } = require('./verify-packaged-icon');
const { verifyChatAdapters } = require('./verify-chat-adapters');
const { buildPaneDirect, hasCommand } = require('./build-pane-direct');
const { buildPaneScreen } = require('./build-pane-screen');

function verifyLinuxSqliteArchitecture(appOutDir, arch) {
  const name = Arch[arch];
  const expected = { x64: 62, arm64: 183 }[name];
  if (!expected) throw new Error(`Unsupported Linux SQLite architecture: ${name}`);
  const file = path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules',
    'better-sqlite3-multiple-ciphers', 'build', 'Release', 'better_sqlite3.node');
  const binary = fs.readFileSync(file);
  if (binary.length < 20 || binary.subarray(0, 4).toString() !== '\x7fELF'
    || binary[5] !== 1 || binary.readUInt16LE(18) !== expected) {
    throw new Error(`Packaged SQLite does not target Linux ${name}: ${file}`);
  }
  console.log(`[native-architecture] Packaged SQLite matches Linux ${name}`);
}

// AVX (VEX-encoded `v*` instructions), BMI1/BMI2, MOVBE, LZCNT and POPCNT need
// CPUs newer than the generic x86-64 baseline. SQLite3 Multiple Ciphers compiles
// its AEGIS cipher for several CPU levels and picks one at runtime, so only
// `aegis` functions may use them (issue #1226).
const NEWER_CPU_INSTRUCTION = /^(v[a-z]|(andn|bextr|blsi|blsmsk|blsr|bzhi|mulx|pdep|pext|rorx|sarx|shlx|shrx)[lq]?$|(movbe|lzcnt|popcnt)[wlq]?$)/;
const RUNTIME_DISPATCHED_FUNCTION = /aegis/i;

function runObjdump(args, purpose) {
  try {
    return execFileSync('objdump', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`The Linux package check needs objdump to ${purpose}, `
      + 'and objdump is not on PATH. Install binutils and run the build again.');
  }
}

function scanForNewerX64Instructions(file) {
  const offenders = new Set();
  let instructions = 0;
  let currentFunction = '';
  for (const line of runObjdump(['-d', '--no-show-raw-insn', file], 'scan native modules').split('\n')) {
    const header = /^[0-9a-f]+ <(.+)>:$/.exec(line);
    if (header) {
      currentFunction = header[1];
      continue;
    }
    const mnemonic = /^\s*[0-9a-f]+:\s+(\S+)/.exec(line)?.[1];
    if (mnemonic) instructions += 1;
    if (mnemonic && NEWER_CPU_INSTRUCTION.test(mnemonic)
      && !RUNTIME_DISPATCHED_FUNCTION.test(currentFunction)) {
      offenders.add(currentFunction);
    }
  }
  return { offenders: [...offenders], instructions };
}

function nativeModulesBuiltFromSource(directory) {
  return fs.readdirSync(directory, { recursive: true })
    .filter((entry) => entry.endsWith('.node') && entry.split(path.sep).includes('build'))
    .map((entry) => path.join(directory, entry));
}

function verifyLinuxX64Baseline(appOutDir) {
  const modules = path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules');
  for (const file of nativeModulesBuiltFromSource(modules)) {
    const { offenders, instructions } = scanForNewerX64Instructions(file);
    if (instructions === 0) {
      throw new Error(`objdump printed no instructions for ${file}, so the x86-64 baseline `
        + 'scan cannot check it. Check that the objdump on PATH can disassemble x86-64.');
    }
    if (offenders.length > 0) {
      throw new Error(`${file} uses instructions newer than the x86-64 baseline outside runtime `
        + 'CPU dispatch, so it crashes with SIGILL on older x86-64 CPUs. Export '
        + "CFLAGS/CXXFLAGS='-march=x86-64 -mtune=generic', then run pnpm install (its postinstall "
        + `rebuilds native modules) and the build again. Functions: ${offenders.slice(0, 10).join(', ')}`);
    }
    console.log(`[native-baseline] ${path.relative(modules, file)}: no AVX, BMI, MOVBE, LZCNT or `
      + `POPCNT outside AEGIS (${instructions} instructions scanned)`);
  }
}

// Ubuntu 22.04's. Electron itself runs on older ones; what CI compiles on a newer Linux sets the limit.
const OLDEST_SUPPORTED_GLIBC = [2, 35];

/** The symbols in an `objdump -T` listing that glibc versions after the oldest supported one introduced. */
function symbolsNewerThanSupportedGlibc(listing) {
  const newer = new Set();
  for (const [, major, minor, symbol] of listing.matchAll(/\bGLIBC_(\d+)\.(\d+)[\d.]*\)?\s+(\S+)/g)) {
    if (Number(major) > OLDEST_SUPPORTED_GLIBC[0]
      || (Number(major) === OLDEST_SUPPORTED_GLIBC[0] && Number(minor) > OLDEST_SUPPORTED_GLIBC[1])) {
      newer.add(`${symbol} (GLIBC_${major}.${minor})`);
    }
  }
  return [...newer];
}

/** Everything compiled here must load on the oldest supported Linux, or the app installs and cannot open (#2170). */
function verifyLinuxGlibc(appOutDir) {
  const resources = path.join(appOutDir, 'resources');
  const helper = path.join(resources, 'pane-direct');
  const built = nativeModulesBuiltFromSource(path.join(resources, 'app.asar.unpacked', 'node_modules'));
  for (const file of fs.existsSync(helper) ? [...built, helper] : built) {
    const newer = symbolsNewerThanSupportedGlibc(runObjdump(['-T', file], 'read the glibc version native modules need'));
    if (newer.length === 0) continue;
    const message = `${file} needs a newer glibc than ${OLDEST_SUPPORTED_GLIBC.join('.')} (Ubuntu 22.04): ${newer.join(', ')}. `
      + 'Add the functions to scripts/linux-glibc-compat.h, export CFLAGS and CXXFLAGS with '
      + "'-include <repository>/scripts/linux-glibc-compat.h', then run pnpm install and the build again.";
    // A package someone builds for their own computer only has to run there.
    if (process.env.CI) throw new Error(message);
    console.warn(`[native-glibc] ${message}`);
  }
  console.log(`[native-glibc] Checked ${built.length} native modules against glibc ${OLDEST_SUPPORTED_GLIBC.join('.')}`);
}

// Linux only: the package ships `pane`, and `Pane` is a compatibility alias for
// callers that still use the old capitalised name.
function createLinuxCompatibilityAlias(appOutDir) {
  const canonicalPath = path.join(appOutDir, 'pane');
  const aliasPath = path.join(appOutDir, 'Pane');
  if (!fs.existsSync(canonicalPath) || !fs.statSync(canonicalPath).isFile()) {
    throw new Error(`Cannot create Pane compatibility alias: ${canonicalPath} is missing.`);
  }
  try {
    const stat = fs.lstatSync(aliasPath);
    if (!stat.isSymbolicLink() || fs.readlinkSync(aliasPath) !== 'pane') {
      throw new Error(`Refusing to replace unexpected package output at ${aliasPath}.`);
    }
    return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  fs.symlinkSync('pane', aliasPath);
}

// The direct-path helper sits next to app.asar, where main finds it through
// process.resourcesPath. A universal macOS app merges (lipo) the two per-arch copies.
function addPaneDirect(context) {
  const arch = Arch[context.arch];
  if (arch === 'universal') return;
  const platform = context.electronPlatformName;
  const resources = platform === 'darwin'
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  // CI must ship it; a local package without cargo leaves direct paths off and says so.
  if (!process.env.CI && !hasCommand('cargo')) {
    console.warn('[pane-direct] cargo is not on PATH, so this local package has no direct-path helper: '
      + 'linked computers connect through the relay only. Install Rust from https://rustup.rs to include it.');
    return;
  }
  const binary = buildPaneDirect(platform, arch);
  const destination = path.join(resources, path.basename(binary));
  fs.copyFileSync(binary, destination);
  fs.chmodSync(destination, 0o755);
  console.log(`[pane-direct] Packaged ${path.relative(context.appOutDir, destination)}`);
}

// The macOS screen helper (screen-helper/) sits beside pane-direct, for phones that show this Mac's screen.
function addPaneScreen(context) {
  const arch = Arch[context.arch];
  if (context.electronPlatformName !== 'darwin' || arch === 'universal') return;
  const resources = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources');
  const destination = path.join(resources, 'pane-screen');
  fs.copyFileSync(buildPaneScreen(arch), destination);
  fs.chmodSync(destination, 0o755);
  console.log(`[pane-screen] Packaged ${path.relative(context.appOutDir, destination)}`);
}

// Windows terminal tabs run on the ConPTY node-pty bundles (main/src/ptyHost/bundledConpty.ts).
// Its native module loads conpty\conpty.dll from beside itself on disk, so the DLL and the
// OpenConsole.exe it starts must be unpacked from app.asar next to conpty.node. Without them
// tabs still open, on the ConPTY built into Windows, and Claude Code and Pi stop
// reporting OSC 7501 status, so a package that drops them fails here.
function verifyWindowsBundledConpty(appOutDir, arch) {
  const directory = path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', '@lydell',
    `node-pty-win32-${arch}`, 'prebuilds', `win32-${arch}`);
  const missing = ['conpty.node', path.join('conpty', 'conpty.dll'), path.join('conpty', 'OpenConsole.exe')]
    .filter((file) => !fs.existsSync(path.join(directory, file)));
  if (missing.length > 0) {
    throw new Error(`The Windows ${arch} package is missing the bundled ConPTY: ${missing.join(', ')} not found in `
      + `${directory}. Check that @lydell/node-pty-win32-${arch} is installed and that build.asarUnpack in `
      + 'package.json still lists node_modules/@lydell/node-pty-win32-*/prebuilds/*/conpty/*, then build again.');
  }
  console.log(`[bundled-conpty] Packaged conpty.dll and OpenConsole.exe for Windows ${arch}`);
}

async function afterPack(context) {
  addPaneDirect(context);
  addPaneScreen(context);
  // Runs for every platform and target, so a build that drops either the bundle
  // icon or the runtime window icon fails here instead of shipping (issue: the
  // v2.4.69 Windows taskbar icon). The Windows launcher's own icon is not
  // checked here — rcedit writes it after this hook — scripts/build-win.js
  // checks it once electron-builder has finished.
  verifyPackedApp(context.appOutDir, context.electronPlatformName, { checkExecutable: false });
  // Chat tabs run the bundled ACP adapters; a build that cannot start them fails here.
  await verifyChatAdapters(context.appOutDir, context.electronPlatformName, Arch[context.arch]);

  if (context.electronPlatformName === 'win32') {
    const arch = Arch[context.arch];
    verifyWindowsBundledConpty(context.appOutDir, arch);
    const binding = path.join(context.appOutDir, 'resources', 'app.asar.unpacked', 'node_modules',
      '@koromix', `koffi-win32-${arch}`, `win32_${arch}`, 'koffi.node');
    if (!fs.existsSync(binding)) throw new Error(`Missing Windows ${arch} job object binding at ${binding}`);
  }
  if (context.electronPlatformName !== 'linux') return;
  verifyLinuxSqliteArchitecture(context.appOutDir, context.arch);
  if (Arch[context.arch] === 'x64') verifyLinuxX64Baseline(context.appOutDir);
  verifyLinuxGlibc(context.appOutDir);
  createLinuxCompatibilityAlias(context.appOutDir);
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.afterPack = afterPack;
module.exports.createLinuxCompatibilityAlias = createLinuxCompatibilityAlias;
module.exports.verifyWindowsBundledConpty = verifyWindowsBundledConpty;
module.exports.symbolsNewerThanSupportedGlibc = symbolsNewerThanSupportedGlibc;
module.exports.verifyLinuxSqliteArchitecture = verifyLinuxSqliteArchitecture;
