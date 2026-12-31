import { beforeEach, expect, it, vi } from 'vitest';

import { miniReact as react } from '@/testing/miniReact';

import type { PickedFile } from './pickFiles';
import type { UploadTarget } from './useUploads';

/** The computer: what it was asked, and how it answers. */
const host = vi.hoisted(() => ({
  calls: [] as { channel: string; args: unknown[] }[],
  answer: (_channel: string): unknown => undefined,
  invoke: async (channel: string, args: unknown[]) => { host.calls.push({ channel, args }); return host.answer(channel); },
}));
const deleted = vi.hoisted(() => [] as string[]);

vi.stubGlobal('expo', { uuidv4: () => crypto.randomUUID() });
vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('@/daemon', () => ({ useDaemon: () => ({ client: host }) }));
vi.mock('expo-file-system', () => ({ Directory: class {}, Paths: {}, File: class { constructor(readonly uri: string) {} parentDirectory = { delete: () => { deleted.push(this.uri); } }; } }));
vi.mock('./pickFiles', () => ({}));

const { useUploads } = await import('./useUploads');

const copy = 'file:///cache/pane-received/1/spec.pdf';
const pdf: PickedFile = { uri: copy, name: 'spec.pdf', mimeType: 'application/pdf', size: 3, md5: '', isImage: false, read: async () => 'AAAA' };
const takesFiles = (channel: string) => (channel === 'terminal:upload-commit' ? { filePath: '/host/spec.pdf' } : { receivedBytes: channel === 'terminal:upload-chunk' ? 3 : 0 });

function mount() {
  const box = react.create();
  const uploads = () => react.render(box, useUploads);
  const landed: string[] = [];
  const target = (extra: Partial<UploadTarget> = {}): UploadTarget => ({ card: 'chat:1', box: '1', paneId: 'pane-1', start: () => ({ land: path => landed.push(path), end: () => undefined, again: () => undefined }), ...extra });
  uploads();
  return { uploads, landed, target, leave: () => react.unmount(box) };
}

beforeEach(() => {
  host.calls.length = 0;
  host.answer = takesFiles;
  deleted.length = 0;
});

it('tells the computer to keep a chat attachment\'s name, and a terminal\'s not', async () => {
  const { uploads, landed, target } = mount();
  uploads().attachFiles([pdf], target({ keepName: true }));
  await vi.waitFor(() => expect(landed).toEqual(['/host/spec.pdf']));
  expect(host.calls[0]).toMatchObject({ channel: 'terminal:upload-start', args: [{ sessionId: 'pane-1', fileName: 'spec.pdf', mimeType: 'application/pdf', keepName: true }] });
  host.calls.length = 0;
  uploads().attachFiles([pdf], target());
  await vi.waitFor(() => expect(landed).toHaveLength(2));
  expect(host.calls[0].args[0]).not.toHaveProperty('keepName');
});

it('keeps the name on a computer too old for uploads in parts', async () => {
  host.answer = channel => {
    if (channel === 'terminal:upload-start') throw new Error('No Pane daemon command registered for channel "terminal:upload-start"');
    return { filePath: '/host/spec.pdf' };
  };
  const { uploads, landed, target } = mount();
  uploads().attachFiles([pdf], target({ keepName: true }));
  await vi.waitFor(() => expect(landed).toEqual(['/host/spec.pdf']));
  expect(host.calls.at(-1)).toEqual({ channel: 'terminal:paste-file', args: ['pane-1', 'data:application/pdf;base64,AAAA', 'spec.pdf', { keepName: true }] });
});

it('fails a file the phone can no longer read, keeping its copy for Retry', async () => {
  const { uploads, landed, target } = mount();
  uploads().attachFiles([{ ...pdf, read: async () => { throw new Error('ENOENT'); } }], target());
  await vi.waitFor(() => expect(uploads().receipts).toMatchObject([{ state: 'failed', error: expect.stringContaining('spec.pdf could not be read') }]));
  expect(landed).toEqual([]);
  expect(deleted).toEqual([]);
});

it('deletes the copies of files still going up when the Pane is left', async () => {
  host.answer = () => new Promise(() => undefined);
  const { uploads, target, leave } = mount();
  uploads().attachFiles([pdf, { ...pdf, uri: 'file:///cache/pane-received/2/b.pdf' }, { ...pdf, uri: 'file:///picker/own.pdf' }], target());
  await vi.waitFor(() => expect(host.calls).toHaveLength(1));
  leave();
  // A file the person picked is not ours to delete.
  expect(deleted).toEqual([copy, 'file:///cache/pane-received/2/b.pdf']);
});
