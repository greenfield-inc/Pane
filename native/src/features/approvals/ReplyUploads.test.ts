import { beforeEach, expect, it, vi } from 'vitest';

import { miniReact as react } from '@/testing/miniReact';

const host = vi.hoisted((): { landed: unknown[][]; cleared: unknown[][]; open: string[]; uploads: { sessionId: string; finish: (path: string) => void; signal: AbortSignal }[] } => ({ landed: [], cleared: [], open: ['card-1', 'card-2'], uploads: [] }));

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('@/daemon', () => ({ useDaemon: () => ({ client: {}, profile: { id: 'host-1' } }) }));
vi.mock('@shared/chunkedUpload', () => ({
  uploadToHost: ({ sessionId, signal }: { sessionId: string; signal: AbortSignal }) => new Promise<string>(finish => { host.uploads.push({ sessionId, finish, signal }); }),
}));
vi.mock('@/features/upload/pickFiles', () => ({ pickFiles: () => Promise.resolve([{ name: 'layout.png', uri: 'file:///layout.png', size: 10, isImage: true }]) }));
vi.mock('@/features/receive/discard', () => ({ discardReceived: () => undefined }));
vi.mock('../notify/replyDrafts', () => ({ addBoxPath: (...landed: unknown[]) => void host.landed.push(landed), clearPick: (...pick: unknown[]) => void host.cleared.push(pick), cardIsOpen: (_host: string, card: string, items: string[]) => items.includes(card) }));
vi.mock('../notify/hooks', () => ({ useNotifyShared: () => ({ data: { items: host.open } }) }));

const { ReplyUploadsProvider, useReplyUploads } = await import('./ReplyUploads');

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

beforeEach(() => Object.assign(host, { landed: [], cleared: [], open: ['card-1', 'card-2'], uploads: [] }));

it('keeps copying after its composer has gone, holds that card’s Send, and puts the path on that card', async () => {
  const uploadsOf = mount();
  // Picked in a composer that closes at once: nothing of it is left but the provider.
  await uploadsOf('card-1').attach('files', 'box-2', 1);
  await vi.waitFor(() => expect(host.uploads).toHaveLength(1));
  expect(host.uploads[0]).toMatchObject({ sessionId: 'pane-1', signal: { aborted: false } });
  expect(uploadsOf('card-1').copying).toEqual(['layout.png']);
  expect(uploadsOf('card-2').copying).toEqual([]);
  // The pick goes as the file starts, not when it lands.
  expect(host.cleared).toEqual([['card-1', 1]]);

  host.uploads[0].finish('/pane/layout.png');
  await vi.waitFor(() => expect(host.landed).toEqual([['card-1', '/pane/layout.png', 'box-2']]));
  expect(uploadsOf('card-1').copying).toEqual([]);
  expect(host.cleared).toHaveLength(1);
});

it('starts another card’s file while one card’s is stuck', async () => {
  const uploadsOf = mount();
  await uploadsOf('card-1').attach('files');
  await uploadsOf('card-1').attach('files');
  await uploadsOf('card-2').attach('files');
  await vi.waitFor(() => expect(host.uploads).toHaveLength(2));
  host.uploads[1].finish('/pane/second-card.png');
  await vi.waitFor(() => expect(host.landed).toEqual([['card-2', '/pane/second-card.png', 'reply']]));
});

it('stops a card’s files once it stops waiting, and leaves the others', async () => {
  const uploadsOf = mount();
  await uploadsOf('card-1').attach('files');
  await uploadsOf('card-2').attach('files');
  await vi.waitFor(() => expect(host.uploads).toHaveLength(2));
  host.open = ['card-2'];
  expect(uploadsOf('card-1').receipts).toEqual([]);
  expect(host.uploads.map(upload => upload.signal.aborted)).toEqual([true, false]);
  expect(uploadsOf('card-2').copying).toEqual(['layout.png']);
});
