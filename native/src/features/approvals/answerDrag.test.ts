import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { drawn, drawTouchable, finger } from '@/testing/touch';

const did = vi.hoisted((): string[] => []);

vi.mock('react-native', async () => ({
  AccessibilityInfo: { announceForAccessibility: () => undefined, isScreenReaderEnabled: () => Promise.resolve(false), addEventListener: () => ({ remove: () => undefined }) },
  ActivityIndicator: () => null, RefreshControl: () => null, ScrollView: 'RCTView', View: 'RCTView', Pressable: (await import('@/testing/touch')).Pressable,
  useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
}));
vi.mock('expo-haptics', () => ({}));
vi.mock('expo-router', () => ({ router: {} }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }) }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', withAlpha: (color: string) => color, useTheme: () => ({ radius: {}, colors: {}, machine: ['blue'] }) }));
vi.mock('@/ui', () => ({ Button: () => null, Icon: () => null, Segments: () => null, Text: () => null, pressedOpacity: () => 1 }));
vi.mock('@/ui/toast', () => ({ showToast: () => 1 }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});
vi.mock('@/features/controller/Focusable', () => ({ Focusable: ({ children }: { children: ReactElement }) => children }));
vi.mock('@/features/controller/FocusScope', () => ({ ACTIVATE_GUARD_MS: 0 }));
vi.mock('@/features/controller/useControllerActions', () => ({ useControllerActions: () => undefined }));
vi.mock('@/features/home/HomeNotes', () => ({ OfflineNote: () => null, useClock: () => 1 }));
vi.mock('@/features/home/homeSessions', () => ({ rowTime: () => 'now' }));
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: () => null }));
vi.mock('@/features/machines/useMachines', () => ({ useMachines: () => [] }));
vi.mock('@/features/notify/AgentPromptActions', () => ({ AgentPromptActions: () => null }));
vi.mock('@/features/notify/hooks', () => ({ useNotifyCommand: () => ({ isPending: false, isError: false }) }));
vi.mock('@/features/notify/NotifySheet', () => ({ ReplyStatusLines: () => null, RevisionLines: () => null }));
vi.mock('@/features/panes/PaneKit', () => ({ Notice: () => null }));
vi.mock('@/features/panes/SwipeRow', () => ({ SwipeRow: () => null, useRowMenu: () => ({}), useSwipeRowAccessibility: () => ({}) }));
vi.mock('@/features/perf/perfMarks', () => ({ perfMark: () => undefined }));
vi.mock('@/features/upload/UploadReceipts', () => ({ UploadReceipts: () => null }));
vi.mock('./ActivityPart', () => ({}));
vi.mock('./AnswerComposer', () => ({}));
vi.mock('./Answering', () => ({ useAnswering: () => null, useRetitled: () => undefined, useAnsweringState: () => ({ live: true, target: null, setTarget: () => undefined, wanted: null, bringIntoView: () => undefined }) }));
vi.mock('./ApprovalActions', () => ({ ApprovalActions: () => null }));
vi.mock('./approvalLinks', () => ({}));
vi.mock('./AskBox', () => ({}));
vi.mock('./FilesPart', () => ({}));
vi.mock('./ReplyUploads', () => ({ useReplyUploads: () => ({ receipts: [], copying: [] }) }));
vi.mock('./ReplyVoice', () => ({ useCardVoice: () => ({ phase: 'idle', finishAndSend: () => false }) }));
vi.mock('./SessionApprovalsPill', () => ({ openSessionApproval: () => void did.push('opened') }));
vi.mock('./StrandedWords', () => ({ StrandedWords: () => null }));
vi.mock('./SummaryTab', () => ({}));
vi.mock('./undoInView', () => ({ UndoFrame: 'RCTView', useUndoInView: () => ({ current: null }) }));
vi.mock('./useFocusedBoxInView', () => ({ useFocusedBoxInView: () => ({}) }));
vi.mock('./useSendAnswer', () => ({ UNDO_MS: 60_000, useSendAnswer: () => ({ busy: false, undoing: false, send: () => void did.push('sent'), sendPicks: (picks: string[]) => void did.push(`sent ${picks.join()}`), undo: () => void did.push('undone') }) }));

const { AnswerCard } = await import('./AnswerCard');
const { WaitingApprovalRow } = await import('./ApprovalListRow');
const { ApprovalPage } = await import('./ApprovalPage');
const { useApprovalReply } = await import('@/features/notify/replyDrafts');

