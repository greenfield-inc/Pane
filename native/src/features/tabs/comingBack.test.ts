import { createElement, useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { BrowserPanelState, ToolPanel } from '@shared/types/panels';

import { drawn, drawTouchable, tap } from '@/testing/touch';

/** The real Diff, Explorer and page tabs, with the list, the page view and the computer stood in for: what is left of each after a look at another tab. */
interface ListProps {
  testID: string;
  data: object[];
  keyExtractor: (item: object, index: number) => string;
  initialScrollIndex?: { index: number; viewOffset: number };
  onLoad: () => void;
  onScroll: () => void;
  renderItem: (row: { item: object }) => ReactNode;
}
interface PageProps {
  source: { uri: string };
  onNavigationStateChange: (state: { url: string; canGoBack: boolean; canGoForward: boolean }) => void;
  onLoadEnd: () => void;
  onError: (event: { nativeEvent: { description: string } }) => void;
  onHttpError: (event: { nativeEvent: { url: string; statusCode: number } }) => void;
}
const phone = vi.hoisted(() => ({
  redraw: () => undefined as void,
  list: undefined as ListProps | undefined,
  /** What the list stands at. */
  at: { start: 0, scroll: 0, positionAtIndex: (index: number) => index * 100 },
  /** The search box: what it holds, and typing in it. */
  search: undefined as { value: string; onChangeText: (text: string) => void } | undefined,
  page: undefined as PageProps | undefined,
  /** How many page views have been made. */
  pagesMade: 0,
  menu: [] as { label: string; onPress: () => void }[],
  go: undefined as ((text: string) => void) | undefined,
  presence: 'connected',
  changed: [] as object[],
  /** The branch's changes are still being read. */
  reading: false,
  patch: '',
}));
const Children = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);
const Nothing = vi.hoisted(() => () => null);

vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native', async () => ({
  Platform: { OS: 'ios' }, Pressable: (await import('@/testing/touch')).Pressable, View: 'RCTView', ScrollView: Children,
  TextInput: (props: NonNullable<typeof phone.search>) => { phone.search = props; return null; },
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1, absoluteFill: {} },
}));
vi.mock('@legendapp/list/react-native', () => ({
  LegendList: ({ ref, ...props }: ListProps & { ref: Ref<object> }) => {
    phone.list = props;
    useImperativeHandle(ref, () => ({ getState: () => phone.at }));
    return props.data.map((item, index) => createElement('RCTView', { key: props.keyExtractor(item, index) }, props.renderItem({ item })));
  },
}));
vi.mock('expo-linking', () => ({}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
vi.mock('@/daemon', () => ({ invokeChannel: vi.fn(), useDaemon: () => ({ client: {}, profile: { id: 'host-1', label: 'Mac mini' } }), useDaemonQueryKey: () => [], useInvokeMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }), useInvokeQuery: () => ({}) }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', useTheme: () => ({ colors: {}, radius: {}, typography: {} }), withAlpha: (color: string) => color }));
vi.mock('@/ui', () => ({ Button: Nothing, EmptyState: Nothing, ErrorState: Nothing, Icon: Nothing, Skeleton: Nothing, SkeletonSwap: Children, Text: Nothing, toastFailure: vi.fn() }));
vi.mock('@/ui/WebView', () => ({
  WebView: (props: PageProps) => {
    useState(() => { phone.pagesMade += 1; });
    phone.page = props;
    return null;
  },
}));
vi.mock('../share/share', () => ({ shareText: vi.fn() }));
vi.mock('../demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('../hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ presence: phone.presence, retry: vi.fn() }) }));
vi.mock('./TabFooter', () => ({ TabFooter: Nothing }));
vi.mock('./StateScreen', () => ({ StateScreen: ({ testID }: { testID: string }) => createElement('RCTView', { testID }) }));
vi.mock('../browser/usePorts', () => ({ usePorts: () => ({ ports: null, olderPane: false, error: null, refetch: vi.fn() }) }));
vi.mock('../browser/useBrowserStream', () => ({ browserChannels: vi.fn() }));
vi.mock('../browser/GoogleSignInLine', () => ({ GoogleSignInLine: Nothing }));
vi.mock('../browser/BrowserBar', () => ({ BrowserBar: ({ menu, onGo }: { menu: typeof phone.menu; onGo: (text: string) => void }) => { phone.menu = menu; phone.go = onGo; return null; } }));
vi.mock('../diff/useDiff', () => ({
  BRANCH_SCOPE: { kind: 'session' }, useFollowChanges: () => undefined, useRefreshChanges: () => vi.fn(),
  useChanges: () => ({ isPending: phone.reading, isLoading: phone.reading, isError: false, data: phone.reading ? undefined : { files: phone.changed, stats: { filesChanged: phone.changed.length, additions: 0, deletions: 0 }, resolvedBase: { kind: 'commit', sha: 'abc' } } }),
  useFileDiff: () => ({ isPending: false, isError: false, data: { status: 'changed', patch: phone.patch } }),
}));
vi.mock('../files/useFiles', () => {
  const file = (path: string) => ({ name: path.split('/').at(-1), path, isDirectory: !path.includes('.') });
  return {
    useFolder: (_session: string, folder: string) => ({ isPending: false, isError: false, data: ['docs', 'src', 'one.ts', 'two.ts', 'three.ts'].map(name => file(folder ? `${folder}/${name}` : name)) }),
    useFileSearch: (_session: string, pattern: string) => ({ isPending: false, isError: false, data: pattern ? ['src/chat/box.ts', 'src/chat/list.ts', 'src/chat/row.ts'].map(file) : [] }),
  };
});
vi.mock('../files/FileViewer', async () => {
  const { Pressable } = await import('@/testing/touch');
  return { FileViewer: ({ path, back }: { path: string; back: { label: string; onPress: () => void } }) => createElement(Pressable, { testID: `viewing ${path}, back to ${back.label}`, onPress: back.onPress }) };
});

