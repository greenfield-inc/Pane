import { createElement, useEffect, useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AgentChatMessage } from '@shared/types/agentChat';

import { drawTouchable, tap } from '@/testing/touch';

/** The real `ChatTabScreen`, with its list and box stood in for: what is left of a chat after a look at another tab. */
interface ListProps {
  data: { key: string; kind: string; open?: boolean }[];
  initialScrollAtEnd?: boolean;
  initialScrollIndex?: { index: number; viewOffset: number };
  onLoad: () => void;
  onScroll: (event: object) => void;
  renderItem: (row: { item: object }) => ReactNode;
}
const phone = vi.hoisted(() => ({
  redraw: () => undefined as void,
  list: undefined as ListProps | undefined,
  /** What the list stands at. */
  at: { data: [] as object[], start: 0, scroll: 0, positionAtIndex: (index: number) => index * 500, isWithinMaintainScrollAtEndThreshold: true },
  toEnd: vi.fn(),
  voice: { phase: 'idle', preview: '', audio: null, error: null },
  snapshot: {} as object,
  draft: '',
  /** Whether the arrow to the newest message shows. */
  latest: false,
  /** What the agent was answered. */
  answers: [] as object[],
}));
const Children = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);
const Nothing = vi.hoisted(() => () => null);
const Latest = vi.hoisted(() => () => {
  useEffect(() => { phone.latest = true; return () => { phone.latest = false; }; }, []);
  return null;
});
const viewer = vi.hoisted(() => ({ snapshot: () => ({ draft: phone.draft }), setDraft: (draft: string) => { phone.draft = draft; }, setError: () => undefined }));

