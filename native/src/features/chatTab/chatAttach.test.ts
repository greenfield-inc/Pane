import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { createElement, useImperativeHandle, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatTabViewer } from '@shared/chatTabViewer';
import type { AgentChatMessage } from '@shared/types/agentChat';
import type { ChatTabClient, ChatTabSend, ChatTabView } from '@shared/types/chatTab';

import { drawn, drawTouchable, tap } from '@/testing/touch';

import type { useUploads } from '../upload/useUploads';
import type { ReceivedContent } from '../../../modules/pane-content';

const phone = vi.hoisted(() => ({
  viewer: undefined as ChatTabViewer | undefined,
  redraw: () => undefined as void,
  readOnly: false,
  /** What the system pickers give back. */
  files: [] as { uri: string; name: string; type: string }[], photos: [] as object[], sizes: {} as Record<string, number>,
  /** The commands the computer got, and the answers it holds back until a test gives them. */
  calls: [] as { channel: string; args: unknown[] }[], hold: undefined as Promise<void> | undefined,
  sent: [] as unknown[],
  uploads: undefined as unknown,
  runtime: undefined as undefined | { thread: { composer: { send: () => void; setText: (text: string) => void; getState: () => { text: string; attachments: readonly { name: string }[] } } } },
  adapter: undefined as undefined | { onNew: (message: object) => unknown },
  composer: undefined as undefined | { canAttach: boolean; pending: boolean; onSubmit: () => void },
  controller: {} as Record<string, () => unknown>, dictated: undefined as undefined | ((text: string, send: boolean) => void),
  receiver: { accepts: [] as string[], enabled: false, onReceive: undefined as ((content: ReceivedContent) => void) | undefined },
  deleted: [] as string[], said: [] as unknown[],
}));
const Children = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);
const Nothing = vi.hoisted(() => () => null);

