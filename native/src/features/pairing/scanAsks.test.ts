import type { ReactElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { readOnlyToken } from '@shared/types/accessLevel';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { miniReact, textOf, type Drawn } from '@/testing/miniReact';

const ID = '6cphy4hwgmwpp4nl';
const LINK = `https://runpane.net/pair#s=secret&c=${ID}&n=Tyler`;
const phone = vi.hoisted(() => ({ profiles: [] as object[], preview: null as object | null, paired: [] as object[] }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Switch: 'Switch', Alert: {}, AppState: { addEventListener: () => ({ remove: () => undefined }) }, Linking: {}, View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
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
vi.mock('@/daemon/direct/checkedAddress', () => ({
  pairingFetch: () => async () => (phone.preview ? Response.json(phone.preview) : new Response('no such page', { status: 404 })),
}));

const { PairingCamera } = await import('./PairingCamera');
const { RelayPairPrompt } = await import('./RelayPairPrompt');

type Props = Record<string, unknown> & { children?: Drawn | Drawn[] };
const list = (node: unknown): Drawn[] => (Array.isArray(node) ? node.flatMap(list) : typeof node === 'object' && node !== null && 'props' in node ? [node as Drawn, ...list((node as ReactElement<Props>).props.children), ...list((node as Drawn).props.trailing)] : []);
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
  expect(textOf(button(prompt!(), 'relay-pair-join') as ReactElement)).toContain('Pair with Tyler');

  (button(prompt!(), 'relay-pair-cancel')?.props.onPress as () => void)();
  expect(camera().some(element => element.type === 'CameraView' as never)).toBe(true);
  expect(phone.paired).toEqual([]);
});

it('ignores the next frames after Cancel, then accepts the same code on the same camera', async () => {
  const { camera, prompt } = await scan(LINK);
  const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
  try {
    (button(prompt!(), 'relay-pair-cancel')?.props.onPress as () => void)();
    const view = camera().find(element => element.type === 'CameraView' as never);
    const read = view?.props.onBarcodeScanned as (result: { data: string }) => void;
    read({ data: LINK });
    expect(camera().some(element => element.type === 'CameraView' as never)).toBe(true);
    now.mockReturnValue(13_000);
    read({ data: LINK });
    expect(camera().find(element => element.type === RelayPairPrompt as never)?.props.code).toBe(LINK);
    expect(phone.paired).toEqual([]);
  } finally {
    now.mockRestore();
  }
});

it('asks before a scanned code connects through another relay', async () => {
  const { prompt } = await scan(LINK.replace('runpane.net', 'relay.test'));
  expect(textOf(button(prompt!(), 'relay-pair-domain'))).toContain('relay.test');
  expect(phone.paired).toEqual([]);
});

it('waits for a tap when the computer didn’t say what its code gives', async () => {
  phone.preview = null;
  const { prompt } = await scan(LINK);
  expect(phone.paired).toEqual([]);
  expect(textOf(button(prompt!(), 'relay-pair') as ReactElement)).toContain('It may be Read only');
  (button(prompt!(), 'relay-pair-confirm')?.props.onPress as () => void)();
  expect(phone.paired).toEqual([{ code: LINK, preview: null, isPersonal: true }]);
});

it.each([LINK, 'pane-remote://abc'])('waits on a new phone and lets the person opt out before pairing', async code => {
  const { prompt } = await scan(code);
  expect(phone.paired).toEqual([]);
  const toggle = button(prompt!(), 'pair-personal');
  expect(toggle?.props.value).toBe(true);
  (toggle?.props.onValueChange as (value: boolean) => void)(false);
  (button(prompt!(), 'relay-pair-confirm')?.props.onPress as () => void)();
  expect(phone.paired).toMatchObject([{ code, isPersonal: false }]);
});

it('offers no key sharing for a read-only link', async () => {
  phone.preview = preview('read');
  const { prompt } = await scan(LINK);
  expect(button(prompt!(), 'pair-personal')).toBeUndefined();
  expect(button(prompt!(), 'relay-pair-confirm')?.props.title).toBe('Pair Read only');
  expect(phone.paired).toEqual([]);
});
