import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, createElement, use, useImperativeHandle, useState, useSyncExternalStore, type ReactElement, type ReactNode, type Ref } from 'react';
import type { LayoutChangeEvent, TextInputProps, ViewProps, ViewStyle } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError, type ConnectionNotice } from '@shared/remoteClient';

import type { Machine } from '@/features/machines/machines';
import { drawn, drawTouchable, finger } from '@/testing/touch';

import type { ListRowProps } from '@/ui/ListRow';

import type { NewComposerProps } from './NewComposer';
import type { ChatAttachments } from '../chatTab/routeAttachments';
import type { AttachSheet } from '../upload/AttachSheet';
import type { PickerSheetProps } from './PickerSheet';

type Call = { channel: string; args: unknown[]; /** Sent so it can be found again (`useRepeatableCommand`), under this request id. */ repeatable?: string; answer: (value: unknown) => void };
/** The phone around New: what it read, what it sent, and where it went. */
const phone = vi.hoisted(() => ({
  reads: {} as Record<string, unknown>, calls: [] as Call[], went: [] as string[], /** No other screen is over New. */ inFront: true, kind: 'session', groupId: undefined as string | undefined,
  composer: undefined as unknown, inputs: {} as Record<string, TextInputProps>, rows: {} as Record<string, ListRowProps>,
  machine: {} as Partial<Machine>, notice: null as ConnectionNotice | null, retries: 0,
  /** The text size, who redraws for it, and how often and where New drew its machine mark and its message box. */
  fontScale: 1, resized: new Set<() => void>(), marks: 0, boxes: 0, markScrolls: false, ends: 0, grew: undefined as (() => void) | undefined, sheets: {} as Record<string, unknown>, backs: [] as (() => boolean)[],
  /** The attach sheet, the picks it opened (each answered by the test), the copies deleted, and what an alert said. */
  attach: {} as unknown, picks: [] as { source: string; give: (picked: ChatAttachments) => void }[], deleted: [] as string[], alerts: [] as string[],
  /** The system's bars around the window, and the style of New's whole screen. */
  insets: {} as object, screen: {} as ViewStyle,
  /** The words of an unsent Session in the phone's file. */
  kept: '',
  /** A sheet's list: its height, and what scrolls at its end. */
  list: {} as { height?: number; below?: ViewProps },
  /** Every line of text New drew, and the style each was last drawn with. */
  said: [] as unknown[], styles: new Map<unknown, object>(), others: [] as Partial<Machine>[],
  send(_machine: unknown, channel: string, args: unknown[], _unconfirmed?: string, _timeoutMs?: number, repeatable?: string): Promise<unknown> {
    return channel in phone.reads ? Promise.resolve(phone.reads[channel]) : new Promise(answer => { phone.calls.push({ channel, args, answer, repeatable }); });
  },
}));

const Scrolls = createContext(false);
vi.mock('react-native', async () => ({
  View: 'RCTView',
  ScrollView: ({ ref, children, testID, onContentSizeChange }: { ref?: Ref<object>; children: ReactNode; testID?: string; onContentSizeChange?: () => void }) => {
    useImperativeHandle(ref, () => ({ scrollToEnd: () => { phone.ends += 1; } }));
    phone.grew = onContentSizeChange;
    return createElement(Scrolls, { value: true }, createElement('RCTView', { testID }, children));
  }, TextInput: (props: TextInputProps) => { phone.inputs[props.testID ?? ''] = props; return null; }, Pressable: (await import('@/testing/touch')).Pressable,
  Switch: ({ testID, value, onValueChange }: { testID: string; value: boolean; onValueChange: (value: boolean) => void }) => createElement('RCTView', { testID, onTouchEnd: () => onValueChange(!value) }),
  Alert: { alert: (title: string, message: string) => void phone.alerts.push(`${title}: ${message}`) }, BackHandler: { addEventListener: (_event: string, back: () => boolean) => { phone.backs.push(back); return { remove: () => void phone.backs.splice(phone.backs.indexOf(back), 1) }; } },
  useWindowDimensions: () => ({ height: 800, fontScale: useSyncExternalStore(redraw => { phone.resized.add(redraw); return () => phone.resized.delete(redraw); }, () => phone.fontScale) }), StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
}));
vi.mock('expo-haptics', () => ({ notificationAsync: () => undefined, selectionAsync: () => undefined, NotificationFeedbackType: {} }));
vi.mock('expo-file-system', () => ({ Directory: class {}, Paths: {}, File: class { constructor(readonly uri: string) {} parentDirectory = { delete: () => { phone.deleted.push(this.uri); } }; base64() { return Promise.resolve('AAAA'); } } }));
vi.mock('../composer/composerDrafts', () => ({ composerDraftStore: { read: () => ({ text: phone.kept }), update: (_key: string, text: string) => { phone.kept = text; } } }));
vi.mock('@/auth/hostsStore', () => ({ useHostsStore: { getState: () => ({ demo: false, profiles: [{ id: 'mac', label: 'MacBook' }, { id: 'mini', label: 'Mini' }] }) } }));
vi.mock('expo-router', () => ({
  router: { back: () => void phone.went.push('back'), push: () => void phone.went.push('push'), replace: () => void phone.went.push('replace') },
  Stack: { Screen: () => null }, useLocalSearchParams: () => ({ kind: phone.kind, groupId: phone.groupId }), useNavigation: () => ({ isFocused: () => phone.inFront }),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => phone.insets }));
