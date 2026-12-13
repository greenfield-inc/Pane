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

const { addBoxPath, addBoxWords, askCard, cardIsOpen, clearPick, setBoxText, useApprovalReply } = await import('./replyDrafts');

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

it('never changes an option picked after a recording or a file was started', () => {
  const land = [() => addBoxWords(reply().card, box, 'yes, go ahead'), () => addBoxPath(reply().card, '/pane/layout.png', box)];
  for (const landed of land) {
    reply().pick(0, 'Approve');
    clearPick(reply().card, 0);
    expect(reply().picks.some(Boolean)).toBe(false);
    reply().pick(0, 'Deny');
    landed();
    expect(reply().read().answer).toEqual({ picks: ['Deny'] });
  }
  // What landed waits behind the pick, as typed words do.
  reply().pick(0, '');
  expect(reply().read().answer).toEqual({ picks: [''], text: 'yes, go ahead\n/pane/layout.png' });
});

it('never changes a pick on a question reworded while words or a file were on their way', () => {
  clearPick(reply().card, 0);
  item = { ...item, title: 'Delete the old table on production?', version: 2, versions: [{ ...item, version: 1 }] as unknown as NotifyItem['versions'] };
  reply().pick(0, 'Deny');
  addBoxWords(reply().card, box, 'yes, go ahead');
  addBoxPath(reply().card, '/pane/layout.png', box);
  expect(reply().read().answer).toEqual({ picks: ['Deny'] });
  reply().pick(0, '');
  expect(reply().read().answer).toBeNull();
});

it('keeps a suggestion tapped after a file or a recording was started', () => {
  item = { ...item, ui: 'ask', suggestions: ['Monday'] };
  setBoxText(reply().card, 'reply', 'See this');
  reply().suggest('Monday');
  addBoxPath(reply().card, '/pane/layout.png');
  addBoxWords(reply().card, 'reply', 'and this');
  expect(reply().text).toBe('Monday');
  reply().suggest('');
  expect(reply().text).toBe('See this\n/pane/layout.png and this');
});

it('closes a card once its question stops waiting, but never an Override', () => {
  const { card } = reply();
  expect(cardIsOpen('host-1', card, [item])).toBe(true);
  expect(cardIsOpen('host-1', card, [{ ...item, state: 'answered' }])).toBe(false);
  // A file for a question about the card is the same card's, and stops with it.
  expect(cardIsOpen('host-1', askCard(card), [item])).toBe(true);
  expect(cardIsOpen('host-1', askCard(card), [{ ...item, state: 'answered' }])).toBe(false);
  expect(cardIsOpen('host-1', card, [])).toBe(false);
  expect(cardIsOpen('host-1', useApprovalReply(item, true).card, [])).toBe(true);
});

it('keeps the pick under a note, and when nothing was typed', () => {
  reply().pick(0, 'Approve');
  setBoxText(reply().card, box, '', 0);
  setBoxText(reply().card, 'reply', 'after lunch');
  expect(reply().read().answer).toEqual({ picks: ['Approve'], text: 'after lunch' });
});