let asked = 0;
const ask = (state: NotifyItem['state'] = 'waiting'): NotifyItem => ({ id: `q${++asked}`, ui: 'options', title: 'Merge it?', state, answerSummary: state === 'waiting' ? undefined : 'Merge', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Merge', recommended: true }, { label: 'Wait' }] });
const row = (item: NotifyItem) => createElement(WaitingApprovalRow, { item, held: item.state === 'sent', place: 'recent', onHeldEnd: () => undefined, at: 1, now: 1, last: true, fresh: false, origin: false, machine: null, canAnswer: true, onPress: () => void did.push('opened'), testID: 'row' });
const card = (item: NotifyItem, inChat = false) => createElement(AnswerCard, { item, sessionId: 's1', inChat });
const page = (item: NotifyItem) => createElement(ApprovalPage, {
  item, shared: { items: [] } as never, walk: { position: null, previous: null, next: null, onward: null }, beside: false,
  onStep: () => undefined, onLeave: () => void did.push('left'), leaveTitle: 'Done', onRefresh: () => Promise.resolve(),
});
/** The same with Merge picked, so Send sends. */
function Picked({ item, show }: { item: NotifyItem; show: (item: NotifyItem) => ReactElement }) {
  const reply = useApprovalReply(item);
  if (!reply.picks[0]) reply.pick(0, 'Merge');
  return show(item);
}
const picked = (show: (item: NotifyItem) => ReactElement) => (item: NotifyItem) => createElement(Picked, { item, show });

beforeEach(() => { vi.useFakeTimers(); did.length = 0; });
afterEach(() => vi.useRealTimers());

describe.each([
  { where: 'an answer on the Approvals list, on a row with no swipes', button: 'row-answer-0', show: row, does: 'sent Merge' },
  { where: 'Undo on an answered row', button: 'row-undo', state: 'sent' as const, show: row, does: 'undone' },
  { where: 'the row itself', button: 'row', show: row, does: 'opened' },
  { where: 'Take recommended on a card in the chat', button: 'answer-recommended-ID', show: (item: NotifyItem) => card(item, true), does: 'sent Merge' },
  { where: 'Send on a card in the Approvals tab', button: 'answer-send-ID', show: picked(card), does: 'sent' },
  { where: 'Undo on an answered card', button: 'answered-undo-ID', state: 'sent' as const, show: card, does: 'undone' },
  { where: 'Send on the approval’s page', button: 'notify-reply-send', show: picked(page), does: 'sent' },
  { where: 'Undo on the approval’s page', button: 'notify-undo', state: 'sent' as const, show: page, does: 'undone' },
])('$where', ({ button, state, show, does }) => {
  const draw = () => {
    const item = ask(state);
    drawTouchable(show(item));
    const id = button.replace('ID', item.id);
    expect(drawn(id)).toBe(true);
    return id;
  };

  it('does nothing on a sideways drag, either way or back again', () => {
    const id = draw();
    finger(id, { x: 100, y: 40 }, { x: 108, y: 40 }, { x: 140, y: 42 }, { x: 180, y: 44 });
    finger(id, { x: 180, y: 40 }, { x: 140, y: 42 }, { x: 100, y: 44 });
    finger(id, { x: 100, y: 40 }, { x: 160, y: 40 }, { x: 100, y: 40 });
    vi.advanceTimersByTime(1_000);
    expect(did).toEqual([]);
  });

  it('still works on a tap, and on one that slips a few points', () => {
    const id = draw();
    finger(id, { x: 100, y: 40 });
    expect(did).toEqual([does]);
    finger(id, { x: 100, y: 40 }, { x: 108, y: 42 });
    expect(did).toEqual([does, does]);
  });
});

describe.each([
  { where: 'a card in the Approvals tab', option: 'answer-option-0-1', send: 'answer-send-ID', show: card },
  { where: 'the approval’s page', option: 'notify-choice-1', send: 'notify-reply-send', show: page },
])('an option on $where', ({ option, send, show }) => {
  it('is picked by a tap, never by a sideways drag', () => {
    const item = ask();
    drawTouchable(show(item));
    const sends = () => { did.length = 0; vi.advanceTimersByTime(1_000); finger(send.replace('ID', item.id), { x: 100, y: 40 }); return did.length > 0; };
    finger(option, { x: 100, y: 40 }, { x: 140, y: 42 }, { x: 180, y: 44 });
    expect(sends()).toBe(false);
    finger(option, { x: 100, y: 40 }, { x: 108, y: 42 });
    expect(sends()).toBe(true);
  });
});
