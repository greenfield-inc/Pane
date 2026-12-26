import { beforeEach, expect, it, vi } from 'vitest';

import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';

/** What a Session row's Archive asks, and what each answer does on the computer. */
const phone = vi.hoisted(() => ({
  asked: [] as { title: string; message: string; press: (button: string) => void }[],
  updates: [] as unknown[],
  offline: false,
  toasts: [] as string[],
}));
vi.mock('react-native', () => ({
  Alert: { alert: (title: string, message: string, buttons: { text: string; onPress?: () => void }[]) => phone.asked.push({ title, message, press: name => buttons.find(({ text }) => text === name)?.onPress?.() }) },
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1' } }) }));
vi.mock('@/features/approvals/sessionApprovals', () => ({}));
vi.mock('@/features/approvals/SessionApprovalsPill', () => ({}));
vi.mock('@/features/approvals/useSessionTodoScope', () => ({}));
vi.mock('@/features/layout/wideLayout', () => ({ useOpenFromHome: () => vi.fn() }));
vi.mock('@/features/sessions/hooks', () => ({
  useSetSessionPaused: () => vi.fn(),
  useUpdateSession: () => (...update: unknown[]) => { phone.updates.push(update); return phone.offline ? Promise.reject(new Error('offline')) : Promise.resolve(); },
}));
vi.mock('@/ui', () => ({ toastFailure: (title: string) => phone.toasts.push(title) }));
vi.mock('./hooks', () => {
  const hook = () => vi.fn();
  return { useArchivePane: hook, useDeleteArchivedPane: hook, useMarkPaneSeen: hook, useRestorePane: hook, useSetPanePaused: hook, useToggleFavorite: hook };
});

const { usePaneActions } = await import('./usePaneActions');

type Triggers = NonNullable<OrchestrationSessionRecord['triggers']>;
// SAFETY: the question reads only whether a trigger is on and has a next run or an event it waits for.
const trigger = (state: Partial<Triggers[number]>) => ({ enabled: true, ...state }) as Triggers[number];
const swipe = (triggers?: Triggers, name = 'Checkout fixes') => {
  usePaneActions().archiveSession({ id: 's1', name, triggers });
  return phone.asked.at(-1)!;
};

beforeEach(() => Object.assign(phone, { asked: [], updates: [], offline: false, toasts: [] }));

it('asks before it archives a Session, and Cancel leaves it as it was', async () => {
  const question = swipe();
  expect(question.title).toBe('Archive “Checkout fixes”?');
  expect(question.message).toBe('Its agent stops, and its Panes are archived too, except ones with work in progress. You can still find it under Archived.');
  question.press('Cancel');
  expect(phone.updates).toEqual([]);

  question.press('Archive');
  expect(phone.updates).toEqual([['s1', { archived: true }]]);
});

it('says how many triggers will pause, counting only those that would still run', () => {
  const next = trigger({ nextRunAt: '2026-12-24T09:00:00.000Z' });
  expect(swipe([next]).message).toContain('Its trigger pauses, and stays paused when you restore it.');
  expect(swipe([next, next, trigger({ enabled: false, nextRunAt: '2026-12-24T09:00:00.000Z' }), trigger({})]).message).toContain('Its 2 triggers pause, and stay paused when you restore it.');
  expect(swipe([trigger({ enabled: false })]).message).not.toContain('trigger');
});

it('says so when the computer could not archive it, and names one without a name', async () => {
  phone.offline = true;
  const question = swipe(undefined, '');
  expect(question.title).toBe('Archive “Untitled”?');
  question.press('Archive');
  await vi.waitFor(() => expect(phone.toasts).toEqual(['Couldn’t archive the Session']));
});
