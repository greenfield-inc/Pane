import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cacheKey, install, rebuild, TOOLS } from './electron-sqlite.mjs';

const BINARY = 'better_sqlite3.node';
const MARK = '.forge-meta';

/** Two checkouts and one cache in a temporary directory, and a compiler that counts its runs. */
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-sqlite-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cacheFile = path.join(root, 'cache', 'key');
  const notes = [];
  let compiled = 0;
  const checkout = (name, build = {}) => {
    const releaseDir = path.join(root, name, 'build', 'Release');
    const write = (file, text) => {
      fs.mkdirSync(releaseDir, { recursive: true });
      fs.writeFileSync(path.join(releaseDir, file), text);
    };
    for (const [file, text] of Object.entries(build)) write(file, text);
    const force = () => {
      compiled += 1;
      write(BINARY, `electron build ${compiled}`);
      write(MARK, 'x64--148');
    };
    return {
      place: { releaseDir, cacheFile, log: (note) => notes.push(note) },
      read: (file) => (fs.existsSync(path.join(releaseDir, file)) ? fs.readFileSync(path.join(releaseDir, file), 'utf8') : null),
      write,
      file: (file) => path.join(releaseDir, file),
      force,
      // Like install-app-deps: a build with the right mark is skipped.
      unlessMarked: () => {
        if (!fs.existsSync(path.join(releaseDir, MARK))) force();
      },
    };
  };
  return { root, cacheFile, notes, checkout, compiled: () => compiled };
}

test('the first worktree compiles, the next ones copy its build', (t) => {
  const f = fixture(t);
  const [one, two] = [f.checkout('one'), f.checkout('two')];
  install(one.place, one.unlessMarked);
  install(two.place, two.unlessMarked);
  rebuild(two.place, two.force);
  assert.equal(f.compiled(), 1);
  assert.deepEqual([two.read(BINARY), two.read(MARK)], ['electron build 1', 'x64--148']);
  assert.deepEqual(fs.readdirSync(path.dirname(f.cacheFile)), ['key']);
});

test('an install leaves a build for Node in place, and electron:rebuild replaces it', (t) => {
  const f = fixture(t);
  const one = f.checkout('one');
  install(one.place, one.unlessMarked);
  one.write(BINARY, 'node build');
  install(one.place, one.unlessMarked);
  assert.equal(one.read(BINARY), 'node build');
  rebuild(one.place, one.force);
  assert.equal(one.read(BINARY), 'electron build 1');
});

test('a build this run did not compile is never kept', (t) => {
  const f = fixture(t);
  const one = f.checkout('one', { [BINARY]: 'node build', [MARK]: 'x64--148' });
  install(one.place, one.unlessMarked);
  assert.equal(fs.existsSync(f.cacheFile), false);
  rebuild(one.place, one.force);
  assert.equal(f.compiled(), 1);
  const two = f.checkout('two');
  install(two.place, two.unlessMarked);
  assert.equal(two.read(BINARY), 'electron build 1');
});

for (const [name, damage] of [
  ['cut off', (file) => fs.truncateSync(file, fs.statSync(file).size - 1)],
  ['empty', (file) => fs.truncateSync(file)],
  ['changed', (file) => fs.appendFileSync(file, 'x')],
]) {
  test(`a copy that is ${name} is not used, and the next build replaces it`, (t) => {
    const f = fixture(t);
    const [one, two, three] = [f.checkout('one'), f.checkout('two'), f.checkout('three')];
    install(one.place, one.unlessMarked);
    damage(f.cacheFile);
    install(two.place, two.unlessMarked);
    assert.equal(two.read(BINARY), 'electron build 2');
    install(three.place, three.unlessMarked);
    assert.equal(three.read(BINARY), 'electron build 2');
  });
}

test('--force compiles again and replaces the copy', (t) => {
  const f = fixture(t);
  const [one, two] = [f.checkout('one'), f.checkout('two')];
  install(one.place, one.unlessMarked);
  rebuild(one.place, one.force, { force: true });
  install(two.place, two.unlessMarked);
  assert.equal(two.read(BINARY), 'electron build 2');
});

test('restoring does not write through a hard link into the package store', (t) => {
  const f = fixture(t);
  const [one, two] = [f.checkout('one'), f.checkout('two', { [BINARY]: 'node build' })];
  install(one.place, one.unlessMarked);
  const store = path.join(f.root, 'store.node');
  fs.linkSync(two.file(BINARY), store);
  rebuild(two.place, two.force);
  assert.equal(two.read(BINARY), 'electron build 1');
  assert.equal(fs.readFileSync(store, 'utf8'), 'node build');
});

test('a cache folder that cannot be written does not fail the install', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, 'cache'), 'a file where the folder should go');
  const one = f.checkout('one');
  install(one.place, one.unlessMarked);
  assert.equal(one.read(BINARY), 'electron build 1');
  assert.match(f.notes.at(-1), /^could not keep this build for other worktrees: /);
});

test('both commands reach their tool, which says so when asked for help', () => {
  for (const [tool, option] of [[TOOLS.installAppDeps, '--platform'], [TOOLS.electronRebuild, '--module-dir']]) {
    const { stdout, stderr } = spawnSync(process.execPath, [...tool, '--help'], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
    assert.ok(stdout.includes(option), `${tool[0]} --help printed: ${stdout}${stderr}`);
  }
});

test('compiler settings, Electron and the SQLite package each get their own copy', () => {
  const base = { platform: 'linux', arch: 'x64', electron: '43.8.3', sqlite: 'better-sqlite3@12.11.1', env: {} };
  const keys = [base, { ...base, env: { CXXFLAGS: '-march=x86-64' } }, { ...base, env: { CFLAGS: '-march=x86-64' } }, { ...base, electron: '43.8.4' }, { ...base, sqlite: 'better-sqlite3@12.11.1_patch' }].map(cacheKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(cacheKey({ ...base, env: { PATH: '/usr/bin', CFLAGS: '' } }), keys[0]);
});
