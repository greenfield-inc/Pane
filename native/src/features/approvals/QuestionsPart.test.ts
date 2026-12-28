import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw, textOf } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({ wanted: null as { itemId: string; at: number } | null, said: [] as string[], sent: 0 }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ AccessibilityInfo: { announceForAccessibility: (line: string) => void phone.said.push(line) }, ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', View: 'View', useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 } }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }) }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', withAlpha: (color: string) => color, useTheme: () => ({ radius: {}, colors: {} }) }));
vi.mock('@/ui', () => ({ Button: 'Button', Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('@/features/home/HomeNotes', () => ({ OfflineNote: 'OfflineNote' }));
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: 'WorkingRing' }));
vi.mock('@/features/home/homeSessions', () => ({ rowTime: () => 'now' }));
vi.mock('@/features/notify/QuestionForm', () => ({ ReplyStatusLines: 'ReplyStatusLines' }));
vi.mock('@/features/upload/UploadReceipts', () => ({ UploadReceipts: 'UploadReceipts' }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});
vi.mock('./OptionPicture', () => ({ OptionPicture: 'OptionPicture' }));
vi.mock('./ApprovalConversation', () => ({ AddComment: 'AddComment', ApprovalConversation: ({ add }: { add?: unknown }) => add ?? null }));
vi.mock('./Answering', () => ({ useAnsweringState: () => ({ live: true, target: null, setTarget: () => undefined, wanted: phone.wanted, bringIntoView: (itemId: string, at: number) => { phone.wanted = { itemId, at }; } }) }));
vi.mock('./approvalLinks', () => ({}));
vi.mock('./ReplyUploads', () => ({}));
vi.mock('./ReplyVoice', () => ({ useFooterBar: () => undefined, usePicksWithWords: (_card: string, send: (picks: string[], text: string) => void) => (picks: string[]) => send(picks, ''), useWordsFirst: () => (_card: string, then: (words: string) => void) => then(''), useCardVoice: () => ({ phase: 'idle', finishAndSend: () => false }), useReplyVoice: () => ({ phase: 'idle' }) }));

const { ElsewhereLines, QuestionsFooter, QuestionsPart, dictatesReply } = await import('./QuestionsPart');
const { setBoxText, useApprovalReply } = await import('@/features/notify/replyDrafts');

/** The full approval's questions and its footer, drawn as they stand. */
function Page({ item, closing = false }: { item: NotifyItem; closing?: boolean }) {
  const reply = useApprovalReply(item);
  return [
    createElement(QuestionsPart, { key: 'part', item, reply, uploads: { receipts: [] } as never, at: 0, busy: false, beside: false, onAt: () => undefined, closing }),
    createElement(QuestionsFooter, { key: 'footer', item, reply, copying: [], answer: { sending: false, busy: false, undoing: false, send: () => { phone.sent += 1; }, sendPicks: () => undefined, comment: () => undefined, undo: () => undefined }, at: 0, onAt: () => undefined }),
  ];
}
const find = (item: NotifyItem, testID: string) => draw(createElement(Page, { item })).find(element => element.props.testID === testID);
const press = (item: NotifyItem, testID: string) => {
  const button = find(item, testID);
  if (!button || button.props.disabled) throw new Error(`${testID} can't be pressed`);
  // SAFETY: a button's onPress takes nothing here.
  (button.props.onPress as () => void)();
};

it('keeps the reply to an open question that was reworded, and sends it (D-653)', () => {
  const asked: NotifyItem = { id: 'q1', ui: 'ask', title: 'Run it on staging?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
  setBoxText('approval/host-1/q1', 'reply', 'Yes, go ahead');
  const reworded = { ...asked, title: 'Run it on production?', version: 2 };
  expect(find(reworded, 'answer-changed')).toBeUndefined();
  expect(textOf(find(reworded, 'notify-reply-row'))).toContain('Yes, go ahead');
  press(reworded, 'notify-reply-send');
  expect(phone.sent).toBe(1);
});

it('hides the reply row and its mic while the approval is closed with a message, so spoken words go to the close', () => {
  const asking: NotifyItem = { id: 'q-c', ui: 'options', title: 'Which colors?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Tokens' }, { label: 'New palette' }] };
  const rows = (closing: boolean) => draw(createElement(Page, { item: asking, closing })).filter(element => element.props.testID === 'notify-reply-row').length;
  expect([rows(false), rows(true)]).toEqual([1, 0]);
});

it('says an agent’s prompt is only in its terminal now, once the agent stopped waiting on Pane', () => {
  const prompt: NotifyItem = { id: 'q2', ui: 'options', title: 'Run it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Yes' }, { label: 'No' }], agentPrompt: { yes: 'Yes', no: 'No', inTerminal: true } };
  expect(textOf(draw(createElement(ElsewhereLines, { item: prompt, beside: false })).find(element => element.props.testID === 'approval-read-only'))).toBe('Claude is asking in the terminal now. Open the Pane to answer.');
});

it('offers a reply to dictate into only where the approval has a reply box', () => {
  const asking: NotifyItem = { id: 'q-r', ui: 'options', title: 'Which colors?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Tokens' }, { label: 'New palette' }] };
  expect(dictatesReply(asking)).toBe(true);
  expect(dictatesReply({ ...asking, ui: 'ask' })).toBe(true);
  expect(dictatesReply({ ...asking, optionsOnly: true })).toBe(false);
  expect(dictatesReply({ ...asking, ui: 'secret' })).toBe(false);
  expect(dictatesReply({ ...asking, state: 'answered' })).toBe(false);
});

it('comments under the options and submits where the computer takes comments, and keeps the one Send where it does not', () => {
  const asking: NotifyItem = { id: 'q-t', ui: 'options', title: 'Merge it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Merge' }, { label: 'Wait' }] };
  const talks: NotifyItem = { ...asking, takesComments: true };
  const shows = (item: NotifyItem) => [find(item, 'notify-reply-row') !== undefined, find(item, 'approval-add-comment') !== undefined, find(item, 'notify-reply-send')?.props.accessibilityLabel];
  expect(shows(asking)).toEqual([true, false, 'Send']);
  expect(shows(talks)).toEqual([false, true, 'Submit, Pick one first']);
  press(talks, 'notify-choice-0');
  setBoxText('approval/host-1/q-t', 'reply', 'Is CI green?');
  expect(shows(asking)[2]).toBe('Send, Sends “Merge”, with your words as a note');
  expect(shows(talks)[2]).toBe('Submit, Submits your comment. Claude answers it before acting on “Merge”.');
  setBoxText('approval/host-1/q-t', 'reply', '');
  expect(shows(talks)[2]).toBe('Submit, Submits “Merge”');
  // A comment sent and not answered holds the pick back too.
  expect(shows({ ...talks, talk: [{ id: 't1', text: 'Is CI green?', at: 1 }] })[2]).toMatch(/^Submit, Claude answers your comment before/);
});

it('puts Add a comment under the last question only, and a comment answers none of them', () => {
  const several: NotifyItem = { id: 'q-s', ui: 'options', title: 'Two things', state: 'waiting', createdAt: 1, takesComments: true, source: { name: 'lead', agent: 'Claude' }, talk: [{ id: 't1', text: 'Why two?', at: 1 }], questions: [{ title: 'Which look?', choices: [{ label: 'Bar' }, { label: 'Column' }] }, { title: 'Ship it?', choices: [{ label: 'Yes' }, { label: 'No' }] }] };
  expect(find(several, 'approval-add-comment')).toBeUndefined();
  expect(find(several, 'question-next')).toBeDefined();
});
