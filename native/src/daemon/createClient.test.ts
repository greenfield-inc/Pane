import { afterEach, expect, it, vi } from 'vitest';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

const asked = vi.hoisted(() => [] as { path: string; terminalOutput: string | null }[]);

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-constants', () => ({ default: { deviceName: 'Phone' } }));
vi.mock('expo/fetch', () => ({ fetch: vi.fn() }));
vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: () => Promise.resolve('runtime-1'), setItem: () => Promise.resolve() } }));
vi.mock('@/features/demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('@/features/perf/perfFetch', () => ({ perfFetch: vi.fn() }));
vi.mock('@/features/perf/perfMarks', () => ({ PERF_BUILD: false }));
vi.mock('./direct/directRoute', () => ({ routedFetch: vi.fn() }));
vi.mock('./direct/sameNetwork', () => ({
  sameNetworkFetch: () => async (url: string, init?: RequestInit) => {
    asked.push({ path: new URL(url).pathname, terminalOutput: new Headers(init?.headers).get('X-Pane-Terminal-Output') });
    return Response.json({ ok: true });
  },
}));

import { createDaemonClient } from './createClient';

const profile: RemotePaneConnectionProfile = { id: 'studio', label: 'Studio Mac', baseUrl: 'https://studio.example', token: 't', transport: 'http+sse' };

afterEach(() => { asked.length = 0; });

it('asks a computer for the output of only the terminals this app shows', async () => {
  const client = createDaemonClient(profile);
  void client.connect().catch(() => {});
  await vi.waitFor(() => expect(asked.some(request => request.path === '/events')).toBe(true));
  client.disconnect();
  expect(asked.find(request => request.path === '/events')?.terminalOutput).toBe('shown');
});
