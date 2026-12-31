import type { AppendMessage, CreateAttachment } from '@assistant-ui/react-native';
import { createElement, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatTabClient, ChatTabSend, ChatTabView } from '@shared/types/chatTab';

import { drawTouchable } from '@/testing/touch';

import type { ContentReceiverProps } from '../receive/ContentReceiver';
import type { AttachSource, PickedFile } from '../upload/pickFiles';
import type { UploadReceipt, UploadTarget, useUploads } from '../upload/useUploads';
import type { ChatTabComposerProps } from './ChatTabComposer';

/** The real `ChatTabScreen` with its box, sheet and pickers stood in for: how anything gets attached to a message, and what is sent. */
interface Runtime { isSendDisabled: boolean; onNew: (message: AppendMessage) => Promise<void> }
const phone = vi.hoisted(() => ({
  demo: false,
  box: undefined as unknown, receiver: undefined as unknown, runtime: undefined as unknown,
  sheet: undefined as { visible: boolean; onPick: (source: string) => void } | undefined,
  picker: async (_source: string): Promise<unknown[]> => [],
  /** Reads an image's bytes. */
  read: async () => 'AAAA',
  library: vi.fn(async () => ({ images: [{ key: 'lib', uri: 'file:///lib.png', mimeType: 'image/png', data: 'AAAA' }] })),
  /** Whether Send was held, each time the box was drawn. */
  held: [] as boolean[],
  /** What the message box holds. */
  attachments: [] as { id?: string; name: string; type?: string }[], text: '',
  viewer: undefined as unknown,
}));
const Children = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);
const Nothing = vi.hoisted(() => () => null);

