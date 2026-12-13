import { beforeEach, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { NotifyItem } from '@shared/types/notify';

import type { ApprovalReply } from '@/features/notify/replyDrafts';

const phone = vi.hoisted((): { failures: string[]; dismissed: number[]; send: () => Promise<unknown> } => ({ failures: [], dismissed: [], send: () => Promise.resolve() }));

vi.mock('expo-haptics', () => ({ notificationAsync: () => Promise.resolve(), NotificationFeedbackType: {} }));
vi.mock('@/features/notify/hooks', () => ({ useNotifyCommand: () => ({ isPending: false, mutateAsync: () => phone.send() }) }));
vi.mock('@/ui', () => ({ toastFailure: (what: string) => void phone.failures.push(what) }));
vi.mock('@/ui/toast', () => ({ showToast: () => 1, dismissToast: (id: number) => void phone.dismissed.push(id) }));

const { useSendAnswer } = await import('./useSendAnswer');

const item: NotifyItem = { id: 'q1', ui: 'approve', title: 'Run it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
const clear = vi.fn();
// SAFETY: sending reads the draft and clears it, nothing else.
const reply = { read: () => ({ answer: { picks: ['Approve'] }, sent: { picks: ['Approve'], text: '' } }), clear } as unknown as ApprovalReply;

beforeEach(() => { phone.failures = []; clear.mockClear(); });

it('does not say an answer failed when the connection dropped before the computer confirmed it', async () => {
  phone.send = () => Promise.reject(new RemoteUnconfirmedResultError('Connection lost'));
  useSendAnswer(item, reply).send();
  await vi.waitFor(() => expect(phone.failures).toHaveLength(1));
  expect(phone.failures[0]).toMatch(/couldn’t confirm/);
  // The draft stays until the card shows what happened.
  expect(clear).not.toHaveBeenCalled();
});

it('says so when it was refused', async () => {
  phone.send = () => Promise.reject(new Error('No such approval'));
  useSendAnswer(item, reply).send();
  await vi.waitFor(() => expect(phone.failures).toEqual(['Your answer wasn’t sent']));
});

it('takes the Sent toast away when Undo is tapped on the card, which sends from a hook of its own', async () => {
  phone.send = () => Promise.resolve();
  useSendAnswer(item, reply).send();
  await vi.waitFor(() => expect(clear).toHaveBeenCalled());
  expect(phone.dismissed).toEqual([]);
  useSendAnswer(item, reply).undo();
  expect(phone.dismissed).toEqual([1]);
});
