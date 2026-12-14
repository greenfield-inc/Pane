import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TextReadResult, TextWriteResult } from '../../../shared/types/textFile';
import { OpenTextFile, type TextFileHost } from './openTextFile';

const FILE = 'one\ntwo\nthree\nfour\nfive\n';
const storage = new Map<string, string>();
beforeEach(() => {
  vi.useFakeTimers();
  storage.clear();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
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
    await vi.advanceTimersByTimeAsync(0);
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
    await vi.advanceTimersByTimeAsync(5000);
    expect(text.get()).toMatchObject({ unsaved: false, problem: null });
    expect(storage.size).toBe(0);
  });

  it('brings back text whose save the other computer never finished, merged by that computer', async () => {
    const studio = computer({ content: FILE.replace('five', 'FIVE'), kept: [{ id: 3, kind: 'unsaved', base: FILE, content: FILE.replace('one', 'typed') }] });
    const text = await open(studio.host);
    expect(text.get()).toMatchObject({ content: FILE.replace('one', 'typed'), unsaved: true, kept: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(studio.writes).toMatchObject([{ base: FILE, content: FILE.replace('one', 'typed') }]);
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
    studio.read = { ...studio.read, kept: [{ id: 4, kind: 'unsaved', base: FILE, content: 'typed\n' }] };
    await text.discard();
    expect(text.get()).toMatchObject({ content: FILE, unsaved: false, problem: null });
    expect(studio.closed).toEqual([4]);
    expect(storage.size).toBe(0);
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
