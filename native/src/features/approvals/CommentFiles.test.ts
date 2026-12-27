import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { splitAttached } from '@shared/attachedFiles';
import { RemoteRequestError } from '@shared/remoteClient';

import { miniReact } from '@/testing/miniReact';

const host = vi.hoisted((): { reads: Record<string, { data?: unknown; error?: Error }>; asked: string[] } => ({ reads: {}, asked: [] }));
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), useState: (await import('@/testing/miniReact')).miniReact.hooks.useState }));
vi.mock('react-native', () => ({ Image: 'Image', Pressable: 'Pressable', View: 'View', StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 } }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ getQueryData: (key: unknown[]) => host.reads[String(key[3])]?.data }) }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'studio-mac' } }) }));
vi.mock('@/daemon/machines', () => ({ useMachineQuery: (_machine: unknown, _channel: string, [, path]: string[], { enabled }: { enabled: boolean }) => {
  if (enabled) host.asked.push(path);
  const { data, error = null } = enabled ? host.reads[path] ?? {} : {};
  return { data, error, isError: error !== null };
} }));
vi.mock('@/features/pages/PictureViewer', () => ({ PictureViewer: 'PictureViewer' }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', pressedOpacity: () => 1, Text: 'Text' }));

const { CommentFiles } = await import('./CommentFiles');

type Element = ReactElement<{ children?: ReactNode; testID?: string; accessibilityLabel?: string; disabled?: boolean; onPress?: () => void; ios?: string; source?: unknown; open?: number | null; pictures?: unknown }>;
function drawn(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(drawn);
  if (!isValidElement<Element['props']>(node)) return [];
  if (node.type instanceof Function) return drawn(Reflect.apply(node.type, undefined, [node.props]));
  return [node, ...drawn(node.props.children)];
}
const sent = (name: string) => `/home/mara/.pane/files/pane-1_1766850000000_ab12cd/${name}`;
const image = (data: string) => ({ data: { kind: 'image', dataUrl: `data:image/png;base64,${data}` } });
/** The chips of these files; draw() again after a tap. */
function show(names: string[], approval: string | undefined = 'n1') {
  const box = miniReact.create();
  const files = splitAttached(names.map(sent).join('\n')).files;
  const draw = () => drawn(miniReact.render(box, () => CommentFiles({ approval, files })));
  return { draw, chips: () => draw().filter(element => element.props.testID === 'comment-file').map(({ props }) => props), viewer: () => draw().find(element => element.type === 'PictureViewer')?.props };
}
beforeEach(() => { Object.assign(host, { reads: {}, asked: [] }); });

it('opens a comment’s pictures at the one tapped, and has nothing to open other files with', () => {
  host.reads = { [sent('a.png')]: image('AAAA'), [sent('b.png')]: { data: { kind: 'large' } }, [sent('gone.png')]: { data: { kind: 'missing', message: 'gone', deleted: true } } };
  const shown = show(['a.png', 'gone.png', 'brief.pdf', 'b.png']);
  expect(shown.chips().map(chip => [chip.accessibilityLabel, chip.disabled])).toEqual([['a.png', false], ['gone.png, Deleted', true], ['brief.pdf', true], ['b.png', false]]);
  expect(shown.viewer()).toMatchObject({ open: null });
  shown.chips()[3].onPress?.();
  expect(shown.viewer()).toMatchObject({ open: 1, source: { approval: 'n1' }, pictures: [
    { src: 'data:image/png;base64,AAAA', label: 'a.png', file: sent('a.png') }, { src: '', label: 'b.png', file: sent('b.png') },
  ] });
});

it('says its computer is offline, and nothing for an older one that doesn’t know the read', () => {
  host.reads = { [sent('a.png')]: { error: new Error('No answer') }, [sent('b.png')]: { error: new RemoteRequestError('Unknown command', 404, 'ERR_UNKNOWN_CHANNEL') } };
  expect(show(['a.png', 'b.png']).chips().map(chip => [chip.accessibilityLabel, chip.disabled])).toEqual([['a.png, studio-mac is offline', true], ['b.png', true]]);
});

it('asks for no picture while the comment is on its way', () => {
  const files = splitAttached(sent('a.png')).files;
  const chips = drawn(miniReact.render(miniReact.create(), () => CommentFiles({ files }))).filter(element => element.props.testID === 'comment-file');
  expect(chips.map(({ props }) => [props.accessibilityLabel, props.disabled])).toEqual([['a.png', true]]);
  expect(host.asked).toEqual([]);
});
