const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Arch } = require('electron-builder');
const { symbolsNewerThanSupportedGlibc, verifyLinuxSqliteArchitecture, verifyWindowsBundledConpty } = require('./after-pack');

test('Linux package names the functions Ubuntu 22.04 does not have', () => {
  const listing = [
    '0000000000000000      DF *UND*\t0000000000000000 (GLIBC_2.2.5) memcpy',
    '0000000000000000      DF *UND*\t0000000000000000 (GLIBC_2.35) hypot',
    '0000000000000000      DF *UND*\t0000000000000000 (GLIBC_2.38) fmod',
    '0000000000000000      DF *UND*\t0000000000000000  GLIBC_2.38  fmod',
    '0000000000000000      DF *UND*\t0000000000000000 (GLIBCXX_3.4.32) _ZSt21ios_base_library_initv',
    '000000000001a2b0 g    DF .text\t0000000000000123  Base        sqlite3_open',
  ].join('\n');
  assert.deepEqual(symbolsNewerThanSupportedGlibc(listing), ['fmod (GLIBC_2.38)']);
});

test('Linux package rejects a host SQLite binary in an ARM64 app', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-native-arch-'));
  try {
    const file = path.join(directory, 'resources', 'app.asar.unpacked', 'node_modules',
      'better-sqlite3-multiple-ciphers', 'build', 'Release', 'better_sqlite3.node');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const elf = Buffer.alloc(20);
    elf.write('\x7fELF');
    elf[5] = 1;
    elf.writeUInt16LE(62, 18);
    fs.writeFileSync(file, elf);
    assert.doesNotThrow(() => verifyLinuxSqliteArchitecture(directory, Arch.x64));
    assert.throws(() => verifyLinuxSqliteArchitecture(directory, Arch.arm64), /does not target Linux arm64/);
    elf.writeUInt16LE(183, 18);
    fs.writeFileSync(file, elf);
    assert.doesNotThrow(() => verifyLinuxSqliteArchitecture(directory, Arch.arm64));
    assert.throws(() => verifyLinuxSqliteArchitecture(directory, Arch.x64), /does not target Linux x64/);
  } finally {
    assert.equal(path.dirname(fs.realpathSync(directory)), fs.realpathSync(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('pane-native-arch-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function windowsAppWithConpty(arch, files) {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-conpty-'));
  const prebuilds = path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', '@lydell',
    `node-pty-win32-${arch}`, 'prebuilds', `win32-${arch}`);
  fs.mkdirSync(path.join(prebuilds, 'conpty'), { recursive: true });
  for (const file of files) fs.writeFileSync(path.join(prebuilds, file), '');
  return appOutDir;
}

test('Windows package passes with the bundled ConPTY unpacked beside conpty.node', () => {
  for (const arch of ['x64', 'arm64']) {
    const appOutDir = windowsAppWithConpty(arch, ['conpty.node', path.join('conpty', 'conpty.dll'), path.join('conpty', 'OpenConsole.exe')]);
    try {
      assert.doesNotThrow(() => verifyWindowsBundledConpty(appOutDir, arch));
    } finally {
      fs.rmSync(appOutDir, { recursive: true, force: true });
    }
  }
});

test('Windows package fails, naming the files, when the bundled ConPTY was left in app.asar', () => {
  const appOutDir = windowsAppWithConpty('arm64', ['conpty.node']);
  try {
    assert.throws(() => verifyWindowsBundledConpty(appOutDir, 'arm64'), (error) => {
      assert.match(error.message, /conpty\.dll/);
      assert.match(error.message, /OpenConsole\.exe/);
      assert.match(error.message, /asarUnpack/);
      return true;
    });
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true });
  }
});