vi.mock('@legendapp/list/react-native', () => ({
  LegendList: ({ data, renderItem, style, ListFooterComponent }: {
    data: { key: string }[]; renderItem: (row: { item: object }) => ReactNode; style: object[]; ListFooterComponent?: ReactElement<ViewProps>;
  }) => {
    phone.list = { height: Object.assign({}, ...style).height, below: ListFooterComponent?.props };
    return [...data.map(item => createElement('RCTView', { key: item.key }, renderItem({ item }))), ListFooterComponent ? createElement('RCTView', { key: 'below' }, ListFooterComponent) : null];
  },
}));
vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: () => Promise.resolve(null), setItem: () => Promise.resolve() } }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {}, radius: {}, typography: { body: { lineHeight: 22 }, rowTitle: { lineHeight: 22 } }, uiScale: 1 }) }));
vi.mock('@/ui', async () => {
  const { Pressable } = await import('@/testing/touch');
  const Inside = ({ children }: { children?: ReactNode }) => children;
  const button = ({ testID, onPress, disabled, trailing }: { testID?: string; onPress?: () => void; disabled?: boolean; trailing?: ReactNode }) => createElement(Pressable, { testID, onPress, disabled }, typeof trailing === 'string' ? null : trailing);
  return {
    Button: button, ListRow: (props: ListRowProps) => { phone.rows[props.testID ?? props.title] = props; return button(props); }, Text: ({ children, style }: { children?: ReactNode; style?: object[] }) => { phone.said.push(children); phone.styles.set(children, Object.assign({}, ...[style].flat(5).filter(Boolean))); return null; }, Icon: () => null, Skeleton: () => null, BottomGap: () => null,
    ListSection: Inside, KeyboardAvoider: ({ style, children }: { style: object[]; children?: ReactNode }) => { phone.screen = Object.assign({}, ...style); return children; }, Segments: () => null, pageStyle: () => ({}), pressedOpacity: () => 1, failureHaptic: () => undefined, toastFailure: () => undefined,
  };
});
vi.mock('@/ui/Sheet', () => ({ SHEET_MAX_WIDTH: 640 }));
vi.mock('@/ui/toast', () => ({ showToast: () => 1 }));
vi.mock('@/daemon/machines', () => ({
  CREATE_ON_MACHINE: ['create-on-machine'], CREATE_TIMEOUT_MS: 30_000,
  useMachineQuery: (_machine: unknown, channel: string) => ({ data: phone.reads[channel], error: null, isPending: false, isError: false, refetch: () => undefined }),
  useMachineCommand: () => (machine: unknown, channel: string, args: unknown[]) => phone.send(machine, channel, args),
  useRepeatableCommand: () => ({ send: phone.send }),
}));
vi.mock('@/features/machines/PaneLogo', () => ({ PaneLogo: () => null }));
vi.mock('@/features/layout/useKeyboardVisible', () => ({ useKeyboardVisible: () => false }));
vi.mock('@/features/controller/FocusScope', () => ({ FocusScope: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/features/machines/MachineMark', () => ({ MachineMark: () => {
  useState(() => { phone.marks += 1; });
  phone.markScrolls = use(Scrolls);
  return null;
} }));
vi.mock('@/features/machines/useMachines', () => ({
  useMachines: () => [{ key: 'mac', name: 'MacBook', os: 'macOS', slot: 0, state: 'solid', status: 'Connected', current: true, selectable: true, readOnly: false, profile: { id: 'mac', label: 'MacBook' }, ...phone.machine }, ...phone.others],
}));
vi.mock('@/features/hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ notice: phone.notice, retry: () => { phone.retries += 1; } }) }));
vi.mock('@/features/panes/PaneKit', () => ({ Notice: () => null }));
vi.mock('@/features/sessions/hooks', () => ({ useSessions: () => ({}), sessionsUnavailable: () => false }));
vi.mock('../chatTab/chatDraftAdditions', () => ({ addToChatDraft: () => undefined }));
vi.mock('../chatTab/pickChatImages', () => ({ pickChatAttachments: (source: string) => new Promise(give => { phone.picks.push({ source, give }); }) }));
vi.mock('../upload/AttachSheet', () => ({ AttachSheet: (props: object) => { phone.attach = props; return null; } }));
vi.mock('../upload/pickFiles', () => ({ toPickedFile: (uri: string, name: string, mimeType: string) => ({ uri, name, mimeType, size: 1, md5: '', isImage: mimeType.startsWith('image/'), read: async () => '' }) }));
vi.mock('../composer/ComposerSheet', () => ({ ComposerSheet: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null) }));
vi.mock('../home/homeSessions', () => ({ rowTime: () => 'now' }));
vi.mock('./ProfileAvatar', () => ({ ProfileAvatar: () => null }));
vi.mock('./NewComposer', async () => {
  const { Pressable } = await import('@/testing/touch');
  return {
    NewComposer: (props: NewComposerProps) => {
      useState(() => { phone.boxes += 1; });
      phone.composer = props;
      return createElement(Pressable, { testID: 'new-session-create', onPress: props.onSubmit, disabled: props.busy || props.blocked });
    },
  };
});
vi.mock('./PickerSheet', async original => {
  const real = await original<typeof import('./PickerSheet')>();
  return { PickerSheet: (props: PickerSheetProps) => { phone.sheets[props.testID] = props; return createElement(real.PickerSheet, props); } };
});