vi.mock('react-native', async () => ({
  Platform: { OS: 'ios' }, Pressable: (await import('@/testing/touch')).Pressable, View: Children, TextInput: Nothing, Image: Nothing, ActivityIndicator: Nothing, Linking: {},
  Keyboard: { addListener: () => ({ remove: () => undefined }) }, StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
}));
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
  const composer = { setText: () => undefined, getState: () => ({ attachments: [] }) };
  return { AssistantRuntimeProvider: Children, ThreadPrimitive: { Root: Children }, useExternalStoreRuntime: () => ({ thread: { composer } }) };
});
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }), useReadOnlyHost: () => false }));
vi.mock('@/features/perf/usePerfMarks', () => ({ useJourneyMark: () => undefined, useLiveMarks: () => undefined, useScreenJourney: () => undefined }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', scaleType: (style: object) => style, useTheme: () => ({ uiScale: 1, colors: {}, chat: {} }) }));
vi.mock('@/ui', () => ({ EmptyState: Nothing, ErrorState: Nothing, Icon: Nothing, KeyboardList: Children, LatestButton: Latest, pressedOpacity: () => 1, Skeleton: Nothing, SkeletonSwap: Children, SelectableText: Nothing, Text: Nothing }));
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
vi.mock('@/features/upload/UploadReceipts', () => ({ UploadReceipts: Nothing }));
vi.mock('@/features/receive/ContentReceiver', () => ({ ContentReceiver: Children }));
vi.mock('@/features/receive/received', () => ({ IMAGES_ONLY: [] }));
vi.mock('@/features/receive/useTakeShare', () => ({ useTakeShare: () => undefined }));
vi.mock('../../../modules/pane-menu', () => ({ nativeMenus: false }));
vi.mock('./ChatCommandList', () => ({ ChatCommandList: Nothing }));
vi.mock('./ChatTabComposer', () => ({ ChatTabComposer: Nothing }));
vi.mock('./ChatTabSettings', () => ({ ChatTabSettings: Nothing, settingsSheetGroups: () => [] }));
vi.mock('./MessageTextSheet', () => ({ MessageTextSheet: Nothing }));
vi.mock('./pickChatImages', () => ({}));
vi.mock('./chatThread', () => ({ restorableAttachments: () => [] }));
vi.mock('./chatDraftAdditions', () => ({ onChatDraftAdded: () => () => undefined, takeChatDraftAddition: () => ({ images: [] }) }));
vi.mock('./chatDraftFiles', () => ({ chatDrafts: { takePhotos: () => [], keepPhotos: () => undefined } }));
vi.mock('./useChatTab', () => ({ useChatAgents: () => undefined, useChatTab: () => ({ chat: { answer: (_panel: string, _question: string, answer: object) => { phone.answers.push(answer); return Promise.resolve(); } }, viewer, snapshot: { ...phone.snapshot, draft: phone.draft } }) }));

const { ChatTabScreen } = await import('./ChatTabScreen');

const say = (id: string, role: 'user' | 'assistant'): AgentChatMessage => ({ id, role, parts: [{ type: 'text', text: id }] });
const tool: AgentChatMessage = { id: 'tool', role: 'assistant', parts: [{ type: 'tool', id: 'tool', title: 'Run', status: 'completed', kind: 'execute', input: { command: 'git fetch' } }] };
const conversation = [say('ask', 'user'), tool, say('reply', 'assistant'), say('more', 'user'), say('done', 'assistant')];
const question = { id: 'q1', generation: 1, message: 'Before I start', schema: { properties: Object.fromEntries(['When?', 'Where?'].map(title => [title, { title, type: 'string', enum: [`${title}-a`, `${title}-b`] }])), required: ['When?', 'Where?'] } };
const holds = (messages: AgentChatMessage[], questions: object[] = []) => {
  phone.snapshot = { transcript: { messages, start: 0, generation: 1 }, view: { status: 'idle', agent: 'claude', queue: [], questions, permissions: [], controls: [], commands: [] } };
};

let open = false;
function Phone() {
  const [, setDraws] = useState(0);
  phone.redraw = () => setDraws(draws => draws + 1);
  return open ? createElement(ChatTabScreen, { panelId: 'chat' }) : null;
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
const row = (key: string) => phone.list!.data.findIndex(item => item.key === key);

beforeEach(async () => {
  vi.useFakeTimers();
  open = false;
  phone.draft = '';
  phone.answers.length = 0;
  Object.assign(phone.voice, { phase: 'idle', preview: '' });
  holds(conversation);
  drawTouchable(createElement(Phone));
  await settle();
});
afterEach(async () => {
  // Back at its newest message, as the next test finds it.
  if (open) { await scrollTo(3_400); await lookAway(); }
  vi.useRealTimers();
});

it('opens a chat scrolled up where it was left, with what came in since below it', async () => {
  await openChat();
  await scrollTo(3_400);
  await scrollTo(1_120);
  const left = phone.list!.data[2].key;
  await lookAway();
  holds([...conversation, say('next', 'user'), say('new', 'assistant')]);
  phone.toEnd.mockClear();
  await openChat();
  // 1120 pt down, under the list's own 14 pt of padding, is 106 into the row at 1000.
  expect(phone.list).toMatchObject({ initialScrollAtEnd: false, initialScrollIndex: { index: row(left), viewOffset: -106 } });
  expect(phone.toEnd).not.toHaveBeenCalled();
  expect(phone.latest).toBe(true);
});

it('opens a chat left at its newest message at the newest', async () => {
  await openChat();
  await scrollTo(1_120);
  await scrollTo(3_400);
  await lookAway();
  holds([...conversation, say('next', 'user')]);
  await openChat();
  expect(phone.list).toMatchObject({ initialScrollAtEnd: true, initialScrollIndex: undefined });
  expect(phone.latest).toBe(false);
});

it('keeps the turn and the step that were opened', async () => {
  await openChat();
  await press('chat-fold');
  const steps = () => phone.list!.data.filter(item => item.kind === 'steps').map(item => item.open);
  expect(steps()).toEqual([false]);
  await lookAway();
  await openChat();
  expect(steps()).toEqual([false]);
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
  phone.draft = 'Fix the';
  await openChat();
  Object.assign(phone.voice, { phase: 'listening', preview: 'login page' });
  phone.redraw();
  await settle();
  await lookAway();
  // With the space the next word needs, as when a recording is stopped.
  expect(phone.draft).toBe('Fix the login page ');
});
