import { createContext, createElement, Fragment, use, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { RemoteRequestError, RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { AgentChatReceipt } from '@shared/types/agentChat';
import type { ChatTabClient, ChatTabSend, ChatTabView } from '@shared/types/chatTab';

import { drawn, drawTouchable, tap } from '@/testing/touch';

/** The real chat screen, message box, drafts and uploads, from the attach sheet to what the computer is asked. */
interface Attachment { id: string; type: string; name: string; content: object[] }
interface Store { isSendDisabled: boolean; adapters: { attachments: { accept: string } }; onNew: (message: object) => Promise<void> }
const phone = vi.hoisted(() => ({
  open: true,
  redraw: () => undefined as void,
  takesImages: true,
  demo: false,
  explained: 0,
  /** The files on the phone, by address: their bytes. */
  disk: new Map<string, string>(),
  picked: { canceled: true } as { canceled: boolean; result?: { uri: string; name: string; type: string }[]; assets?: object[] },
  pick: (_source: 'photos' | 'camera' | 'files') => undefined as void,
  drop: (_content: object) => undefined as void,
  receipts: [] as { id: string; name: string; state: string; error: string | null }[],
  retry: (_id: string) => undefined as void,
  cancel: (_id: string) => undefined as void,
  said: [] as unknown[],
}));
/** assistant-ui's composer as far as this box uses it: it holds text and attachments, and sends only when it may. */
const box = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = { text: '', attachments: [] as Attachment[], store: undefined as Store | undefined, version: 0 };
  const changed = () => { state.version += 1; for (const listener of listeners) listener(); };
  const composer = {
    setText: (text: string) => { state.text = text; changed(); },
    getState: () => state,
    addAttachment: async (added: Attachment) => { state.attachments = [...state.attachments, added]; changed(); },
    getAttachmentByIndex: (at: number) => ({ remove: async () => { state.attachments = state.attachments.filter((_, index) => index !== at); changed(); } }),
    send: () => {
      if (state.store!.isSendDisabled || (!state.text.trim() && !state.attachments.length)) return;
      const message = { content: state.text ? [{ type: 'text', text: state.text }] : [], attachments: state.attachments.map(attachment => ({ ...attachment, status: { type: 'complete' } })) };
      state.text = '';
      state.attachments = [];
      changed();
      void state.store!.onNew(message);
    },
  };
  return { state, composer, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
});
const Children = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);
const Nothing = vi.hoisted(() => () => null);

