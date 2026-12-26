import { createElement, type ReactElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { readOnlyToken } from '@shared/types/accessLevel';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { miniReact, textOf, type Drawn } from '@/testing/miniReact';

const ID = '6cphy4hwgmwpp4nl';
const LINK = `https://runpane.net/pair#s=secret&c=${ID}&n=Tyler`;
const phone = vi.hoisted(() => ({ profiles: [] as object[], preview: null as object | null, paired: [] as object[] }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Alert: {}, AppState: { addEventListener: () => ({ remove: () => undefined }) }, Linking: {}, View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
vi.mock('expo-camera', () => ({ CameraView: 'CameraView', useCameraPermissions: () => [{ status: 'granted', granted: true }, undefined, async () => undefined] }));
vi.mock('expo-haptics', () => ({}));
vi.mock('expo-router', () => ({ router: {} }));
vi.mock('@tanstack/react-query', () => ({ useMutation: () => ({ mutate: (input: object) => phone.paired.push(input), reset: () => undefined, isPending: false, error: null }) }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {}, radius: {} }) }));
vi.mock('@/ui', () => ({ Button: 'Button', EmptyState: 'EmptyState', ListRow: 'ListRow', ListSection: 'ListSection', Screen: 'Screen', Text: 'Text' }));
vi.mock('@/features/app/goBack', () => ({ goBack: () => undefined }));
vi.mock('@/features/hosts/ReadOnlyChip', () => ({ ReadOnlyChip: 'ReadOnlyChip' }));
vi.mock('@/auth/pairing', () => ({}));
vi.mock('@/auth/relayPairing', () => ({}));
vi.mock('@/auth/hostsStore', () => {
  const store = { get profiles() { return phone.profiles; } };
  return { useHostsStore: Object.assign((select: (value: typeof store) => unknown) => select(store), { getState: () => store }) };
});
vi.mock('@/daemon/createClient', () => ({
  streamingFetch: async () => (phone.preview ? Response.json(phone.preview) : new Response('no such page', { status: 404 })),
}));

const { PairingCamera } = await import('./PairingCamera');
const { RelayPairPrompt } = await import('./RelayPairPrompt');

type Props = Record<string, unknown> & { children?: Drawn | Drawn[] };
const list = (node: unknown): Drawn[] => (Array.isArray(node) ? node.flatMap(list) : typeof node === 'object' && node !== null && 'props' in node ? [node as Drawn, ...list((node as ReactElement<Props>).props.children)] : []);
/** One screen kept across redraws, so what it learned shows. */
const screen = <P extends object>(component: (props: P) => unknown, props: P) => {
  const box = miniReact.create();
  return () => list(miniReact.render(box, () => component(props)));
};
const button = (drawn: Drawn[], testID: string) => drawn.find(element => element.props.testID === testID);

/** Scans `code` with the camera, then lets the prompt it opens read the link. */
async function scan(code: string) {
  const camera = screen(PairingCamera, { caption: '', actions: null });
  const view = camera().find(element => element.type === 'CameraView' as never);
  (view?.props.onBarcodeScanned as (result: { data: string }) => void)({ data: code });
  const opened = camera().find(element => element.type === RelayPairPrompt as never);
  if (!opened) return { camera, prompt: null };
  const prompt = screen(RelayPairPrompt, opened.props as unknown as Parameters<typeof RelayPairPrompt>[0]);
  prompt();
  await vi.waitFor(() => { if (button(prompt(), 'relay-pair-checking')) throw new Error('still reading the link'); });
  return { camera, prompt };
}

const saved = (id: string, access?: 'read') => ({ id: `relay:${id}`, label: id, baseUrl: `https://${id}.runpane.net`, token: access ? readOnlyToken(id) : id, transport: 'http+sse', relay: { computerId: id, fingerprint: 'fp' } }) satisfies RemotePaneConnectionProfile;
const preview = (access?: 'read') => ({ ok: true, group: [{ id: ID, name: 'Tyler' }], ...(access ? { access } : {}) });

beforeEach(() => Object.assign(phone, { profiles: [], preview: preview(), paired: [] }));

it('asks before a scanned code links this phone’s computers with someone else’s', async () => {
  phone.profiles = [saved('studio')];
  const { camera, prompt } = await scan(LINK);
  expect(phone.paired).toEqual([]);
  expect(textOf(button(prompt!(), 'relay-pair-join') as ReactElement)).toContain('Link this phone with Tyler');

  (button(prompt!(), 'relay-pair-cancel')?.props.onPress as () => void)();
  expect(camera().some(element => element.type === 'CameraView' as never)).toBe(true);
  expect(phone.paired).toEqual([]);
});

it('asks before a scanned code connects through another relay', async () => {
  const { prompt } = await scan(LINK.replace('runpane.net', 'relay.test'));
  expect(prompt!().some(element => (element.props as { domain?: string }).domain === 'relay.test')).toBe(true);
  expect(phone.paired).toEqual([]);
});

it('waits for a tap when the computer didn’t say what its code gives', async () => {
  phone.preview = null;
  const { prompt } = await scan(LINK);
  expect(phone.paired).toEqual([]);
  expect(textOf(button(prompt!(), 'relay-pair') as ReactElement)).toContain('It may be Read only');
  (button(prompt!(), 'relay-pair-confirm')?.props.onPress as () => void)();
  expect(phone.paired).toEqual([{ code: LINK, preview: null }]);
});

it('pairs a phone with no computers at once, and a connection code without a prompt', async () => {
  await scan(LINK);
  expect(phone.paired).toEqual([{ code: LINK, preview: { group: [{ id: ID, name: 'Tyler' }] } }]);
  phone.paired = [];
  expect((await scan('pane-remote://abc')).prompt).toBeNull();
  expect(phone.paired).toEqual([{ code: 'pane-remote://abc' }]);
});
