import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { miniReact as react } from '@/testing/miniReact';

import { ownWordsBox } from './answerInPlace';

const host = vi.hoisted((): { items: unknown[]; uploads: { sessionId: string; uploadId: string; finish: (path: string) => void; refuse: (why: Error) => void; signal: AbortSignal }[] } => ({ items: [], uploads: [] }));

// Expo's native side, which makes the upload ids.
vi.stubGlobal('expo', { uuidv4: () => crypto.randomUUID() });
vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('@/daemon', () => ({ useDaemon: () => ({ client: {}, profile: { id: 'host-1' } }) }));
vi.mock('@shared/chunkedUpload', () => ({
  uploadToHost: ({ sessionId, uploadId, signal }: { sessionId: string; uploadId: string; signal: AbortSignal }) => new Promise<string>((finish, refuse) => { host.uploads.push({ sessionId, uploadId, finish, refuse, signal }); signal.addEventListener('abort', () => refuse(new Error('Upload cancelled'))); }),
}));
vi.mock('@/features/upload/pickFiles', () => ({ pickFiles: () => Promise.resolve([{ name: 'layout.png', uri: 'file:///layout.png', size: 10, isImage: true }]) }));
vi.mock('@/features/receive/discard', () => ({ discardReceived: () => undefined }));
vi.mock('../notify/hooks', () => ({ useNotifyShared: () => ({ data: { items: host.items } }), useItemOfCard: () => (card: string) => (host.items as NotifyItem[]).find(one => card.endsWith(`/${one.id}`)) }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});

const { ReplyUploadsProvider, useReplyUploads } = await import('./ReplyUploads');
const { useApprovalReply } = await import('../notify/replyDrafts');

const [CARD, OTHER] = ['approval/host-1/q-1', 'approval/host-1/q-2'];
const asked = (id: string): NotifyItem => ({ id, ui: 'approve', title: 'Run it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } });
const box = ownWordsBox(asked('q-1'), 0);
const reply = (id = 'q-1') => useApprovalReply(asked(id));

function mount() {
  const above = react.create();
  const sync = () => {
    let shared;
    do shared = react.render(above, () => ReplyUploadsProvider({ children: null })); while (above.dirty);
    // SAFETY: the provider draws its context with its value.
    const { type, props } = shared as unknown as { type: { value: unknown }; props: { value: unknown } };
    type.value = props.value;
  };
  return (card: string) => { sync(); return react.render(react.create(), () => useReplyUploads(card, 'pane-1')); };
}

beforeEach(() => {
  Object.assign(host, { items: [asked('q-1'), asked('q-2')], uploads: [] });
  for (const id of ['q-1', 'q-2']) reply(id).clear(reply(id).read().sent);
});

it('keeps copying after its composer has gone, holds that card’s Send, and puts the path on that card', async () => {
  const uploadsOf = mount();
  // Picked in a composer that closes at once: nothing of it is left but the provider.
  await uploadsOf(CARD).attach('files', box, 0);
  await vi.waitFor(() => expect(host.uploads).toHaveLength(1));
  expect(host.uploads[0]).toMatchObject({ sessionId: 'pane-1', signal: { aborted: false } });
  expect(uploadsOf(CARD).copying).toEqual(['layout.png']);
  expect(uploadsOf(OTHER).copying).toEqual([]);

  host.uploads[0].finish('/pane/layout.png');
  await vi.waitFor(() => expect(reply().read().answer).toEqual({ picks: [''], text: '/pane/layout.png' }));
  expect(uploadsOf(CARD).copying).toEqual([]);
});

it('starts another card’s file while one card’s is stuck', async () => {
  const uploadsOf = mount();
  await uploadsOf(CARD).attach('files');
  await uploadsOf(CARD).attach('files');
  await uploadsOf(OTHER).attach('files');
  await vi.waitFor(() => expect(host.uploads).toHaveLength(2));
  // The computer's rule for an upload id.
  for (const { uploadId } of host.uploads) expect(uploadId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  expect(host.uploads[0].uploadId).not.toBe(host.uploads[1].uploadId);
  host.uploads[1].finish('/pane/second-card.png');
  await vi.waitFor(() => expect(reply('q-2').text).toBe('/pane/second-card.png'));
});

it('stops a card’s files once it stops waiting, and leaves the others', async () => {
  const uploadsOf = mount();
  await uploadsOf(CARD).attach('files');
  await uploadsOf(OTHER).attach('files');
  await vi.waitFor(() => expect(host.uploads).toHaveLength(2));
  host.items = [asked('q-2')];
  expect(uploadsOf(CARD).receipts).toEqual([]);
  expect(host.uploads.map(upload => upload.signal.aborted)).toEqual([true, false]);
  expect(uploadsOf(OTHER).copying).toEqual(['layout.png']);
});

it('puts the pick back when the computer refuses the file or its receipt is removed, and takes it off again for Retry', async () => {
  const uploadsOf = mount();
  reply().pick(0, 'Approve');
  await uploadsOf(CARD).attach('files', box, 0);
  expect(reply().picks.some(Boolean)).toBe(false);
  await vi.waitFor(() => expect(host.uploads).toHaveLength(1));
  host.uploads[0].refuse(new Error('No room'));
  await vi.waitFor(() => expect(uploadsOf(CARD).receipts[0].state).toBe('failed'));
  expect(reply().read().answer).toEqual({ picks: ['Approve'] });

  uploadsOf(CARD).retry(uploadsOf(CARD).receipts[0].id);
  expect(reply().picks.some(Boolean)).toBe(false);
  await vi.waitFor(() => expect(host.uploads).toHaveLength(2));
  uploadsOf(CARD).cancel(uploadsOf(CARD).receipts[0].id);
  expect(reply().read().answer).toEqual({ picks: ['Approve'] });

  await uploadsOf(CARD).attach('files', box, 0);
  await vi.waitFor(() => expect(host.uploads).toHaveLength(3));
  host.uploads[2].finish('/pane/layout.png');
  await vi.waitFor(() => expect(reply().read().answer).toEqual({ picks: [''], text: '/pane/layout.png' }));
});
