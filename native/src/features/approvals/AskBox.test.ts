import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw } from '@/testing/miniReact';

interface Reply { read: () => { answer: unknown; sent: never }; clear: (sent: never) => void }
const phone = vi.hoisted(() => ({ sent: [] as unknown[], deliver: (): void => undefined, land: (): void => undefined }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'h' } }) }));
vi.mock('@/features/home/HomeNotes', () => ({ OfflineNote: 'OfflineNote' }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});
vi.mock('./Answering', () => ({ useAnsweringState: () => ({ live: true }) }));
vi.mock('./ReplyBox', () => ({ ReplyBox: 'ReplyBox' }));
vi.mock('./ReplyUploads', () => ({ useReplyUploads: () => ({ copying: [] }) }));
vi.mock('./ReplyVoice', () => ({ useCardVoice: (_card: string, _boxes: unknown, deliver: () => void) => { phone.deliver = deliver; return { phase: 'listening', finishAndSend: () => true }; } }));
// Sends what `read` gives, and clears it when the test says the answer landed.
vi.mock('./useSendAnswer', () => ({ useSendAnswer: (_item: unknown, reply: Reply) => ({ busy: false, send: () => { const { answer, sent } = reply.read(); phone.sent.push(answer); phone.land = () => reply.clear(sent); } }) }));

const { AskBox } = await import('./AskBox');
const { addWords, draftOf, setBoxText, startLanding } = await import('@/features/notify/replyDrafts');

const item: NotifyItem = { id: 'q', ui: 'options', title: 'Ship it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'A' }] };
const card = 'approval/h/q/ask';

beforeEach(() => {
  phone.sent = [];
  setBoxText(card, 'reply', 'Is this safe');
  draw(createElement(AskBox, { item }));
  // Send ends the recording: its words land, then the sender runs, with no render between.
  startLanding({ card, box: 'reply' }, () => item).land(addWords('on production tonight?'));
  phone.deliver();
});

it('sends the words of the recording that Send ended, and empties the box', () => {
  expect(JSON.stringify(phone.sent)).toContain('on production tonight?');
  phone.land();
  expect(draftOf(card).text).toBe('');
});

it('keeps what was typed while the question was on its way', () => {
  setBoxText(card, 'reply', 'And on staging?');
  phone.land();
  expect(draftOf(card).text).toBe('And on staging?');
});
