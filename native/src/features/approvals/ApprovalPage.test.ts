import { createElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw, textOf } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({ undoing: false, undone: 0, offers: [] as unknown[], sent: [] as unknown[] }));

vi.mock('./CommentFiles', () => ({ CommentFiles: 'CommentFiles' }));
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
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
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: 'WorkingRing' }));
vi.mock('@/features/links/LinkPane', () => ({ LinkPane: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/features/machines/useMachines', () => ({ useMachines: () => [] }));
vi.mock('@/features/notify/hooks', () => ({ useNotifyCommand: () => ({ isPending: false, isError: false, mutateAsync: ([command]: [unknown]) => { phone.sent.push(command); return Promise.resolve(); } }) }));
vi.mock('@/features/notify/QuestionForm', () => ({ accepted: () => Promise.resolve(true), QuestionForm: 'QuestionForm' }));
vi.mock('@/features/notify/replyDrafts', () => ({ useApprovalReply: () => ({ card: 'c', picks: [], words: [], text: '' }) }));
vi.mock('@/features/panes/PaneKit', () => ({ Notice: 'Notice' }));
vi.mock('@/features/perf/perfMarks', () => ({ perfMark: () => undefined }));
vi.mock('./ActivityPart', () => ({}));
vi.mock('./ApprovalActions', () => ({ ApprovalActions: 'ApprovalActions' }));
vi.mock('./ApprovalNav', () => ({ CornerClose: () => null }));
vi.mock('./approvalLinks', () => ({}));
vi.mock('./AnswerComposer', () => ({}));
vi.mock('./Answering', () => ({ useAnswering: () => null, useAnsweringState: () => ({ setTarget: () => undefined }), useRetitled: () => undefined }));
vi.mock('./commentsGoing', () => ({ useCommentGoing: () => undefined }));
vi.mock('./FilesPart', () => ({}));
vi.mock('./QuestionsPart', () => ({ QuestionsPart: 'QuestionsPart', QuestionsFooter: 'QuestionsFooter', dictatesReply: () => false, pageQuestions: () => ({ names: ['Ship it?'], placed: [] }) }));
vi.mock('./ReplyUploads', () => ({ useReplyUploads: () => ({ copying: [] }) }));
vi.mock('./ReplyVoice', () => ({ useFooterBar: () => undefined, usePicksWithWords: (_card: string, send: (picks: string[], text: string) => void) => (picks: string[]) => send(picks, ''), useWordsFirst: () => (_card: string, then: (words: string) => void) => then(''), useApprovalVoice: () => ({ finish: () => undefined }), useHeldVoice: () => undefined, useLiveBox: () => null, useRecordingQuestion: () => null, useReplyOpening: () => undefined }));
vi.mock('./SummaryTab', () => ({}));
vi.mock('./CloseWithMessage', () => ({ CloseWithMessage: () => null, TrashButton: () => null, useClosing: () => false, showTrashMenu: () => undefined }));
vi.mock('./useFocusedBoxInView', () => ({ useFocusedBoxInView: () => ({}) }));
vi.mock('./useSendAnswer', () => ({ useSendAnswer: () => ({ busy: false, undoing: phone.undoing, undo: () => { phone.undone += 1; } }) }));

const { ApprovalPage } = await import('./ApprovalPage');

const { answerTaken, answerUndone } = await import('./undoTime');

const item: NotifyItem = { id: 'q1', ui: 'options', title: 'Ship it?', state: 'sent', answerSummary: 'Ship', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Ship' }, { label: 'Wait' }] };
const after = { id: 'q2', machineKey: 'host-1' };
const draws = (shown: NotifyItem, left = 0) => draw(createElement(ApprovalPage, {
  item: shown, shared: { items: [] } as never, walk: { position: null, previous: null, next: null, onward: left ? { stop: after, left } : null }, beside: false, part: 'questions', onPart: () => undefined,
  onStep: () => undefined, onLeave: () => undefined, leaveTitle: 'Done', onRefresh: () => Promise.resolve(),
}));
const page = (state: NotifyItem['state']) => draws({ ...item, state }).find(element => element.props.testID === 'notify-undo');

it('shows a sent answer with no Undo of its own: the toast has it (D-653)', () => {
  expect(draws({ ...item, state: 'sent' }).some(element => element.props.testID === 'notify-sent')).toBe(true);
  expect(page('sent')).toBeUndefined();
});

it('shows the files sent with an answer as chips, not paths', () => {
  const photo = '/home/mara/.pane/files/pane-1_1766850000000_ab12cd/photo.png';
  const shown = draws({ ...item, state: 'answered', answerSummary: `Ship — "Like this\n${photo}"`, answeredBy: { by: 'you' } });
  expect(shown.find(element => element.type === 'CommentFiles')?.props).toEqual({ approval: 'q1', files: [{ path: photo, name: 'photo.png', image: true }] });
  expect(shown.some(element => element.props.accessibilityLabel === 'Ship it?, Ship — "Like this"')).toBe(true);
});

it('says which version of a secret’s request was on screen', () => {
  const form = draws({ ...item, ui: 'secret', state: 'waiting', choices: undefined, secret: { project: 'web', name: 'API_KEY' }, version: 2 }).find(element => element.type === 'QuestionForm' as never);
  // SAFETY: the form hands its answer to this prop.
  (form?.props.answer as (answer: object) => void)({ approved: false });
  expect(phone.sent).toEqual([{ type: 'answer', id: 'q1', answer: { approved: false }, version: 2 }]);
});

it('goes on to the next approval while the agent has a comment, and back to Submit once it cannot answer', () => {
  const held: NotifyItem = { ...item, state: 'waiting', takesComments: true, talk: [{ id: 't1', text: 'Why now?', at: Date.now(), state: 'delivered' }], talkStatus: { kind: 'working' } };
  const waits = draws(held, 3);
  expect(waits.find(element => element.props.testID === 'approval-next-approval')?.props.accessibilityLabel).toBe('Next approval, 3 left');
  expect(textOf(waits.find(element => element.props.testID === 'approval-held-by'))).toBe('Waiting on Claude · now · you can still pick');
  const stopped = draws({ ...held, talkStatus: { kind: 'stopped' } }, 3);
  expect(stopped.some(element => element.props.testID === 'approval-next-approval')).toBe(false);
  // The footer of an approval that waits on the person, which gets the line.
  const footer = stopped.find(element => element.type === 'QuestionsFooter' as never);
  expect(textOf(draw(footer?.props.line as never).find(element => element.props.testID === 'approval-held-by'))).toBe('Claude stopped · you can still pick');
});
