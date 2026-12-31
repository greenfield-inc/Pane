import { execFileSync } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureFileVersionsSchema, FileVersions } from '../../database/fileVersions';
import { TextFiles } from './textFiles';

const BASE = 'one\ntwo\nthree\nfour\nfive\n';
const posix = process.platform !== 'win32';

let folder: string;
let file: string;
let db: Database.Database;
let versions: FileVersions;
let files: TextFiles;
const ref = () => ({ sessionId: 'pane-1', filePath: path.relative(folder, file).split(path.sep).join('/'), root: folder });
const disk = () => fs.readFile(file, 'utf8');
const save = (content: string, base?: string, more: { writer?: string; recreate?: boolean; adopts?: number[] } = { writer: 'tab' }) => files.write(ref(), { content, base, ...more });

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

  it('waits for the text of a file that a program empties just as Pane reads it', async () => {
    const rewritten = BASE.replace('five', 'FIVE');
    await fs.utimes(file, new Date(0), new Date(0));
    const handle = await fs.open(file, 'r');
    const readBytes = handle.read.bind(handle);
    vi.spyOn(handle, 'read').mockImplementationOnce(async (...args: Parameters<typeof readBytes>) => {
      const writer = await fs.open(file, 'w');
      setTimeout(() => { void writer.writeFile(rewritten).then(() => writer.close()); }, 60);
      return readBytes(...args);
    });
    const open = vi.spyOn(fs, 'open').mockResolvedValueOnce(handle);
    try {
      expect(await files.read(ref(), 'tab')).toMatchObject({ success: true, content: rewritten });
    } finally {
      open.mockRestore();
    }
  });

  it.runIf(process.platform === 'darwin')('merges what a program wrote into the file after it was replaced', async () => {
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

describe.runIf(posix)('a link that leads out of the worktree by now', () => {
  let outside: string;
  const retarget = async () => { await fs.rm(file); await fs.symlink(outside, file); };
  beforeEach(async () => {
    const elsewhere = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-outside-'));
    outside = path.join(elsewhere, 'private.txt');
    await fs.writeFile(outside, BASE);
    await fs.rename(file, path.join(folder, 'real.txt'));
    await fs.symlink('real.txt', file);
    await files.read(ref(), 'tab');
  });
  afterEach(async () => {
    expect(await fs.readFile(outside, 'utf8').catch(() => BASE)).toBe(BASE);
    await fs.rm(path.dirname(outside), { recursive: true, force: true });
  });

  it('is neither read nor written, also by a save that was waiting its turn', async () => {
    const saves = [save(`${BASE}six\n`, BASE), save(`${BASE}seven\n`, `${BASE}six\n`)];
    await retarget();
    await Promise.allSettled(saves);
    await expect(files.read(ref(), 'tab')).rejects.toThrow('outside');
    await expect(save('out\n', BASE)).rejects.toThrow('outside');
    await fs.rm(outside);
    await expect(save('out\n', BASE, { writer: 'tab', recreate: true })).rejects.toThrow('outside');
    await expect(fs.stat(outside)).rejects.toThrow('ENOENT');
  });

  it('gets no late write', async () => {
    const writer = await fs.open(path.join(folder, 'real.txt'), 'r+');
    await save(BASE.replace('one', 'typed'), BASE);
    await retarget();
    await writer.write('four\nFIVE\n', BASE.indexOf('four'));
    await writer.close();
    await new Promise(resolve => { setTimeout(resolve, 600); });
    expect(await fs.readFile(outside, 'utf8')).toBe(BASE);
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

  it.runIf(posix)('keeps the file\'s group', async () => {
    const groupOf = await fs.stat(file);
    const other = process.getgroups!().find(group => group !== groupOf.gid);
    if (other === undefined) return;
    await fs.chown(file, groupOf.uid, other);
    await save(`${BASE}six\n`, BASE);
    expect((await fs.stat(file)).gid).toBe(other);
  });

  it.runIf(process.platform === 'darwin')('keeps its access list and attributes', async () => {
    execFileSync('/bin/chmod', ['+a', 'everyone allow read', file]);
    execFileSync('/usr/bin/env', ['xattr', '-w', 'com.example.note', 'kept', file]);
    await save(`${BASE}six\n`, BASE);
    expect(await disk()).toBe(`${BASE}six\n`);
    expect(execFileSync('/bin/ls', ['-le', file]).toString()).toContain('everyone allow read');
    expect(execFileSync('/usr/bin/env', ['xattr', '-p', 'com.example.note', file]).toString()).toBe('kept\n');

    // One that forbids deleting the file forbids replacing it, not writing it.
    execFileSync('/bin/chmod', ['+a', 'everyone deny delete', file]);
    await save(`${BASE}seven\n`, `${BASE}six\n`);
    expect(await disk()).toBe(`${BASE}seven\n`);
    execFileSync('/bin/chmod', ['-N', file]);
  });

  it.runIf(process.platform === 'darwin')('gives a private file no access its folder hands to new files', async () => {
    await fs.chmod(file, 0o600);
    execFileSync('/bin/chmod', ['+a', 'everyone allow read,file_inherit', folder]);
    await save(`${BASE}six\n`, BASE);
    expect(await disk()).toBe(`${BASE}six\n`);
    expect(execFileSync('/bin/ls', ['-le', file]).toString()).not.toContain('everyone');
  });

  // Nothing in Node copies a file's access list on these, so the file itself stays.
  it.runIf(process.platform !== 'darwin')('writes into the same file on Linux and Windows', async () => {
    const before = await fs.stat(file, { bigint: true });
    await save(`${BASE}six\n`, BASE);
    expect((await fs.stat(file, { bigint: true })).ino).toBe(before.ino);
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
  it('leaves a read-only file whole and offers the text next time', async () => {
    await fs.chmod(file, 0o444);
    await expect(save(`${BASE}six\n`, BASE)).rejects.toThrow('read-only');
    expect(await disk()).toBe(BASE);
    await fs.chmod(file, 0o644);
    const restarted = new TextFiles(versions);
    expect((await restarted.read(ref(), 'tab')).kept).toEqual([{ id: expect.any(Number), kind: 'unsaved', base: BASE, content: `${BASE}six\n`, writer: 'tab' }]);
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

  it('puts a deleted file back whole: nobody sees part of it', async () => {
    await fs.rm(file);
    const content = BASE.repeat(400_000);
    const sizes = new Set<number>();
    let saving = true;
    const looking = (async () => {
      while (saving) sizes.add((await fs.stat(file).catch(() => null))?.size ?? 0);
    })();
    await save(content, BASE, { writer: 'tab', recreate: true });
    saving = false;
    await looking;
    expect([...sizes].filter(size => size !== 0 && size !== content.length)).toEqual([]);
    expect((await fs.stat(file)).size).toBe(content.length);
  });

  it('keeps each editor\'s text: one that puts the file back leaves the other\'s alone', async () => {
    await files.read(ref(), 'other');
    await fs.rm(file);
    await save(BASE.replace('one', 'from tab'), BASE);
    await save(BASE.replace('five', 'from other'), BASE, { writer: 'other' });
    await save(BASE.replace('one', 'from tab'), BASE, { writer: 'tab', recreate: true });
    // Pane restarts before the other editor saves again.
    const { kept } = await new TextFiles(versions).read(ref(), 'new');
    expect(kept).toMatchObject([{ kind: 'unsaved', content: BASE.replace('five', 'from other'), writer: 'other' }]);
    // The editor that shows it now answers for it, and takes over only that one.
    await save(BASE.replace('five', 'from other'), BASE, { writer: 'new', adopts: [kept![0].id] });
    expect(await disk()).toBe('from tab\ntwo\nthree\nfour\nfrom other\n');
    expect((await files.read(ref(), 'later')).kept).toMatchObject([{ kind: 'mine', base: await disk(), content: BASE.replace('five', 'from other') }]);
  });

  it('forgets a failed save once the person took that edit back', async () => {
    await fs.rm(file);
    await save(`${BASE}six\n`, BASE);
    expect(await save(BASE, BASE)).toMatchObject({ missing: true });
    expect((await files.read(ref(), 'later')).kept).toEqual([]);
  });

  it('does not offer text that reached the file before Pane quit, and deletes nothing by its name', async () => {
    versions.holdUnsaved('pane-1', 'notes.txt', { base: BASE, content: `${BASE}six\n`, writer: 'tab' });
    await fs.writeFile(file, `${BASE}six\n`);
    await fs.writeFile(path.join(folder, '.pane-save-999999-1'), 'half');
    expect((await new TextFiles(versions).read(ref(), 'tab')).kept).toEqual([]);
    expect(await fs.readFile(path.join(folder, '.pane-save-999999-1'), 'utf8')).toBe('half');
    await fs.rm(path.join(folder, '.pane-save-999999-1'));
  });

  it('leaves the file alone when the text can\'t be stored first, and saves it once it can', async () => {
    const before = await fs.stat(file, { bigint: true });
    const pages = db.pragma('page_count', { simple: true });
    db.pragma(`max_page_count = ${pages}`);
    const long = BASE.repeat(5000);
    await expect(save(long, BASE)).rejects.toThrow('could not store');
    const { ino, mtimeNs } = await fs.stat(file, { bigint: true });
    expect({ ino, mtimeNs }).toEqual({ ino: before.ino, mtimeNs: before.mtimeNs });
    expect(await disk()).toBe(BASE);
    db.pragma('max_page_count = 1000000');
    expect(await save(long, BASE)).toEqual({ success: true });
    expect(await disk()).toBe(long);
  });

  it('leaves another open editor\'s text alone when one that took it over discards it, also after failing to save it', async () => {
    await files.read(ref(), 'other');
    await fs.rm(file);
    await save(BASE.replace('five', 'from other'), BASE, { writer: 'other' });
    const adopts = (await files.read(ref(), 'new')).kept!.map(({ id }) => id);
    await save(BASE.replace('five', 'from other'), BASE, { writer: 'new', adopts });
    await save(BASE, BASE, { writer: 'new', adopts });
    expect((await files.read(ref(), 'later')).kept).toMatchObject([{ content: BASE.replace('five', 'from other'), writer: 'other' }]);
  });

  /** A save of `content` the disk refused, then Pane restarted. */
  async function leftUnsaved(content: string, base: string) {
    await fs.chmod(file, 0o444);
    await expect(save(content, base)).rejects.toThrow('read-only');
    await fs.chmod(file, 0o644);
    files = new TextFiles(versions);
  }

  it.each([
    ['part of the same lines', 'theme = dark\nsize = 12\n', 'theme = blue\nsize = 14\n', 'theme = blue\nsize = 12\n'],
    ['a new file that starts like the draft', 'one\n', 'one\ntwo\nthree\n', 'one\ntwo\n'],
  ])('leaves a file another program wrote as it is, and offers the stored text: %s', async (_name, old, typed, theirs) => {
    await fs.writeFile(file, old);
    await files.read(ref(), 'tab');
    await leftUnsaved(typed, old);
    await fs.rm(file);
    await fs.writeFile(file, theirs);
    const before = await fs.stat(file, { bigint: true });
    expect(await files.read(ref(), 'new')).toMatchObject({ success: true, content: theirs, kept: [{ kind: 'unsaved', base: old, content: typed }] });
    await files.read(ref(), 'new');
    const { ino, mtimeNs } = await fs.stat(file, { bigint: true });
    expect({ ino, mtimeNs }).toEqual({ ino: before.ino, mtimeNs: before.mtimeNs });
    expect(await disk()).toBe(theirs);
  });

  const cutOff = (old: string, next: string, at: number) => Buffer.concat([Buffer.from(next).subarray(0, at), Buffer.from(old).subarray(at)]);

  it.each([
    ['in the typed words', `typed first\n${BASE}`, 15],
    ['after all the typed words', BASE.replace('one', 'one typed'), 18],
  ])('gives back exactly the stored text of a save that broke off %s, when the person asks for it', async (_name, next, at) => {
    await leftUnsaved(next, BASE);
    const cut = cutOff(BASE, next, at);
    await fs.writeFile(file, cut);
    const opened = await files.read(ref(), 'new');
    expect(opened).toMatchObject({ success: true, content: cut.toString(), kept: [{ kind: 'unsaved', base: BASE, content: next }] });
    expect(await fs.readFile(file)).toEqual(cut);
    // Merged, the damage looks like another program's change, so the text itself stays on offer.
    const saved = await save(next, BASE, { writer: 'new', adopts: [opened.kept![0].id] });
    expect(saved.kept?.at(-1)).toMatchObject({ kind: 'mine', base: await disk(), content: next });
  });

  it.each([
    ['a short file', 'één\r\nтри\r\n四\r\n五\r\n', '一二三\r\néén\r\nтри\r\n四\r\n五\r\n', 4],
    ['far into a long file', `${'a\r\n'.repeat(5000)}四\r\n五\r\n`, `${'a\r\n'.repeat(5000)}b四\r\n五\r\n`, 15_002],
  ])('offers the stored text of a file cut off inside a character, and leaves its bytes until asked: %s', async (_name, old, next, at) => {
    const lf = (text: string) => text.replaceAll('\r\n', '\n');
    await fs.writeFile(file, old);
    await files.read(ref(), 'tab');
    await leftUnsaved(lf(next), lf(old));
    const cut = cutOff(old, next, at);
    await fs.writeFile(file, cut);
    const opened = await files.read(ref(), 'new');
    expect(opened).toMatchObject({ success: false, binary: true, savesSafely: true, kept: [{ kind: 'unsaved', base: lf(old), content: lf(next) }] });
    const adopts = [opened.kept![0].id];
    await expect(save(lf(next), lf(old), { writer: 'new', adopts })).rejects.toThrow(/not text|as text/);
    await expect(save(lf(next), lf(old), { writer: 'new', adopts, recreate: true })).rejects.toThrow(/not text|as text/);
    expect(await fs.readFile(file)).toEqual(cut);
    expect((await files.read(ref(), 'later')).kept).toMatchObject([{ kind: 'unsaved', content: lf(next) }]);
  });

  const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);

  it('does not make a new file over a picture of the same name', async () => {
    file = path.join(folder, 'logo.png');
    await fs.writeFile(file, PICTURE);
    await expect(save('', '', { writer: 'tab', recreate: true })).rejects.toThrow('as text');
    expect(await fs.readFile(file)).toEqual(PICTURE);
  });

  it('does not put a file back over a picture that appeared at its name', async () => {
    await fs.rm(file);
    expect(await save(`${BASE}six\n`, BASE)).toMatchObject({ missing: true });
    await fs.writeFile(file, PICTURE);
    await expect(save(`${BASE}six\n`, BASE, { writer: 'tab', recreate: true })).rejects.toThrow('as text');
    expect(await fs.readFile(file)).toEqual(PICTURE);
    expect((await files.read(ref(), 'later')).kept).toMatchObject([{ kind: 'unsaved', content: `${BASE}six\n` }]);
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

  it('writes what the older Pane sent, as a plain write would, when two of them read different texts', async () => {
    await files.read(ref());
    await fs.writeFile(file, BASE.replace('five', 'FIVE'));
    await files.read(ref());
    const sent = BASE.replace('one', 'typed');
    await files.write(ref(), { content: sent });
    expect(await disk()).toBe(sent);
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
  db.exec("CREATE TRIGGER full BEFORE INSERT ON file_versions WHEN NEW.kind = 'theirs' BEGIN SELECT RAISE(ABORT, 'full'); END");
  await expect(save(BASE.replace('two', 'mine'), BASE)).rejects.toThrow('could not keep');
  expect(await disk()).toBe(BASE.replace('two', 'THEIRS'));

  db.exec('DROP TRIGGER full');
  expect((await save(BASE.replace('two', 'mine'), BASE)).kept).toMatchObject([{ kind: 'theirs', content: BASE.replace('two', 'THEIRS') }]);
  expect(await disk()).toBe(BASE.replace('two', 'mine'));
});

// Written in place (Linux, Windows), a save waits for a pause and may say the file is busy.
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
