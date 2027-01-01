import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyRemoteCommand } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

const phone = vi.hoisted(() => ({ client: undefined as unknown, log: [] as string[] }));

// The real query library, without a renderer.
vi.mock('@tanstack/react-query', async importOriginal => {
  const real = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...real,
    useQueryClient: () => phone.client,
    useMutation: (options: object) => {
      // SAFETY: each test puts a QueryClient there.
      const mutation = new real.MutationObserver(phone.client as QueryClient, options);
      return { mutateAsync: (value: never) => mutation.mutate(value) };
    },
  };
});
vi.mock('@/daemon/DaemonProvider', () => ({ useDaemon: () => ({ profile: { id: 'mbp' }, client: { invoke: () => { phone.log.push('taken by mbp'); return Promise.resolve(); } } }) }));
vi.mock('@/daemon', async () => ({ ...await import('@/daemon/hooks'), ...await import('@/daemon/DaemonProvider') }));
vi.mock('@/daemon/machines', () => ({ useMachineCommand: () => (machine: { id: string }) => { phone.log.push(`taken by ${machine.id}`); return Promise.resolve(); } }));
vi.mock('@/features/allMachines/useOtherMachines', () => ({ OTHER_MACHINE_SNAPSHOT: 'all-machines:snapshot' }));
vi.mock('@/features/notifications/device', () => ({}));
vi.mock('./replyDrafts', () => ({}));

const { useMachineNotifyCommand, useNotifyCommand } = await import('./hooks');

const answer: NotifyRemoteCommand = { type: 'answer', id: 'q1', answer: { picks: ['Merge'] } };
// SAFETY: only its id is read.
const studio = { id: 'studio' } as RemotePaneConnectionProfile;
const reported = () => void phone.log.push('reported');

beforeEach(() => Object.assign(phone, { client: new QueryClient(), log: [] }));

it.each([
  { on: 'mbp', where: 'the connected computer', list: 'notify:remote-snapshot', command: () => useNotifyCommand(reported) },
  { on: 'studio', where: 'another computer', list: 'all-machines:snapshot', command: () => useMachineNotifyCommand(studio, reported) },
])('reports that $where took the answer before its list is read again', async ({ on, list, command }) => {
  // SAFETY: as above.
  const shown = new QueryObserver(phone.client as QueryClient, { queryKey: [on, list], queryFn: () => { phone.log.push('list read'); return Promise.resolve([]); } });
  const close = shown.subscribe(() => undefined);
  await vi.waitFor(() => expect(shown.getCurrentResult().isSuccess).toBe(true));
  phone.log = [];
  await command().mutateAsync([answer]);
  close();
  expect(phone.log).toEqual([`taken by ${on}`, 'reported', 'list read']);
});
