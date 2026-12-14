import { renameSync } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureFileVersionsSchema, FileVersions } from '../../database/fileVersions';
import { TextFiles } from './textFiles';

const BASE = 'one\ntwo\nthree\nfour\nfive\n';
const posix = process.platform !== 'win32';

let folder: string;
let file: string;
let db: Database.Database;
let versions: FileVersions;
let files: TextFiles;
const ref = () => ({ sessionId: 'pane-1', filePath: path.basename(file), fullPath: file });
const disk = () => fs.readFile(file, 'utf8');
const save = (content: string, base?: string, more: { writer?: string; recreate?: boolean } = { writer: 'tab' }) => files.write(ref(), { content, base, ...more });

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-text-files-'));
  file = path.join(folder, 'notes.txt');
  await fs.writeFile(file, BASE);
  db = new Database(':memory:');
  ensureFileVersionsSchema(db);
  versions = new FileVersions(() => db);
  files = new TextFiles(versions);
  await files.read(ref(), 'tab');
});
afterEach(async () => {
  expect((await fs.readdir(folder)).filter(name => name.startsWith('.pane-save'))).toEqual([]);
  db.close();
  await fs.rm(folder, { recursive: true, force: true });
});

describe('saving a file nobody else changed', () => {
  it('writes the text and keeps nothing', async () => {
    expect(await save(`${BASE}six\n`, BASE)).toEqual({ success: true });
    expect(await disk()).toBe(`${BASE}six\n`);
    expect(db.prepare('SELECT COUNT(*) AS count FROM file_versions').get()).toEqual({ count: 0 });
  });

  it('creates a new file, its folders too, exactly as sent', async () => {
    file = path.join(folder, 'new', 'deep', 'a.txt');
    expect(await save('a\r\nb', '', { recreate: true })).toEqual({ success: true });
    expect(await disk()).toBe('a\r\nb');
  });

  it('opens the file that is there when "new file" names one, instead of emptying it', async () => {
    expect(await save('', '')).toEqual({ success: true, content: BASE });
    expect(await disk()).toBe(BASE);
  });
});

describe('saving after another program changed the file', () => {
  it('merges its change and answers with the result', async () => {
    await fs.writeFile(file, BASE.replace('five', 'FIVE'));
    expect(await save(BASE.replace('one', 'typed'), BASE)).toEqual({ success: true, content: 'typed\ntwo\nthree\nfour\nFIVE\n' });
    expect(await disk()).toBe('typed\ntwo\nthree\nfour\nFIVE\n');
  });

  it('keeps the person\'s words where both changed them, and offers the other version exactly', async () => {
    await fs.writeFile(file, BASE.replace('three', 'their three'));
    const result = await save(BASE.replace('three', 'my three'), BASE);
    expect(await disk()).toBe(BASE.replace('three', 'my three'));
    expect(result.kept).toEqual([{ id: expect.any(Number), kind: 'theirs', base: BASE.replace('three', 'my three'), content: BASE.replace('three', 'their three') }]);
    expect((await files.read(ref(), 'tab')).kept).toEqual(result.kept);
    versions.close('pane-1', result.kept![0].id);
    expect((await files.read(ref(), 'tab')).kept).toEqual([]);
  });

  it('counts a save that is sent again as done', async () => {
    await save(`${BASE}six\n`, BASE);
    await fs.writeFile(file, `${BASE}six\ntheirs\n`);
    // The first answer was lost, so the tab still names the old base, and it typed on.
    expect(await save(`${BASE}six and more\n`, BASE)).toMatchObject({ success: true });
    expect(await disk()).toBe(`${BASE}six and more\ntheirs\n`);
  });

  it('does not take a file that is being rewritten for an emptied one', async () => {
    const writer = await fs.open(file, 'w');
    const saving = save(BASE.replace('one', 'typed'), BASE);
    await new Promise(resolve => { setTimeout(resolve, 60); });
    await writer.writeFile(BASE.replace('five', 'FIVE'));
    await writer.close();
    await saving;
    expect(await disk()).toBe('typed\ntwo\nthree\nfour\nFIVE\n');
  });

  it.runIf(posix)('merges what a program wrote into the file after it was replaced', async () => {
    const writer = await fs.open(file, 'r+');
    await save(BASE.replace('one', 'typed'), BASE);
    await writer.write('four\nFIVE\n', BASE.indexOf('four'));
    await writer.close();
    await expect.poll(disk, { timeout: 2000 }).toBe('typed\ntwo\nthree\nfour\nFIVE\n');
  });
});

