import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { JsonValue } from '@shared/validation/boundaryDecoder';

import { copyToMachine } from './copyToMachine';

vi.stubGlobal('expo', { uuidv4: () => 'id-1' });

const file = { name: 'a.zip', mimeType: 'application/zip', size: 300_000, md5: '', read: async () => 'AAAA' };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('gives up on a computer that stops answering, and has it drop what arrived', async () => {
  const asked: string[] = [];
  const invoke = async (channel: string) => {
    asked.push(channel);
    if (channel === 'terminal:upload-chunk') throw new Error('No connection');
    return { receivedBytes: 0 };
  };
  const ended = vi.fn();
  void copyToMachine({ invoke, file, paneId: 'pane-1' }).catch(ended);
  await vi.advanceTimersByTimeAsync(110_000);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(ended).toHaveBeenCalledExactlyOnceWith(new Error('the computer stopped answering'));
  expect(asked.at(-1)).toBe('terminal:upload-cancel');
});

it('waits as long as a slow copy keeps moving', async () => {
  let received = 0;
  const invoke = async (channel: string): Promise<JsonValue> => {
    if (channel === 'terminal:upload-commit') return { filePath: '/files/a.zip' };
    if (channel === 'terminal:upload-chunk') {
      await new Promise(done => { setTimeout(done, 90_000); });
      received += 100_000;
    }
    return { receivedBytes: received };
  };
  const path = copyToMachine({ invoke, file, paneId: 'pane-1' });
  await vi.advanceTimersByTimeAsync(280_000);
  await expect(path).resolves.toBe('/files/a.zip');
});

it('says nothing more about a copy it gave up, when an answer still comes', async () => {
  let answer = (_: JsonValue) => undefined as void;
  const onProgress = vi.fn();
  void copyToMachine({ invoke: () => new Promise(resolve => { answer = resolve; }), file, paneId: 'pane-1', onProgress }).catch(() => undefined);
  await vi.advanceTimersByTimeAsync(121_000);
  answer({ receivedBytes: 0 });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(onProgress).not.toHaveBeenCalled();
});

/** A phone's timers: `wait` runs them, and after `sleep` each overdue one runs once, as on iOS and Android. */
function phoneClock() {
  let now = 0;
  let last = 0;
  const timers = new Map<number, { at: number; run: () => void; every?: number }>();
  const add = (every: boolean) => (run: () => void, ms = 0) => { timers.set(++last, { at: now + ms, run, ...(every && { every: ms }) }); return last; };
  const clear = (id: number) => { timers.delete(id); };
  vi.stubGlobal('setTimeout', add(false));
  vi.stubGlobal('setInterval', add(true));
  vi.stubGlobal('clearTimeout', clear);
  vi.stubGlobal('clearInterval', clear);
  const pass = async (ms: number) => {
    now += ms;
    for (const [id, timer] of timers) {
      if (timer.at > now) continue;
      if (timer.every) timer.at = now + timer.every; else timers.delete(id);
      timer.run();
    }
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  };
  return { sleep: pass, wait: async (ms: number) => { for (let at = 0; at < ms; at += 1_000) await pass(1_000); } };
}

it('goes on after the phone slept, however long, and still gives up on a silent computer', async () => {
  vi.useRealTimers();
  const clock = phoneClock();
  const ended = vi.fn();
  void copyToMachine({ invoke: () => new Promise(() => undefined), file, paneId: 'pane-1' }).catch(ended);
  await clock.wait(60_000);
  await clock.sleep(10 * 60_000);
  await clock.wait(50_000);
  expect(ended).not.toHaveBeenCalled();
  await clock.wait(15_000);
  expect(ended).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});
