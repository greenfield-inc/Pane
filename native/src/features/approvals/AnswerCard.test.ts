import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw, textOf } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({ undoing: false, live: true, copying: [] as string[], target: null as unknown, opened: [] as unknown[], sent: [] as unknown[], said: [] as string[], wanted: null as unknown, offers: [] as unknown[] }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ AccessibilityInfo: { announceForAccessibility: (message: string) => void phone.said.push(message) }, ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', View: 'View', useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 } }));
vi.mock('expo-clipboard', () => ({ setStringAsync: () => Promise.resolve() }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }) }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', withAlpha: (color: string) => color, useTheme: () => ({ radius: {}, colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/ui/toast', () => ({ showToast: () => undefined }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('@/features/notify/AgentPromptActions', () => ({ AgentPromptActions: 'AgentPromptActions' }));
vi.mock('@/features/notify/QuestionForm', () => ({ ReplyStatusLines: 'ReplyStatusLines', RevisionLines: 'RevisionLines' }));
vi.mock('@/features/upload/UploadReceipts', () => ({ UploadReceipts: 'UploadReceipts' }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});
vi.mock('./Answering', () => ({ useAnsweringState: () => ({ live: phone.live, target: phone.target, setTarget: () => undefined, wanted: phone.wanted, bringIntoView: (itemId: string, at: number) => { phone.wanted = { itemId, at }; } }) }));
vi.mock('./ReplyUploads', () => ({ useReplyUploads: () => ({ receipts: [], copying: phone.copying }) }));
vi.mock('./ReplyVoice', () => ({ useCardVoice: () => ({ phase: 'idle', finishAndSend: () => false }) }));
vi.mock('./SessionApprovalsPill', () => ({ openSessionApproval: (...opened: unknown[]) => void phone.opened.push(opened) }));
vi.mock('./undoInView', () => ({ UndoFrame: 'UndoFrame', useUndoInView: (id: string, offers: boolean) => { phone.offers.push([id, offers]); return { current: null }; } }));
vi.mock('./useSendAnswer', () => ({ useSendAnswer: (_item: NotifyItem, reply: { read: () => { answer: unknown } }) => ({ busy: phone.undoing, undoing: phone.undoing, send: () => void phone.sent.push(reply.read().answer), sendPicks: (picks: string[]) => void phone.sent.push({ picks }), undo: () => undefined }) }));

const { AnswerCard } = await import('./AnswerCard');
const { TapGuard } = await import('./tapGuard');
const { setBoxText } = await import('@/features/notify/replyDrafts');

let count = 0;
let item: NotifyItem;
const card = (inChat = false) => draw(createElement(AnswerCard, { item, sessionId: 's1', inChat }));
const find = (testID: string, inChat = false) => card(inChat).find(element => element.props.testID === testID);
const press = (testID: string, inChat = false) => {
  const button = find(testID, inChat);
  if (!button || button.props.disabled) throw new Error(`${testID} can't be pressed`);
  // SAFETY: a button's onPress takes nothing here.
  (button.props.onPress as () => void)();
};
const words = (testID: string) => { const found = find(testID); return found && textOf(found); };
const { answerTaken } = await import('./undoTime');

beforeEach(() => {
  Object.assign(phone, { live: true, copying: [], target: null, opened: [], sent: [], said: [], wanted: null });
  item = {
    id: `q-${++count}`, ui: 'options', title: 'Ship it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, context: 'QA passed on both Macs.',
    questions: [
      { title: 'Merge?', why: 'CI is green.', choices: [{ label: 'Merge', detail: 'Also deletes the old table', recommended: true }, { label: 'Wait' }] },
      { title: 'Announce it?', choices: [{ label: 'Yes', recommended: true }, { label: 'No' }] },
    ],
  };
});

it('tells the toast its card offers Undo while the computer holds the answer and can be reached', () => {
  item = { ...item, state: 'sent', answerSummary: 'Merge' };
  expect(find(`answered-undo-${item.id}`)).toBeDefined();
  expect(phone.offers.at(-1)).toEqual([item.id, true]);
  phone.live = false;
  expect(find(`answered-undo-${item.id}`)).toBeUndefined();
  expect(phone.offers.at(-1)).toEqual([item.id, false]);
  phone.live = true;
  // The computer took it 2.6 s ago: too late to start offering one.
  vi.useFakeTimers();
  answerTaken(item.id);
  vi.advanceTimersByTime(2_600);
  expect(find(`answered-undo-${item.id}`)).toBeUndefined();
  expect(phone.offers.at(-1)).toEqual([item.id, false]);
  // Tapped in time, and still on its way.
  phone.undoing = true;
  expect(find(`answered-undo-${item.id}`)?.props.disabled).toBe(true);
  phone.undoing = false;
  vi.useRealTimers();
});

it('opens the full approval from the chat, where nothing is picked or typed', () => {
  expect(card(true).some(element => String(element.props.testID).startsWith('answer-option-'))).toBe(false);
  press(`answer-open-${item.id}`, true);
  expect(phone.opened).toEqual([['s1', { id: item.id, list: 'waiting' }]]);
  press(`answer-recommended-${item.id}`, true);
  expect(phone.sent).toEqual([{ picks: ['Merge', 'Yes'] }]);
});

it('shows on the Approvals tab what the asker explained, and nothing where they did not', () => {
  expect(words(`answer-context-${item.id}`)).toBe('QA passed on both Macs.');
  expect(words('answer-why-0')).toBe('CI is green.');
  expect(find('answer-why-1')).toBeUndefined();
  expect(find('answer-detail-0')).toBeUndefined();
  press('answer-option-0-0');
  expect(words('answer-detail-0')).toBe('Also deletes the old table');
});

it('shows all of the command an approval would run, however long', () => {
  const detail = `${'DELETE FROM sessions;\n'.repeat(40)}COMMIT;`;
  item = { ...item, ui: 'approve', questions: undefined, detail, detailLabel: 'Show the SQL' };
  expect(words(`answer-command-${item.id}`)).toBe(detail);
  expect(find(`answer-command-${item.id}`)?.props.numberOfLines).toBeUndefined();
});

it('says which question is left above its options, then sends once all are answered', () => {
  press('answer-option-0-0');
  press(`answer-send-${item.id}`);
  expect(phone.said).toEqual(['Still to answer: Announce it?']);
  const shown = card().map(element => element.props.testID);
  expect(words('answer-left-1')).toBe('Still to answer');
  expect(shown.indexOf('answer-left-1')).toBeLessThan(shown.indexOf('answer-option-1-0'));
  expect(find('answer-left-0')).toBeUndefined();
  expect(phone.sent).toEqual([]);
  press('answer-option-1-1');
  expect(find('answer-left-1')).toBeUndefined();
  press(`answer-send-${item.id}`);
  expect(phone.sent).toEqual([{ picks: ['Merge', 'No'] }]);
});

it('cannot send while a file is on its way', () => {
  press('answer-option-0-0');
  press('answer-option-1-1');
  phone.copying = ['layout.png'];
  expect(find(`answer-send-${item.id}`)?.props).toMatchObject({ disabled: true, accessibilityLabel: 'Waiting for layout.png' });
});

it('offers no Send while the computer is away', () => {
  phone.live = false;
  expect(find(`answer-send-${item.id}`)).toBeUndefined();
  expect(words('answer-offline')).toBe('You can answer when Mac mini is back online.');
  expect(find(`answer-recommended-${item.id}`, true)?.props.disabled).toBe(true);
});

it('ignores a tap on an option or Send while the card has only just moved under the finger', () => {
  // SAFETY: miniReact's contexts hold their value.
  const guard = TapGuard as unknown as { value: () => number | null };
  const always = guard.value;
  const tap = (testID: string) => {
    const button = find(testID);
    // SAFETY: a button's handlers take nothing here.
    const { onPressIn, onPress } = button?.props as { onPressIn: () => void; onPress: () => void };
    onPressIn();
    onPress();
  };
  item = { ...item, ui: 'approve', questions: undefined };
  guard.value = () => null;
  try {
    tap('answer-option-0-0');
    press('answer-option-0-0');
    tap(`answer-send-${item.id}`);
    expect(phone.sent).toEqual([]);
  } finally {
    guard.value = always;
  }
  tap(`answer-send-${item.id}`);
  expect(phone.sent).toEqual([{ picks: ['Approve'] }]);
});

it('holds an open question’s reply once the question is reworded, says so, and sends it when kept', () => {
  const asked = { id: item.id, source: item.source, createdAt: 1, state: 'waiting', ui: 'ask' } as const;
  item = { ...asked, title: 'Run it on staging?' };
  setBoxText(`approval/host-1/${item.id}`, 'reply', 'Yes, go ahead', item.title);
  expect(find('answer-changed')).toBeUndefined();
  item = { ...asked, title: 'Run it on production?' };
  expect(words('answer-changed')).toContain('The question changed after you wrote this');
  expect(words(`answer-reply-${item.id}`)).toBe('“Yes, go ahead”');
  press(`answer-send-${item.id}`);
  expect(phone.sent).toEqual([]);
  press('answer-changed-keep');
  expect(find('answer-changed')).toBeUndefined();
  press(`answer-send-${item.id}`);
  expect(phone.sent).toEqual([{ picks: [], text: 'Yes, go ahead' }]);
});

it('has one reply row for the whole card, which goes with any picks (D-653)', () => {
  expect(card().filter(element => String(element.props.testID).startsWith('answer-own'))).toEqual([]);
  expect(words(`answer-reply-${item.id}`)).toBe('Reply, or ask about it');
  press('answer-option-0-0');
  setBoxText(`approval/host-1/${item.id}`, 'reply', 'Announce it Monday');
  expect(words(`answer-reply-${item.id}`)).toBe('“Announce it Monday”');
  press(`answer-send-${item.id}`);
  expect(phone.sent).toEqual([{ picks: ['Merge', ''], text: 'Announce it Monday' }]);
  item = { ...item, optionsOnly: true };
  expect(find(`answer-reply-${item.id}`)).toBeUndefined();
});
