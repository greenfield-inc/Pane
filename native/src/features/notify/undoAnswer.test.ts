import { beforeEach, expect, it, vi } from 'vitest';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

const phone = vi.hoisted(() => ({ status: 'connected', profile: { id: 'mbp', label: 'MacBook' }, calls: [] as unknown[], restored: [] as unknown[], refreshed: [] as unknown[], lists: {} as Record<string, unknown> }));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ getQueryData: (key: unknown[]) => phone.lists[JSON.stringify(key)], invalidateQueries: ({ queryKey }: { queryKey: unknown[] }) => { phone.refreshed.push(queryKey); return Promise.resolve(); } }),
  useMutation: ({ mutationFn, onSettled }: { mutationFn: (value: string) => Promise<void>; onSettled: () => Promise<unknown> }) => ({ mutateAsync: (value: string) => mutationFn(value).finally(onSettled) }),
}));
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ profile: phone.profile, client: { getState: () => ({ status: phone.status }) } }),
  invokeChannel: (_client: unknown, _channel: string, args: unknown[]) => { phone.calls.push(['connection', ...args]); return Promise.resolve(); },
}));
vi.mock('@/daemon/machines', () => ({ sendToMachine: (machine: { id: string }, _channel: string, args: unknown[]) => { phone.calls.push([machine.id, ...args]); return Promise.resolve(); } }));
vi.mock('@/features/notifications/device', () => ({}));
vi.mock('./replyDrafts', () => ({ restoreSentDraft: (...sent: unknown[]) => void phone.restored.push(sent) }));

const { useApprovalState, useUndoAnswer } = await import('./hooks');
const command = { type: 'undo', id: 'q1' };

beforeEach(() => Object.assign(phone, { status: 'connected', profile: { id: 'mbp', label: 'MacBook' }, calls: [], restored: [], refreshed: [] }));

it('undoes on the computer that holds the answer after the phone moved to another', async () => {
  const toast = useUndoAnswer(null);
  // Moving to the mini closes the MacBook's connection and leaves the toast up.
  Object.assign(phone, { status: 'local', profile: { id: 'mini', label: 'Mac mini' } });
  await toast.mutateAsync('q1');
  expect(phone.calls).toEqual([['mbp', command]]);
  expect(phone.restored).toEqual([['mbp', 'q1']]);
});

it('uses the open connection while the phone is still on that computer', async () => {
  await useUndoAnswer(null).mutateAsync('q1');
  expect(phone.calls).toEqual([['connection', command]]);
});

it('reads the list of every computer again, so an answer undone on another one waits there at once', async () => {
  await useUndoAnswer({ id: 'studio', label: 'Studio' } as RemotePaneConnectionProfile).mutateAsync('q1');
  expect(phone.calls).toEqual([['studio', command]]);
  // All computers' list keeps each other computer's approvals under a key of its own.
  expect(phone.refreshed).toContainEqual(['studio', 'all-machines:snapshot']);
});

it('reads an approval’s state from the list of the computer that holds it', () => {
  const list = (state: string) => ({ items: [{ id: 'q1', state }] });
  phone.lists = {
    '["mbp","notify:remote-snapshot"]': list('sent'),
    '["studio","all-machines:snapshot","https://studio.example"]': { projects: [], notify: list('answered') },
  };
  expect(useApprovalState(null)('q1')).toBe('sent');
  expect(useApprovalState({ id: 'studio', baseUrl: 'https://studio.example' } as RemotePaneConnectionProfile)('q1')).toBe('answered');
});