const { DiffTab } = await import('../diff/DiffTab');
const { ExplorerTab } = await import('../files/ExplorerTab');
const { OwnCopyBrowserTab } = await import('../browser/OwnCopyBrowserTab');

let shown: ReactNode = null;
function Phone() {
  const [, setDraws] = useState(0);
  phone.redraw = () => setDraws(draws => draws + 1);
  return shown;
}
const settle = () => vi.advanceTimersByTimeAsync(1_000);
const show = async (tab: ReactNode) => { shown = tab; phone.redraw(); await settle(); };
/** The tab goes away, and `drawn` forgets it. */
const lookAway = async () => { await show(null); drawTouchable(createElement(Phone)); await settle(); };
const press = async (...buttons: string[]) => { for (const button of buttons) { tap(button); await settle(); } };
/** The person drags the list to `scroll`. Its rows stand 100 pt apart. */
const scrollTo = async (scroll: number) => {
  phone.list!.onLoad();
  Object.assign(phone.at, { scroll, start: Math.floor(scroll / 100) });
  phone.list!.onScroll();
  await settle();
};
// Each test has tabs of its own: what is kept of one lasts as long as the app.
let tabs = 0;
const panel = (state: object = {}): ToolPanel => ({ id: `tab-${tabs}`, sessionId: 'pane', state: { customState: state } }) as unknown as ToolPanel;

beforeEach(async () => {
  vi.useFakeTimers();
  tabs += 1;
  shown = null;
  Object.assign(phone, { list: undefined, search: undefined, page: undefined, pagesMade: 0, presence: 'connected', reading: false, patch: ['@@ -1 +1 @@', '+one'].join('\n') });
  phone.changed = ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map(path => ({ path, kind: 'modified', additions: 1, deletions: 0 }));
  drawTouchable(createElement(Phone));
  await settle();
});
afterEach(() => { vi.useRealTimers(); });

