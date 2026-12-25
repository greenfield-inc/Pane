import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { restore, save } from './electron-sqlite.mjs';

const BINARY = 'better_sqlite3.node';
const MARK = '.forge-meta';

/** A build folder and a cache folder in a temporary directory. A file whose text starts with "electron" loads. */
function fixture(t, build) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-sqlite-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const place = {
    releaseDir: path.join(root, 'module', 'build', 'Release'),
    cacheDir: path.join(root, 'cache', 'key'),
    loads: (file) => fs.readFileSync(file, 'utf8').startsWith('electron'),
  };
  fs.mkdirSync(place.releaseDir, { recursive: true });
  for (const [name, text] of Object.entries(build)) fs.writeFileSync(path.join(place.releaseDir, name), text);
  const read = (dir, name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : null);
  return { root, place, built: (name) => read(place.releaseDir, name), kept: (name) => read(place.cacheDir, name) };
}

test('a build saved in one worktree is restored in the next, with its mark', (t) => {
  const f = fixture(t, { [BINARY]: 'electron build', [MARK]: 'x64--148' });
  assert.equal(save(f.place), true);
  fs.writeFileSync(path.join(f.place.releaseDir, BINARY), 'node build');
  fs.rmSync(path.join(f.place.releaseDir, MARK));
  assert.equal(restore(f.place), 'restored');
  assert.deepEqual([f.built(BINARY), f.built(MARK)], ['electron build', 'x64--148']);
  assert.equal(restore(f.place), 'in place');
});

test('a build for Node is never kept, even under the mark of an Electron build', (t) => {
  const f = fixture(t, { [BINARY]: 'node build', [MARK]: 'x64--148' });
  assert.equal(save(f.place), false);
  assert.equal(f.kept(BINARY), null);
});

test('nothing is kept when Electron cannot run here', (t) => {
  const f = fixture(t, { [BINARY]: 'electron build', [MARK]: 'x64--148' });
  assert.equal(save({ ...f.place, loads: () => null }), false);
});

test('without a copy, a stale mark goes and a true one stays', (t) => {
  const stale = fixture(t, { [BINARY]: 'node build', [MARK]: 'x64--148' });
  assert.equal(restore(stale.place), 'missing');
  assert.equal(stale.built(MARK), null);
  const good = fixture(t, { [BINARY]: 'electron build', [MARK]: 'x64--148' });
  assert.equal(restore(good.place), 'built');
  assert.equal(good.built(MARK), 'x64--148');
});

test('restoring does not write through a hard link into the package store', (t) => {
  const f = fixture(t, { [BINARY]: 'electron build', [MARK]: 'x64--148' });
  save(f.place);
  const store = path.join(f.root, 'store.node');
  fs.writeFileSync(store, 'node build');
  fs.rmSync(path.join(f.place.releaseDir, BINARY));
  fs.linkSync(store, path.join(f.place.releaseDir, BINARY));
  assert.equal(restore(f.place), 'restored');
  assert.equal(fs.readFileSync(store, 'utf8'), 'node build');
});

test('the first saved copy stays, and no partial folder is left', (t) => {
  const f = fixture(t, { [BINARY]: 'electron build', [MARK]: 'x64--148' });
  save(f.place);
  fs.writeFileSync(path.join(f.place.releaseDir, BINARY), 'electron build 2');
  assert.equal(save(f.place), false);
  assert.equal(f.kept(BINARY), 'electron build');
  assert.deepEqual(fs.readdirSync(path.dirname(f.place.cacheDir)), ['key']);
});
