import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { useMarkdown } from 'react-native-marked';
import { describe, expect, it, vi } from 'vitest';

import { useLinkRenderer } from './LinkMenu';

// Rendered without a native renderer: hooks run once, and each React Native or app primitive
// stays an element whose type and props can be read.
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  use: () => undefined,
  useMemo: <T>(make: () => T) => make(),
}));
vi.mock('react-native', () => ({
  Text: 'Text', View: 'View', ScrollView: 'ScrollView', TouchableHighlight: 'TouchableHighlight', Image: 'Image',
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
  StyleSheet: { create: <T>(styles: T) => styles, flatten: <T>(style: T) => style },
  Linking: { openURL: () => Promise.resolve() },
}));
vi.mock('react-native-svg', () => ({ SvgFromXml: 'SvgFromXml' }));
vi.mock('react-native-reanimated-table', () => ({ Cell: 'Cell', Table: 'Table', TableWrapper: 'TableWrapper' }));
vi.mock('@jsamr/react-native-li', () => ({ MarkedListItem: 'MarkedListItem', useMarkedList: () => ({}) }));
vi.mock('expo-clipboard', () => ({ setStringAsync: () => Promise.resolve() }));
vi.mock('expo-linking', () => ({ openURL: () => Promise.resolve() }));
vi.mock('expo-router', () => ({ router: {} }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { label: 'Studio' } }), useInvokeMutation: () => ({ mutate: () => undefined }), useReadOnlyHost: () => false }));
vi.mock('@/features/approvals/ApprovalMentions', () => ({ ApprovalMentions: {} }));
vi.mock('@/features/share/share', () => ({ shareText: () => undefined }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: { accentText: 'blue' } }) }));
vi.mock('@/ui', () => ({ SelectableText: 'SelectableText', showActionMenu: (menu: unknown) => menus.push(menu), toastFailure: () => undefined }));

const { menus } = vi.hoisted(() => ({ menus: [] as unknown[] }));

interface Props { children?: ReactNode; onPress?: () => void; onLongPress?: () => void; li?: ReactNode[]; header?: ReactNode[]; rows?: ReactNode[] }

/** Every element in a drawn tree, parents first; a list's items and a table's cells ride in props of their own. */
function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Props>(node)) return [];
  return [node, ...elements(node.props.children), ...elements(node.props.li), ...elements(node.props.header), ...elements(node.props.rows)];
}

/** The words an element draws. */
function words(node: ReactNode): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(words).join('');
  return isValidElement<Props>(node) ? words(node.props.children) : '';
}

const draw = (markdown: string) => elements(useMarkdown(markdown, { renderer: useLinkRenderer() }));

describe('Markdown drawn with the link renderer', () => {
  it('draws every piece of text so the person can select part of it', () => {
    const drawn = draw([
      '# A heading',
      'Plain words, **bold**, *italic*, ~~struck~~, `inline_code()` and [a link](https://example.com).',
      '- a list item with **bold**',
      '| Column |\n| --- |\n| a cell |',
      '```\nfenced_code()\n```',
    ].join('\n\n'));
    const types = new Set(drawn.filter(element => words(element.props.children) !== '' && typeof element.props.children === 'string').map(element => element.type));
    expect([...types]).toEqual(['SelectableText']);
    for (const text of ['A heading', 'bold', 'italic', 'struck', 'inline_code()', 'a link', 'a cell', 'fenced_code()']) {
      expect(drawn.some(element => element.type === 'SelectableText' && words(element) === text), text).toBe(true);
    }
  });

  it('draws React Native text, copied a block at a time, when selection is off', () => {
    const drawn = elements(useMarkdown('Plain words and [a link](https://example.com).\n\n```\nfenced_code()\n```', { renderer: useLinkRenderer(undefined, { selectable: false }) }));
    expect(drawn.some(element => element.type === 'SelectableText')).toBe(false);
    for (const text of ['a link', 'fenced_code()']) expect(drawn.some(element => element.type === 'Text' && words(element) === text), text).toBe(true);
  });

  it('keeps a link opening on a tap and offering its menu on a long press', () => {
    menus.length = 0;
    const link = draw('See [the docs](https://example.com/docs).').find(element => words(element) === 'the docs');
    expect(link?.type).toBe('SelectableText');
    expect(link?.props.onPress).toBeTypeOf('function');
    link?.props.onLongPress?.();
    expect(menus).toHaveLength(1);
    expect(menus[0]).toMatchObject({ title: 'https://example.com/docs' });
  });
});
