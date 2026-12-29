import { afterEach, expect, it, vi } from 'vitest';

import { readOnlyToken } from '@shared/types/accessLevel';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { addHosts } from '@/auth/hosts';

const state = vi.hoisted(() => ({ profiles: [] as { label: string; id: string; token: string; relay?: { computerId: string } }[], calls: [] as string[] }));
vi.mock('react-native', () => ({ AppState: {} }));
vi.mock('@/auth/hostsStore', () => ({ useHostsStore: { getState: () => ({ profiles: state.profiles }) } }));
vi.mock('@/features/notifications/usePushSetup', () => ({ requestPushRegistration: () => undefined }));
vi.mock('@/daemon/createClient', () => ({
  createDaemonClient: (profile: { label: string }) => ({
    invoke: async (channel: string) => {
      state.calls.push(`${profile.label} ${channel}`);
      if (profile.label === 'studio' && channel === 'credentials:shared:get') {
        return { paneSecrets: { 'project/EXAMPLE': { value: null, source: 'studio', updatedAt: '2026-12-01T00:00:00Z' } } };
      }
      return {};
    },
  }),
}));

const { requestSharedCredentialSync } = await import('./SharedCredentialSync');

afterEach(() => { vi.useRealTimers(); });

const profile = (label: string, access?: 'read') => ({ id: label, label, token: access ? readOnlyToken(label) : label });
const linked = (label: string) => ({ ...profile(label), relay: { computerId: label } });

async function sync(...profiles: (ReturnType<typeof profile> & { isPersonal?: boolean })[]): Promise<string[]> {
  vi.useFakeTimers();
  state.profiles = profiles;
  state.calls.length = 0;
  requestSharedCredentialSync();
  await vi.advanceTimersByTimeAsync(2_000);
  return [...new Set(state.calls)].sort();
}

it('reads keys from the full-access computers and asks a read-only one nothing', async () => {
  const calls = await sync(profile('studio'), profile('devbox'), profile('tyler', 'read'));
  expect(calls).toContain('studio credentials:shared:get');
  expect(calls).toContain('devbox credentials:shared:get');
  expect(calls.filter(call => call.startsWith('tyler'))).toEqual([]);
});

it('syncs across pairing methods by default and skips shared computers of either kind', async () => {
  const guest = { ...linked('guest'), isPersonal: false };
  const loaner = { ...profile('loaner'), isPersonal: false };
  expect(await sync(profile('studio'), guest, loaner)).toEqual([]);
  expect(await sync(profile('studio'), linked('devbox'), guest, loaner)).toEqual(['devbox credentials:shared:apply', 'devbox credentials:shared:get', 'studio credentials:shared:get']);
});

it('stops syncing a saved group on opt-out and keeps each linked computer’s own credentials', async () => {
  const peer = (id: string): RemotePaneConnectionProfile => ({
    id: `relay:${id}`, label: id, baseUrl: `https://${id}.relay.test`, token: 'saved', transport: 'http+sse',
    relay: { computerId: id, fingerprint: 'saved-pin' },
  });
  const studio = peer('studio');
  const laptop = peer('laptop');
  const build = peer('build');
  const office = peer('office');
  const saved = { profiles: [studio, laptop, build, office], activeId: studio.id };
  const linked = { ...laptop, token: 'new', relay: { computerId: 'laptop', fingerprint: 'new-pin' }, isPersonal: false };
  const paired = { ...studio, token: 'renewed', isPersonal: false };
  // The exchange returns the laptop. The preview also named the build machine.
  const result = addHosts(saved, [linked], paired, ['studio', 'build']);
  expect(result.profiles).toEqual(expect.arrayContaining([
    paired, { ...laptop, isPersonal: false }, { ...build, isPersonal: false }, office,
  ]));
  expect(await sync(...result.profiles)).toEqual([]);
});

it('does not count a read-only computer as one to sync with', async () => {
  expect(await sync(profile('studio'), profile('tyler', 'read'))).toEqual([]);
});
