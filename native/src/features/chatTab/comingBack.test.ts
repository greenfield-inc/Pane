import { createElement, useEffect, useImperativeHandle, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { REMOVED_FROM_QUEUE } from '@shared/chatTabQueue';
import { ChatTabViewer } from '@shared/chatTabViewer';
import { EVENTS_NOTICE, paneSendId } from '@shared/paneNotice';
import type { AgentChatMessage } from '@shared/types/agentChat';
import type { ChatTabClient, ChatTabView } from '@shared/types/chatTab';

import { drawn, drawTouchable, tap } from '@/testing/touch';

/** The real `ChatTabScreen` and the viewer that holds its messages, with the list and box stood in for: what is left of a chat after a look at another tab. */
interface ListProps {
  data: { key: string; kind: string; open?: boolean }[];
  initialScrollAtEnd?: boolean;
  initialScrollIndex?: { index: number; viewOffset: number };
  onLoad: () => void;
  onScroll: (event: object) => void;
  onScrollBeginDrag: () => void;
  onScrollEndDrag: (event: object) => void;
  onMomentumScrollBegin?: () => void;
  onContentSizeChange: (width: number, height: number) => void;
  renderItem: (row: { item: object }) => ReactNode;
}
const phone = vi.hoisted(() => ({
  redraw: () => undefined as void,
  list: undefined as ListProps | undefined,
  /** What the list stands at. */
  at: { data: [] as object[], start: 0, scroll: 0, scrollLength: 600, positionAtIndex: (index: number) => index * 500, isWithinMaintainScrollAtEndThreshold: true },
  toEnd: vi.fn(),
  /** What the phone's keyboard tells, by event. */
  keyboard: new Map<string, () => void>(),
  voice: { phase: 'idle', preview: '', audio: null, error: null },
  viewer: undefined as ChatTabViewer | undefined,
  /** What the message box shows. */
  box: '',
  /** Whether the arrow to the newest message shows. */
  latest: false,
  /** What the agent was answered. */
  answers: [] as object[],
  /** What the phone's own alerts said. */
  alerts: [] as string[],
}));
const Children = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);
const Nothing = vi.hoisted(() => () => null);
const Latest = vi.hoisted(() => () => {
  useEffect(() => { phone.latest = true; return () => { phone.latest = false; }; }, []);
  return null;
});