const { default: NewRoute } = await import('@/app/new');
const { HintedField } = await import('./NewParts');
const { newSessionDraft, shownProblem, useNewDrafts } = await import('./newDrafts');
const { useDuo } = await import('@/features/duo/duoStore');
const { useMachinePrefs } = await import('@/features/machines/machinePrefs');

const tap = { x: 100, y: 40 };
const drafts = () => useNewDrafts.getState();
// SAFETY: the mocks above keep the props each was last drawn with.
const composer = () => phone.composer as NewComposerProps;
const attachSheet = () => phone.attach as Parameters<typeof AttachSheet>[0];
const sheet = (testID: string) => phone.sheets[testID] as PickerSheetProps;
const projects = (active: number) => [1, 2].map(id => ({ id, name: `repo-${id}`, active: id === active, sessions: [] }));
/** Whether New keeps Android's Back to itself; otherwise the stack closes it. */
const backHeld = () => phone.backs.some(back => back());
const settle = () => vi.advanceTimersByTimeAsync(50);
const sent = (channel: string) => phone.calls.filter(call => call.channel === channel);

let client: QueryClient;
let close = () => undefined as void;
function Phone() {
  const [shown, setShown] = useState(true);
  close = () => setShown(false);
  return shown ? createElement(QueryClientProvider, { client }, createElement(NewRoute)) : null;
}
const open = (kind: 'session' | 'pane') => {
  phone.kind = kind;
  drawTouchable(createElement(Phone));
};

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient();
  Object.assign(phone, {
    calls: [], picks: [], alerts: [], groupId: undefined, said: [], list: {}, others: [], went: [], inFront: true, sheets: {}, inputs: {}, rows: {}, machine: {}, notice: null, retries: 0, fontScale: 1, ends: 0, composer: undefined,
    reads: {
      'sessions:get-all-with-projects': projects(1), 'projects:list-branches': [{ name: 'main', isCurrent: true, hasWorktree: false, isRemote: false }],
      'orchestration-sessions:list': { sessions: [] }, 'chat-tab:profiles': { profiles: [] }, 'orchestration-sessions:runtimes': { distributions: [], chatTabs: true }, 'remote:pwa-affordances': {},
    },
  });
  useNewDrafts.setState({ session: newSessionDraft(), restored: true, machineKey: null, shownKey: null, news: [], sendAsked: null, closing: null, sending: false, problem: null, mayLeave: false });
  // The last test's draft goes here, and its copies with it.
  phone.deleted = [];
});
afterEach(async () => {
  // New runs one create at a time, so each test's has to end before the next.
  for (const call of phone.calls) call.answer(undefined);
  await vi.advanceTimersByTimeAsync(60_000);
  close();
  await vi.advanceTimersByTimeAsync(50);
  expect(drafts().news).toEqual([]);
  vi.useRealTimers();
});

it('leaves the window\'s sides to the frame around it, which keeps clear of the system\'s bars there', async () => {
  phone.insets = { top: 50, bottom: 34, left: 59, right: 84 };
  open('session');
  await settle();
  phone.insets = {};
  expect(phone.screen).toMatchObject({ paddingTop: 50 });
  expect([phone.screen.paddingLeft, phone.screen.paddingRight]).toEqual([undefined, undefined]);
});

it('starts a Session in the group New was opened from', async () => {
  phone.groupId = 'shop';
  open('session');
  composer().onText('Fix the cart');
  await settle();
  finger('new-session-create', tap);
  await settle();
  expect(sent('orchestration-sessions:create')[0].args[0]).toMatchObject({ groupId: 'shop' });
});

it.each([
  { from: 'a group', groupId: 'shop', on: 'MacBook' },
  { from: 'anywhere else', groupId: undefined, on: 'Mini' },
])('from $from, starts on $on when the last Session was made on another computer', async ({ groupId, on }) => {
  Object.assign(phone, { groupId, others: [{ key: 'mini', name: 'Mini', profile: { id: 'mini', label: 'Mini' }, state: 'solid', current: false, readOnly: false }] });
  useMachinePrefs.setState({ lastNew: 'mini' });
  open('session');
  await settle();
  useMachinePrefs.setState({ lastNew: null });
  expect(['MacBook', 'Mini'].filter(name => phone.said.includes(name))).toEqual([on]);
});

it('comes back after a restart on the computer the message was for, with the warning about it', async () => {
  Object.assign(phone, { others: [{ key: 'mini', name: 'Mini', profile: { id: 'mini', label: 'Mini' }, state: 'solid', current: false, readOnly: false }] });
  open('session');
  await settle();
  composer().onText('Fix the cart');
  sheet('new-machine-sheet').onPick('mini');
  await settle();
  drafts().failed({ machineKey: 'mini', draft: drafts().session, message: 'no answer', unconfirmed: true });
  // The app ends and starts again: only its file is left.
  const { kept } = phone;
  close();
  await settle();
  useNewDrafts.setState({ session: newSessionDraft(), restored: false, machineKey: null, shownKey: null, problem: null });
  Object.assign(phone, { kept, said: [] });
  open('session');
  await settle();
  expect(composer().text).toBe('Fix the cart');
  expect(['MacBook', 'Mini'].filter(name => phone.said.includes(name))).toEqual(['Mini']);
  expect(shownProblem(drafts(), 'mini')).toContain('may already be on Mini');
});