vi.mock('react-native', async () => {
  const { Pressable } = await import('@/testing/touch');
  return {
    Alert: { alert: () => undefined }, Platform: { OS: 'ios' }, View: Children, Text: Nothing, ScrollView: Children, TextInput: Nothing, Image: Nothing, ActivityIndicator: Nothing, Linking: {}, Pressable,
    Keyboard: { addListener: () => ({ remove: () => undefined }), dismiss: () => undefined }, StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  };
});
vi.mock('react-native-reanimated', () => ({ useSharedValue: (value: unknown) => ({ value }) }));
vi.mock('expo-haptics', () => ({ impactAsync: () => undefined, ImpactFeedbackStyle: {} }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('expo-image-picker', () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Current: 'current' },
  requestCameraPermissionsAsync: async () => ({ granted: true }),
  launchImageLibraryAsync: async () => phone.picked,
  launchCameraAsync: async () => phone.picked,
}));
vi.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: { manipulate: () => ({ release: () => undefined, renderAsync: async () => ({ release: () => undefined, saveAsync: async () => ({ uri: 'file:///converted.jpg', width: 1, height: 1 }) }) }) },
}));
vi.mock('expo-file-system', () => ({
  File: class {
    static pickFileAsync = async () => phone.picked;
    constructor(readonly uri: string) {}
    get size() { return phone.disk.get(this.uri)?.length ?? 0; }
    md5 = '';
    open() {
      const bytes = phone.disk.get(this.uri);
      if (bytes === undefined) throw new Error('ENOENT');
      return { offset: 0, readBytes(length: number) { return new TextEncoder().encode(bytes.slice(this.offset, this.offset + length)); }, close: () => undefined };
    }
  },
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@legendapp/list/react-native', () => ({ LegendList: Nothing }));
vi.mock('@assistant-ui/react-native', () => {
  const One = createContext<Attachment | undefined>(undefined);
  const useBox = () => { useSyncExternalStore(box.subscribe, () => box.state.version); return box.state; };
  return {
    AssistantRuntimeProvider: Children, ThreadPrimitive: { Root: Children }, AttachmentPrimitive: { Root: Children },
    ComposerPrimitive: { Root: Children, Input: Nothing, AddAttachment: Nothing, Attachments: ({ children }: { children: () => ReactNode }) => useBox().attachments.map(attachment => createElement(One, { key: attachment.id, value: attachment }, children())) },
    useExternalStoreRuntime: (store: Store) => { box.state.store = store; return useRef({ thread: { composer: box.composer } }).current; },
    useAuiState: (read: (state: object) => unknown) => {
      const { text, attachments } = useBox();
      return read({ composer: { text, attachments, isEmpty: !text.trim() && !attachments.length }, attachment: use(One) });
    },
    useAui: () => {
      const one = use(One);
      return { attachment: { remove: () => box.composer.getAttachmentByIndex(box.state.attachments.findIndex(({ id }) => id === one?.id)).remove() } };
    },
  };
});
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' }, client: computer }), useReadOnlyHost: () => false }));
vi.mock('@/features/perf/usePerfMarks', () => ({ useJourneyMark: () => undefined, useLiveMarks: () => undefined, useScreenJourney: () => undefined }));
vi.mock('@/theme', () => ({ scaleType: (style: object) => style, useTheme: () => ({ uiScale: 1, colors: {}, chat: {} }) }));
vi.mock('@/ui', () => ({ failureHaptic: () => undefined, EmptyState: Nothing, ErrorState: Nothing, Icon: Nothing, KeyboardList: Children, LatestButton: Nothing, pressedOpacity: () => 1, SkeletonSwap: Nothing, Text: ({ children }: { children?: ReactNode }) => { phone.said.push(children); return null; } }));
vi.mock('@/features/panes/RowTouch', () => ({ RowTouch: Children }));
vi.mock('@/features/composer/ComposerSheet', () => ({ ComposerSheet: Nothing }));
vi.mock('@/features/composer/autocorrectPreference', () => ({ useAutocorrectInputProps: () => ({}) }));
vi.mock('@/features/composer/composerInput', () => ({ composerInputStyle: () => [] }));
vi.mock('@/features/composer/useHardwareKeyboard', () => ({ useHardwareKeyboard: () => ({ hardware: false, inputProps: {} }) }));
vi.mock('@/features/controller/focusContext', async () => ({ ColumnActive: (await import('react')).createContext(true) }));
vi.mock('@/features/controller/rumble', () => ({ rumbleOnConfirm: () => undefined }));
vi.mock('@/features/controller/useControllerActions', () => ({ useControllerActions: () => undefined }));
vi.mock('@/features/voice/DictationSheets', () => ({ DictationSheets: Nothing, VoiceSavedNotice: Nothing, useDictationSheets: () => ({}) }));
vi.mock('@/features/voice/DictationKeys', () => ({ DictationKeys: Nothing }));
vi.mock('@/features/voice/DictationMic', () => ({ DictationMic: Nothing, RecordingTime: Nothing }));
vi.mock('@/features/voice/useVoiceDictation', () => ({ useVoiceDictation: () => ({ phase: 'idle', preview: '', audio: null, error: null }) }));
vi.mock('@/features/voice/VoiceAudio', () => ({ VoiceAudio: Nothing }));
vi.mock('@/features/voice/VoiceMessage', () => ({ VoiceMessage: Nothing }));
vi.mock('@/features/hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ live: true }) }));
vi.mock('@/features/duo/duoStore', () => ({ useDuo: () => false }));
vi.mock('@/features/layout/floating', async () => ({ FloatTop: (await import('react')).createContext(0) }));
vi.mock('@/features/pages/PictureViewer', () => ({ PictureViewer: Nothing }));
vi.mock('@/features/demo/demoHost', () => ({ isDemoProfile: () => phone.demo }));
vi.mock('@/features/demo/explainDemoLimit', () => ({ explainDemoLimit: () => { phone.explained += 1; } }));
vi.mock('@/features/upload/AttachSheet', () => ({ AttachSheet: ({ onPick }: { onPick: typeof phone.pick }) => { phone.pick = onPick; return null; } }));
vi.mock('@/features/upload/UploadReceipts', () => ({ UploadReceipts: ({ receipts, onRetry, onCancel }: { receipts: typeof phone.receipts; onRetry: typeof phone.retry; onCancel: typeof phone.cancel }) => { Object.assign(phone, { receipts, retry: onRetry, cancel: onCancel }); return null; } }));
vi.mock('@/features/receive/ContentReceiver', () => ({ ContentReceiver: ({ onReceive, children }: { onReceive: typeof phone.drop; children: ReactNode }) => { phone.drop = onReceive; return children; } }));
vi.mock('@/features/receive/useTakeShare', () => ({ useTakeShare: () => undefined }));
vi.mock('../../../modules/pane-menu', () => ({ nativeMenus: false }));
vi.mock('./ChatCommandList', () => ({ ChatCommandList: Nothing }));
vi.mock('./ChatTabDock', async () => ({ ApprovalCard: Nothing, DockButton: (await import('@/testing/touch')).Pressable, ProblemBanner: Nothing, QuestionCard: Nothing, QueueList: Nothing }));
vi.mock('./ChatTabRows', () => ({ CHAT_LIST: { side: 0, top: 0, gap: 0 }, ChatRowsSkeleton: Nothing, ChatRowView: Nothing }));
vi.mock('./ChatTabSettings', () => ({ ChatTabSettings: Nothing, settingsSheetGroups: () => [] }));
vi.mock('./ChatHistorySheets', () => ({ EditMessageSheet: Nothing, ResumeSheet: Nothing }));
vi.mock('./MessageTextSheet', () => ({ MessageTextSheet: Nothing }));
vi.mock('./chatDraftFiles', async () => ({ chatDrafts: new (await import('./chatDrafts')).ChatDrafts({ read: () => null, write: () => true, remove: () => undefined }) }));
vi.mock('./useChatTab', async () => {
  const { chatDrafts } = await import('./chatDraftFiles');
  return {
    useChatAgents: () => undefined,
    useChatTab: () => {
      const viewer = chatDrafts.viewer('host-1', 'chat', chat);
      const snapshot = useSyncExternalStore(viewer.subscribe, viewer.snapshot, viewer.snapshot);
      return { chat, viewer, snapshot, returned: useSyncExternalStore(viewer.subscribe, () => chatDrafts.returned(viewer)), whenConnected: async () => undefined };
    },
  };
});

/** The computer: it takes chunks into files and messages into the chat. */
const computer = {
  starts: [] as { fileName: string; mimeType: string; sessionId: string; keepName?: boolean }[],
  arrived: new Map<string, string>(),
  /** Holds every chunk until it is let go. */
  gate: Promise.resolve(),
  /** Holds the answer to a finished copy, which is saved by then. */
  saved: Promise.resolve(),
  refuse: '',
  invoke: async (channel: string, [first, , data]: [{ uploadId: string; fileName: string; mimeType: string; sessionId: string } | string, number?, string?]) => {
    const id = typeof first === 'string' ? first : first.uploadId;
    if (typeof first !== 'string') {
      if (computer.refuse) throw new Error(computer.refuse);
      computer.starts.push(first);
      computer.arrived.set(id, computer.arrived.get(id) ?? '');
    }
    if (channel === 'terminal:upload-chunk') {
      await computer.gate;
      computer.arrived.set(id, computer.arrived.get(id) + atob(data!));
    }
    if (channel === 'terminal:upload-commit') await computer.saved;
    if (channel === 'terminal:upload-commit') return { filePath: `/panes/files/${computer.starts.at(-1)!.fileName}` };
    return { receivedBytes: computer.arrived.get(id)!.length };
  },
};
const sends: ChatTabSend[] = [];
let answer: Partial<AgentChatReceipt> = { state: 'accepted' };
// SAFETY: the parts of the chat's client that the viewer and this screen call here.
const chat = {
  get: async (): Promise<ChatTabView> => ({ panelId: 'chat', agent: 'claude', generation: 1, status: 'idle', canAttachImages: phone.takesImages, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: 0, transcript: { panelId: 'chat', generation: 1, revision: 0, start: 0, messages: [] } }),
  history: async () => [], receipt: async () => undefined, onEvent: () => () => undefined, onState: () => () => undefined,
  send: async (_panel: string, request: ChatTabSend) => { sends.push(request); return answer; },
} as unknown as ChatTabClient;

vi.stubGlobal('expo', { uuidv4: (() => { let count = 0; return () => `id-${++count}`; })() });
vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 16));
const { ChatTabScreen } = await import('./ChatTabScreen');
const { useUploads } = await import('../upload/useUploads');
const { chatDrafts } = await import('./chatDraftFiles');
const { addToChatDraft } = await import('./chatDraftAdditions');
const { createSession } = await import('../newSession/createSession');

/** The Pane's screen, which holds the uploads whichever tab shows. */
function Pane() {
  const uploads = useUploads();
  const [, setDraws] = useState(0);
  phone.redraw = () => setDraws(draws => draws + 1);
  return createElement(Fragment, null, phone.open ? createElement(ChatTabScreen, { panelId: 'chat', paneId: 'pane-1', uploads }) : null);
}
const settle = () => vi.advanceTimersByTimeAsync(200);
const viewer = () => chatDrafts.viewer('host-1', 'chat', chat);
const type = async (text: string) => { viewer().setDraft(text); box.composer.setText(text); await settle(); };
/** Picks files in the Files app; each holds its own name as its bytes. */
const choose = async (...files: [name: string, type: string, bytes?: string][]) => {
  const result = files.map(([name, mime, bytes = name]) => { phone.disk.set(`file:///${name}`, bytes); return { uri: `file:///${name}`, name, type: mime }; });
  phone.picked = { canceled: false, result };
  phone.pick('files');
  await settle();
};
const send = async () => { tap('chat-send'); await settle(); };
const names = () => box.state.attachments.map(({ name }) => name);

beforeEach(async () => {
  vi.useFakeTimers();
  Object.assign(phone, { open: true, takesImages: true, demo: false, explained: 0, picked: { canceled: true }, said: [], receipts: [] });
  Object.assign(box.state, { text: '', attachments: [] });
  Object.assign(computer, { starts: [], arrived: new Map(), gate: Promise.resolve(), saved: Promise.resolve(), refuse: '' });
  sends.length = 0;
  answer = { state: 'accepted' };
  chatDrafts.forget('host-1');
  drawTouchable(createElement(Pane));
  await settle();
});
afterEach(async () => { phone.open = false; phone.redraw(); await settle(); vi.useRealTimers(); });

it.each([
  ['report.pdf', 'application/pdf'], ['notes.txt', 'text/plain'], ['config.json', 'application/json'], ['build.zip', 'application/zip'], ['Makefile', ''],
])('copies %s to the chat’s computer as it is, and sends its path once', async (name, mime) => {
  await type('Look at this');
  await choose([name, mime]);
  expect(names()).toEqual([name]);
  await send();
  expect(computer.starts).toEqual([expect.objectContaining({ fileName: name, mimeType: mime || 'application/octet-stream', sessionId: 'pane-1', keepName: true })]);
  expect([...computer.arrived.values()]).toEqual([name]);
  expect(sends).toEqual([expect.objectContaining({ text: `Look at this\n/panes/files/${name}` })]);
  expect(sends[0]).not.toHaveProperty('images');
  expect(names()).toEqual([]);
});

it('adds nothing and says nothing when the picker is cancelled', async () => {
  for (const source of ['photos', 'camera', 'files'] as const) { phone.pick(source); await settle(); }
  expect(names()).toEqual([]);
  expect(computer.starts).toEqual([]);
  expect(viewer().snapshot().error).toBeUndefined();
});

it('sends a photo inside the message, a HEIC one as a JPEG, from the library or the camera', async () => {
  phone.disk.set('file:///shot.png', 'png bytes').set('file:///converted.jpg', 'jpeg bytes');
  phone.picked = { canceled: false, assets: [{ uri: 'file:///shot.png', mimeType: 'image/png', type: 'image' }, { uri: 'file:///IMG_1.HEIC', fileName: 'IMG_1.HEIC', mimeType: 'image/heic', type: 'image' }] };
  phone.pick('photos');
  await settle();
  phone.picked = { canceled: false, assets: [{ uri: 'file:///shot.png', mimeType: 'image/png', type: 'image' }] };
  phone.pick('camera');
  await settle();
  await send();
  const png = { mimeType: 'image/png', data: btoa('png bytes') };
  expect(sends).toEqual([expect.objectContaining({ text: '', images: [png, { mimeType: 'image/jpeg', data: btoa('jpeg bytes') }, png] })]);
  expect(computer.starts).toEqual([]);
});

it.each([
  ['is over 5 MiB', true, 'x'.repeat(5 * 1024 * 1024 + 1)], ['goes to an agent that takes no images', false, 'small'],
])('copies a photo that %s as a file', async (_, takesImages, bytes) => {
  phone.takesImages = takesImages;
  await viewer().refresh();
  await settle();
  await choose(['big.png', 'image/png', bytes]);
  await vi.waitFor(() => expect(names()).toEqual(['big.png']));
  await send();
  expect(sends).toEqual([expect.objectContaining({ text: '/panes/files/big.png' })]);
});

it('counts the photos of one drop before it takes in the next', async () => {
  const files = ['a.png', 'b.png'].map(name => {
    phone.disk.set(`file:///${name}`, 'x'.repeat(3 * 1024 * 1024));
    return { uri: `file:///${name}`, name, mimeType: 'image/png', size: 3 * 1024 * 1024 };
  });
  for (const file of files) phone.drop({ files: [file] });
  await vi.waitFor(() => expect(names()).toHaveLength(2));
  await send();
  expect(sends).toEqual([expect.objectContaining({ text: '/panes/files/b.png', images: [expect.anything()] })]);
});

it('sends as many photos inside the message as fit together, and the rest as files', async () => {
  const photo = 'x'.repeat(2 * 1024 * 1024);
  await choose(...[1, 2, 3, 4].map((n): [string, string, string] => [`${n}.png`, 'image/png', photo]));
  await vi.waitFor(() => expect(names()).toHaveLength(4));
  // Picked later, it counts what is in the box already.
  await choose(['5.png', 'image/png', photo]);
  await vi.waitFor(() => expect(names()).toHaveLength(5));
  await send();
  expect(sends).toHaveLength(1);
  expect(sends[0]!.images).toHaveLength(2);
  expect(sends[0]!.text.split('\n').sort()).toEqual(['/panes/files/3.png', '/panes/files/4.png', '/panes/files/5.png']);
  // The computer refuses a message over 8 MiB.
  expect(JSON.stringify(sends[0]).length).toBeLessThan(8 * 1024 * 1024);
});

/** One send of "Look" with a photo, which fails with `error`. */
const failedSend = async (error: Error) => {
  await type('Look');
  await choose(['shot.png', 'image/png']);
  vi.spyOn(chat, 'send').mockRejectedValueOnce(error);
  await send();
};
const unreachable = () => vi.spyOn(chat, 'receipt').mockRejectedValue(new Error('offline'));

it.each([
  ['has no record of', () => undefined, new Error('This chat is stopped. Nothing was sent.')],
  ['found too large, then went out of reach', unreachable, new RemoteRequestError('Remote daemon request body exceeds the 16 MB limit', 413, 'ERR_REMOTE_DAEMON_REQUEST_TOO_LARGE')],
])('gives back a message the computer %s, ready to edit and send', async (_, arrange, error) => {
  const asked = arrange();
  await failedSend(error);
  expect(viewer().snapshot()).toMatchObject({ pendingDelivery: undefined, error: error.message });
  expect([box.state.text, names()]).toEqual(['Look', ['image']]);
  asked?.mockRestore();
  await type('Look here');
  await send();
  expect(sends).toEqual([expect.objectContaining({ text: 'Look here', images: [{ mimeType: 'image/png', data: btoa('shot.png') }] })]);
});

it('takes a message the computer turns out to have as sent, when only its answer was lost', async () => {
  const asked = vi.spyOn(chat, 'receipt').mockResolvedValue({ state: 'accepted' } as AgentChatReceipt);
  await failedSend(new RemoteUnconfirmedResultError('lost'));
  asked.mockRestore();
  expect([box.state.text, names(), viewer().snapshot().pendingDelivery]).toEqual(['', [], undefined]);
});

it('lets go of an unconfirmed message with Edit instead, after a check that found nothing', async () => {
  const asked = unreachable();
  await failedSend(new RemoteUnconfirmedResultError('lost'));
  expect(viewer().snapshot().pendingDelivery).toMatchObject({ text: 'Look' });
  asked.mockRestore();
  tap('chat-check-delivery');
  await settle();
  expect(viewer().snapshot()).toMatchObject({ pendingDelivery: { text: 'Look' }, error: expect.stringContaining('no record') });
  const withdrawn = vi.fn();
  chat.withdraw = withdrawn;
  const { operationId } = viewer().snapshot().pendingDelivery!;
  tap('chat-edit-delivery');
  await settle();
  expect(withdrawn).toHaveBeenCalledWith(operationId);
  delete chat.withdraw;
  expect(viewer().snapshot()).toMatchObject({ pendingDelivery: undefined, error: expect.stringContaining('may still have arrived') });
  expect([box.state.text, names()]).toEqual(['Look', ['image']]);
  await send();
  expect(sends).toHaveLength(1);
});

it('leaves a retry alone when the send before it fails late', async () => {
  let fail = (_error: Error) => undefined as void;
  let arrive = (_receipt: AgentChatReceipt) => undefined as void;
  await type('Look');
  const sent = vi.spyOn(chat, 'send')
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockImplementationOnce(() => new Promise(resolve => { arrive = resolve; }));
  await send();
  await vi.advanceTimersByTimeAsync(10_000);
  // Left and opened again: the first send still belongs to the same message.
  phone.open = false;
  phone.redraw();
  await settle();
  phone.open = true;
  phone.redraw();
  await settle();
  tap('chat-retry-delivery');
  await settle();
  fail(new RemoteUnconfirmedResultError('lost'));
  await settle();
  expect(viewer().snapshot().pendingDelivery).toMatchObject({ text: 'Look' });
  arrive({ state: 'accepted' } as AgentChatReceipt);
  await settle();
  expect([box.state.text, viewer().snapshot().pendingDelivery]).toEqual(['', undefined]);
  sent.mockRestore();
});

it('holds Send while a file is being copied, and keeps the text', async () => {
  let letGo = () => undefined as void;
  computer.gate = new Promise(resolve => { letGo = resolve; });
  await type('Look at this');
  await choose(['build.zip', 'application/zip']);
  expect(phone.receipts.map(({ name }) => name)).toEqual(['build.zip']);
  await send();
  box.composer.send();
  await settle();
  expect(sends).toEqual([]);
  expect(box.state.text).toBe('Look at this');
  letGo();
  await settle();
  // The chip stands in for the row of the copy.
  expect(phone.receipts).toEqual([]);
  await send();
  expect(sends).toHaveLength(1);
});

it('shows each file’s name and size, and leaves out the one that is removed', async () => {
  await choose(['report.pdf', 'application/pdf', 'x'.repeat(2048)]);
  expect(phone.said).toEqual(expect.arrayContaining(['report.pdf', '2 KB']));
  tap('chat-file-remove');
  await settle();
  expect(drawn('chat-file')).toBe(false);
  await choose(['notes.txt', 'text/plain'], ['config.json', 'application/json']);
  await send();
  expect(sends).toEqual([expect.objectContaining({ text: '/panes/files/notes.txt\n/panes/files/config.json' })]);
});

it('says why a copy failed, keeps the text, and attaches the file on Retry', async () => {
  computer.refuse = 'File too large for the free space on this computer';
  await type('Look at this');
  await choose(['build.zip', 'application/zip']);
  expect(phone.receipts).toEqual([expect.objectContaining({ name: 'build.zip', state: 'failed', error: 'File too large for the free space on this computer' })]);
  expect(names()).toEqual([]);
  expect(box.state.text).toBe('Look at this');
  computer.refuse = '';
  phone.retry(phone.receipts[0].id);
  await settle();
  expect(names()).toEqual(['build.zip']);
  await send();
  expect(sends).toEqual([expect.objectContaining({ text: 'Look at this\n/panes/files/build.zip' })]);
});

it('gives a refused message back with its file, which goes once when it is sent again', async () => {
  answer = { state: 'failed', error: 'The agent stopped.' };
  await type('Look at this');
  await choose(['report.pdf', 'application/pdf']);
  await send();
  expect(box.state.text).toBe('Look at this\n/panes/files/report.pdf');
  answer = { state: 'accepted' };
  await send();
  expect(sends.map(({ text }) => text)).toEqual(Array(2).fill('Look at this\n/panes/files/report.pdf'));
});

it('keeps a file through a look at another tab, also when its copy ends meanwhile', async () => {
  await choose(['notes.txt', 'text/plain']);
  let letGo = () => undefined as void;
  computer.gate = new Promise(resolve => { letGo = resolve; });
  await choose(['build.zip', 'application/zip']);
  phone.open = false;
  phone.redraw();
  await settle();
  // The next screen has a new, empty box.
  box.state.attachments = [];
  letGo();
  await settle();
  phone.open = true;
  phone.redraw();
  await settle();
  expect(names().sort()).toEqual(['build.zip', 'notes.txt']);
});

it('takes dropped and pasted files of any type, and names one it can’t read', async () => {
  phone.disk.set('file:///a/pane-received/spec.pdf', 'pdf');
  phone.drop({ files: [{ uri: 'file:///a/pane-received/spec.pdf', name: 'spec.pdf', mimeType: 'application/pdf', size: 3 }, { uri: 'file:///gone.png', name: 'gone.png', mimeType: 'image/png', size: 3 }] });
  await settle();
  expect(names()).toEqual(['spec.pdf']);
  expect(viewer().snapshot().error).toContain('gone.png was not attached');
});

it('explains in the demo that a file needs a computer', async () => {
  phone.demo = true;
  phone.redraw();
  await settle();
  await choose(['report.pdf', 'application/pdf']);
  expect(phone.explained).toBe(1);
  expect([names(), computer.starts]).toEqual([[], []]);
});

it('leaves out a file whose copy is cancelled while the computer saves it', async () => {
  let letGo = () => undefined as void;
  computer.saved = new Promise(resolve => { letGo = resolve; });
  await type('Only words');
  await choose(['private.pdf', 'application/pdf']);
  phone.cancel(phone.receipts[0].id);
  letGo();
  await settle();
  expect(names()).toEqual([]);
  await send();
  expect(sends).toEqual([expect.objectContaining({ text: 'Only words' })]);
});

it('attaches a file once when Retry is tapped twice', async () => {
  computer.refuse = 'No space left';
  await choose(['plan.pdf', 'application/pdf']);
  computer.refuse = '';
  const { id } = phone.receipts[0];
  phone.retry(id);
  phone.retry(id);
  await settle();
  await send();
  expect(sends).toEqual([expect.objectContaining({ text: '/panes/files/plan.pdf' })]);
});

/** New's first message with a file and a photo, whose send ends in `error`. */
const createdWith = (error: Error) => createSession({
  input: { agent: 'claude' }, name: '', defaultName: 'Session 1', text: 'Read this', images: [{ key: 'a', uri: 'file:///a.png', mimeType: 'image/png', data: 'AAAA' }],
  files: [{ uri: 'file:///plan.pdf', name: 'plan.pdf', mimeType: 'application/pdf', size: 3, md5: '', isImage: false, read: async () => '' }], operationId: 'first-id',
  // SAFETY: createSession reads only the panel and the Session id.
  create: async () => ({ session: { id: 's1' }, panel: { id: 'chat', sessionId: 'pane-1', type: 'chat' } }) as never,
  copy: async () => '/panes/files/plan.pdf', send: async () => { throw error; }, keepDraft: addToChatDraft,
});
const firstMessage = { operationId: 'first-id', text: 'Read this\n/panes/files/plan.pdf', images: [{ mimeType: 'image/png', data: 'AAAA' }] };

it('retries New’s unconfirmed first message as the same message, never as a second one', async () => {
  await createdWith(new RemoteUnconfirmedResultError('lost'));
  await settle();
  expect(box.state.text).toBe(firstMessage.text);
  // Send can't make another message of it.
  await send();
  box.composer.send();
  await settle();
  expect(sends).toEqual([]);
  tap('chat-retry-delivery');
  await settle();
  expect(sends).toEqual([firstMessage]);
  expect([box.state.text, names()]).toEqual(['', []]);
});

it('checks New’s unconfirmed first message by itself, and clears it when it had arrived', async () => {
  const asked = vi.spyOn(chat, 'receipt').mockImplementation(() => new Promise(resolve => { setTimeout(() => resolve({ state: 'accepted' } as AgentChatReceipt), 20); }));
  await createdWith(new RemoteUnconfirmedResultError('lost'));
  await settle();
  expect(asked).toHaveBeenCalledWith('chat', 'first-id');
  asked.mockRestore();
  expect([box.state.text, names(), viewer().snapshot().pendingDelivery]).toEqual(['', [], undefined]);
  expect(sends).toEqual([]);
});

it('keeps New’s unconfirmed first message until the chat’s own unconfirmed one is settled', async () => {
  const own = { operationId: 'own-id', text: 'Typed here meanwhile' };
  viewer().setPendingDelivery(own);
  await createdWith(new RemoteUnconfirmedResultError('lost'));
  await settle();
  expect(viewer().snapshot().pendingDelivery).toBe(own);
  tap('chat-retry-delivery');
  await settle();
  tap('chat-retry-delivery');
  await settle();
  expect(sends).toEqual([own, firstMessage]);
});

it('gives New’s refused first message back to edit, and sends it as a new one', async () => {
  await createdWith(new Error('The agent stopped.'));
  await settle();
  expect(names()).toEqual(['a.png', 'plan.pdf']);
  expect(viewer().snapshot().pendingDelivery).toBeUndefined();
  await type('Read this now');
  await send();
  expect(sends).toEqual([{ ...firstMessage, operationId: expect.not.stringMatching('first-id'), text: 'Read this now\n/panes/files/plan.pdf' }]);
});
