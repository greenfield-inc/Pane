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