describe('an old copy saved over the person\'s words', () => {
  const typed = `${BASE}my line\n`;

  it.each([['exactly as it was', BASE, typed], ['with a change of its own', `new top\n${BASE}`, `new top\n${typed}`]])('offers them back: %s', async (_name, copy, restored) => {
    await save(`${BASE}my`, BASE);
    await save(typed, `${BASE}my`);
    await fs.writeFile(file, copy);
    expect(await files.read(ref(), 'tab')).toMatchObject({ content: copy, kept: [{ kind: 'mine', base: copy, content: restored }] });
    // Read again, it is the same offer, not another.
    expect((await files.read(ref(), 'tab')).kept).toHaveLength(1);
  });

  it('offers them back when the person was still typing', async () => {
    await save(typed, BASE);
    await fs.writeFile(file, BASE);
    const result = await save(typed.replace('one', 'ONE'), typed);
    expect(await disk()).toBe(BASE.replace('one', 'ONE'));
    expect(result.kept).toMatchObject([{ kind: 'mine', content: typed.replace('one', 'ONE') }]);
  });

  it('offers nothing when the other program started from the latest text, or took back its own change', async () => {
    await save(typed, BASE);
    await fs.writeFile(file, `top\n${typed}`);
    expect((await files.read(ref(), 'tab')).kept).toEqual([]);
    await fs.writeFile(file, typed);
    expect((await files.read(ref(), 'tab')).kept).toEqual([]);
    await fs.writeFile(file, typed.replace('my line', 'your line'));
    expect((await files.read(ref(), 'tab')).kept).toEqual([]);
  });
});

describe('what a save leaves as it was', () => {
  it.runIf(posix)('follows a link, and keeps the link', async () => {
    const real = path.join(folder, 'real.txt');
    await fs.rename(file, real);
    await fs.symlink('real.txt', file);
    await save(`${BASE}six\n`, BASE);
    expect((await fs.lstat(file)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(real, 'utf8')).toBe(`${BASE}six\n`);
  });

  it.runIf(posix)('keeps permissions, and both names of a file that has two', async () => {
    await fs.chmod(file, 0o754);
    await save(`${BASE}six\n`, BASE);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o754);
    const second = path.join(folder, 'second.txt');
    await fs.link(file, second);
    await save(`${BASE}seven\n`, `${BASE}six\n`);
    expect(await fs.readFile(second, 'utf8')).toBe(`${BASE}seven\n`);
  });

  it('keeps the byte mark and each line\'s own ending, mixed ones too', async () => {
    const raw = '﻿one\r\ntwo\nthree\r\nfour\r\n';
    await fs.writeFile(file, raw);
    await files.read(ref(), 'tab');
    await save('one\ntwo!\nnew\nthree\nfour\nlast\n', 'one\ntwo\nthree\nfour\n');
    expect(await disk()).toBe('﻿one\r\ntwo!\nnew\nthree\r\nfour\r\nlast\r\n');
  });

  it('leaves a file alone when part of it is not text', async () => {
    const bytes = Buffer.concat([Buffer.from(BASE.repeat(2000)), Buffer.from([0xff, 0xfe])]);
    await fs.writeFile(file, bytes);
    await expect(save('anything', BASE)).rejects.toThrow('not text');
    expect(await fs.readFile(file)).toEqual(bytes);
  });
});

describe('a save that fails', () => {
  it.runIf(!posix)('waits while another program refuses the swap, and says so when it never ends', async () => {
    let refusals = 2;
    files = new TextFiles(versions, { rename: (from, to) => {
      if (refusals > 0) { refusals -= 1; throw Object.assign(new Error('refused'), { code: 'EPERM' }); }
      renameSync(from, to);
    } });
    expect(await save(`${BASE}six\n`, BASE)).toEqual({ success: true });
    expect(await disk()).toBe(`${BASE}six\n`);

    refusals = Infinity;
    await expect(save('never\n', `${BASE}six\n`)).rejects.toMatchObject({ code: 'ERR_FILE_BUSY' });
    expect(await disk()).toBe(`${BASE}six\n`);
    expect((await files.read(ref())).kept).toMatchObject([{ kind: 'unsaved', content: 'never\n' }]);
  });

  it('leaves a read-only file whole and offers the text next time', async () => {
    await fs.chmod(file, 0o444);
    await expect(save(`${BASE}six\n`, BASE)).rejects.toThrow('read-only');
    expect(await disk()).toBe(BASE);
    await fs.chmod(file, 0o644);
    const restarted = new TextFiles(versions);
    expect((await restarted.read(ref(), 'tab')).kept).toEqual([{ id: expect.any(Number), kind: 'unsaved', base: BASE, content: `${BASE}six\n` }]);
    await restarted.write(ref(), { base: BASE, content: `${BASE}six\n`, writer: 'tab' });
    expect((await restarted.read(ref(), 'tab')).kept).toEqual([]);
  });

  it('says a deleted file is gone, and puts it back only when asked, with its line endings', async () => {
    await fs.writeFile(file, 'a\r\nb\r\n');
    await files.read(ref(), 'tab');
    await fs.rm(file);
    expect(await save('a\nb!\n', 'a\nb\n')).toMatchObject({ success: false, missing: true });
    expect((await fs.readdir(folder))).toEqual([]);
    expect(await save('a\nb!\n', 'a\nb\n', { writer: 'tab', recreate: true })).toEqual({ success: true });
    expect(await disk()).toBe('a\r\nb!\r\n');
  });

  it('does not offer text that reached the file before Pane quit, and clears what that save left', async () => {
    versions.holdUnsaved('pane-1', 'notes.txt', BASE, `${BASE}six\n`);
    await fs.writeFile(file, `${BASE}six\n`);
    await fs.writeFile(path.join(folder, '.pane-save-999999-1'), 'half');
    expect((await new TextFiles(versions).read(ref(), 'tab')).kept).toEqual([]);
    expect(await fs.readdir(folder)).toEqual(['notes.txt']);
  });

  it('still saves when nothing can be kept', async () => {
    db.close();
    expect(await save(`${BASE}six\n`, BASE)).toEqual({ success: true });
    expect(await disk()).toBe(`${BASE}six\n`);
  });
});