vi.mock('../approvals/CommentFiles', () => ({ CommentFiles: () => null }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native', async () => {
  const { Pressable } = await import('@/testing/touch');
  return {
    Alert: { alert: (_title: string, message: string) => { phone.alerts.push(message); } },
    Platform: { OS: 'ios' }, View: Children, TextInput: Nothing, Image: Nothing, ActivityIndicator: Nothing, Linking: {},
    Pressable: ({ testID, accessibilityLabel, ...props }: { testID?: string; accessibilityLabel?: string }) => createElement(Pressable, { testID: testID ?? accessibilityLabel, ...props }),
    Keyboard: { addListener: (event: string, tell: () => void) => { phone.keyboard.set(event, tell); return { remove: () => undefined }; } }, StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  };
});
vi.mock('react-native-reanimated', () => ({ useSharedValue: (value: unknown) => ({ value }) }));
vi.mock('react-native-marked', () => ({ useMarkdown: () => [] }));
vi.mock('expo-haptics', () => ({ selectionAsync: () => Promise.resolve() }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('expo-file-system', () => ({}));
vi.mock('@legendapp/list/react-native', () => ({
  LegendList: ({ ref, ...props }: ListProps & { ref: Ref<object> }) => {
    phone.list = props;
    useImperativeHandle(ref, () => ({ getState: () => phone.at, scrollToEnd: phone.toEnd }));
    return props.data.map(item => createElement('RCTView', { key: item.key }, props.renderItem({ item })));
  },
}));
vi.mock('@assistant-ui/react-native', () => {
  const composer = { setText: (text: string) => { phone.box = text; }, getState: () => ({ attachments: [] }) };
  return { AssistantRuntimeProvider: Children, ThreadPrimitive: { Root: Children }, useExternalStoreRuntime: () => ({ thread: { composer } }) };
});
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }), useReadOnlyHost: () => false }));
vi.mock('@/features/perf/usePerfMarks', () => ({ useJourneyMark: () => undefined, useLiveMarks: () => undefined, useScreenJourney: () => undefined }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', scaleType: (style: object) => style, useTheme: () => ({ uiScale: 1, colors: {}, chat: {} }) }));
vi.mock('@/ui', () => ({ failureHaptic: () => undefined, EmptyState: Nothing, ErrorState: Nothing, Icon: Nothing, KeyboardList: Children, LatestButton: Latest, pressedOpacity: () => 1, Skeleton: Nothing, SkeletonSwap: Children, SelectableText: Nothing, Text: Nothing }));
vi.mock('@/features/panes/RowTouch', () => ({ RowTouch: Children, useRowPress: () => ({}) }));
vi.mock('@/features/composer/ComposerSheet', () => ({ ComposerSheet: Nothing }));
vi.mock('@/features/controller/focusContext', async () => ({ ColumnActive: (await import('react')).createContext(true) }));
vi.mock('@/features/controller/rumble', () => ({ rumbleOnConfirm: () => undefined }));
vi.mock('@/features/controller/useControllerActions', () => ({ useControllerActions: () => undefined }));
vi.mock('@/features/voice/DictationSheets', () => ({ DictationSheets: Nothing, VoiceSavedNotice: Nothing, useDictationSheets: () => ({}) }));
vi.mock('@/features/voice/useVoiceDictation', () => ({ useVoiceDictation: () => phone.voice }));
vi.mock('@/features/voice/VoiceAudio', () => ({ VoiceAudio: Nothing }));
vi.mock('@/features/voice/VoiceMessage', () => ({ VoiceMessage: Nothing }));
vi.mock('@/features/hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ live: true }) }));
vi.mock('@/features/duo/duoStore', () => ({ useDuo: () => false }));
vi.mock('@/features/layout/floating', async () => ({ FloatTop: (await import('react')).createContext(0) }));
vi.mock('@/features/pages/PictureViewer', () => ({ PictureViewer: Nothing }));
vi.mock('@/features/links/LinkMenu', () => ({ MessageLongPress: Children, SidewaysScroll: Children, useLinkRenderer: () => undefined }));
vi.mock('@/features/demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('@/features/upload/AttachSheet', () => ({ AttachSheet: Nothing }));
vi.mock('./useChatAttachments', () => ({ useChatAttachments: () => ({ receipts: [], waiting: false }) }));
vi.mock('@/features/upload/UploadReceipts', () => ({ UploadReceipts: Nothing }));
vi.mock('@/features/receive/ContentReceiver', () => ({ ContentReceiver: Children }));
vi.mock('@/features/receive/received', () => ({ ANY_FILE: [] }));
vi.mock('@/features/receive/useTakeShare', () => ({ useTakeShare: () => undefined }));
vi.mock('../../../modules/pane-menu', () => ({ nativeMenus: false }));
vi.mock('./ChatCommandList', () => ({ ChatCommandList: Nothing }));
vi.mock('./ChatTabComposer', () => ({ ChatTabComposer: Nothing }));
vi.mock('./ChatTabSettings', () => ({ ChatTabSettings: Nothing, settingsSheetGroups: () => [] }));
vi.mock('./MessageTextSheet', () => ({ MessageTextSheet: Nothing }));
vi.mock('./chatThread', () => ({ chatAttachmentAdapter: {}, restorableAttachments: () => [] }));
vi.mock('./chatDraftFiles', () => ({ chatDrafts: { takePhotos: () => [], keepPhotos: () => undefined } }));
vi.mock('./useChatTab', () => ({
  useChatAgents: () => undefined,
  useChatTab: () => {
    const viewer = phone.viewer!;
    return { chat, viewer, snapshot: useSyncExternalStore(viewer.subscribe, viewer.snapshot, viewer.snapshot) };
  },
}));

const { ChatTabScreen } = await import('./ChatTabScreen');
const { chatPlaces } = await import('./chatPlaces');

const say = (id: string, role: 'user' | 'assistant'): AgentChatMessage => ({ id, role, parts: [{ type: 'text', text: id }] });
const tool: AgentChatMessage = { id: 'tool', role: 'assistant', parts: [{ type: 'tool', id: 'tool', title: 'Run', status: 'completed', kind: 'execute', input: { command: 'git fetch' }, output: 'From origin' }] };
const conversation = [say('ask', 'user'), tool, say('reply', 'assistant'), say('more', 'user'), say('done', 'assistant')];
const talk = (count: number) => Array.from({ length: count }, (_, index) => say(`new-${index}`, index % 2 ? 'assistant' : 'user'));
const question: ChatTabView['questions'][number] = { id: 'q1', generation: 1, message: 'Before I start', schema: { type: 'object', properties: Object.fromEntries(['When?', 'Where?'].map(title => [title, { title, type: 'string', enum: [`${title}-a`, `${title}-b`] }])), required: ['When?', 'Where?'] } };

/** The chat on the computer, and what a read of it waits for. */
const computer = {
  messages: [] as AgentChatMessage[], questions: [] as ChatTabView['questions'], queue: [] as ChatTabView['queue'], revision: 0, answers: Promise.resolve(),
  /** What a request to take the queued message off waits for, and why it fails. */
  unqueue: async (): Promise<void> => undefined,
  /** What its record of that message says. */
  receipt: async (): Promise<{ state: string; error?: string }> => ({ state: 'accepted' }),
};
const refused = async () => { throw new Error('That message is no longer waiting.'); };
const holds = (messages: AgentChatMessage[], questions: ChatTabView['questions'] = [], queue: ChatTabView['queue'] = []) => { Object.assign(computer, { messages, questions, queue, revision: computer.revision + 1 }); };
// SAFETY: the parts of the chat's client that the viewer and this screen call here.
const chat = {
  get: async (_panel: string, limit: number): Promise<ChatTabView> => {
    await computer.answers;
    const { messages, questions, queue, revision } = computer;
    const start = Math.max(0, messages.length - limit);
    return {
      panelId: 'chat', agent: 'claude', generation: 1, status: 'idle', canAttachImages: false, controls: [], commands: [], permissions: [], questions, queue, messageCount: messages.length,
      transcript: { panelId: 'chat', generation: 1, revision, start, messages: messages.slice(start) },
    };
  },
  history: async (_panel: string, before: number, limit: number) => computer.messages.slice(Math.max(0, before - limit), before),
  answer: async (_panel: string, _question: string, answer: object) => { phone.answers.push(answer); },
  receipt: () => computer.receipt(),
  unqueue: () => computer.unqueue(),
  onEvent: () => () => undefined, onState: () => () => undefined,
} as unknown as ChatTabClient;

let open = false;
function Phone() {
  const [, setDraws] = useState(0);
  phone.redraw = () => setDraws(draws => draws + 1);
  return open ? createElement(ChatTabScreen, { panelId: 'chat', paneId: 'pane-1', uploads: { receipts: [], attach: async () => undefined, attachFiles: () => undefined, cancel: () => undefined, retry: () => undefined, pickError: null, setPickError: () => undefined, clearPickError: () => undefined } }) : null;
}
const settle = () => vi.advanceTimersByTimeAsync(1_000);
const show = async (what: boolean) => { open = what; phone.redraw(); await settle(); };
const openChat = async () => { await show(true); phone.list!.onLoad(); await settle(); };
const lookAway = () => show(false);
const press = async (...buttons: string[]) => { for (const button of buttons) { tap(button); await settle(); } };
/** The person drags the chat's list to `y`, with 4000 pt of conversation in a 600 pt list. */
const scrollTo = async (y: number) => {
  Object.assign(phone.at, { data: phone.list!.data, scroll: y, start: Math.floor(y / 500), isWithinMaintainScrollAtEndThreshold: y > 3_300 });
  phone.list!.onScroll({ nativeEvent: { contentOffset: { y }, contentSize: { height: 4_000 }, layoutMeasurement: { height: 600 } } });
  await settle();
};
/** The person scrolls up to 1120 pt, and says which row is at the top there. */
const scrollUp = async () => {
  await scrollTo(3_400);
  await scrollTo(1_120);
  return phone.list!.data[2].key;
};
const row = (key: string) => phone.list!.data.findIndex(item => item.key === key);
const NEWEST = { initialScrollAtEnd: true, initialScrollIndex: undefined };

beforeEach(async () => {
  vi.useFakeTimers();
  open = false;
  phone.viewer = new ChatTabViewer(chat, 'chat');
  phone.answers.length = 0;
  phone.toEnd.mockClear();
  Object.assign(phone.voice, { phase: 'idle', preview: '' });
  Object.assign(computer, { answers: Promise.resolve(), unqueue: async () => undefined, receipt: async () => ({ state: 'accepted' }) });
  phone.alerts.length = 0;
  holds(conversation);
  drawTouchable(createElement(Phone));
  await settle();
});
afterEach(async () => {
  if (open) await lookAway();
  vi.useRealTimers();
});

it('opens a chat scrolled up where it was left, with what came in since below it', async () => {
  await openChat();
  const left = await scrollUp();
  await lookAway();
  holds([...conversation, say('next', 'user'), say('new', 'assistant')]);
  phone.toEnd.mockClear();
  await openChat();
  // 1120 pt down, under the list's own 14 pt of padding, is 106 into the row at 1000.
  expect(phone.list).toMatchObject({ initialScrollAtEnd: false, initialScrollIndex: { index: row(left), viewOffset: -106 } });
  expect(phone.latest).toBe(true);
  // Nor does the keyboard take the reader to the end.
  phone.list!.onContentSizeChange(390, 4_200);
  phone.keyboard.get('keyboardDidShow')!();
  expect(phone.toEnd).not.toHaveBeenCalled();
});

/** The conversation grows to `height`, in a list that still stands where it was. */
const growTo = async (height: number) => { phone.list!.onContentSizeChange(390, height); await settle(); };

it('stays at the newest message when one comes in that is too tall for the list to follow', async () => {
  await openChat();
  await scrollTo(3_400);
  phone.toEnd.mockClear();
  await growTo(4_055);
  expect(phone.toEnd).toHaveBeenCalledWith({ animated: false });
  expect(phone.latest).toBe(false);
});

it('offers the newest message when it comes in below a chat scrolled up a little', async () => {
  await openChat();
  await scrollTo(3_400);
  await scrollTo(3_300);
  expect(phone.latest).toBe(false);
  phone.toEnd.mockClear();
  await growTo(4_200);
  expect(phone.latest).toBe(true);
  expect(phone.toEnd).not.toHaveBeenCalled();
});

it('stays with a flick up that a reply comes into', async () => {
  await openChat();
  await scrollTo(3_400);
  phone.toEnd.mockClear();
  phone.list!.onScrollBeginDrag();
  phone.list!.onScrollEndDrag({ nativeEvent: { contentOffset: { y: 3_385 }, contentSize: { height: 4_000 }, layoutMeasurement: { height: 600 } } });
  phone.list!.onMomentumScrollBegin?.();
  await growTo(4_048);
  expect(phone.toEnd).not.toHaveBeenCalled();
});

it('opens a chat left among earlier messages there, when they were loaded by hand', async () => {
  holds(talk(260));
  await openChat();
  await phone.viewer!.loadEarlier();
  await settle();
  const left = await scrollUp();
  expect(left).toMatch(/^turn:new-[0-4]:/);
  await lookAway();
  await openChat();
  expect(phone.list!.initialScrollIndex).toEqual({ index: row(left), viewOffset: -106 });
  expect(phone.latest).toBe(true);
});

it('opens a chat left at its newest message at the newest', async () => {
  await openChat();
  await scrollTo(1_120);
  await scrollTo(3_400);
  await lookAway();
  holds([...conversation, say('next', 'user')]);
  await openChat();
  expect(phone.list).toMatchObject(NEWEST);
  expect(phone.latest).toBe(false);
});

it.each([['after the list has drawn', true], ['before the list has drawn', false]])('goes to the newest message when so much came in that the place is gone, read %s', async (_, first) => {
  await openChat();
  await scrollUp();
  await lookAway();
  holds([...conversation, ...talk(200)]);
  let answer = () => undefined as void;
  computer.answers = new Promise(resolve => { answer = resolve; });
  await show(true);
  if (first) phone.list!.onLoad();
  phone.toEnd.mockClear();
  answer();
  await vi.waitFor(() => expect(row('turn:new-0:user')).toBe(0));
  if (!first) phone.list!.onLoad();
  await vi.waitFor(() => expect(phone.toEnd).toHaveBeenCalled());
  await vi.waitFor(() => expect(phone.latest).toBe(false));
  await lookAway();
  await openChat();
  expect(phone.list).toMatchObject(NEWEST);
});

it('forgets a place that wasn\'t in the messages a visit opened on', async () => {
  // Other chats took its place among those kept.
  phone.viewer!.setKeepOnClose(false);
  const all = [...conversation, ...talk(200)];
  await openChat();
  await scrollUp();
  await lookAway();
  holds(all);
  await openChat();
  expect(phone.list).toMatchObject(NEWEST);
  await phone.viewer!.loadEarlier();
  phone.viewer!.setKeepOnClose(true);
  phone.viewer!.readingUp = true;
  await lookAway();
  await openChat();
  expect(row('turn:ask:user')).toBeGreaterThanOrEqual(0);
  expect(phone.list).toMatchObject(NEWEST);
});

it('goes to the newest message when an alert about the chat is tapped while it is open scrolled up', async () => {
  await openChat();
  await scrollUp();
  phone.toEnd.mockClear();
  chatPlaces.toNewest(phone.viewer!);
  expect(phone.toEnd).toHaveBeenCalledWith({ animated: false });
  await lookAway();
  phone.toEnd.mockClear();
  chatPlaces.toNewest(phone.viewer!);
  expect(phone.toEnd).not.toHaveBeenCalled();
});

it('reads the newest messages again for an alert when paging back had let go of them', async () => {
  holds(talk(1_500));
  await openChat();
  for (let page = 0; page < 6; page++) await phone.viewer!.loadEarlier();
  await settle();
  await scrollUp();
  expect(phone.viewer!.snapshot().hasNewer).toBe(true);
  expect(row('turn:new-1498:user')).toBe(-1);
  phone.toEnd.mockClear();
  chatPlaces.toNewest(phone.viewer!);
  await settle();
  expect(row('turn:new-1498:user')).toBeGreaterThan(0);
  expect(phone.toEnd).toHaveBeenCalledWith({ animated: false });
});

it('keeps the turn and the step that were opened', async () => {
  await openChat();
  const steps = () => phone.list!.data.filter(item => item.kind === 'steps').map(item => item.open);
  await press('chat-fold', 'Ran git fetch');
  expect(steps()).toEqual([true]);
  await lookAway();
  await openChat();
  expect(steps()).toEqual([true]);
});

it('keeps a half-answered question, and the step it was on', async () => {
  holds(conversation, [question]);
  await openChat();
  await press('chat-choice-When?-a', 'chat-question-next');
  await lookAway();
  await openChat();
  await press('chat-choice-Where?-b', 'chat-question-answer');
  expect(phone.answers).toEqual([{ action: 'accept', content: { 'When?': 'When?-a', 'Where?': 'Where?-b' } }]);
});

it('keeps the words being spoken in the box', async () => {
  phone.viewer!.setDraft('Fix the');
  await openChat();
  Object.assign(phone.voice, { phase: 'listening', preview: 'login page' });
  phone.redraw();
  await settle();
  await lookAway();
  // With the space the next word needs, as when a recording is stopped.
  expect(phone.viewer!.snapshot().draft).toBe('Fix the login page ');
});

it('takes a queued message back into the box to edit, after what is there, unless the agent has it already', async () => {
  const draft = () => phone.viewer!.snapshot().draft;
  phone.viewer!.setDraft('And bump the version');
  holds(conversation, [], [{ operationId: 'q1', text: 'Run the tests', queuedAt: '' }]);
  await openChat();
  await press('chat-edit-queued');
  expect(draft()).toBe('And bump the version \nRun the tests ');
  expect(phone.box).toBe('And bump the version \nRun the tests ');
});

const queued = async () => {
  phone.viewer!.setDraft('');
  holds(conversation, [], [{ operationId: 'q1', text: 'Run the tests', queuedAt: '' }]);
  await openChat();
};

it('leaves a queued message that was sent, also when its turn then failed, and takes back one whose answer got lost', async () => {
  const draft = () => phone.viewer!.snapshot().draft;
  await queued();
  computer.unqueue = refused;
  for (const record of [{ state: 'completed' }, { state: 'failed', error: 'Pane closed before the turn finished.' }]) {
    computer.receipt = async () => record;
    await press('chat-edit-queued');
    expect(draft()).toBe('');
  }
  computer.receipt = async () => ({ state: 'failed', error: REMOVED_FROM_QUEUE });
  await press('chat-edit-queued');
  expect(draft()).toBe('Run the tests ');
  expect(phone.alerts).toEqual([]);
});

it('offers no pencil on Pane’s own notice in the queue', async () => {
  holds(conversation, [], [{ operationId: paneSendId('1'), text: EVENTS_NOTICE, queuedAt: '' }]);
  await openChat();
  expect([drawn('chat-unqueue'), drawn('chat-edit-queued')]).toEqual([true, false]);
});

it('takes a queued message back once when the pencil is pressed twice', async () => {
  await queued();
  let answer = () => undefined as void;
  computer.unqueue = () => new Promise(resolve => { answer = resolve; });
  // The second request is refused, and the record says the first took it off.
  const second = async () => { computer.unqueue = refused; computer.receipt = async () => ({ state: 'failed', error: REMOVED_FROM_QUEUE }); };
  await press('chat-edit-queued');
  await second();
  await press('chat-edit-queued');
  answer();
  await settle();
  expect(phone.viewer!.snapshot().draft).toBe('Run the tests ');
});

it('shows the words of a queued message when nobody can say whether it left the queue', async () => {
  await queued();
  computer.unqueue = refused;
  computer.receipt = refused;
  await press('chat-edit-queued');
  expect(phone.viewer!.snapshot().draft).toBe('');
  expect(phone.alerts).toEqual([expect.stringContaining('Run the tests')]);
});
