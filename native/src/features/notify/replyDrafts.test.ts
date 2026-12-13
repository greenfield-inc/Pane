import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { ownWordsBox } from '@/features/approvals/answerInPlace';

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1' } }) }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});

const { addBoxPath, addBoxWords, setBoxText, useApprovalReply } = await import('./replyDrafts');

let count = 0;
let item: NotifyItem;
let box: string;
const reply = () => useApprovalReply(item);

beforeEach(() => {
  item = { id: `q-${++count}`, ui: 'approve', title: 'Run the migration?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
  box = ownWordsBox(item, 0);
});

it('sends only what came last, a pick or words, in either order', () => {
  setBoxText(reply().card, box, 'No, staging is down', 0);
  reply().pick(0, 'Approve');
  expect(reply().read().answer).toEqual({ picks: ['Approve'] });
  // The words come back when the pick is taken off, and typing more of them takes the next pick off.
  reply().pick(0, '');
  expect(reply().read().answer).toEqual({ picks: [''], text: 'No, staging is down' });
  reply().pick(0, 'Approve');
  setBoxText(reply().card, box, 'No, wait', 0);
  expect(reply().read().answer).toEqual({ picks: [''], text: 'No, wait' });
});

it('lets dictated words and a copied file take the pick’s place when they land', () => {
  reply().pick(0, 'Approve');
  addBoxWords(reply().card, box, 'not yet', 0);
  expect(reply().read().answer).toEqual({ picks: [''], text: 'not yet' });
  reply().pick(0, 'Deny');
  addBoxPath(reply().card, '/pane/layout.png', box, 0);
  expect(reply().read().answer).toEqual({ picks: [''], text: 'not yet\n/pane/layout.png' });
});

it('keeps the pick under a note, and when nothing was typed', () => {
  reply().pick(0, 'Approve');
  setBoxText(reply().card, box, '', 0);
  setBoxText(reply().card, 'reply', 'after lunch');
  expect(reply().read().answer).toEqual({ picks: ['Approve'], text: 'after lunch' });
});