vi.stubGlobal('expo', { uuidv4: () => crypto.randomUUID() });
vi.mock('react-native', async () => {
  const { Pressable } = await import('@/testing/touch');
  return {
    Alert: { alert: () => undefined },
    Platform: { OS: 'ios' }, View: Children, TextInput: Nothing, Image: Nothing, ActivityIndicator: Nothing, Linking: {},
    Pressable: ({ testID, accessibilityLabel, ...props }: { testID?: string; accessibilityLabel?: string }) => createElement(Pressable, { testID: testID ?? accessibilityLabel, ...props }),
    Keyboard: { addListener: () => ({ remove: () => undefined }) }, StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native-reanimated', () => ({ useSharedValue: (value: unknown) => ({ value }) }));
vi.mock('react-native-marked', () => ({ useMarkdown: () => [] }));
vi.mock('expo-haptics', () => ({ selectionAsync: () => Promise.resolve(), impactAsync: () => Promise.resolve(), ImpactFeedbackStyle: {} }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('expo-file-system', () => ({
  Directory: class {}, Paths: {},
  File: class {
    size: number;
    md5 = '';
    parentDirectory = { delete: () => { phone.deleted.push(this.uri); } };
    constructor(readonly uri: string) { this.size = phone.sizes[uri] ?? 20; }
    base64() { return Promise.resolve(this.size ? 'AAAA' : ''); }
    open() { return { offset: 0, readBytes: (length: number) => new Uint8Array(length), close: () => undefined }; }
    static pickFileAsync() { return Promise.resolve({ canceled: false, result: phone.files }); }
  },
}));
vi.mock('expo-image-picker', () => ({
  UIImagePickerPreferredAssetRepresentationMode: {},
  launchImageLibraryAsync: () => Promise.resolve({ canceled: false, assets: phone.photos }),
}));
vi.mock('expo-image-manipulator', () => ({}));
vi.mock('@legendapp/list/react-native', () => ({
  LegendList: ({ ref, ...props }: { ref?: Ref<object>; data: { key: string }[]; renderItem: (row: { item: object }) => ReactNode } & Record<string, unknown>) => {
    useImperativeHandle(ref, () => ({ getState: () => ({ scroll: 0, scrollLength: 600 }), scrollToEnd: () => undefined }));
    return props.data.map(item => createElement('RCTView', { key: item.key }, props.renderItem({ item })));
  },
}));
vi.mock('@assistant-ui/react-native', async () => {
  // The library's own composer, whose rules decide what a send does. Its package for phones needs a phone.
  const library = createRequire(createRequire(import.meta.url).resolve('@assistant-ui/react-native'));
  // SAFETY: the hook the phone's package exports again from its core.
  const { useExternalStoreRuntime } = await import(/* @vite-ignore */ pathToFileURL(library.resolve('@assistant-ui/core/react')).href) as { useExternalStoreRuntime: (adapter: object) => typeof phone.runtime };
  return {
    AssistantRuntimeProvider: Children, ThreadPrimitive: { Root: Children },
    useExternalStoreRuntime: (adapter: typeof phone.adapter & object) => { phone.adapter = adapter; phone.runtime = useExternalStoreRuntime(adapter); return phone.runtime; },
  };
});
vi.mock('@/daemon', () => {
  const client = {
    invoke: async (channel: string, args: unknown[]) => {
      phone.calls.push({ channel, args });
      await phone.hold;
      if (channel === 'terminal:upload-start') return { receivedBytes: 0 };
      if (channel === 'terminal:upload-chunk') return { receivedBytes: 20 };
      return { filePath: '/host/spec.pdf' };
    },
  };
  return { useDaemon: () => ({ client, profile: { id: 'host-1', label: 'Mac mini' } }), useReadOnlyHost: () => phone.readOnly };
});
vi.mock('@/features/perf/usePerfMarks', () => ({ useJourneyMark: () => undefined, useLiveMarks: () => undefined, useScreenJourney: () => undefined }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', scaleType: (style: object) => style, useTheme: () => ({ uiScale: 1, colors: {}, chat: {}, radius: {} }) }));
vi.mock('@/ui', () => ({ failureHaptic: () => undefined, EmptyState: Nothing, ErrorState: Nothing, Icon: Nothing, KeyboardList: Children, LatestButton: Nothing, pressedOpacity: () => 1, Skeleton: Nothing, SkeletonSwap: Children, SelectableText: Nothing, Text: ({ children }: { children?: ReactNode }) => { phone.said.push(children); return null; } }));
vi.mock('@/features/panes/RowTouch', () => ({ RowTouch: Children, useRowPress: () => ({}) }));
vi.mock('@/features/composer/ComposerSheet', () => ({
  ComposerSheet: ({ visible, children }: { visible?: boolean; children?: ReactNode }) => (visible ? children : null),
  useAfterSheetCloses: () => ({ afterClose: (run: () => void) => run(), onDismiss: () => undefined }),
}));
vi.mock('@/features/controller/focusContext', async () => ({ ColumnActive: (await import('react')).createContext(true) }));
vi.mock('@/features/controller/rumble', () => ({ rumbleOnConfirm: () => undefined }));
vi.mock('@/features/controller/useControllerActions', () => ({ useControllerActions: (_scope: string, actions: typeof phone.controller) => { phone.controller = actions; } }));
vi.mock('@/features/voice/DictationSheets', () => ({ DictationSheets: Nothing, VoiceSavedNotice: Nothing, useDictationSheets: () => ({}) }));
vi.mock('@/features/voice/useVoiceDictation', () => ({ useVoiceDictation: (onText: typeof phone.dictated) => { phone.dictated = onText; return { phase: 'idle', preview: '', audio: null, error: null }; } }));
vi.mock('@/features/voice/VoiceAudio', () => ({ VoiceAudio: Nothing }));
vi.mock('@/features/voice/VoiceMessage', () => ({ VoiceMessage: Nothing }));
vi.mock('@/features/hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ live: true }) }));
vi.mock('@/features/duo/duoStore', () => ({ useDuo: () => false }));
vi.mock('@/features/layout/floating', async () => ({ FloatTop: (await import('react')).createContext(0) }));
vi.mock('@/features/pages/PictureViewer', () => ({ PictureViewer: Nothing }));
vi.mock('@/features/links/LinkMenu', () => ({ MessageLongPress: Children, SidewaysScroll: Children, useLinkRenderer: () => undefined }));
vi.mock('@/features/demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('@/features/demo/explainDemoLimit', () => ({ explainDemoLimit: () => undefined }));
vi.mock('@/features/receive/ContentReceiver', () => ({
  ContentReceiver: (props: { accepts: string[]; enabled?: boolean; onReceive: (content: ReceivedContent) => void; children?: ReactNode }) => {
    phone.receiver = { accepts: props.accepts, enabled: props.enabled ?? true, onReceive: props.onReceive };
    return props.children;
  },
}));
vi.mock('../../../modules/pane-menu', () => ({ nativeMenus: false }));
vi.mock('./ChatCommandList', () => ({ ChatCommandList: Nothing }));
vi.mock('./ChatTabComposer', async () => {
  const { createElement: h } = await import('react');
  const { Pressable } = await import('@/testing/touch');
  return {
    ChatTabComposer: (props: { canAttach: boolean; pending: boolean; onAttach: () => void; onSubmit: () => void }) => {
      phone.composer = props;
      return h(Pressable, { testID: 'chat-attach', onPress: props.onAttach });
    },
  };
});
vi.mock('./ChatTabSettings', () => ({ ChatTabSettings: Nothing, settingsSheetGroups: () => [] }));
vi.mock('./MessageTextSheet', () => ({ MessageTextSheet: Nothing }));
vi.mock('./chatDraftFiles', async () => {
  const { ChatDrafts } = await import('./chatDrafts');
  return { chatDrafts: new ChatDrafts({ read: () => null, write: () => true, remove: () => undefined }) };
});
vi.mock('./useChatTab', () => ({
  useChatAgents: () => undefined,
  useChatTab: () => {
    const viewer = phone.viewer!;
    return { chat, viewer, whenConnected: async () => undefined, snapshot: useSyncExternalStore(viewer.subscribe, viewer.snapshot, viewer.snapshot) };
  },
}));

const { ChatTabScreen } = await import('./ChatTabScreen');
const { chatDrafts } = await import('./chatDraftFiles');
const { useUploads: usePaneUploads } = await import('../upload/useUploads');
const { ShareDestination } = await import('../receive/useTakeShare');
const { holdShare, peekPendingShare, sendShareTo, clearPendingShare } = await import('../receive/pendingShare');

const message: AgentChatMessage = { id: 'ask', role: 'user', parts: [{ type: 'text', text: 'ask' }] };
const computer = { canAttachImages: false };

// SAFETY: the parts of the chat's client that the viewer and this screen call here.
const chat = {
  get: async (): Promise<ChatTabView> => ({
    panelId: 'chat', agent: 'claude', generation: 1, status: 'idle', canAttachImages: computer.canAttachImages, controls: [], commands: [], permissions: [], questions: [], queue: [],
    messageCount: 1, transcript: { panelId: 'chat', generation: 1, revision: 1, start: 0, messages: [message] },
  }),
  history: async () => [],
  receipt: async () => undefined,
  send: async (_panel: string, request: ChatTabSend) => { phone.sent.push(request); return undefined; },
  onEvent: () => () => undefined, onState: () => () => undefined,
} as unknown as ChatTabClient;

let hosts = 0;
let open = false;
/** A Pane's screen: it keeps the uploads, and shows one chat. */
function Phone() {
  const [, setDraws] = useState(0);
  phone.redraw = () => setDraws(draws => draws + 1);
  const uploads = usePaneUploads();
  phone.uploads = uploads;
  return open ? createElement(ShareDestination, { value: 'pane-1' }, createElement(ChatTabScreen, { panelId: 'chat', paneId: 'pane-1', uploads })) : null;
}
const uploads = () => phone.uploads as ReturnType<typeof useUploads>;
const settle = () => vi.advanceTimersByTimeAsync(1_000);
const openChat = async () => { open = true; phone.redraw(); await settle(); };
const press = async (testID: string) => { tap(testID); await settle(); };
const box = () => phone.runtime!.thread.composer;
const write = async (text: string) => { phone.viewer!.setDraft(text); box().setText(text); await settle(); };
const requests = (channel: string) => phone.calls.filter(call => call.channel === channel);
/** Every copy waits until the returned function lets it go. */
const holdCopies = () => {
  let finish = () => undefined as void;
  phone.hold = new Promise<void>(resolve => { finish = () => { phone.hold = undefined; resolve(); }; });
  return finish;
};
const attachPdf = async () => {
  await press('chat-attach');
  await press('attach-files');
};
const received = (name: string, mimeType: string) => ({ uri: `file:///cache/pane-received/${name}/${name}`, name, mimeType, size: 20 });

beforeEach(async () => {
  vi.useFakeTimers();
  open = false;
  computer.canAttachImages = false;
  Object.assign(phone, {
    viewer: chatDrafts.viewer(`host-${++hosts}`, 'chat', chat), readOnly: false, files: [{ uri: 'file:///picker/spec.pdf', name: 'spec.pdf', type: 'application/pdf' }], photos: [], sizes: {}, calls: [], hold: undefined, sent: [],
    composer: undefined, deleted: [], said: [], receiver: { accepts: [], enabled: false, onReceive: undefined },
  });
  drawTouchable(createElement(Phone));
  await settle();
});
afterEach(async () => {
  clearPendingShare();
  // The chat leaves the screen, so the next test's draft reaches the next one only.
  open = false;
  phone.redraw();
  await settle();
  vi.useRealTimers();
});

it.each([['spec.pdf', 'application/pdf'], ['notes.txt', 'text/plain'], ['data.json', 'application/json'], ['bundle.zip', 'application/zip']])('copies %s picked with + to the computer under its own name, and puts its path in the draft', async (name, type) => {
  phone.files = [{ uri: `file:///picker/${name}`, name, type }];
  await openChat();
  expect(phone.composer?.canAttach).toBe(true);
  await press('chat-attach');
  expect(['attach-photos', 'attach-camera', 'attach-files'].map(drawn)).toEqual([true, true, true]);
  await press('attach-files');
  expect(requests('terminal:upload-start').map(call => call.args[0])).toEqual([expect.objectContaining({ sessionId: 'pane-1', fileName: name, mimeType: type, keepName: true })]);
  expect(box().getState().text.trim()).toBe('/host/spec.pdf');
  expect(phone.said).toContain('Path added to draft');
});

it('puts a photo in the message and copies an empty one, which a message can\'t carry', async () => {
  computer.canAttachImages = true;
  phone.sizes['file:///picker/empty.png'] = 0;
  phone.photos = ['shot.png', 'empty.png'].map(fileName => ({ uri: `file:///picker/${fileName}`, fileName, mimeType: 'image/png', type: 'image' }));
  await openChat();
  await press('chat-attach');
  await press('attach-photos');
  expect(box().getState().attachments.map(attachment => attachment.name)).toEqual(['shot.png']);
  expect(requests('terminal:upload-start').map(call => call.args[0])).toEqual([expect.objectContaining({ fileName: 'empty.png', size: 0 })]);
  box().send();
  await settle();
  expect(phone.sent).toEqual([expect.objectContaining({ images: [{ mimeType: 'image/png', data: 'AAAA' }] })]);
});

describe('while a file is still being copied', () => {
  const sends: [string, () => void][] = [
    ['the button or Return', () => phone.composer!.onSubmit()],
    ['a controller', () => void phone.controller['send-draft']()],
    ['a dictation that sends itself', () => phone.dictated!('now', true)],
    // Past the composer's own rule, as a send that began just before would be.
    ['a send already on its way', () => void phone.adapter!.onNew({ content: [{ type: 'text', text: 'Read this' }], attachments: [] })],
  ];
  it.each(sends)('holds %s, and sends once the path is in', async (_way, send) => {
    const finish = holdCopies();
    await openChat();
    await write('Read this');
    await attachPdf();
    expect(phone.composer?.pending).toBe(true);
    send();
    await settle();
    expect(phone.sent).toEqual([]);
    expect(box().getState().text).toContain('Read this');
    finish();
    await settle();
    expect(phone.composer?.pending).toBe(false);
    phone.composer!.onSubmit();
    await settle();
    expect(phone.sent).toEqual([expect.objectContaining({ text: expect.stringMatching(/^Read this[^]*\/host\/spec\.pdf/) })]);
  });

  it('is not held by another tab\'s file', async () => {
    holdCopies();
    await openChat();
    await write('Read this');
    uploads().attachFiles([{ uri: 'file:///a', name: 'a', mimeType: 'text/plain', size: 1, md5: '', isImage: false, read: async () => '' }], {
      card: 'terminal:other', box: 'other', paneId: 'pane-1', start: () => ({ land: () => undefined, end: () => undefined, again: () => undefined }),
    });
    await settle();
    phone.composer!.onSubmit();
    await settle();
    expect(phone.sent).toHaveLength(1);
  });
});

it('copies a dropped document, puts a dropped image in the message, and keeps no copy of either', async () => {
  computer.canAttachImages = true;
  const finish = holdCopies();
  await openChat();
  expect(phone.receiver).toMatchObject({ accepts: ['*/*'], enabled: true });
  const [pdf, png] = [received('spec.pdf', 'application/pdf'), received('shot.png', 'image/png')];
  phone.receiver.onReceive?.({ files: [pdf, png], error: 'huge.mov is over 200 MB.' });
  await settle();
  expect(box().getState().attachments).toHaveLength(1);
  expect(phone.said).toContain('huge.mov is over 200 MB.');
  // The upload still reads its copy.
  expect(phone.deleted).toEqual([png.uri]);
  finish();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(phone.deleted).toEqual([png.uri, pdf.uri]);
});

it('leaves a share alone on a read-only computer, and takes it on one that isn\'t', async () => {
  computer.canAttachImages = true;
  phone.readOnly = true;
  await openChat();
  holdShare({ text: '', files: [received('spec.pdf', 'application/pdf')] });
  sendShareTo('pane-1');
  await settle();
  expect(peekPendingShare()).not.toBeNull();
  expect(phone.calls).toEqual([]);
  phone.readOnly = false;
  phone.redraw();
  await settle();
  expect(peekPendingShare()).toBeNull();
  expect(requests('terminal:upload-start')).toHaveLength(1);
});

it('shows its own error, not another tab\'s picker problem, and leaves that one there', async () => {
  await openChat();
  uploads().setPickError('Allow camera access in Settings to take a photo.');
  phone.viewer!.setError('Not sent.');
  await settle();
  expect(phone.said).toContain('Not sent.');
  expect(phone.said).not.toContain('Allow camera access in Settings to take a photo.');
  await attachPdf();
  expect(uploads().pickError).toBe('Allow camera access in Settings to take a photo.');
});