vi.mock('react-native', () => ({
  Alert: { alert: () => undefined }, Platform: { OS: 'ios' }, View: Children, Keyboard: { addListener: () => ({ remove: () => undefined }) }, StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
}));
vi.mock('react-native-reanimated', () => ({ useSharedValue: (value: unknown) => ({ value }) }));
vi.mock('expo-haptics', () => ({ impactAsync: async () => undefined, ImpactFeedbackStyle: {} }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('expo-file-system', () => ({ File: class { base64 = () => phone.read(); } }));
vi.mock('../layout/scrollBar', () => ({ LegendList: Nothing }));
vi.mock('@assistant-ui/react-native', () => {
  const composer = {
    setText: (text: string) => { phone.text = text; }, getState: () => ({ attachments: phone.attachments }), send: () => undefined,
    addAttachment: async (attachment: { name: string }) => { phone.attachments = [...phone.attachments, attachment]; },
  };
  const thread = { composer };
  const runtime = { thread };
  return { AssistantRuntimeProvider: Children, ThreadPrimitive: { Root: Children }, useExternalStoreRuntime: (options: unknown) => { phone.runtime = options; return runtime; } };
});
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }), useReadOnlyHost: () => false }));
vi.mock('@/features/perf/usePerfMarks', () => ({ useJourneyMark: () => undefined, useLiveMarks: () => undefined, useScreenJourney: () => undefined }));
vi.mock('@/theme', () => ({ useTheme: () => ({ uiScale: 1, colors: {}, chat: {} }) }));
vi.mock('@/ui', () => ({ failureHaptic: () => undefined, EmptyState: Nothing, ErrorState: Nothing, Icon: Nothing, KeyboardList: Children, LatestButton: Nothing, SkeletonSwap: Children, Text: Nothing }));
vi.mock('../composer/ComposerSheet', () => ({ ComposerSheet: Nothing }));
vi.mock('../controller/focusContext', async () => ({ ColumnActive: (await import('react')).createContext(true) }));
vi.mock('../controller/rumble', () => ({ rumbleOnConfirm: () => undefined }));
vi.mock('../controller/useControllerActions', () => ({ useControllerActions: () => undefined }));
vi.mock('../voice/DictationSheets', () => ({ DictationSheets: Nothing, VoiceSavedNotice: Nothing, useDictationSheets: () => ({}) }));
vi.mock('../voice/useVoiceDictation', () => ({ useVoiceDictation: () => ({ phase: 'idle', preview: '' }) }));
vi.mock('../voice/VoiceAudio', () => ({ VoiceAudio: Nothing }));
vi.mock('../voice/VoiceMessage', () => ({ VoiceMessage: Nothing }));
vi.mock('../hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ live: true }) }));
vi.mock('../duo/duoStore', () => ({ useDuo: () => false }));
vi.mock('../layout/floating', async () => ({ FloatTop: (await import('react')).createContext(0) }));
vi.mock('../pages/PictureViewer', () => ({ PictureViewer: Nothing }));
vi.mock('../demo/demoHost', () => ({ isDemoProfile: () => phone.demo }));
vi.mock('../upload/UploadReceipts', () => ({ UploadReceipts: Nothing }));
vi.mock('../upload/AttachSheet', () => ({ AttachSheet: (props: NonNullable<typeof phone.sheet>) => { phone.sheet = props; return null; } }));
vi.mock('../upload/pickFiles', () => ({
  pickFiles: (source: string) => phone.picker(source),
  toPickedFile: (uri: string, name: string, mimeType: string) => ({ uri, name, mimeType, size: 10 }),
}));
vi.mock('../receive/ContentReceiver', () => ({ ContentReceiver: (props: ContentReceiverProps) => { phone.receiver = props; return props.children; } }));
vi.mock('../receive/useTakeShare', () => ({ useTakeShare: () => undefined }));
vi.mock('../../../modules/pane-menu', () => ({ nativeMenus: false }));
vi.mock('./ChatCommandList', () => ({ ChatCommandList: Nothing }));
vi.mock('./ChatTabComposer', () => ({ ChatTabComposer: (props: { pending: boolean }) => { phone.box = props; phone.held.push(props.pending); return null; } }));
vi.mock('./ChatTabSettings', () => ({ ChatTabSettings: Nothing, settingsSheetGroups: () => [] }));
vi.mock('./ChatTabRows', () => ({ CHAT_LIST: { side: 0, top: 0, gap: 0 }, ChatRowsSkeleton: Nothing, ChatRowView: Nothing }));
vi.mock('./ChatTabDock', () => ({ ApprovalCard: Nothing, DockButton: Nothing, ProblemBanner: Nothing, QuestionCard: Nothing, QueueList: Nothing }));
vi.mock('./ChatHistorySheets', () => ({ EditMessageSheet: Nothing, ResumeSheet: Nothing }));
vi.mock('./MessageTextSheet', () => ({ MessageTextSheet: Nothing }));
vi.mock('./pickChatImages', () => ({ pickChatImages: phone.library }));
vi.mock('./chatDraftFiles', async () => {
  const { ChatDrafts } = await import('./chatDrafts');
  return { chatDrafts: new ChatDrafts({ read: () => null, write: () => true, remove: () => undefined }) };
});
vi.mock('./useChatTab', () => ({
  useChatAgents: () => undefined,
  useChatTab: () => {
    const shown = viewer();
    return { chat, viewer: shown, snapshot: useSyncExternalStore(shown.subscribe, shown.snapshot, shown.snapshot), whenConnected: async () => undefined };
  },
}));

const { ChatTabScreen } = await import('./ChatTabScreen');
const { chatDrafts } = await import('./chatDraftFiles');

let canAttachImages = true;
let sent: ChatTabSend[] = [];
// SAFETY: the parts of the chat's client that the viewer and this screen call here.
const chat = {
  get: async (panelId: string): Promise<ChatTabView> => ({
    panelId, agent: 'claude', generation: 1, status: 'idle', canAttachImages, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: 0,
    transcript: { panelId, generation: 1, revision: 0, start: 0, messages: [] },
  }),
  send: async (_panelId: string, request: ChatTabSend) => { sent.push(request); return { operationId: request.operationId, state: 'accepted' }; },
  onEvent: () => () => undefined, onState: () => () => undefined,
} as unknown as ChatTabClient;
let panelId = '';
let chats = 0;
const viewer = () => chatDrafts.viewer('host-1', panelId, chat);

/** The Pane screen's uploads: files wait here until a test lets one arrive. */
let copies: { file: PickedFile; target: UploadTarget }[] = [];
let receipts: Partial<UploadReceipt>[] = [];
/** A file being copied has its receipt, as on the phone. */
let showsReceipts = false;
// SAFETY: the parts of the uploads this screen uses.
const uploads = () => ({ receipts, attachFiles: (files: readonly PickedFile[], target: UploadTarget) => {
  copies.push(...files.map(file => ({ file, target })));
  if (showsReceipts) { receipts = files.map(() => ({ state: 'uploading', target })); redraw(); }
}, cancel: () => undefined, retry: () => undefined }) as unknown as ReturnType<typeof useUploads>;
const arrives = async (name: string, path: string) => {
  const { file, target } = copies.find(copy => copy.file.name === name)!;
  target.start(file).land(path);
  await settle();
};

let redraw = () => undefined as void;
let shown = false;
/** What the Pane screen's uploads do as it closes. */
let closing = () => undefined as void;
/** The Pane screen, around the chat. */
function PaneScreen() {
  useEffect(() => () => closing(), []);
  return createElement(ChatTabScreen, { panelId, paneId: 'pane-1', uploads: uploads() });
}
function Phone() {
  const [, setDraws] = useState(0);
  redraw = () => setDraws(draws => draws + 1);
  return shown ? createElement(PaneScreen) : null;
}
const settle = () => vi.advanceTimersByTimeAsync(100);
const show = async (what: boolean) => { shown = what; redraw(); await settle(); };
// SAFETY: the mocks above keep the props each was last drawn with.
const box = () => phone.box as ChatTabComposerProps;
const receiver = () => phone.receiver as ContentReceiverProps;
const runtime = () => phone.runtime as Runtime;
const pick = async (source: AttachSource, picker: typeof phone.picker) => { phone.picker = picker; phone.sheet!.onPick(source); await settle(); };
const attached = () => phone.attachments.map(({ type, name }) => [type, name]);
/** Presses Send with `text` and what the box holds. */
const send = async (text: string) => {
  // SAFETY: what assistant-ui hands over, as far as the screen reads it.
  await runtime().onNew({ content: [{ type: 'text', text }], attachments: phone.attachments } as unknown as AppendMessage);
  await settle();
};
const file = (name: string, mimeType: string, size = 10) => ({ uri: `file:///${name}`, name, mimeType, size });
const pdf = file('spec.pdf', 'application/pdf');
const png = file('shot.png', 'image/png');

beforeEach(async () => {
  vi.useFakeTimers();
  Object.assign(phone, { demo: false, attachments: [], text: '', sheet: undefined, read: async () => 'AAAA' });
  phone.library.mockClear();
  canAttachImages = true;
  sent = []; copies = []; receipts = [];
  closing = () => undefined;
  showsReceipts = false;
  panelId = `chat-${++chats}`;
  shown = false;
  drawTouchable(createElement(Phone));
});
afterEach(async () => { await show(false); vi.useRealTimers(); });

it('opens Photos, Camera and Files from +, not the photo library', async () => {
  await show(true);
  expect(box()).toMatchObject({ canAttach: true, takesFiles: true });
  expect(phone.sheet).toMatchObject({ visible: false });
  box().onAttach();
  await settle();
  expect(phone.sheet).toMatchObject({ visible: true });
  expect(phone.library).not.toHaveBeenCalled();
});

it('puts an image in the message and copies everything else under its own name, then sends both', async () => {
  await show(true);
  await pick('files', async () => [pdf, png, file('huge.png', 'image/png', 6 * 1024 * 1024)]);
  expect(attached()).toEqual([['image', 'shot.png']]);
  expect(copies.map(({ file: { name }, target }) => [name, target.keepName, target.paneId])).toEqual([['spec.pdf', true, 'pane-1'], ['huge.png', true, 'pane-1']]);

  await arrives('spec.pdf', '/files/1/spec.pdf');
  await arrives('huge.png', '/files/2/huge.png');
  expect(attached()).toEqual([['image', 'shot.png'], ['file', 'spec.pdf'], ['file', 'huge.png']]);
  // The path is the chip's, not something to edit in the box.
  expect(phone.text).toBe('');

  // The person takes the second file out again.
  phone.attachments = phone.attachments.filter(({ name }) => name !== 'huge.png');
  await send('Build this');
  expect(sent).toEqual([expect.objectContaining({ text: 'Build this\n/files/1/spec.pdf', images: [{ mimeType: 'image/png', data: 'AAAA' }] })]);
});

it('copies images too for an agent that takes none in a message', async () => {
  canAttachImages = false;
  await show(true);
  expect(box().canAttach).toBe(true);
  await pick('photos', async () => [png]);
  expect(attached()).toEqual([]);
  expect(copies.map(copy => copy.file.name)).toEqual(['shot.png']);
});

it('holds Send while a file is on its way to this chat, not another, and lets a failed one go', async () => {
  await show(true);
  const held = async (box: string, state: UploadReceipt['state']) => {
    // SAFETY: the screen reads the box a receipt belongs to and its state.
    receipts = [{ state, target: { box } as UploadTarget }];
    redraw();
    await settle();
    return runtime().isSendDisabled;
  };
  expect(await held(panelId, 'uploading')).toBe(true);
  expect(await held(panelId, 'retrying')).toBe(true);
  expect(await held('another chat', 'uploading')).toBe(false);
  expect(await held(panelId, 'failed')).toBe(false);
  expect(await held(panelId, 'done')).toBe(false);
});

describe('while a pick is still being read', () => {
  const held = () => [runtime().isSendDisabled, box().pending];
  /** Reads that wait until the test lets them finish. */
  const slowly = () => {
    let finish = () => undefined as void;
    phone.read = () => new Promise(resolve => { finish = () => resolve('AAAA'); });
    return async () => { finish(); await settle(); };
  };

  it('holds Send until the photo is in the box and the file on its way, then sends all of it', async () => {
    await show(true);
    showsReceipts = true;
    const finish = slowly();
    phone.held = [];
    await pick('files', async () => [png, pdf]);
    expect(held()).toEqual([true, true]);
    expect([attached(), copies]).toEqual([[], []]);
    await finish();
    // Never free in between, as the read hands over to the upload.
    expect(new Set(phone.held)).toEqual(new Set([true]));
    expect(attached()).toEqual([['image', 'shot.png']]);
    expect(copies.map(copy => copy.file.name)).toEqual(['spec.pdf']);
    expect(held()).toEqual([true, true]);
    receipts = [];
    await arrives('spec.pdf', '/files/1/spec.pdf');
    redraw();
    await settle();
    expect(held()).toEqual([false, false]);
    await send('Build this');
    expect(sent).toEqual([expect.objectContaining({ text: 'Build this\n/files/1/spec.pdf', images: [{ mimeType: 'image/png', data: 'AAAA' }] })]);
  });

  it('holds Send from the moment the picker opens, for a drop too, until every one is done', async () => {
    await show(true);
    let choose = (_files: unknown[]) => undefined as void;
    await pick('photos', () => new Promise(resolve => { choose = resolve; }));
    expect(held()).toEqual([true, true]);
    const finish = slowly();
    receiver().onReceive({ files: [png] });
    choose([]);
    await settle();
    expect(held()).toEqual([true, true]);
    await finish();
    expect(held()).toEqual([false, false]);
  });

  it('lets Send go after a cancelled or failed pick', async () => {
    await show(true);
    await pick('files', async () => []);
    expect(held()).toEqual([false, false]);
    await pick('files', async () => { throw new Error('No picker'); });
    expect(held()).toEqual([false, false]);
    phone.read = () => Promise.reject(new Error('Unreadable'));
    await pick('files', async () => [png]);
    expect(held()).toEqual([false, false]);
    expect(attached()).toEqual([]);
  });

  it('still holds Send, and brings everything, after another tab was shown', async () => {
    await show(true);
    const finish = slowly();
    await pick('files', async () => [png, pdf]);
    await show(false);
    await show(true);
    expect(held()).toEqual([true, true]);
    await show(false);
    await finish();
    expect([attached(), copies]).toEqual([[], []]);
    await show(true);
    expect(attached()).toEqual([['image', 'shot.png']]);
    expect(copies.map(copy => copy.file.name)).toEqual(['spec.pdf']);
    expect(held()).toEqual([false, false]);
  });
});

it('copies a file again when the chat is next shown, after its Pane closed on it', async () => {
  await show(true);
  await pick('files', async () => [pdf]);
  const [{ file: picked, target }] = copies;
  const landing = target.start(picked);
  copies = [];
  // The Pane screen's uploads end first, while the chat inside it still listens.
  closing = () => landing.interrupted!();
  await show(false);
  expect(copies).toEqual([]);
  await show(true);
  expect(copies.map(copy => copy.file)).toEqual([picked]);
  await arrives('spec.pdf', '/files/1/spec.pdf');
  expect(attached()).toEqual([['file', 'spec.pdf']]);
});

it('changes nothing when the picker is cancelled, and says why a picker failed', async () => {
  await show(true);
  await pick('files', async () => []);
  expect([attached(), copies, viewer().snapshot().error]).toEqual([[], [], undefined]);
  await pick('camera', async () => { throw new Error('Allow camera access in Settings to take a photo.'); });
  expect(viewer().snapshot().error).toBe('Allow camera access in Settings to take a photo. Nothing was attached.');
  expect([attached(), copies]).toEqual([[], []]);
});

it('takes any file dropped, pasted or shared', async () => {
  await show(true);
  expect(receiver()).toMatchObject({ accepts: ['*/*'], enabled: true });
  receiver().onReceive({ files: [pdf, png], error: 'One item could not be read.' });
  await settle();
  expect(attached()).toEqual([['image', 'shot.png']]);
  expect(copies.map(copy => copy.file.name)).toEqual(['spec.pdf']);
  expect(viewer().snapshot().error).toBe('One item could not be read.');
});

it('has a file that arrived while another tab was shown, and keeps it across tabs', async () => {
  await show(true);
  await pick('files', async () => [pdf]);
  await show(false);
  await arrives('spec.pdf', '/files/1/spec.pdf');
  expect(attached()).toEqual([]);
  await show(true);
  expect(attached()).toEqual([['file', 'spec.pdf']]);
  await show(false);
  // Each visit has a box of its own.
  phone.attachments = [];
  await show(true);
  expect(attached()).toEqual([['file', 'spec.pdf']]);
});

describe('in the demo, which has no computer to copy to', () => {
  it('opens the photo library from +, and refuses other files with a reason', async () => {
    phone.demo = true;
    await show(true);
    expect(box()).toMatchObject({ canAttach: true, takesFiles: false });
    box().onAttach();
    await settle();
    expect(phone.sheet).toBeUndefined();
    expect(attached()).toEqual([['image', 'lib.png']]);
    expect(receiver().accepts).toEqual(['image/*']);
    receiver().onReceive({ files: [pdf] });
    await settle();
    expect(copies).toEqual([]);
    expect(viewer().snapshot().error).toBe('spec.pdf was not attached. Choose a PNG, JPEG, WebP or GIF image.');
  });

  it('hides + for an agent that takes no images', async () => {
    phone.demo = true;
    canAttachImages = false;
    await show(true);
    expect(box().canAttach).toBe(false);
  });
});