describe('attaching to a Session', () => {
  const picked = (name: string, uri = `file:///picker/${name}`) => ({ uri, name, mimeType: 'application/pdf', size: 1, md5: '', isImage: false, read: async () => 'AA==' });
  const pick = async (...files: ReturnType<typeof picked>[]) => {
    attachSheet().onPick('files');
    phone.picks.at(-1)?.give({ images: [], files });
    await settle();
  };
  const copyOf = (name: string) => ({ uri: `file:///cache/pane-received/${name}/${name}`, name, mimeType: 'application/pdf', size: 1 });
  const answer = async (channel: string, value: unknown) => {
    expect(phone.calls.at(-1)?.channel).toBe(channel);
    phone.calls.at(-1)?.answer(value);
    await settle();
  };

  it('copies a dropped document to the new Session and sends its path, then deletes the phone\'s copy', async () => {
    open('session');
    await settle();
    composer().onText('Read this');
    composer().onReceive({ files: [copyOf('spec.pdf')] });
    await settle();
    expect(composer().files.map(({ file }) => file.name)).toEqual(['spec.pdf']);
    finger('new-session-create', tap);
    await settle();
    expect(phone.calls[0].args[0]).not.toHaveProperty('openingPrompt');
    await answer('orchestration-sessions:create', { session: { id: 's-1' }, internalSession: { id: 'pane-1' }, panel: { id: 'chat-1', type: 'chat' } });
    expect(phone.calls.at(-1)?.args[0]).toMatchObject({ sessionId: 'pane-1', fileName: 'spec.pdf', keepName: true });
    await answer('terminal:upload-start', { receivedBytes: 0 });
    await answer('terminal:upload-chunk', { receivedBytes: 1 });
    expect(phone.deleted).toEqual([]);
    await answer('terminal:upload-commit', { filePath: '/host/spec.pdf' });
    expect(phone.calls.at(-1)?.args).toMatchObject(['chat-1', { text: 'Read this\n/host/spec.pdf' }]);
    await answer('chat-tab:send', { state: 'completed' });
    expect(phone.went).toEqual(['replace']);
    expect(phone.deleted).toEqual([copyOf('spec.pdf').uri]);
    expect(phone.alerts).toEqual([]);
  });

  it('names the computer the Session will be on, not the one the phone is on', async () => {
    Object.assign(phone, { others: [{ key: 'mini', name: 'Mini', profile: { id: 'mini', label: 'Mini', baseUrl: '' }, state: 'solid', current: false, readOnly: false }] });
    open('session');
    await settle();
    sheet('new-machine-sheet').onPick('mini');
    await settle();
    expect(attachSheet()).toMatchObject({ destination: 'Mini', note: expect.stringContaining('copied to Mini when the Session is created') });
  });

  it('holds Create for a Session that starts in a terminal, until the file is out', async () => {
    phone.reads['orchestration-sessions:runtimes'] = { distributions: ['Ubuntu'], chatTabs: true };
    useNewDrafts.setState({ session: { ...newSessionDraft(), wsl: { machineKey: 'mac', distribution: 'Ubuntu' } } });
    open('session');
    await settle();
    expect(composer().blocked).toBe(false);
    await pick(picked('spec.pdf'));
    expect(composer().blocked).toBe(true);
    expect(phone.said).toContain('A Session in WSL runs in a terminal, which takes no files. Set Run agent in to Windows in Session options, or remove them.');
    composer().onRemoveFile(composer().files[0].key);
    await settle();
    expect(composer().blocked).toBe(false);
  });

  it('takes out one of two attachments of the same file', async () => {
    open('session');
    await settle();
    await pick(picked('spec.pdf'), picked('notes.pdf'));
    await pick(picked('spec.pdf'));
    composer().onRemoveFile(composer().files[0].key);
    await settle();
    expect(composer().files.map(({ file }) => file.name)).toEqual(['notes.pdf', 'spec.pdf']);
  });

  it('holds Create until every file being read is in, whichever ends first', async () => {
    open('session');
    await settle();
    attachSheet().onPick('photos');
    attachSheet().onPick('files');
    await settle();
    phone.picks[1].give({ images: [], files: [picked('spec.pdf')] });
    await settle();
    expect(composer()).toMatchObject({ readingImages: true, blocked: true });
    phone.picks[0].give({ images: [], files: [picked('movie.pdf')] });
    await settle();
    expect(composer()).toMatchObject({ readingImages: false, blocked: false });
    expect(composer().files).toHaveLength(2);
  });

  it('says what a drop left out, also when the rest came through', async () => {
    open('session');
    await settle();
    composer().onReceive({ files: [copyOf('spec.pdf')], error: 'movie.mov is over 200 MB.' });
    await settle();
    expect(composer().files).toHaveLength(1);
    expect(phone.said).toContain('movie.mov is over 200 MB.');
  });

  it('says the demo can\'t take files, and attaches none', async () => {
    phone.machine = { profile: { id: 'mac', label: 'studio-mac', baseUrl: 'https://studio-mac.demo.invalid', token: '', transport: 'http+sse' } };
    open('session');
    await settle();
    attachSheet().onPick('files');
    expect(phone.picks).toEqual([]);
    composer().onReceive({ files: [copyOf('spec.pdf')] });
    await settle();
    expect(phone.alerts).toEqual([expect.stringContaining('Sending files needs your computer'), expect.stringContaining('Sending files needs your computer')]);
    expect(composer().files).toEqual([]);
    expect(phone.deleted).toEqual([copyOf('spec.pdf').uri]);
  });
});

