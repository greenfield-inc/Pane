import { beforeEach, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ status: 'connected', profile: { id: 'mbp', label: 'MacBook' }, calls: [] as unknown[], restored: [] as unknown[] }));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }),
  useMutation: ({ mutationFn }: { mutationFn: (value: string) => Promise<void> }) => ({ mutateAsync: mutationFn }),
}));
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ profile: phone.profile, client: { getState: () => ({ status: phone.status }) } }),
  invokeChannel: (_client: unknown, _channel: string, args: unknown[]) => { phone.calls.push(['connection', ...args]); return Promise.resolve(); },
}));
vi.mock('@/daemon/machines', () => ({ sendToMachine: (machine: { id: string }, _channel: string, args: unknown[]) => { phone.calls.push([machine.id, ...args]); return Promise.resolve(); } }));
vi.mock('@/features/notifications/device', () => ({}));
vi.mock('./replyDrafts', () => ({ restoreSentDraft: (...sent: unknown[]) => void phone.restored.push(sent) }));

const { useUndoAnswer } = await import('./hooks');
const command = { type: 'undo', id: 'q1' };

beforeEach(() => Object.assign(phone, { status: 'connected', profile: { id: 'mbp', label: 'MacBook' }, calls: [], restored: [] }));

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
