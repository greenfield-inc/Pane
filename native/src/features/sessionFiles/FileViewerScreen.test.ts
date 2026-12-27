import { createElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { SessionFile } from '@shared/types/sessionFiles';

import { draw, miniReact, textOf, type Drawn } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({
  files: [] as unknown[], wide: false, doc: undefined as unknown, live: true, readOnly: false, fontScale: 1, steps: [] as unknown[], pageError: null as Error | null,
}));
const here = { id: 'h', label: 'Studio' };

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({
  BackHandler: { addEventListener: () => ({ remove: () => undefined }) }, Image: 'Image', Platform: { OS: 'ios' }, Pressable: 'Pressable', ScrollView: 'ScrollView', View: 'View',
  useWindowDimensions: () => ({ fontScale: phone.fontScale }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: 'absoluteFill', hairlineWidth: 1 },
}));
vi.mock('expo-linking', () => ({}));
vi.mock('expo-router', () => ({ useNavigationContainerRef: () => ({ getRootState: () => undefined }), router: { dismissTo: () => phone.steps.push('leave') }, Stack: { Screen: 'StackScreen' }, useIsFocused: () => true }));
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 40, bottom: 0 }) }));
vi.mock('react-native-webview', () => ({ WebView: 'WebView' }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: here }), useReadOnlyHost: () => phone.readOnly, useInvokeMutation: () => ({ isPending: false }) }));
vi.mock('@/theme', () => ({ monoFontFamily: '', viewerColors: { fill: 'dark', text: 'white' }, useTheme: () => ({ uiScale: 1, scheme: 'light', colors: { surface: 'cream', background: 'paper' } }) }));
vi.mock('@/ui', () => ({ Button: 'Button', ErrorState: 'ErrorState', Icon: 'Icon', Skeleton: 'Skeleton', Text: 'Text', pressedOpacity: () => 1, SkeletonSwap: ({ loading, skeleton, children }: { loading: boolean; skeleton: ReactNode; children: ReactNode }) => (loading ? skeleton : children) }));
vi.mock('@/ui/toast', () => ({}));
vi.mock('../approvals/VoiceReply', () => ({}));
vi.mock('../approvals/ReplyVoice', () => ({}));
vi.mock('../approvals/QuestionsPart', () => ({ dictatesReply: () => false }));
vi.mock('../notify/replyDrafts', () => ({}));
vi.mock('@/features/browser/browserPage', () => ({ browserPage: () => ({ kind: 'loading' }) }));
vi.mock('@/features/browser/usePorts', () => ({ usePorts: () => null }));
vi.mock('@/features/browser/useHostPage', () => ({ useHostPage: () => ({ page: { kind: 'loading', address: 'localhost:5173' }, read: {}, addressError: phone.pageError }) }));
vi.mock('@/features/files/FileViewer', () => ({ MarkdownView: 'MarkdownView' }));
vi.mock('@/features/files/ZoomableImage', () => ({ ZoomableImage: 'ZoomableImage' }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('../controller/useControllerActions', () => ({ useControllerActions: () => undefined }));
vi.mock('../app/goBack', () => ({ goBack: () => undefined }));
vi.mock('../app/backOwner', () => ({ useOwnsBack: () => undefined }));
vi.mock('../chatTab/chatDraftAdditions', () => ({ addToChatDraft: (_panel: string, added: unknown) => phone.steps.push(added) }));
vi.mock('../composer/composerDrafts', () => ({}));
vi.mock('../composer/insertText', () => ({}));
vi.mock('../home/HomeNotes', () => ({ Empty: 'Empty', useClock: () => 60 * 60_000 }));
vi.mock('../hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ live: phone.live, notice: phone.live ? null : { message: 'Reconnecting', canRetry: true }, retry: () => undefined }) }));
vi.mock('../layout/wideLayout', () => ({ useWideLayout: (pick: (state: { wide: boolean }) => unknown) => pick({ wide: phone.wide }) }));
vi.mock('../machines/useMachines', () => ({ useMachines: () => [] }));
vi.mock('../notify/hooks', () => ({ useNotifyShared: () => ({ data: { items: [{ id: 'n1', title: 'Ship?', createdAt: 1, source: { name: 'lead', session: { id: 's1', name: 'Sale' } }, links: phone.files }] } }) }));
vi.mock('../pages/FileCard', () => ({ FileCard: 'FileCard', useHandOver: () => ({ busy: false }) }));
vi.mock('../pages/PdfDoc', () => ({}));
vi.mock('../pages/PictureViewer', () => ({ PictureViewer: 'PictureViewer' }));
vi.mock('../pages/useDoc', () => ({ useDocMachine: () => here, useDoc: (_source: unknown, enabled = true) => ({ data: enabled ? phone.doc : undefined, isPending: phone.doc === undefined }) }));
vi.mock('../sessions/hooks', () => ({ useSessionView: () => ({ data: { panel: { id: 'chat-1', type: 'chat' } } }) }));
vi.mock('../share/share', () => ({}));
vi.mock('../terminal/panels', () => ({ tabView: () => 'chat' }));
vi.mock('./FileFlow', () => ({ FileFlow: ({ files, at, children }: { files: SessionFile[]; at: number; children: (file: SessionFile, place: object) => ReactNode }) => children(files[at], { open: true, near: true }) }));
vi.mock('./hooks', () => ({ useFileMachine: () => here, useFilePreview: () => undefined, useSessionFiles: () => ({ files: phone.files, data: {} }) }));

const { fileKey } = await import('./sessionFiles');
const { FileViewerScreen } = await import('./FileViewerScreen');
const { FileTile } = await import('./FileTiles');

const file = (over: Partial<SessionFile> = {}): SessionFile => ({ label: 'Plan', kind: 'page', path: '/Users/someone/w/plan.html', machine: 'Studio', ...over });
const byId = (drawn: Drawn[], testID: string) => drawn.find(element => element.props.testID === testID);
/** Draws the viewer with one file listed, and that file open. */
const viewer = (shown: SessionFile) => {
  phone.files = [shown];
  return draw(createElement(FileViewerScreen, { sessionId: 's1', file: fileKey(shown) }));
};

beforeEach(() => Object.assign(phone, { wide: false, doc: { kind: 'text', text: 'hi' }, live: true, readOnly: false, fontScale: 1, steps: [], pageError: null }));

it('puts the file in the message box and goes to it', () => {
  // SAFETY: the button's onPress takes nothing here.
  (byId(viewer(file()), 'viewer-ask')?.props.onPress as () => void)();
  expect(phone.steps).toEqual([expect.objectContaining({ focus: true }), 'leave']);
});

it('keeps Share and Ask about it at full size, and leaves the rest under the file', () => {
  // SAFETY: these buttons' onPress takes nothing here.
  const press = (drawn: Drawn[], testID: string) => (byId(drawn, testID)?.props.onPress as () => void)();
  phone.files = [file()];
  const screen = miniReact.create();
  const render = () => draw(miniReact.render(screen, () => FileViewerScreen({ sessionId: 's1', file: fileKey(file()) })));
  // The first draw notes the open file, the second shows it.
  render();
  press(render(), 'viewer-full');
  const full = render();
  expect(byId(full, 'viewer-close-full')).toBeDefined();
  expect(['viewer-share', 'viewer-ask', 'viewer-full', 'viewer-open-on-computer'].filter(id => byId(full, id))).toEqual(['viewer-share', 'viewer-ask']);
  press(full, 'viewer-ask');
  expect(phone.steps).toEqual([expect.objectContaining({ focus: true }), 'leave']);
});

it('says an unread file needs the computer while it is away, under a dark strip', () => {
  phone.live = false;
  phone.doc = undefined;
  for (const shown of [file(), file({ path: undefined, url: 'http://localhost:5173/' })]) {
    const drawn = viewer(shown);
    expect(textOf(byId(drawn, 'doc-offline'))).toContain('Studio is offline');
    expect(byId(drawn, 'doc-skeleton')).toBeUndefined();
    expect(byId(drawn, 'connection-bar')?.props.style).toContainEqual(expect.objectContaining({ backgroundColor: 'dark' }));
  }
  // One already read stays.
  phone.doc = { kind: 'text', text: 'hi' };
  expect(textOf(byId(viewer(file()), 'linked-doc-text'))).toBe('hi');
});

it('shows no folder, Share or Ask for a file that is gone', () => {
  phone.doc = { kind: 'missing', path: file().path, message: `There is no file at ${file().path} any more.` };
  const drawn = viewer(file());
  expect(textOf(byId(drawn, 'linked-doc-missing'))).toContain('There is no file at plan.html any more.');
  expect(byId(drawn, 'viewer-share')).toBeUndefined();
  expect(byId(drawn, 'viewer-ask')).toBeUndefined();
  expect(byId(drawn, 'viewer-full')).toBeDefined();
});

it('still asks about a file that is only too large to send, with no Share', () => {
  phone.doc = { kind: 'missing', path: file().path, message: 'plan.html is larger than 16 MiB; open it in Pane instead.' };
  const drawn = viewer(file());
  expect(byId(drawn, 'viewer-ask')).toBeDefined();
  expect(byId(drawn, 'viewer-share')).toBeUndefined();
});

it('cuts nothing off a link’s tile at the largest text', () => {
  const link = file({ path: undefined, url: 'https://example.com/a', label: 'A long name for a page', addedBy: 'reviewer', addedAt: 1 });
  const tile = () => draw(createElement(FileTile, { file: link, now: 1, onPress: () => undefined, testID: 't' })).filter(element => element.type === 'Text').map(element => [textOf(element), element.props.numberOfLines]);
  expect(tile()).toEqual([['A long name for a page', 1], ['example.com · reviewer', 1], [' · now', 1]]);
  phone.fontScale = 3;
  expect(tile()).toEqual([['A long name for a page', 3], ['example.com · reviewer · now', undefined]]);
});

it('goes through an approval’s files once each, though it links one twice', () => {
  phone.files = [{ label: 'Before', path: '/a.html' }, { label: 'Again', path: '/a.html' }, { label: 'C', path: '/c.html' }];
  const drawn = draw(createElement(FileViewerScreen, { notifyId: 'n1', file: ':/c.html' }));
  expect(textOf(byId(drawn, 'viewer-place'))).toBe('2 / 2');
});

it('holds linked Markdown to web links and no pictures from the network', () => {
  expect(viewer(file({ path: '/w/notes.md' })).find(element => element.type === 'MarkdownView')?.props.linked).toBe(true);
});

it('opens on the computer only a file that is there, and not from a phone that only watches', () => {
  const opens = (over: Partial<SessionFile>) => byId(viewer(file({ paneId: 'p1', ...over })), 'viewer-open-on-computer') !== undefined;
  expect(opens({})).toBe(true);
  expect(opens({ elsewhere: true, machine: 'mini' })).toBe(false);
  phone.readOnly = true;
  expect(opens({})).toBe(false);
});

it('never offers the phone’s browser a page on the computer, and says why one didn’t load', () => {
  const page = (url: string) => viewer(file({ path: undefined, url }));
  expect(byId(page('https://example.com/'), 'viewer-external')).toBeDefined();
  expect(byId(page('http://localhost:5173/'), 'viewer-external')).toBeUndefined();
  phone.pageError = new Error('No address');
  expect(page('http://localhost:5173/').find(element => element.props.testID === 'linked-doc-error')?.props.error).toBe(phone.pageError);
});

it('gives the status bar light icons on the phone, and the theme’s background beside the docked Home', () => {
  const top = (drawn: Drawn[]) => ({ light: drawn.some(element => element.type === 'StatusBar' && element.props.style === 'light'), strip: byId(drawn, 'viewer-status-strip')?.props.style });
  expect(top(viewer(file()))).toEqual({ light: true, strip: undefined });
  phone.wide = true;
  // Light theme: the app's dark icons stay, so the viewer's part of the bar is the theme's, not black.
  expect(top(viewer(file()))).toEqual({ light: false, strip: { height: 40, backgroundColor: 'paper' } });
});