describe('New, on Pane', () => {
  /** Picks a Pane in the project folder and creates it; the computer takes it, but its list doesn't show it yet. */
  const createInFolder = async () => {
    open('pane');
    finger('new-options', tap);
    await settle();
    finger('new-pane-worktree', tap);
    await settle();
    finger('new-options-back', tap);
    await settle();
    finger('new-pane-create', tap);
    await settle();
  };

  it('creates in the repository first shown, though another is opened on the computer', async () => {
    open('pane');
    await settle();
    phone.reads['sessions:get-all-with-projects'] = projects(2);
    finger('new-pane-agent', tap);
    await settle();
    expect(sheet('new-pane-repo-sheet').selected).toBe('1');
    finger('new-pane-create', tap);
    await settle();
    expect(sent('runpane:panes:create')).toMatchObject([{ args: [{ repo: { id: 1 } }] }]);
  });

  it('holds Close and Back until the computer has the Pane, then lets it go while the Pane is awaited', async () => {
    await createInFolder();
    const [create] = sent('sessions:create');
    finger('new-cancel', tap);
    expect(phone.went).toEqual([]);
    expect(backHeld()).toBe(true);
    create.answer(undefined);
    await settle();
    await vi.waitFor(() => expect(backHeld()).toBe(false));
    finger('new-cancel', tap);
    expect(phone.went).toEqual(['back']);
  });
});

describe('a Pane\'s name', () => {
  it('is suggested as a hint that typing replaces, and that an empty field uses', async () => {
    open('pane');
    await settle();
    const field = () => phone.inputs['new-pane-name'];
    const suggested = String(field().accessibilityHint);
    expect(field().placeholder).toBeUndefined();
    expect(phone.said).toContain(suggested);
    expect(field().value).toBe('');
    expect(suggested).toMatch(/^main/);
    field().onChangeText?.('summer-pictures');
    await settle();
    expect(field().value).toBe('summer-pictures');
    expect(field().accessibilityHint).toBeUndefined();
    field().onChangeText?.('');
    await settle();
    finger('new-pane-create', tap);
    await settle();
    expect(sent('runpane:panes:create')).toMatchObject([{ args: [{ panes: [{ name: suggested }] }] }]);
  });
});

describe('once the phone stopped trying to reach the computer', () => {
  it('says so and offers Retry, as Home does', async () => {
    Object.assign(phone, { machine: { state: 'dimmed', status: 'Offline' }, notice: { message: "Can't reach MacBook.", canRetry: true } });
    open('session');
    await settle();
    expect(composer().blocked).toBe(true);
    finger('new-blocked-action', tap);
    expect(phone.retries).toBe(1);
  });

  it('offers another computer only when there is one to pick', async () => {
    Object.assign(phone, { machine: { state: 'dimmed', status: 'Offline' }, notice: { message: "Can't reach MacBook.", canRetry: true } });
    const mini = { key: 'mini', name: 'Mini', profile: { id: 'mini', label: 'Mini' }, state: 'dimmed', current: false, readOnly: false };
    Object.assign(phone, { others: [mini] });
    open('session');
    await settle();
    expect(phone.said).toContain("Can't reach MacBook.");
    Object.assign(phone, { others: [{ ...mini, state: 'solid' }] });
    composer().onText('again');
    await settle();
    expect(phone.said).toContain("Can't reach MacBook. You can pick another computer.");
  });
});

// iOS draws a one-line field's text low when it has a lineHeight, and cuts its bottom off.
it('gives no one-line field a lineHeight', async () => {
  const lineHeight = (testID: string) => Object.assign({}, ...[phone.inputs[testID].style].flat(5).filter(Boolean)).lineHeight;
  open('pane');
  finger('new-pane-repo', tap);
  await settle();
  expect(phone.inputs).toHaveProperty('new-pane-repo-sheet-search');
  expect(lineHeight('new-pane-repo-sheet-search')).toBeUndefined();
  expect(lineHeight('new-pane-name')).toBeUndefined();
});

// iOS reuses a native field, and its own placeholder keeps the size it had before the text size changed.
it('draws a search\'s hint as text of its own, gone once something is typed', async () => {
  open('pane');
  finger('new-pane-repo', tap);
  await settle();
  const search = () => phone.inputs['new-pane-repo-sheet-search'];
  expect(search()).toMatchObject({ value: '', accessibilityLabel: 'Search repositories' });
  expect(search().placeholder).toBeUndefined();
  expect(phone.said).toContain('Search repositories');
  // With one, iOS draws the hint lower than what is typed.
  expect(phone.styles.get('Search repositories')).toHaveProperty('lineHeight', undefined);
  phone.said = [];
  search().onChangeText?.('repo');
  await settle();
  expect(search().value).toBe('repo');
  expect(phone.said).not.toContain('Search repositories');
});

it('draws the hints of one-line options the same way, and a screen reader hears them', async () => {
  open('session');
  finger('new-options', tap);
  await settle();
  expect(phone.inputs['new-session-name'].placeholder).toBeUndefined();
  expect(phone.inputs['new-session-name'].accessibilityHint).toBe('Named from your first message');
  expect(phone.said).toContain('Named from your first message');
});

// iOS turns two hyphens into one long dash, also with autocorrect off.
it('keeps a command and a name as they are typed', async () => {
  const asTyped = { autoCapitalize: 'none', autoCorrect: false, spellCheck: false, smartInsertDelete: false };
  open('session');
  finger('new-options', tap);
  await settle();
  finger('new-session-launch', tap);
  await settle();
  const command = () => phone.inputs['new-session-command'];
  expect(command()).toMatchObject(asTyped);
  command().onChangeText?.('claude -model “sonnet”');
  await settle();
  expect(command().value).toBe('claude -model "sonnet"');
  command().onChangeText?.('claude —model "sonnet"');
  await settle();
  expect(command().value).toBe('claude --model "sonnet"');
});

