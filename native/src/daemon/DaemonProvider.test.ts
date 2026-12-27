import type { ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { useOfflineDismissed } from '@/features/home/offlineDismissed';
import { miniReact } from '@/testing/miniReact';

/** The connection, turned by hand. */
const host = vi.hoisted(() => {
  const connection: { queryClient: object; turns: (state: { status: string }) => void; opens: () => Promise<void> } = {
    queryClient: {}, turns: () => undefined, opens: () => Promise.resolve(),
  };
  return connection;
});

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) } }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => host.queryClient }));
vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: async () => null, setItem: async () => undefined } }));
vi.mock('./createClient', () => ({
  createDaemonClient: () => ({
    getState: () => ({ status: 'local' }),
    onStatus: (listener: (state: { status: string }) => void) => { host.turns = listener; return () => undefined; },
    onRestore: (listener: () => Promise<void>) => { host.opens = listener; return () => undefined; },
    onEvent: () => () => undefined,
    connect: () => Promise.resolve(),
  }),
  streamingFetch: () => Promise.reject(new Error('no direct route here')),
}));
vi.mock('./direct/directRoute', () => ({ startDirectRoute: () => undefined }));
vi.mock('./restoreLists', () => ({ readListsAgain: () => Promise.resolve() }));
vi.mock('@/features/hosts/SharedCredentialSync', () => ({ requestSharedCredentialSync: () => undefined }));
vi.mock('@/auth/hostsStore', () => ({ useHostsStore: { getState: () => ({ profiles: [] }) } }));
vi.mock('@/features/notifications/usePushSetup', () => ({ AFTER_RETURN_MS: 0, requestPushRegistration: () => undefined }));
vi.mock('@/features/perf/perfMarks', () => ({ connectionMark: () => undefined, markNextFrame: () => undefined, startJourney: () => undefined }));

const { DaemonProvider } = await import('./DaemonProvider');

afterEach(() => { vi.useRealTimers(); });

it('vouches for no list before the live connection opens, nor from a drop until it opens again', async () => {
  vi.useFakeTimers({ now: 5_000 });
  // SAFETY: the provider reads only these fields.
  const profile = { id: 'mbp', baseUrl: 'http://mbp.test', token: 't' } as RemotePaneConnectionProfile;
  const box = miniReact.create();
  const listsSince = () => {
    // SAFETY: the provider draws its context, whose value holds it.
    const drawn = miniReact.render(box, () => DaemonProvider({ profile, children: null })) as ReactElement<{ value: { listsSince: number } }>;
    return drawn.props.value.listsSince;
  };
  const turnsTo = (...statuses: string[]) => statuses.forEach(status => host.turns({ status }));

  expect(listsSince()).toBe(Infinity);
  turnsTo('connecting', 'restoring');
  expect(listsSince()).toBe(Infinity);
  await host.opens();
  turnsTo('connected');
  expect(listsSince()).toBe(5_000);

  vi.setSystemTime(9_000);
  turnsTo('reconnecting');
  expect(listsSince()).toBe(Infinity);
  turnsTo('restoring');
  await host.opens();
  expect(listsSince()).toBe(9_000);
  // Lost again before it settled.
  turnsTo('reconnecting');
  expect(listsSince()).toBe(Infinity);
});

it('ends a dismissed offline note once the computer connects, not while it tries', async () => {
  // SAFETY: the provider reads only these fields.
  const profile = { id: 'laptop', baseUrl: 'http://laptop.test', token: 't' } as RemotePaneConnectionProfile;
  miniReact.render(miniReact.create(), () => DaemonProvider({ profile, children: null }));
  useOfflineDismissed.getState().dismiss(['laptop']);
  host.turns({ status: 'connecting' });
  host.turns({ status: 'reconnecting' });
  await Promise.resolve();
  expect(useOfflineDismissed.getState().ids).toEqual(['laptop']);
  host.turns({ status: 'connected' });
  await vi.waitFor(() => expect(useOfflineDismissed.getState().ids).toEqual([]));
});
