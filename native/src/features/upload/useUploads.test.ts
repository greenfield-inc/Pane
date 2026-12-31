import { beforeEach, expect, it, vi } from 'vitest';

import { miniReact as react } from '@/testing/miniReact';

import type { PickedFile } from './pickFiles';
import type { UploadTarget } from './useUploads';

type Args = [Record<string, unknown>];
const host = vi.hoisted(() => ({ invoke: (_channel: string, _args: unknown[]): Promise<unknown> => Promise.resolve() }));
vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('@/daemon', () => ({ useDaemon: () => ({ client: { invoke: (channel: string, args: unknown[]) => host.invoke(channel, args) } }) }));
vi.mock('../receive/discard', () => ({ discardReceived: () => undefined }));
vi.mock('./pickFiles', () => ({}));

const { useUploads } = await import('./useUploads');

const pdf: PickedFile = { uri: 'file:///spec.pdf', name: 'spec.pdf', mimeType: 'application/pdf', size: 4, md5: '', isImage: false, read: async () => 'AAAAAA==' };
const land = vi.fn();
const chat: UploadTarget = { card: 'chat:1', box: '1', paneId: 'pane-1', keepName: true, start: file => ({ land: path => land(file.name, path), end: () => undefined, again: () => undefined }) };
const box = () => {
  const mounted = react.create();
  return Object.assign(() => react.render(mounted, useUploads), { leave: () => react.unmount(mounted) });
};
/** A computer that takes the file, and what it was asked. */
const calls: [string, unknown[]][] = [];
const answers: Record<string, () => unknown> = {};
beforeEach(() => {
  land.mockClear();
  calls.length = 0;
  let ids = 0;
  vi.stubGlobal('expo', { uuidv4: () => `upload-${++ids}` });
  Object.assign(answers, { 'terminal:upload-start': () => ({ receivedBytes: 0 }), 'terminal:upload-chunk': () => ({ receivedBytes: 4 }), 'terminal:upload-commit': () => ({ filePath: '/files/1/spec.pdf' }), 'terminal:upload-cancel': () => undefined });
  host.invoke = async (channel, args) => { calls.push([channel, args]); return answers[channel]?.(); };
});

it('copies a chat\'s file under its own name, and a terminal\'s as before', async () => {
  const uploads = box();
  uploads().attachFiles([pdf], chat);
  await vi.waitFor(() => expect(land).toHaveBeenCalledExactlyOnceWith('spec.pdf', '/files/1/spec.pdf'));
  expect(calls[0]).toEqual(['terminal:upload-start', [expect.objectContaining({ sessionId: 'pane-1', fileName: 'spec.pdf', keepName: true })]]);

  calls.length = 0;
  uploads().attachFiles([pdf], { ...chat, keepName: undefined });
  await vi.waitFor(() => expect(land).toHaveBeenCalledTimes(2));
  expect((calls[0][1] as Args)[0]).not.toHaveProperty('keepName');
});

it('lands no path for a file cancelled as its last answer comes in', async () => {
  const uploads = box();
  let arrive = () => undefined as void;
  answers['terminal:upload-commit'] = () => new Promise(resolve => { arrive = () => resolve({ filePath: '/files/1/spec.pdf' }); });
  uploads().attachFiles([pdf], chat);
  await vi.waitFor(() => expect(calls.map(([channel]) => channel)).toContain('terminal:upload-commit'));
  uploads().cancel(uploads().receipts[0].id);
  arrive();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(land).not.toHaveBeenCalled();
});

it('drops a file cancelled on its way: the computer is told, and no path lands', async () => {
  const uploads = box();
  let arrive = () => undefined as void;
  answers['terminal:upload-chunk'] = () => new Promise(resolve => { arrive = () => resolve({ receivedBytes: 4 }); });
  uploads().attachFiles([pdf], chat);
  await vi.waitFor(() => expect(calls.map(([channel]) => channel)).toContain('terminal:upload-chunk'));
  uploads().cancel(uploads().receipts[0].id);
  arrive();
  await vi.waitFor(() => expect(calls.map(([channel]) => channel)).toContain('terminal:upload-cancel'));
  expect(uploads().receipts).toEqual([]);
  expect(land).not.toHaveBeenCalled();
});

it('gives back, when its screen closes, only the files still to be copied', async () => {
  const uploads = box();
  const back = vi.fn();
  const target: UploadTarget = { ...chat, start: file => ({ land: path => land(file.name, path), end: () => undefined, again: () => undefined, interrupted: () => back(file.name) }) };
  const named = (name: string) => ({ ...pdf, name });
  // The first arrives and the second is refused; the third is cancelled on its way.
  uploads().attachFiles([named('there.pdf')], target);
  await vi.waitFor(() => expect(uploads().receipts[0].state).toBe('done'));
  answers['terminal:upload-start'] = () => { throw new Error('File too large'); };
  uploads().attachFiles([named('refused.pdf')], target);
  await vi.waitFor(() => expect(uploads().receipts[1].state).toBe('failed'));
  answers['terminal:upload-start'] = () => new Promise(() => undefined);
  uploads().attachFiles([named('cancelled.pdf'), named('copying.pdf'), named('queued.pdf')], target);
  uploads().cancel(uploads().receipts[2].id);
  uploads.leave();
  expect(back.mock.calls).toEqual([['copying.pdf'], ['queued.pdf']]);
});

it('goes on to the next file when one can\'t be read', async () => {
  const uploads = box();
  uploads().attachFiles([{ ...pdf, name: 'gone.pdf', read: () => Promise.reject(new Error('No such file')) }, pdf], chat);
  await vi.waitFor(() => expect(land).toHaveBeenCalledExactlyOnceWith('spec.pdf', '/files/1/spec.pdf'));
  expect(uploads().receipts[0]).toMatchObject({ name: 'gone.pdf', state: 'failed', error: 'gone.pdf could not be read. Choose it again.' });
});

it('says why the computer refused a file, and lands nothing', async () => {
  const uploads = box();
  const reason = 'File too large for the free space on this computer';
  answers['terminal:upload-start'] = () => { throw new Error(reason); };
  uploads().attachFiles([pdf], chat);
  await vi.waitFor(() => expect(uploads().receipts[0]).toMatchObject({ state: 'failed', error: reason }));
  expect(land).not.toHaveBeenCalled();
});