it.each(['new-pane-name', 'new-pane-repo-sheet-search'])('keeps %s as it is typed, and what is pasted into it', async testID => {
  open('pane');
  finger('new-pane-repo', tap);
  await settle();
  const name = () => phone.inputs[testID];
  expect(name()).toMatchObject({ autoCapitalize: 'none', autoCorrect: false, spellCheck: false });
  name().onChangeText?.('Login — “phase 2”…');
  await settle();
  expect(name().value).toBe('Login — “phase 2”…');
  name().onChangeText?.('fix-login');
  await settle();
  name().onChangeText?.('fix—login');
  await settle();
  expect(name().value).toBe('fix--login');
});

it.each(['new-pane-name', 'new-pane-repo-sheet-search', 'new-session-command'])('keeps every letter and hyphen in %s when letters come faster than it is drawn', async testID => {
  open(testID === 'new-session-command' ? 'session' : 'pane');
  for (const opens of testID === 'new-session-command' ? ['new-options', 'new-session-launch'] : ['new-pane-repo']) {
    finger(opens, tap);
    await settle();
  }
  const field = () => phone.inputs[testID];
  const typed = 'fix -—login now'.split('');
  let text = '';
  // Two letters at a time reach the app before it draws again: both go to the same drawn field.
  for (let index = 0; index < typed.length; index += 2) {
    const drawnField = field();
    for (const letter of typed.slice(index, index + 2)) {
      // iOS swaps the first hyphen for the long dash.
      text = letter === '—' ? `${text.slice(0, -1)}—` : text + letter;
      drawnField.onChangeText?.(text);
    }
    await settle();
    // The phone keeps its long dash here: it refuses a text that comes after its next letter.
    expect(field().value).toBe(text.replace('—', '--'));
  }
  expect(field().value).toBe('fix --login now');
  // Then it takes the hyphens, and two more are typed.
  field().onChangeText?.('fix --login now-');
  await settle();
  expect(field().value).toBe('fix --login now-');
  field().onChangeText?.('fix --login now—');
  await settle();
  expect(field().value).toBe('fix --login now--');
});

it.each(['new-pane-name', 'new-pane-repo-sheet-search'])('puts the hyphens back in %s when the next edit is at another hyphen', async testID => {
  open('pane');
  finger('new-pane-repo', tap);
  await settle();
  const field = () => phone.inputs[testID];
  for (const text of ['a-b c', 'a-b c-', 'a-b c—']) {
    field().onChangeText?.(text);
    await settle();
  }
  expect(field().value).toBe('a-b c--');
  // The phone took those two. Then the cursor goes after the first hyphen, for one more.
  field().onChangeText?.('a—b c--');
  await settle();
  expect(field().value).toBe('a--b c--');
});

it('starts again from a field that something else emptied', async () => {
  let empty = () => undefined as void;
  function Field() {
    const [value, setValue] = useState('');
    empty = () => setValue('');
    return createElement(HintedField, { testID: 'field', hint: undefined, code: 'name', value, onChangeText: setValue });
  }
  drawTouchable(createElement(Field));
  const field = () => phone.inputs.field;
  for (const text of ['-', '—']) {
    field().onChangeText?.(text);
    await settle();
  }
  await settle();
  expect(field().value).toBe('--');
  empty();
  await settle();
  expect(field().value).toBe('');
  field().onChangeText?.('— pasted');
  await settle();
  expect(field().value).toBe('— pasted');
});

