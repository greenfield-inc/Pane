import { createRequire } from 'node:module';

import { expect, it, vi } from 'vitest';

import { miniReact, textOf } from '@/testing/miniReact';

const opened = vi.hoisted(() => [] as string[]);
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
vi.mock('@/daemon', () => ({ useInvokeMutation: () => ({}), useReadOnlyHost: () => false }));
vi.mock('@/features/approvals/ApprovalMentions', () => ({ ApprovalMentions: { value: null } }));
vi.mock('@/features/share/share', () => ({}));
vi.mock('@/theme', () => ({ useTheme: () => ({ uiScale: 1, colors: {} }) }));
vi.mock('@/ui', () => ({ SelectableText: 'SelectableText' }));

const { useLinkRenderer } = await import('./LinkMenu');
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
