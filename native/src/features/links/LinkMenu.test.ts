import { createRequire } from 'node:module';

import { expect, it, vi } from 'vitest';

import { forgetScreen, rememberScreen } from '@/features/app/reopenScreen';
import { miniReact, textOf } from '@/testing/miniReact';

import type { LinkPlace } from './LinkPane';

const opened = vi.hoisted(() => [] as string[]);
const phone = vi.hoisted(() => ({ readOnly: false, did: [] as unknown[] }));
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({
  Dimensions: { get: () => ({ width: 390 }) }, Image: 'Image', Linking: { openURL: (url: string) => { opened.push(url); return Promise.resolve(); } }, Platform: { OS: 'ios', select: (by: { ios?: unknown }) => by.ios },
  StyleSheet: { create: <T>(styles: T) => styles }, Text: 'Text', TouchableHighlight: 'TouchableHighlight', View: 'View',
}));
vi.mock('react-native-svg', () => ({}));
vi.mock('react-native-reanimated-table', () => ({}));
vi.mock('@jsamr/react-native-li', () => ({}));
vi.mock('@jsamr/counter-style/presets/decimal', () => ({}));
vi.mock('@jsamr/counter-style/presets/disc', () => ({}));
vi.mock('react-native-marked', async () => ({ Renderer: (await vi.importActual<{ default: unknown }>('react-native-marked/src/lib/Renderer')).default }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('expo-linking', () => ({}));
vi.mock('expo-router', () => ({ router: { push: (to: { params: unknown }) => phone.did.push(['go', to.params]), dismissTo: (to: { params: unknown }) => phone.did.push(['back', to.params]) } }));
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ profile: { label: 'Studio' } }), useReadOnlyHost: () => phone.readOnly,
  useInvokeMutation: () => ({ mutate: ([request]: [{ paneId: string; url: string }], { onSuccess }: { onSuccess: (tab: object) => void }) => {
    phone.did.push(['open', request.paneId, request.url]);
    onSuccess({ paneId: request.paneId, panelId: 'tab-1' });
  } }),
}));
vi.mock('@/features/approvals/ApprovalMentions', () => ({ ApprovalMentions: { value: null } }));
vi.mock('@/features/share/share', () => ({}));
vi.mock('@/theme', () => ({ useTheme: () => ({ uiScale: 1, colors: {} }) }));
vi.mock('@/ui', () => ({ SelectableText: 'SelectableText', toastFailure: (_title: string, why: string) => phone.did.push(['why', why]) }));

const { useLinkRenderer } = await import('./LinkMenu');
const { LinkPane } = await import('./LinkPane');
const { default: Parser } = await vi.importActual<{ default: new (options: object) => { parse(tokens: unknown): unknown[] } }>('react-native-marked/src/lib/Parser');
// SAFETY: the library's own copy of its parser, which the app doesn't depend on itself.
const { lexer } = createRequire(createRequire(import.meta.url).resolve('react-native-marked/package.json'))('marked') as { lexer(text: string): unknown };

interface Node { type?: unknown; props?: Record<string, unknown> }
/** Every element of a document, pictures (the library's own components) included but not drawn. */
function elements(text: string, linked: boolean): Node[] {
  const renderer = miniReact.render(miniReact.create(), () => useLinkRenderer(undefined, { linked }));
  const found: Node[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    // SAFETY: only objects get here, read as elements.
    const element = node as Node | null;
    if (typeof node !== 'object' || !element?.props) return;
    found.push(element);
    walk(element.props.children);
  };
  walk(new Parser({ styles: {}, renderer }).parse(lexer(text)));
  return found;
}
const pictures = (found: Node[]) => found.flatMap(({ props }) => props?.uri ?? []);
const press = (found: Node[]) => {
  opened.length = 0;
  // SAFETY: a link's onPress takes nothing here.
  for (const { props } of found) (props?.onPress as (() => void) | undefined)?.();
  return [...opened];
};

const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';
const PAGE = `![Chart](https://tracker.example/p.png) and ![Map](map.svg)

[![Badge](https://tracker.example/b.png)](https://example.com/build)

[![Run](https://tracker.example/r.png)](shortcuts://run)

![Dot](${PIXEL})

[run](shortcuts://run-shortcut?name=x), [call](tel:1), [next](other.md) and [site](https://example.com)`;

it('draws no picture from the network in a linked document, and opens only web links', () => {
  const found = elements(PAGE, true);
  expect(pictures(found)).toEqual([PIXEL]);
  expect(press(found)).toEqual(['https://example.com/build', 'https://example.com']);
  const words = found.map(node => textOf(node as never)).join(' ');
  for (const word of ['Chart', 'Map', 'Badge', 'run', 'next']) expect(words).toContain(word);
});

it('leaves a Pane’s own Markdown as it was', () => {
  const found = elements(PAGE, false);
  expect(pictures(found)).toHaveLength(5);
  expect(press(found)).toContain('tel:1');
});

it('opens a page on the computer in the Pane its link sits in, or says why it can’t, and never hands it to the phone', () => {
  const tap = (place: LinkPlace | undefined, readOnly = false) => {
    Object.assign(phone, { readOnly, did: [] });
    // SAFETY: miniReact reads a context's value off the context itself.
    (LinkPane as unknown as { value: LinkPlace | undefined }).value = place;
    expect(press(elements('[app](http://localhost:5173/a)', false))).toEqual([]);
    expect(press(elements('[![shot](https://example.com/s.png)](http://127.0.0.1:3000/)', false))).toEqual([]);
    return phone.did;
  };
  expect(tap({ paneId: 'p1', follows: true })).toEqual([['open', 'p1', 'http://localhost:5173/a'], ['open', 'p1', 'http://127.0.0.1:3000/']]);
  // Off that Pane's screen the phone goes to the tab.
  expect(tap({ paneId: 'p1' })).toContainEqual(['go', { paneId: 'p1', panelId: 'tab-1' }]);
  // Its chat is open under this screen: a second copy would overwrite its unsent text.
  rememberScreen('host-1', { routes: [{ name: 'index' }, { name: 'pane/[paneId]/index', params: { paneId: 'p1' } }, { name: 'viewer' }] });
  expect(tap({ paneId: 'p1' })).toContainEqual(['back', { paneId: 'p1', panelId: 'tab-1' }]);
  forgetScreen();
  const refused = (why: string) => [['why', expect.stringContaining(why)], ['why', expect.stringContaining(why)]];
  expect(tap(undefined)).toEqual(refused('isn’t in one'));
  expect(tap({ elsewhere: 'Mini' })).toEqual(refused('Connect this phone to Mini'));
  expect(tap({ paneId: 'p1' }, true)).toEqual(refused('can only view Studio'));
});
