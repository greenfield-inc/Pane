import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({ undoing: false, undone: 0, offers: [] as unknown[], sent: [] as unknown[] }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ AccessibilityInfo: { isScreenReaderEnabled: () => Promise.resolve(false), addEventListener: () => ({ remove: () => undefined }) }, ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', RefreshControl: 'RefreshControl', ScrollView: 'ScrollView', View: 'View', useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 } }));
vi.mock('expo-haptics', () => ({}));
vi.mock('expo-router', () => ({ router: {} }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }) }));
vi.mock('@/theme', () => ({ useTheme: () => ({ radius: {}, colors: {}, machine: ['blue'] }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Segments: 'Segments', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/ui/toast', () => ({ showToast: () => 1 }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('@/features/controller/FocusScope', () => ({ ACTIVATE_GUARD_MS: 0 }));
vi.mock('@/features/controller/useControllerActions', () => ({ useControllerActions: () => undefined }));
vi.mock('@/features/home/HomeNotes', () => ({ useClock: () => 1 }));
vi.mock('@/features/home/homeSessions', () => ({ rowTime: () => 'now' }));
vi.mock('@/features/machines/useMachines', () => ({ useMachines: () => [] }));
vi.mock('@/features/notify/hooks', () => ({ useNotifyCommand: () => ({ isPending: false, isError: false, mutateAsync: ([command]: [unknown]) => { phone.sent.push(command); return Promise.resolve(); } }) }));
vi.mock('@/features/notify/QuestionForm', () => ({ accepted: () => Promise.resolve(true), QuestionForm: 'QuestionForm' }));
vi.mock('@/features/notify/replyDrafts', () => ({ useApprovalReply: () => ({ card: 'c', picks: [], words: [], text: '' }) }));
vi.mock('@/features/panes/PaneKit', () => ({ Notice: 'Notice' }));
vi.mock('@/features/perf/perfMarks', () => ({ perfMark: () => undefined }));
vi.mock('./ActivityPart', () => ({}));
vi.mock('./ApprovalActions', () => ({ ApprovalActions: 'ApprovalActions' }));
vi.mock('./approvalLinks', () => ({}));
vi.mock('./AnswerComposer', () => ({}));
vi.mock('./AskBox', () => ({}));
vi.mock('./Answering', () => ({ useAnswering: () => null, useAnsweringState: () => ({ setTarget: () => undefined }), useRetitled: () => undefined }));
vi.mock('./FilesPart', () => ({}));
vi.mock('./QuestionsPart', () => ({ asksQuestions: (shown: NotifyItem) => shown.ui !== 'secret', dictatesReply: () => false, pageQuestions: () => ({ names: ['Ship it?'], placed: [] }) }));
vi.mock('./ReplyUploads', () => ({ useReplyUploads: () => ({ copying: [] }) }));
vi.mock('./ReplyVoice', () => ({ useApprovalVoice: () => ({ finish: () => undefined }), useHeldVoice: () => undefined, useLiveBox: () => null, useReplyOpening: () => undefined }));
vi.mock('./VoiceReply', () => ({ VoiceReplyBar: () => null }));
vi.mock('./SummaryTab', () => ({}));
vi.mock('./useFocusedBoxInView', () => ({ useFocusedBoxInView: () => ({}) }));
vi.mock('./undoInView', () => ({ UndoFrame: 'UndoFrame', useUndoInView: (id: string, offers: boolean) => { phone.offers.push([id, offers]); return { current: null }; } }));
vi.mock('./useSendAnswer', () => ({ useSendAnswer: () => ({ busy: false, undoing: phone.undoing, undo: () => { phone.undone += 1; } }) }));

const { ApprovalPage } = await import('./ApprovalPage');

const { answerTaken, answerUndone } = await import('./undoTime');

const item: NotifyItem = { id: 'q1', ui: 'options', title: 'Ship it?', state: 'sent', answerSummary: 'Ship', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Ship' }, { label: 'Wait' }] };
const draws = (shown: NotifyItem) => draw(createElement(ApprovalPage, {
  item: shown, shared: { items: [] } as never, walk: { position: null, previous: null, next: null, onward: null }, beside: false,
  onStep: () => undefined, onLeave: () => undefined, leaveTitle: 'Done', onRefresh: () => Promise.resolve(),
}));
const page = (state: NotifyItem['state']) => draws({ ...item, state }).find(element => element.props.testID === 'notify-undo');

it('offers Undo for a question’s answer while it is held, also one sent from another device', () => {
  const undo = page('sent');
  // SAFETY: the button's onPress takes nothing here.
  (undo?.props.onPress as () => void)();
  expect(phone.undone).toBe(1);
  // It tells the toast whether it is the one to offer Undo.
  expect(phone.offers.at(-1)).toEqual(['q1', true]);
  expect(page('answered')).toBeUndefined();
  expect(phone.offers.at(-1)).toEqual(['q1', false]);
  // The computer took it 2.6 s ago: too late to start offering one.
  vi.useFakeTimers();
  answerTaken('q1');
  vi.advanceTimersByTime(2_600);
  expect(page('sent')).toBeUndefined();
  expect(phone.offers.at(-1)).toEqual(['q1', false]);
  // Tapped in time, and still on its way.
  phone.undoing = true;
  expect(page('sent')?.props.disabled).toBe(true);
  phone.undoing = false;
  vi.useRealTimers();
  answerUndone('q1');
});

it('says which version of a secret’s request was on screen', () => {
  const form = draws({ ...item, ui: 'secret', state: 'waiting', choices: undefined, secret: { project: 'web', name: 'API_KEY' }, version: 2 }).find(element => element.type === 'QuestionForm' as never);
  // SAFETY: the form hands its answer to this prop.
  (form?.props.answer as (answer: object) => void)({ approved: false });
  expect(phone.sent).toEqual([{ type: 'answer', id: 'q1', answer: { approved: false }, version: 2 }]);
});