it('Diff keeps the files that were opened, and stands where it was read to', async () => {
  const diff = () => createElement(DiffTab, { panel: panel() });
  await show(diff());
  await press('diff-file-b.ts');
  expect(drawn('diff-patch')).toBe(true);
  await scrollTo(230);
  await lookAway();
  // The agent changed another file meanwhile, listed first.
  phone.changed = [{ path: '.env', kind: 'added', additions: 1, deletions: 0 }, ...phone.changed];
  await show(diff());
  expect(drawn('diff-patch')).toBe(true);
  // 230 pt down is 30 into c.ts, which is the fourth file now.
  expect(phone.list).toMatchObject({ testID: 'diff-list', initialScrollIndex: { index: 3, viewOffset: -30 } });
});

it('Diff comes back to a whole patch where it was read to, and from there to its place in the files', async () => {
  phone.patch = ['@@ -1 +1,300 @@', ...Array.from({ length: 300 }, (_, line) => `+line ${line}`)].join('\n');
  const diff = () => createElement(DiffTab, { panel: panel() });
  await show(diff());
  await press('diff-file-c.ts');
  await scrollTo(210);
  await press('diff-patch-more');
  await scrollTo(9_050);
  await lookAway();
  await show(diff());
  expect(phone.list).toMatchObject({ testID: 'diff-patch', initialScrollIndex: { index: 90, viewOffset: -50 } });
  await press('diff-full-back');
  expect(phone.list).toMatchObject({ testID: 'diff-list', initialScrollIndex: { index: 2, viewOffset: -10 } });
});

it('Explorer comes back to a search after one of its files, and to its folder and place after another tab', async () => {
  const explorer = () => createElement(ExplorerTab, { panel: panel(), rootName: 'shop' });
  phone.changed = [];
  await show(explorer());
  await press('explorer-row-docs');
  await scrollTo(320);
  await lookAway();
  await show(explorer());
  expect(phone.list).toMatchObject({ initialScrollIndex: { index: 3, viewOffset: -20 } });
  expect(drawn('explorer-row-docs/one.ts')).toBe(true);

  phone.search!.onChangeText('chat');
  await settle();
  expect(phone.list!.initialScrollIndex).toBeUndefined();
  await scrollTo(100);
  await press('explorer-row-src/chat/list.ts');
  await lookAway();
  await show(explorer());
  await press('viewing src/chat/list.ts, back to Search results');
  expect(phone.search!.value).toBe('chat');
  expect(phone.list).toMatchObject({ initialScrollIndex: { index: 1, viewOffset: -0 } });

  // Without the search it is still in the folder it was in, from its top.
  phone.search!.onChangeText('');
  await settle();
  expect(drawn('explorer-row-docs/one.ts')).toBe(true);
  expect(phone.list!.initialScrollIndex).toBeUndefined();
});

it('Explorer waits for the changes above its folder before it stands where it was left', async () => {
  const explorer = () => createElement(ExplorerTab, { panel: panel(), rootName: 'shop' });
  await show(explorer());
  await scrollTo(610);
  const { data, keyExtractor } = phone.list!;
  const left = keyExtractor(data[6], 6);
  await lookAway();
  // Long enough away that the phone let go of what it had read.
  Object.assign(phone, { reading: true, list: undefined });
  await show(explorer());
  expect(phone.list).toBeUndefined();
  phone.reading = false;
  await show(explorer());
  expect(phone.list).toMatchObject({ initialScrollIndex: { index: 6, viewOffset: -10 } });
  expect(phone.list!.keyExtractor(phone.list!.data[6], 6)).toBe(left);
});

const pageTab = (state: Partial<BrowserPanelState> = {}) => createElement(OwnCopyBrowserTab, { panel: panel({ currentUrl: 'https://docs.example.com/', ...state }) });
/** The page finishes loading at this address. */
const loadedAt = async (url: string) => {
  phone.page!.onNavigationStateChange({ url, canGoBack: false, canGoForward: false });
  phone.page!.onLoadEnd();
  await settle();
};