// New text for a field moves a cursor that has moved since, and drops a selection.
it.each(['new-pane-name', 'new-pane-repo-sheet-search', 'new-session-command'])('gives %s its hyphens back with the letter, and changes nothing later, under a cursor that has moved', async testID => {
  open(testID === 'new-session-command' ? 'session' : 'pane');
  for (const opens of testID === 'new-session-command' ? ['new-options', 'new-session-launch'] : ['new-pane-repo']) {
    finger(opens, tap);
    await settle();
  }
  const field = () => phone.inputs[testID];
  for (const text of ['ab-', 'ab—']) {
    field().onChangeText?.(text);
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(field().value).toBe('ab--');
  const drawnWith = field();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(field()).toBe(drawnWith);
});

it('creates with what was typed, also before it is drawn again', async () => {
  open('pane');
  await settle();
  const name = () => phone.inputs['new-pane-name'];
  name().onChangeText?.('fix-');
  name().onChangeText?.('fix—');
  name().onChangeText?.('fix—a');
  await settle();
  finger('new-pane-create', tap);
  await settle();
  expect(JSON.stringify(phone.calls.map(call => call.args))).toContain('fix--a');
});

it('shows all of what Use worktree explains', async () => {
  open('pane');
  finger('new-options', tap);
  await settle();
  expect(phone.rows['Use worktree'].subtitleLines).toBe(0);
});

it('shows a profile\'s own launch as a fact, not as something to pick', async () => {
  phone.reads['chat-tab:profiles'] = { profiles: [{ ref: 'studio/planner', title: 'Planner', harness: 'claude', harnesses: ['claude'] }] };
  open('session');
  await settle();
  const choice = sheet('new-session-to-sheet').options.find(option => option.key.startsWith('profile:'));
  expect(choice).toBeDefined();
  expect(phone.rows).not.toHaveProperty('new-session-launch');
  sheet('new-session-to-sheet').onPick(choice?.key ?? '');
  await settle();
  finger('new-options', tap);
  await settle();
  expect(phone.rows['new-session-launch']).toMatchObject({ value: 'From the profile' });
  expect(phone.rows['new-session-launch'].trailing).toBeUndefined();
});

describe('in the largest text', () => {
  const LARGEST = 3;
  const resize = async (fontScale: number) => {
    phone.fontScale = fontScale;
    for (const redraw of phone.resized) redraw();
    await settle();
  };

  it('puts a row\'s value under its label, and wraps what a switch says', async () => {
    open('pane');
    await settle();
    expect(phone.rows['new-pane-repo'].stacked).toBe(false);
    await resize(LARGEST);
    expect(phone.rows['new-pane-repo'].stacked).toBe(true);
    finger('new-options', tap);
    await settle();
    expect(phone.rows['Use worktree']).toMatchObject({ titleLines: 0, subtitleLines: 0 });
  });

  it('lets the picks scroll with the title, so they don\'t squeeze it, and scrolls to what is wrong', async () => {
    open('session');
    await settle();
    expect(phone.markScrolls).toBe(false);
    await resize(LARGEST);
    expect(phone.markScrolls).toBe(true);
    phone.grew?.();
    expect(phone.ends).toBe(0);
    Object.assign(phone, { machine: { state: 'dimmed' }, notice: { message: "Can't reach MacBook.", canRetry: true } });
    composer().onText('again');
    await settle();
    phone.grew?.();
    expect(phone.ends).toBe(1);
    // Recent Sessions that arrive later don't move it again.
    phone.grew?.();
    expect(phone.ends).toBe(1);
  });

  it('stays at the title when only a plain note shows', async () => {
    open('pane');
    await resize(LARGEST);
    finger('new-options', tap);
    await settle();
    finger('new-pane-worktree', tap);
    await settle();
    finger('new-options-back', tap);
    await settle();
    expect(drawn('new-pane-folder-note')).toBe(true);
    phone.grew?.();
    Object.assign(phone, { machine: { state: 'pulsing' } });
    phone.inputs['new-pane-name'].onChangeText?.('again');
    await settle();
    expect(drawn('new-blocked')).toBe(true);
    phone.grew?.();
    expect(phone.ends).toBe(0);
  });

  it('scrolls a sheet\'s note with its list, so the note doesn\'t take the list\'s room', async () => {
    phone.reads['chat-tab:profiles'] = { profiles: [], error: 'Profiles is off on this computer.' };
    open('session');
    finger('new-session-to', tap);
    await settle();
    // In normal text it stays in view under the list.
    expect(phone.list.below).toBeUndefined();
    expect(phone.said).toContain('MacBook: Profiles is off on this computer.');
    phone.said = [];
    await resize(LARGEST);
    expect(phone.list.below).toBeDefined();
    expect(phone.said).toContain('MacBook: Profiles is off on this computer.');
  });

  it('gives a short list room for what is below it', async () => {
    open('session');
    await resize(LARGEST);
    finger('new-options', tap);
    await settle();
    finger('new-session-launch', tap);
    await settle();
    const before = phone.list.height ?? 0;
    // SAFETY: all the sheet reads of it.
    phone.list.below?.onLayout?.({ nativeEvent: { layout: { height: 150 } } } as LayoutChangeEvent);
    await settle();
    expect(phone.list.height).toBe(before + 150);
  });

  it('draws New again when the size changes, with everything written and picked kept', async () => {
    open('session');
    composer().onText('fix the login');
    await settle();
    const { marks, boxes } = phone;
    await resize(1.2);
    expect(phone.marks).toBe(marks + 1);
    expect(phone.boxes).toBe(boxes + 1);
    expect(composer().text).toBe('fix the login');
  });

  it('never ends a dictation by drawing again: the box waits for its words', async () => {
    open('session');
    composer().onDictating(true);
    await settle();
    const { boxes } = phone;
    await resize(LARGEST);
    expect(phone.boxes).toBe(boxes);
    composer().onDictating(false);
    await settle();
    expect(phone.boxes).toBe(boxes + 1);
  });
});

describe('a Session whose answer was lost', () => {
  const OLD = { id: 'old', name: 'Old', agent: 'claude', createdAt: '2026-01-01', updatedAt: '2026-01-01', activity: [], archived: false };
  const creates = () => sent('orchestration-sessions:create');
  const lose = async () => {
    phone.reads['orchestration-sessions:list'] = { sessions: [OLD] };
    open('session');
    composer().onText('fix it');
    await settle();
    finger('new-session-create', tap);
    await settle();
    creates()[0].answer(Promise.reject(new RemoteUnconfirmedResultError('lost')));
    await settle();
  };

  it('is sent under a request id New knows, and again only when no Session was added', async () => {
    await lose();
    expect(creates()[0].repeatable).toMatch(/-create$/);
    finger('new-session-create', tap);
    await settle();
    expect(creates()).toHaveLength(2);
    expect(creates()[1].repeatable).not.toBe(creates()[0].repeatable);
  });

  it('is looked for first: with a Session that wasn\'t there before, nothing is sent', async () => {
    await lose();
    phone.reads['orchestration-sessions:list'] = { sessions: [OLD, { ...OLD, id: 'new', name: 'Fix it', createdAt: '2026-01-02' }] };
    finger('new-session-create', tap);
    await settle();
    expect(creates()).toHaveLength(1);
    expect(shownProblem(drafts(), 'mac')).toContain('The newest there is “Fix it”');
  });
});

describe('New on the unfolded Duo on its side', () => {
  beforeEach(() => useDuo.setState({ active: true }));
  afterEach(() => useDuo.setState({ active: false }));

  it('creates a Pane when it was opened for one, with Close to leave', async () => {
    open('pane');
    await settle();
    finger('new-pane-create', tap);
    await settle();
    expect(sent('runpane:panes:create')).toHaveLength(1);
    expect(sent('orchestration-sessions:create')).toEqual([]);
  });

  it('opens on a new Session otherwise, without Close or the Session and Pane switch', async () => {
    open('session');
    await settle();
    expect(() => finger('new-kind-pane', tap)).toThrow("isn't drawn");
    expect(() => finger('new-cancel', tap)).toThrow("isn't drawn");
  });
});

describe('New, on Session', () => {
  it('lets no edit in while the message is on its way', async () => {
    open('session');
    composer().onText('fix teh login');
    await settle();
    finger('new-session-create', tap);
    composer().onText('fix the login');
    await settle();
    expect(sent('orchestration-sessions:create')).toHaveLength(1);
    expect(drafts()).toMatchObject({ sending: true, session: { text: 'fix teh login' } });
  });

  it('sends a dictation that ends in this New, and not one asked for by another', async () => {
    open('session');
    composer().onText('fix it');
    await settle();
    useNewDrafts.setState({ sendAsked: 'another New' });
    await settle();
    expect(phone.calls).toEqual([]);
    composer().onDictated(text => `${text} now`, true);
    await settle();
    expect(sent('orchestration-sessions:create')).toHaveLength(1);
    expect(drafts().session.text).toBe('fix it now');
  });
});

describe('closing New while a dictation runs', () => {
  const dictate = async () => {
    open('session');
    composer().onText('fix');
    composer().onDictating(true);
    await settle();
  };

  it.each([['Close', () => finger('new-cancel', tap)], ['Android\'s Back', () => void backHeld()]])('%s waits for its words, keeps them and sends nothing', async (_, leave) => {
    await dictate();
    const { finishing, onDictated } = composer();
    expect(finishing).toBe(false);
    leave();
    await settle();
    expect(composer().finishing).toBe(true);
    expect(phone.went).toEqual([]);
    // "Send when I stop" is on, and the words were already being read when New was asked to close.
    onDictated(text => `${text} the login`, true);
    composer().onDictating(false);
    composer().onFinished(false);
    await settle();
    expect(phone.went).toEqual(['back']);
    expect(drafts().session.text).toBe('fix the login');
    expect(phone.calls).toEqual([]);
  });

  it('leaves a screen opened over it meanwhile alone, and its Back too', async () => {
    await dictate();
    finger('new-cancel', tap);
    await settle();
    phone.inFront = false;
    expect(backHeld()).toBe(false);
    composer().onDictating(false);
    composer().onFinished(false);
    await settle();
    expect(phone.went).toEqual([]);
    expect(composer().finishing).toBe(false);
  });

  it('stays when the dictation left a message, and closes at once on a second Close', async () => {
    await dictate();
    finger('new-cancel', tap);
    await settle();
    composer().onDictating(false);
    composer().onFinished(true);
    await settle();
    expect(phone.went).toEqual([]);
    expect(composer().finishing).toBe(false);

    composer().onDictating(true);
    await settle();
    finger('new-cancel', tap);
    await settle();
    finger('new-cancel', tap);
    expect(phone.went).toEqual(['back']);
  });
});

describe.each([
  { what: 'Create Pane', kind: 'pane' as const, button: 'new-pane-create', happened: () => phone.calls.length },
  { what: 'Create Session', kind: 'session' as const, button: 'new-session-create', happened: () => phone.calls.length },
  { what: 'a pick', kind: 'pane' as const, button: 'new-pane-repo', happened: () => Number(sheet('new-pane-repo-sheet').visible) },
  { what: 'Close', kind: 'session' as const, button: 'new-cancel', happened: () => phone.went.length },
])('$what', ({ kind, button, happened }) => {
  it('is pressed by a tap, never by a sideways drag', async () => {
    open(kind);
    await settle();
    finger(button, { x: 100, y: 40 }, { x: 140, y: 42 }, { x: 180, y: 44 });
    finger(button, { x: 180, y: 40 }, { x: 140, y: 42 }, { x: 180, y: 40 });
    await settle();
    expect(happened()).toBe(0);
    finger(button, { x: 100, y: 40 }, { x: 108, y: 42 });
    await settle();
    expect(happened()).toBe(1);
  });
});

// A sheet is a window of its own on the phone, but still New's child to React, which is who hands out the touch.
it('picks from a sheet by a tap, never by a sideways drag', async () => {
  open('pane');
  finger('new-pane-repo', tap);
  await settle();
  const option = 'new-pane-repo-sheet-2';
  expect(drawn(option)).toBe(true);
  finger(option, { x: 100, y: 40 }, { x: 140, y: 42 }, { x: 180, y: 44 });
  await settle();
  expect(sheet('new-pane-repo-sheet')).toMatchObject({ selected: '1', visible: true });
  finger(option, tap);
  await settle();
  expect(sheet('new-pane-repo-sheet')).toMatchObject({ selected: '2', visible: false });
});
