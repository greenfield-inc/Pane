import { expect, it, vi } from 'vitest';

import { readOnlyToken } from '@shared/types/accessLevel';

const state = vi.hoisted(() => ({
  profiles: [] as { label: string; id: string; token: string }[],
  calls: [] as string[],
  readTimeouts: [] as Array<number | undefined>,
  revokeCalls: [] as Array<{ signal?: AbortSignal; timeoutMs?: number }>,
  stallRevoke: false,
}));
vi.mock('react-native', () => ({ AppState: {} }));
vi.mock('expo-notifications', () => ({}));
vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: () => Promise.resolve(null), setItem: () => Promise.resolve() } }));
vi.mock('@/auth/hostsStore', () => ({ useHostsStore: { getState: () => ({ profiles: state.profiles }) } }));
vi.mock('@/features/demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('./device', () => ({
  devicePush: { platform: 'ios', getPermission: async () => 'granted', requestPermission: async () => 'granted', getDeviceToken: async () => 'apns', getInstallationId: async () => 'install', wantsSilentUpdates: async () => false },
  getInstallationId: async () => 'install',
  isLastToken: () => false,
}));
vi.mock('@/daemon/createClient', () => ({
  createDaemonClient: (profile: { label: string }) => ({
    ...profile,
    invoke: async (_channel: string, _args: unknown[], options?: { timeoutMs?: number; signal?: AbortSignal }) => {
      state.revokeCalls.push({ signal: options?.signal, timeoutMs: options?.timeoutMs });
      if (!state.stallRevoke) return undefined;
      return new Promise<void>((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
      });
    },
  }),
}));
vi.mock('@/daemon', () => ({
  invokeChannel: async (client: { label: string }, channel: string) => {
    state.calls.push(`${client.label} ${channel}`);
    return { platform: 'ios', registration: 'registered', provider: 'ready', code: 'PUSH_READY', message: '', needsInputEnabled: true, completedEnabled: true };
  },
  readChannel: async (client: { label: string }, channel: string, _args?: unknown[], timeoutMs?: number) => {
    state.calls.push(`${client.label} read:${channel}`);
    state.readTimeouts.push(timeoutMs);
    return { platform: 'ios', registration: 'registered', provider: 'ready', code: 'PUSH_READY', message: '', needsInputEnabled: true, completedEnabled: true };
  },
}));

const { requestPushRegistration, signOutPush } = await import('./usePushSetup');

it('registers for alerts with every saved computer except a read-only one, using bounded readChannel for push-status', async () => {
  state.profiles = [{ id: 'studio', label: 'studio', token: 't' }, { id: 'tyler', label: 'tyler', token: readOnlyToken('a') }];
  requestPushRegistration(0);
  await vi.waitFor(() => expect(state.calls).toContain('studio mobile:push-register'));
  expect(state.calls).toContain('studio read:mobile:push-status');
  expect(state.readTimeouts).toContain(8_000);
  expect(state.calls.filter(call => call.startsWith('tyler'))).toEqual([]);
});

it('aborts a stalled mobile:push-revoke call and clears its timer on signOutPush', async () => {
  vi.useFakeTimers();
  try {
    state.stallRevoke = true;
    state.revokeCalls.length = 0;
    const removed = vi.fn();
    const pending = signOutPush(
      { id: 'studio', label: 'studio', baseUrl: 'https://studio.example', token: 't', transport: 'http+sse' },
      removed,
    );
    await vi.advanceTimersByTimeAsync(3_000);
    await pending;
    expect(removed).toHaveBeenCalledTimes(1);
    expect(state.revokeCalls).toHaveLength(1);
    expect(state.revokeCalls[0]?.timeoutMs).toBe(3_000);
    expect(state.revokeCalls[0]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    state.stallRevoke = false;
    vi.useRealTimers();
  }
});