describe('a save from an older Pane, which names no text it started from', () => {
  it('merges another program\'s change, save after save', async () => {
    await files.read(ref());
    await fs.writeFile(file, BASE.replace('five', 'FIVE'));
    await files.write(ref(), { content: BASE.replace('one', 't') });
    await files.write(ref(), { content: BASE.replace('one', 'typed') });
    expect(await disk()).toBe('typed\ntwo\nthree\nfour\nFIVE\n');
  });

  it('keeps the replaced text when Pane restarted in between', async () => {
    files = new TextFiles(versions);
    const result = await files.write(ref(), { content: 'typed\n' });
    expect(await disk()).toBe('typed\n');
    expect(result.kept).toMatchObject([{ kind: 'theirs', content: BASE }]);
  });
});

it('notices an old copy by itself, so the words can come back after Pane restarts', async () => {
  const changed: string[] = [];
  files = new TextFiles(versions, { changed: ({ filePath }) => changed.push(filePath) });
  await files.read(ref(), 'tab');
  await save(`${BASE}my line\n`, BASE);
  await fs.writeFile(file, BASE);
  await expect.poll(() => changed, { timeout: 10_000 }).toEqual(['notes.txt']);
  // Nobody read the file again before Pane quit.
  expect((await new TextFiles(versions).read(ref(), 'tab')).kept).toMatchObject([{ kind: 'mine', content: `${BASE}my line\n` }]);
}, 15_000);

it('does not put an empty file back under its old name', async () => {
  await fs.writeFile(file, '');
  await files.read(ref(), 'tab');
  await fs.rename(file, path.join(folder, 'renamed.txt'));
  expect(await save('first words\n', '')).toMatchObject({ success: false, missing: true });
  expect(await fs.readdir(folder)).toEqual(['renamed.txt']);
});

it('leaves the file alone when the other program\'s words can\'t be kept', async () => {
  await fs.writeFile(file, BASE.replace('two', 'THEIRS'));
  db.exec('ALTER TABLE file_versions RENAME TO away');
  await expect(save(BASE.replace('two', 'mine'), BASE)).rejects.toThrow('could not keep');
  expect(await disk()).toBe(BASE.replace('two', 'THEIRS'));

  db.exec('ALTER TABLE away RENAME TO file_versions');
  expect((await save(BASE.replace('two', 'mine'), BASE)).kept).toMatchObject([{ kind: 'theirs', content: BASE.replace('two', 'THEIRS') }]);
  expect(await disk()).toBe(BASE.replace('two', 'mine'));
});

// Windows can't look at a file after it is replaced, so there a save waits for a pause and may say the file is busy.
it('loses no line while a program keeps writing the same file', async () => {
  const theirs: string[] = [];
  let writing = true;
  const program = (async () => {
    for (let count = 0; writing; count += 1) {
      const line = `program ${count}`;
      try {
        await fs.writeFile(file, `${line}\n${await disk()}`);
        theirs.push(line);
      } catch (error) {
        // Windows can refuse a program the file for the moment Pane swaps it: that program is told, and nothing is lost.
        if (posix) throw error;
      }
      await new Promise(resolve => { setTimeout(resolve, posix ? 4 : 100); });
    }
  })();
  let base = BASE;
  const mine: string[] = [];
  for (let count = 0; count < 25; count += 1) {
    mine.push(`typed ${count}`);
    const content = `${base}typed ${count}\n`;
    const attempt = () => save(content, base).catch(error => { if (posix) throw error; return null; });
    let result = await attempt();
    // The editor tries a refused save again.
    while (!result) {
      await new Promise(resolve => { setTimeout(resolve, 50); });
      result = await attempt();
    }
    base = result.content ?? content;
    await new Promise(resolve => { setTimeout(resolve, 20); });
  }
  writing = false;
  await program;
  await new Promise(resolve => { setTimeout(resolve, 600); });
  await files.read(ref(), 'tab');
  const everything = [await disk(), ...versions.forMove('pane-1').flatMap(version => [version.base, version.content])].join('\n');
  expect([...theirs, ...mine].filter(line => !everything.split('\n').includes(line))).toEqual([]);
}, 60_000);
