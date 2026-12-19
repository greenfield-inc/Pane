import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { CHAT_LINE_HEIGHT, MARKDOWN_LINES } from './chatLine';
import type { ChatRow } from './chatRows';
import { ChatRowView } from './ChatTabRows';

// Rendered without a native renderer: hooks hold their first value, and each
// React Native or app primitive stays an element whose props can be read.
type Styles = Record<string, { lineHeight?: number }>;
const library = vi.hoisted((): { styles: Styles } => ({ styles: {} }));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  memo: <T>(component: T) => component,
  useState: <T>(initial: T | (() => T)) => [initial instanceof Function ? initial() : initial, () => undefined],
  useEffect: () => undefined,
}));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Image: 'Image', Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'RNText', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('react-native-marked', () => ({ useMarkdown: (_text: string, options: { styles: Styles }) => { library.styles = options.styles; return []; } }));
vi.mock('expo-clipboard', () => ({ setStringAsync: () => Promise.resolve() }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', useTheme: () => ({ scheme: 'dark', uiScale: 1, colors: {}, chat: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', pressedOpacity: 0.6, Skeleton: 'Skeleton', Text: 'Text' }));
vi.mock('../links/LinkMenu', () => ({ MessageLongPress: 'MessageLongPress', SidewaysScroll: 'SidewaysScroll', useLinkRenderer: () => undefined }));
vi.mock('./fingerMoved', () => ({ fingerMoved: () => ({ moved: () => false, touch: {} }) }));
vi.mock('./messageMenu', () => ({ messageMenu: () => ({}) }));

type Element = ReactElement<{ children?: ReactNode; style?: { lineHeight?: number } }>;

/** Every primitive a row draws, its own components called. */
function drawn(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(drawn);
  if (!isValidElement<Element['props']>(node)) return [];
  if (node.type instanceof Function) return drawn(Reflect.apply(node.type, undefined, [node.props]));
  return [node, ...drawn(node.props.children)];
}
const row = (value: ChatRow) => drawn(createElement(ChatRowView, { row: value, actions: { onToggleTurn: () => undefined, onSelectText: () => undefined } }));

beforeEach(() => { library.styles = {}; });

it('draws your own message with the line height that keeps its last line', () => {
  const texts = row({ key: 'u', kind: 'user', message: { id: 'u', role: 'user', parts: [{ type: 'text', text: 'Hello' }] } }).filter(element => element.type === 'Text');
  expect(texts.map(text => text.props.style?.lineHeight)).toEqual([CHAT_LINE_HEIGHT]);
});

it('draws every part of a reply with the line height that keeps its last line', () => {
  row({ key: 'a', kind: 'text', text: 'Hello', copy: 'Hello' });
  expect(library.styles.text?.lineHeight).toBe(CHAT_LINE_HEIGHT);
  for (const [name, { lineHeight }] of Object.entries(MARKDOWN_LINES)) expect.soft(library.styles[name]?.lineHeight, name).toBe(lineHeight);
});
