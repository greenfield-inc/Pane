import { expect, it, vi } from 'vitest';

import { miniReact as react } from '@/testing/miniReact';

const host = vi.hoisted((): { landed: unknown[][]; uploads: { sessionId: string; finish: (path: string) => void; signal: AbortSignal }[] } => ({ landed: [], uploads: [] }));

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('@/daemon', () => ({ useDaemon: () => ({ client: {} }) }));
vi.mock('@shared/chunkedUpload', () => ({
  uploadToHost: ({ sessionId, signal }: { sessionId: string; signal: AbortSignal }) => new Promise<string>(finish => { host.uploads.push({ sessionId, finish, signal }); }),
}));
vi.mock('@/features/upload/pickFiles', () => ({ pickFiles: () => Promise.resolve([{ name: 'layout.png', uri: 'file:///layout.png', size: 10, isImage: true }]) }));
vi.mock('@/features/receive/discard', () => ({ discardReceived: () => undefined }));
vi.mock('../notify/replyDrafts', () => ({ addBoxPath: (...landed: unknown[]) => void host.landed.push(landed) }));

const { ReplyUploadsProvider, useReplyUploads } = await import('./ReplyUploads');

it('keeps copying after its composer has gone, holds that card’s Send, and puts the path on that card', async () => {
  const above = react.create();
  const sync = () => {
    let shared;
    do shared = react.render(above, () => ReplyUploadsProvider({ children: null })); while (above.dirty);
    // SAFETY: the provider draws its context with its value.
    const { type, props } = shared as unknown as { type: { value: unknown }; props: { value: unknown } };
    type.value = props.value;
  };
  const uploadsOf = (card: string) => { sync(); return react.render(react.create(), () => useReplyUploads(card, 'pane-1')); };

  // Picked in a composer that closes at once: nothing of it is left but the provider.
  const composer = react.create();
  sync();
  await react.render(composer, () => useReplyUploads('card-1', 'pane-1')).attach('files', 'box-2', 1);
  react.unmount(composer);
  await vi.waitFor(() => expect(host.uploads).toHaveLength(1));
  expect(host.uploads[0]).toMatchObject({ sessionId: 'pane-1', signal: { aborted: false } });
  expect(uploadsOf('card-1').copying).toEqual(['layout.png']);
  expect(uploadsOf('card-2').copying).toEqual([]);

  host.uploads[0].finish('/pane/layout.png');
  await vi.waitFor(() => expect(host.landed).toEqual([['card-1', '/pane/layout.png', 'box-2', 1]]));
  expect(uploadsOf('card-1').copying).toEqual([]);
});
