import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import type { ApprovalReply } from '@/features/notify/replyDrafts';

interface Shown { message: string; duration?: number; action?: { onPress: () => void } }
const phone = vi.hoisted((): { failures: string[]; dismissed: number[]; shown: Shown[]; undone: unknown[]; by: string[]; send: () => Promise<unknown> } => ({ failures: [], dismissed: [], shown: [], undone: [], by: [], send: () => Promise.resolve() }));

const spoken = vi.hoisted((): string[] => []);
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AccessibilityInfo: { announceForAccessibility: (line: string) => void spoken.push(line) } }));
vi.mock('expo-haptics', () => ({ notificationAsync: () => Promise.resolve(), NotificationFeedbackType: {} }));
vi.mock('@/features/notify/hooks', () => ({
  useNotifyCommand: () => ({ isPending: false, mutateAsync: () => { phone.by.push('connection'); return phone.send(); } }),
  useMachineNotifyCommand: (machine: { id: string } | null) => ({ isPending: false, mutateAsync: () => { phone.by.push(String(machine?.id)); return phone.send(); } }),
  useUndoAnswer: (machine: { id: string } | null) => ({ isPending: false, mutateAsync: (id: string) => { phone.undone.push([machine?.id, id]); return Promise.resolve(); } }),
}));
vi.mock('@/ui', () => ({ toastFailure: (what: string) => void phone.failures.push(what) }));
vi.mock('@/ui/toast', () => ({ showToast: (toast: Shown) => phone.shown.push(toast), dismissToast: (id: number) => void phone.dismissed.push(id) }));

const { offersUndo, useSendAnswer } = await import('./useSendAnswer');

const item: NotifyItem = { id: 'q1', ui: 'approve', title: 'Run it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
const clear = vi.fn();
// SAFETY: sending reads the draft and clears it, nothing else.
const reply = { read: () => ({ answer: { picks: ['Approve'] }, sent: { picks: ['Approve'], text: '' } }), clear } as unknown as ApprovalReply;

beforeEach(() => { Object.assign(phone, { failures: [], dismissed: [], shown: [], undone: [], by: [] }); clear.mockClear(); spoken.length = 0; });
afterEach(() => { useSendAnswer(item, reply).undo(); useSendAnswer({ ...item, id: 'q2' }, reply).undo(); vi.useRealTimers(); });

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

it('names each answer and its approval, so the toast of one is never read as another’s', async () => {
  phone.send = () => Promise.resolve();
  useSendAnswer(item, reply).sendPicks(['Approve']);
  useSendAnswer({ ...item, id: 'q2', ui: 'options', title: 'Which region?', choices: [{ label: 'Frankfurt' }, { label: 'Iowa' }] }, reply).sendPicks(['Frankfurt']);
  await vi.waitFor(() => expect(phone.shown).toHaveLength(2));
  expect(phone.shown.map(toast => toast.message)).toEqual(['Approved · Run it?', 'Frankfurt · Which region?']);
  phone.shown[0].action?.onPress();
  expect(phone.undone).toEqual([[undefined, 'q1']]);
});

it('sends from the list to the computer that asked, and says when that one could not confirm', async () => {
  // SAFETY: only its id is read.
  const mini = { id: 'mini' } as RemotePaneConnectionProfile;
  phone.send = () => Promise.reject(new RemoteUnconfirmedResultError('No reply'));
  useSendAnswer(item, reply, mini).sendPicks(['Approve']);
  await vi.waitFor(() => expect(phone.failures).toHaveLength(1));
  expect(phone.failures[0]).toMatch(/couldn’t confirm/);
  phone.send = () => Promise.resolve();
  useSendAnswer(item, reply, mini).sendPicks(['Approve']);
  await vi.waitFor(() => expect(phone.shown).toHaveLength(1));
  phone.shown[0].action?.onPress();
  expect(phone.by).toEqual(['mini', 'mini']);
  expect(phone.undone).toEqual([['mini', 'q1']]);
});

it('offers one Undo: the row’s while it is on screen, the toast’s once it is not', async () => {
  vi.useFakeTimers();
  phone.send = () => Promise.resolve();
  let onScreen = true;
  const gone = offersUndo('q1', () => onScreen);
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(phone.shown).toEqual([]);
  expect(spoken).toEqual(['Approved · Run it?']);
  // Scrolled away: the toast takes over for what is left of the three seconds.
  onScreen = false;
  await vi.advanceTimersByTimeAsync(200);
  expect(phone.shown).toHaveLength(1);
  expect(phone.shown[0].duration).toBeLessThanOrEqual(2_000);
  onScreen = true;
  await vi.advanceTimersByTimeAsync(200);
  expect(phone.dismissed).toEqual([1]);
  // The list closed.
  gone();
  await vi.advanceTimersByTimeAsync(200);
  expect(phone.shown).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(phone.dismissed).toEqual([1, 2]);
  expect(phone.shown).toHaveLength(2);
});

it('shows the toast where no row offers Undo, and not again once it was dismissed', async () => {
  vi.useFakeTimers();
  phone.send = () => Promise.resolve();
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(phone.shown).toHaveLength(1);
  expect(spoken).toEqual([]);
});
