import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { CHAT_LINE_HEIGHT, MARKDOWN_LINES } from './chatLine';
import type { ChatRow } from './chatRows';
import { ChatRowView, type ChatRowActions } from './ChatTabRows';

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
vi.mock('../approvals/CommentFiles', () => ({ CommentFiles: 'CommentFiles' }));
vi.mock('./fingerMoved', () => ({ fingerMoved: () => ({ moved: () => false, touch: {} }) }));
vi.mock('./messageMenu', () => ({ messageMenu: () => ({ accessibility: { accessibilityActions: [] } }) }));

type Element = ReactElement<{ children?: ReactNode; style?: { lineHeight?: number }; testID?: string; source?: { uri: string }; onPress?: () => void }>;

/** Every primitive a row draws, its own components called. */
function drawn(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(drawn);
  if (!isValidElement<Element['props']>(node)) return [];
  if (node.type instanceof Function) return drawn(Reflect.apply(node.type, undefined, [node.props]));
  return [node, ...drawn(node.props.children)];
}
const row = (value: ChatRow, actions?: Partial<ChatRowActions>) => drawn(createElement(ChatRowView, { row: value, actions: { onToggle: () => undefined, onSelectText: () => undefined, onOpenPicture: () => undefined, ...actions } }));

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

it.each([1, 2, 5])('shows %i pictures in their order, each opening the viewer at itself with the others beside it', count => {
  const data = Array.from({ length: count }, (_, index) => `picture${index}`);
  const opened: [string[], number][] = [];
  const elements = row({ key: 'u', kind: 'user', message: { id: 'u', role: 'user', parts: [{ type: 'text', text: 'Look' }, ...data.map(item => ({ type: 'content' as const, content: { type: 'image', mimeType: 'image/png', data: item } }))] } },
    { onOpenPicture: (pictures, at) => opened.push([pictures.map(picture => picture.data), at]) });
  expect(elements.filter(element => element.type === 'Image').map(element => element.props.source?.uri)).toEqual(data.map(item => `data:image/png;base64,${item}`));
  for (const element of elements) if (element.props.testID?.startsWith('chat-picture-')) element.props.onPress?.();
  expect(opened).toEqual(data.map((_, index) => [data, index]));
});

it('opens the approval a line is about, and shows its words whole', () => {
  const opened: string[] = [];
  const said = { lead: 'You commented on', title: 'Order the chairs?', words: 'One\n\nTwo', itemId: 'n1' };
  const elements = row({ key: 'p', kind: 'pane', text: 'comment: …', said }, { onOpenApproval: id => opened.push(id) });
  elements.find(element => element.props.testID === 'chat-approval-said')?.props.onPress?.();
  expect(opened).toEqual(['n1']);
  expect(elements.map(element => element.props.children)).toContain('One\n\nTwo');
});

it('takes the files off your words on an approval and shows them as chips', () => {
  const path = '/home/mara/.pane/files/pane-1_1766850000000_ab12cd/header.png';
  const elements = row({ key: 'p', kind: 'pane', text: 'comment: …', said: { lead: 'You commented on', title: 'Which header?', words: `Like this\n${path}`, itemId: 'n1' } });
  expect(elements.map(element => element.props.children)).toContain('Like this');
  expect(elements.find(element => element.type === 'CommentFiles')?.props).toEqual({ approval: 'n1', files: [{ path, name: 'header.png', image: true }] });
});