it('a page tab comes back to the page the person had gone on to, and Reload loads that one', async () => {
  await show(pageTab());
  expect(phone.page!.source.uri).toBe('https://docs.example.com/');
  await loadedAt('https://docs.example.com/');
  await loadedAt('https://docs.example.com/guide#setup');
  // Following a link is the page's own doing: nothing loads it again.
  expect(phone.page!.source.uri).toBe('https://docs.example.com/');
  await lookAway();
  await show(pageTab());
  expect(phone.page!.source.uri).toBe('https://docs.example.com/guide#setup');

  phone.menu.find(item => item.label === 'Reload')!.onPress();
  await settle();
  expect(phone.page!.source.uri).toBe('https://docs.example.com/guide#setup');
});

it('a page tab opens at its own address when that was changed, loaded anew by an agent or typed again, or when the page failed', async () => {
  const goOn = async () => { await loadedAt('https://docs.example.com/guide'); await lookAway(); };
  await show(pageTab());
  await goOn();
  await show(pageTab({ reopenedAt: '2026-12-23T10:00:00.000Z' }));
  expect(phone.page!.source.uri).toBe('https://docs.example.com/');
  await goOn();
  await show(pageTab({ currentUrl: 'https://example.com/other' }));
  expect(phone.page!.source.uri).toBe('https://example.com/other');

  await loadedAt('https://example.com/further');
  phone.go!('https://example.com/other');
  await settle();
  expect(phone.page!.source.uri).toBe('https://example.com/other');

  await loadedAt('https://example.com/further');
  phone.page!.onError({ nativeEvent: { description: 'No answer' } });
  await settle();
  phone.menu.find(item => item.label === 'Reload')!.onPress();
  await settle();
  expect(phone.page!.source.uri).toBe('https://example.com/other');
});

it('a page left on that now answers with an error gives way to the tab\'s own address, whose error shows', async () => {
  await show(pageTab());
  await loadedAt('https://docs.example.com/guide');
  await lookAway();
  await show(pageTab());
  phone.page!.onHttpError({ nativeEvent: { url: 'https://docs.example.com/guide', statusCode: 404 } });
  // The page view goes on to tell where it stands.
  await loadedAt('https://docs.example.com/guide');
  expect(phone.page!.source.uri).toBe('https://docs.example.com/');
  expect(drawn('browser-load-error')).toBe(false);
  phone.page!.onHttpError({ nativeEvent: { url: 'https://docs.example.com/', statusCode: 500 } });
  await settle();
  expect(drawn('browser-load-error')).toBe(true);
});

it('a page on the computer asks for Tailscale only when nothing answered', async () => {
  const src = 'https://studio-mac.tail1.ts.net:44301/';
  await show(pageTab({ currentUrl: src }));
  phone.page!.onHttpError({ nativeEvent: { url: src, statusCode: 500 } });
  await settle();
  expect([drawn('browser-load-error'), drawn('browser-tailscale')]).toEqual([true, false]);
  phone.menu.find(item => item.label === 'Reload')!.onPress();
  await settle();
  phone.page!.onError({ nativeEvent: { description: 'No answer' } });
  await settle();
  expect(drawn('browser-tailscale')).toBe(true);
});

it('a page stays as it is under the offline screen, and one that never loaded waits for the computer', async () => {
  await show(pageTab());
  await loadedAt('https://docs.example.com/');
  phone.presence = 'unreachable';
  await show(pageTab());
  expect(drawn('browser-offline')).toBe(true);
  phone.presence = 'connected';
  await show(pageTab());
  expect(phone.pagesMade).toBe(1);

  tabs += 1;
  await lookAway();
  phone.presence = 'unreachable';
  await show(pageTab());
  expect(phone.pagesMade).toBe(1);
  expect(drawn('browser-offline')).toBe(true);
});
