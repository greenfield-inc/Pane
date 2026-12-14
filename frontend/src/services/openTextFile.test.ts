import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TextReadResult, TextWriteResult } from '../../../shared/types/textFile';
import { OpenTextFile, type TextFileHost } from './openTextFile';

const FILE = 'one\ntwo\nthree\nfour\nfive\n';
const storage = new Map<string, string>();
beforeEach(() => {
  vi.useFakeTimers();
  storage.clear();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key), key: (index: number) => [...storage.keys()][index] ?? null, get length() { return storage.size; } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

interface Computer {
  read: TextReadResult;
  writes: Array<Parameters<TextFileHost['write']>[0]>;
  closed: number[];
  answer: () => Promise<TextWriteResult>;
}

/** A computer with one file. `answer` stands in for its reply to the next saves. */
function computer(read: Partial<TextReadResult> = {}) {
  const state: Computer = {
    read: { success: true, content: FILE, savesSafely: true, ...read },
    writes: [],
    closed: [],
    answer: async () => ({ success: true }),
  };
  const host: TextFileHost = {
    read: async () => state.read,
    write: async request => { state.writes.push(request); return state.answer(); },
    closeKept: async id => { state.closed.push(id); },
  };
  return Object.assign(state, { host });
}

async function open(host: TextFileHost, autosaveMs: number | null = 1000): Promise<OpenTextFile> {
  const opened = await OpenTextFile.open({ host, draftKey: 'pane:a.txt', autosaveMs, machine: () => 'Studio' });
  if (!(opened instanceof OpenTextFile)) throw new Error(opened.error);
  return opened;
}

describe('an open text file', () => {
  it('saves a second after the last key, naming the text it started from', async () => {
    const studio = computer();
    const text = await open(studio.host);
    text.edit(FILE.replace('two', 'TWO'));
    expect(text.get().unsaved).toBe(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(studio.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(studio.writes).toMatchObject([{ content: FILE.replace('two', 'TWO'), base: FILE }]);
    expect(text.get()).toMatchObject({ unsaved: false, problem: null });
  });

  it('keeps what is typed while a save that brings back another change is under way', async () => {
    const studio = computer();
    const text = await open(studio.host);
    let finish = (_: TextWriteResult) => {};
    studio.answer = () => new Promise(resolve => { finish = resolve; });
    text.edit(FILE.replace('one', 'ONE'));
    const saving = text.save();
    await vi.advanceTimersByTimeAsync(0);
    text.edit(FILE.replace('one', 'ONE').replace('three', 'THREE'));
    finish({ success: true, content: FILE.replace('one', 'ONE').replace('five', 'FIVE') });
    await saving;
    expect(text.get()).toMatchObject({ content: 'ONE\ntwo\nTHREE\nfour\nFIVE\n', unsaved: true });
    studio.answer = async () => ({ success: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(studio.writes[1]).toMatchObject({ base: 'ONE\ntwo\nthree\nfour\nFIVE\n', content: 'ONE\ntwo\nTHREE\nfour\nFIVE\n' });
  });

  it('takes in another program\'s change around what is typed, and leaves a clash to the save', async () => {
    const studio = computer();
    const text = await open(studio.host);
    text.edit(FILE.replace('one', 'mine'));
    studio.read = { ...studio.read, content: FILE.replace('five', 'theirs') };
    await text.refresh();
    expect(text.get().content).toBe('mine\ntwo\nthree\nfour\ntheirs\n');

    studio.read = { ...studio.read, content: 'clash\ntwo\nthree\nfour\ntheirs\n' };
    await text.refresh();
    expect(text.get().content).toBe('mine\ntwo\nthree\nfour\ntheirs\n');
    await vi.advanceTimersByTimeAsync(1000);
    expect(studio.writes[0].base).toBe(FILE.replace('five', 'theirs'));
  });

  it('says why a save failed, tries again, and has the text after a restart', async () => {
    const studio = computer();
    const text = await open(studio.host);
    studio.answer = async () => ({ success: false, error: 'The disk is full.' });
    text.edit('typed\n');
    await vi.advanceTimersByTimeAsync(1000);
    expect(text.get()).toMatchObject({ content: 'typed\n', unsaved: true, problem: { message: 'The disk is full.' } });

    const restarted = await open(studio.host);
    expect(restarted.get()).toMatchObject({ content: 'typed\n', unsaved: true });

    studio.answer = async () => ({ success: true });
    await restarted.save();
    await vi.advanceTimersByTimeAsync(5000);
    expect(text.get()).toMatchObject({ unsaved: false, problem: null });
    expect(storage.size).toBe(0);
  });

  it('brings back text whose save the other computer never finished, merged by that computer', async () => {
    const studio = computer({ content: FILE.replace('five', 'FIVE'), kept: [{ id: 3, kind: 'unsaved', base: FILE, content: FILE.replace('one', 'typed') }] });
    const text = await open(studio.host);
    expect(text.get()).toMatchObject({ content: FILE.replace('one', 'typed'), unsaved: true, kept: null });
    await text.save();
    expect(studio.writes).toMatchObject([{ base: FILE, content: FILE.replace('one', 'typed') }]);
  });

  it('writes nothing for text left by an earlier editor until the person saves, discards or types', async () => {
    const left = { id: 3, kind: 'unsaved' as const, base: FILE, content: FILE.replace('one', 'typed') };
    const studio = computer({ content: FILE.replace('one', 'theirs'), kept: [left] });
    const text = await open(studio.host);
    const waiting = { content: left.content, unsaved: true, problem: { message: expect.stringContaining('earlier edit') } };
    expect(text.get()).toMatchObject(waiting);
    await text.refresh();
    await text.reconnected();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(text.get()).toMatchObject(waiting);
    await text.close();
    expect(studio.writes).toEqual([]);

    const again = await open(studio.host);
    again.edit(`${left.content}more\n`);
    await vi.advanceTimersByTimeAsync(1000);
    expect(studio.writes).toMatchObject([{ base: FILE, content: `${left.content}more\n`, adopts: [3] }]);
    expect(again.get()).toMatchObject({ unsaved: false, problem: null });
  });

  it('offers text left by an earlier editor when the file has its words but more was changed or damaged', async () => {
    const left = { id: 3, kind: 'unsaved' as const, base: FILE, content: FILE.replace('one', 'typed') };
    const studio = computer({ content: 'typed\ntwo\nur\nfive\n', kept: [left] });
    const text = await open(studio.host);
    await text.refresh();
    expect(text.get()).toMatchObject({ content: left.content, unsaved: true, problem: { message: expect.stringContaining('earlier edit') } });
    studio.read = { ...studio.read, content: left.content };
    await text.refresh();
    expect(text.get()).toMatchObject({ content: left.content, unsaved: false, problem: null });
    expect(studio.writes).toEqual([]);
  });

  it('asks before it saves over a file that came back while its text waited here', async () => {
    const studio = computer({ success: false, content: undefined, missing: true, kept: [{ id: 3, kind: 'unsaved', base: FILE, content: 'one\ntwo\nTHREE\n' }] });
    const text = await open(studio.host);
    studio.read = { success: true, savesSafely: true, content: 'one\nthree\n' };
    await text.refresh();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(studio.writes).toEqual([]);
    expect(text.get()).toMatchObject({ content: 'one\ntwo\nTHREE\n', unsaved: true, problem: { message: expect.stringContaining('earlier edit') } });
    expect(text.get().problem?.missing).toBeUndefined();
  });

  it('opens a file that can\'t be read as text when the computer holds its unsaved text', async () => {
    const studio = computer({ success: false, content: undefined, binary: true, kept: [{ id: 3, kind: 'unsaved', base: FILE, content: 'три\n' }] });
    const text = await open(studio.host);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(studio.writes).toEqual([]);
    expect(text.get()).toMatchObject({ content: 'три\n', unsaved: true, problem: { missing: true, message: expect.stringContaining('read as text') } });
    await text.save({ recreate: true });
    expect(studio.writes).toMatchObject([{ content: 'три\n', recreate: true, adopts: [3] }]);
    studio.read = { success: false, binary: true };
    expect(await OpenTextFile.open({ host: studio.host, draftKey: 'pane:b.png', autosaveMs: 1000, machine: () => null })).toMatchObject({ binary: true });
  });

  it('keeps the text of a deleted file, and puts the file back only when asked', async () => {
    const studio = computer();
    const text = await open(studio.host);
    text.edit('typed\n');
    studio.answer = async () => ({ success: false, missing: true, error: 'a.txt was deleted or renamed.' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(text.get()).toMatchObject({ content: 'typed\n', problem: { missing: true } });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(studio.writes).toHaveLength(1);

    studio.read = { success: false, missing: true, savesSafely: true, error: 'a.txt was deleted or renamed.' };
    const restarted = await open(studio.host);
    expect(restarted.get()).toMatchObject({ content: 'typed\n', problem: { missing: true } });
    studio.answer = async () => ({ success: true });
    await restarted.save({ recreate: true });
    expect(studio.writes[1]).toMatchObject({ content: 'typed\n', recreate: true });
    expect(restarted.get()).toMatchObject({ unsaved: false, problem: null });
  });

  it('leaves nothing to come back once a failed edit is undone, here or on the other computer', async () => {
    const studio = computer();
    const text = await open(studio.host);
    studio.answer = async () => ({ success: false, error: 'The disk is full.' });
    text.edit('typed\n');
    await vi.advanceTimersByTimeAsync(1000);
    expect(storage.size).toBe(1);

    studio.answer = async () => ({ success: true });
    text.edit(FILE);
    await text.close();
    // The host takes a save of the text the edit started from as taking the edit back.
    expect(studio.writes.at(-1)).toMatchObject({ content: FILE, base: FILE });
    expect(storage.size).toBe(0);
    expect(text.get()).toMatchObject({ unsaved: false, problem: null });
    expect((await open(studio.host)).get().content).toBe(FILE);
  });

  it('takes back an edit undone while its save was failing', async () => {
    const studio = computer();
    const text = await open(studio.host, null);
    let fail = (_: TextWriteResult) => {};
    studio.answer = () => new Promise(resolve => { fail = resolve; });
    text.edit('typed\n');
    const saving = text.save();
    await vi.advanceTimersByTimeAsync(1500);
    text.edit(FILE);
    studio.answer = async () => ({ success: true });
    fail({ success: false, error: 'The disk is full.' });
    await saving;
    await vi.advanceTimersByTimeAsync(0);
    expect(studio.writes.map(({ content }) => content)).toEqual(['typed\n', FILE]);
    expect(storage.size).toBe(0);
    expect(text.get()).toMatchObject({ unsaved: false, problem: null });
  });

  it('keeps what is typed during a save as soon as that save ends', async () => {
    const studio = computer();
    const text = await open(studio.host);
    let finish = (_: TextWriteResult) => {};
    studio.answer = () => new Promise(resolve => { finish = resolve; });
    text.edit('typed\n');
    const saving = text.save();
    await vi.advanceTimersByTimeAsync(0);
    text.edit('typed more\n');
    finish({ success: true });
    await saving;
    // The window is lost here: no pagehide, no next save.
    studio.read = { ...studio.read, content: 'typed\n' };
    expect((await open(studio.host)).get()).toMatchObject({ content: 'typed more\n', unsaved: true });
  });

  it('keeps each editor\'s unsaved text, and takes over one at a time', async () => {
    const studio = computer();
    const [first, second] = [await open(studio.host), await open(studio.host)];
    studio.answer = async () => ({ success: false, missing: true, error: 'a.txt was deleted or renamed.' });
    first.edit('first\n');
    second.edit('second\n');
    await vi.advanceTimersByTimeAsync(1000);
    studio.answer = async () => ({ success: true });
    await first.save({ recreate: true });
    studio.read = { ...studio.read, content: 'first\n' };
    const restarted = await open(studio.host);
    expect(restarted.get().content).toBe('second\n');
  });

  it('answers for the unsaved text it took over, and for no other', async () => {
    const left = (id: number, writer: string) => ({ id, kind: 'unsaved' as const, base: FILE, content: FILE.replace('one', writer), writer });
    const studio = computer({ kept: [left(3, 'early'), left(4, 'late')] });
    const text = await open(studio.host);
    expect(text.get().content).toBe(FILE.replace('one', 'late'));
    await text.save();
    expect(studio.writes).toMatchObject([{ adopts: [4] }]);
    text.edit(FILE);
    await vi.advanceTimersByTimeAsync(1000);
    expect(studio.writes[1].adopts ?? []).toEqual([]);
  });

  it('goes on over a new connection to the same computer', async () => {
    const before = computer();
    const text = await open(before.host, null);
    before.answer = async () => { throw new Error('disconnected'); };
    text.edit('typed\n');
    await text.save();
    const after = computer();
    await text.reconnected(after.host);
    await text.save();
    expect(after.writes).toMatchObject([{ content: 'typed\n' }]);
    expect(text.get()).toMatchObject({ unsaved: false, problem: null });
  });

  it('keeps offering the kept version until using it reached the file', async () => {
    const studio = computer({ kept: [{ id: 7, kind: 'theirs', base: FILE, content: FILE.replace('one', 'theirs') }] });
    const text = await open(studio.host);
    studio.answer = async () => ({ success: false, error: 'a.txt is read-only.' });
    await text.useKept();
    expect(studio.closed).toEqual([]);
    expect(text.get().kept?.id).toBe(7);
    studio.answer = async () => ({ success: true });
    await text.useKept();
    expect(studio.closed).toEqual([7]);
    expect(text.get().kept).toBeNull();
  });

  it('uses the kept version around what was typed since, and stops offering it', async () => {
    const studio = computer({ content: 'mine\ntwo\nthree\nfour\nfive\n', kept: [{ id: 7, kind: 'theirs', base: 'mine\ntwo\nthree\nfour\nfive\n', content: 'theirs\ntwo\nthree\nfour\nfive\n' }] });
    const text = await open(studio.host);
    expect(text.get().kept?.id).toBe(7);
    text.edit('mine\ntwo\nthree\nfour\nFIVE\n');
    await text.useKept();
    expect(studio.writes[0].content).toBe('theirs\ntwo\nthree\nfour\nFIVE\n');
    expect(studio.closed).toEqual([7]);
    expect(text.get().kept).toBeNull();
  });

  it('discards text that could not be saved, here and on the other computer', async () => {
    const studio = computer();
    const text = await open(studio.host);
    studio.answer = async () => ({ success: false, error: 'a.txt is read-only.' });
    text.edit('typed\n');
    await vi.advanceTimersByTimeAsync(1000);
    studio.answer = async () => ({ success: true });
    await text.discard();
    expect(text.get()).toMatchObject({ content: FILE, unsaved: false, problem: null });
    expect(studio.writes.at(-1)).toMatchObject({ content: FILE, base: FILE });
    expect(storage.size).toBe(0);
  });

  it('discards even when the file can\'t be read', async () => {
    const studio = computer();
    const text = await open(studio.host, null);
    studio.answer = async () => { throw new Error('disconnected'); };
    studio.host.read = async () => { throw new Error('disconnected'); };
    text.edit('typed\n');
    await text.save();
    const discarding = text.discard();
    expect(text.get()).toMatchObject({ content: FILE, unsaved: false });
    await discarding;
    expect(text.get()).toMatchObject({ content: FILE, unsaved: false, problem: null });
    expect([...storage.values()].join()).not.toContain('typed');
  });

  it('does not bring back text discarded while the other computer could not be reached', async () => {
    const studio = computer();
    const held = [{ id: 7, kind: 'unsaved' as const, base: FILE, content: 'left by an earlier editor\n', writer: 'earlier' }];
    studio.read = { ...studio.read, kept: held };
    const first = await open(studio.host, null);
    expect(first.get().content).toBe('left by an earlier editor\n');
    studio.answer = async () => { throw new Error('offline'); };
    await first.discard();

    // The page loads again before that computer heard of it, twice.
    expect((await open(studio.host, null)).get()).toMatchObject({ content: FILE, unsaved: false });
    await vi.advanceTimersByTimeAsync(0);
    studio.answer = async () => ({ success: true });
    expect((await open(studio.host, null)).get()).toMatchObject({ content: FILE, unsaved: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(studio.writes.at(-1)).toMatchObject({ content: FILE, base: FILE, adopts: [7] });
    // In the name of the editor it was discarded in: that computer may still count it as open.
    expect(studio.writes.at(-1)!.writer).toBe(studio.writes[0].writer);
    expect(storage.size).toBe(0);
  });

  it('keeps an earlier editor\'s draft when this browser has no room for its own', async () => {
    const studio = computer();
    studio.answer = async () => { throw new Error('offline'); };
    const first = await open(studio.host);
    first.edit('typed\n');
    await first.save();
    const { setItem } = localStorage;
    localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    expect((await open(studio.host)).get().content).toBe('typed\n');
    expect([...storage.values()].join()).toContain('typed');
    localStorage.setItem = setItem;
  });

  it('saves what is typed when the editor closes', async () => {
    const studio = computer();
    const text = await open(studio.host);
    text.edit('typed\n');
    await text.close();
    expect(studio.writes).toHaveLength(1);
  });
});

describe('a file on a computer with an older Pane', () => {
  const older = (content: string) => computer({ content, savesSafely: undefined });

  it('saves as it always did, keeping Windows line endings', async () => {
    const studio = older('one\r\ntwo\r\n');
    const text = await open(studio.host);
    text.edit('one\ntwo\nthree\n');
    await vi.advanceTimersByTimeAsync(1000);
    expect(studio.writes).toEqual([{ content: 'one\r\ntwo\r\nthree\r\n' }]);
    expect(text.get()).toMatchObject({ unsaved: false, problem: null });
  });

  it('writes what it always did when the file changes right after it looked', async () => {
    const studio = older(FILE);
    const text = await open(studio.host);
    text.edit(FILE.replace('one', 'mine'));
    studio.answer = async () => ({ success: true });
    await vi.advanceTimersByTimeAsync(1000);
    // The same request an unchecked save sends: that computer writes it whatever the file says by then.
    expect(studio.writes).toEqual([{ content: FILE.replace('one', 'mine') }]);
  });

  it('never writes over a change it can\'t merge, and says so', async () => {
    const studio = older(FILE);
    const text = await open(studio.host);
    text.edit(FILE.replace('one', 'mine'));
    studio.read = { ...studio.read, content: FILE.replace('five', 'theirs') };
    await vi.advanceTimersByTimeAsync(1000);
    expect(studio.writes).toHaveLength(0);
    expect(text.get()).toMatchObject({ unsaved: true, problem: { message: 'Another program changed this file. Update Pane on Studio to merge the two.' } });
  });
});
