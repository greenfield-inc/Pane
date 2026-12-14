import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import type { ApprovalReply } from '@/features/notify/replyDrafts';

interface Shown { message: string; duration?: number; action?: { onPress: () => void } }
const phone = vi.hoisted((): { failures: string[]; dismissed: number[]; shown: Shown[]; undone: unknown[]; by: string[]; sent: unknown[]; send: (taken: () => void) => Promise<unknown>; undo: () => Promise<unknown>; stays: unknown[] } => ({ failures: [], dismissed: [], shown: [], undone: [], by: [], sent: [], send: () => Promise.resolve(), undo: () => Promise.resolve(), stays: [] }));

const spoken = vi.hoisted((): string[] => []);
const seen = vi.hoisted((): { undo: boolean; state: NotifyItem['state'] | undefined; on: string | undefined } => ({ undo: false, state: undefined, on: undefined }));
vi.mock('./undoInView', () => ({ undoInView: (id: string) => id === 'q1' && seen.undo }));
vi.mock('react-native', () => ({ AccessibilityInfo: { announceForAccessibility: (line: string) => void spoken.push(line) } }));
vi.mock('expo-haptics', () => ({ notificationAsync: () => Promise.resolve(), NotificationFeedbackType: {} }));
vi.mock('@/features/notify/hooks', () => ({
  useApprovalState: (machine: { id: string } | null) => (id: string) => (id === 'q1' && (machine?.id === seen.on) ? seen.state : undefined),
  useNotifyCommand: (taken: () => void) => ({ isPending: false, mutateAsync: ([command]: [unknown]) => { phone.by.push('connection'); phone.sent.push(command); return phone.send(taken); } }),
  useMachineNotifyCommand: (machine: { id: string } | null, taken: () => void) => ({ isPending: false, mutateAsync: ([command]: [unknown]) => { phone.by.push(String(machine?.id)); phone.sent.push(command); return phone.send(taken); } }),
  useUndoAnswer: (machine: { id: string } | null) => ({ isPending: false, mutateAsync: (id: string) => { phone.undone.push([machine?.id, id]); return phone.undo(); } }),
}));
vi.mock('@/ui', () => ({ toastFailure: (what: string, _error: unknown, duration?: number) => { phone.failures.push(what); phone.stays.push(duration); } }));
vi.mock('@/ui/toast', () => ({ showToast: (toast: Shown) => phone.shown.push(toast), dismissToast: (id: number) => void phone.dismissed.push(id) }));

const { useSendAnswer } = await import('./useSendAnswer');

const item: NotifyItem = { id: 'q1', ui: 'approve', title: 'Run it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
const clear = vi.fn();
// SAFETY: sending reads the draft and clears it, nothing else.
const reply = { read: () => ({ answer: { picks: ['Approve'] }, sent: { picks: ['Approve'], text: '' } }), clear } as unknown as ApprovalReply;

beforeEach(() => { Object.assign(phone, { failures: [], dismissed: [], shown: [], undone: [], by: [], sent: [], stays: [], undo: () => Promise.resolve() }); clear.mockClear(); spoken.length = 0; seen.undo = false; seen.state = undefined; seen.on = undefined; });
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
  await vi.waitFor(() => expect(phone.shown).toHaveLength(1));
  expect(clear).toHaveBeenCalled();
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

it('says which version of the approval was on screen, here and on another computer', () => {
  phone.send = () => Promise.resolve();
  const updated = { ...item, version: 2 };
  useSendAnswer(updated, reply).send();
  // SAFETY: only its id is read.
  useSendAnswer(updated, reply, { id: 'mini' } as RemotePaneConnectionProfile).sendPicks(['Approve']);
  expect(phone.by).toEqual(['connection', 'mini']);
  expect(phone.sent).toEqual([expect.objectContaining({ type: 'answer', id: 'q1', version: 2 }), expect.objectContaining({ type: 'answer', id: 'q1', version: 2 })]);
});

it('offers one Undo: the approval’s own while it is in sight, the toast’s for the rest of the three seconds once it is not', async () => {
  vi.useFakeTimers();
  phone.send = () => Promise.resolve();
  seen.undo = true;
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(phone.shown).toEqual([]);
  // Scrolled away, moved on to the next approval or closed.
  seen.undo = false;
  await vi.advanceTimersByTimeAsync(100);
  expect(phone.shown).toHaveLength(1);
  expect(phone.shown[0].duration).toBeLessThanOrEqual(2_000);
  phone.shown[0].action?.onPress();
  expect(phone.undone).toEqual([[undefined, 'q1']]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(phone.shown).toHaveLength(1);
});

it('hides the toast again when the approval’s own Undo comes back into sight, and at the end', async () => {
  vi.useFakeTimers();
  phone.send = () => Promise.resolve();
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(500);
  expect(phone.shown).toHaveLength(1);
  seen.undo = true;
  await vi.advanceTimersByTimeAsync(100);
  expect(phone.dismissed).toEqual([1]);
  seen.undo = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(phone.shown).toHaveLength(2);
  expect(phone.dismissed).toEqual([1, 2]);
});

it('reads out the answer, and that it can be undone, where no toast does', async () => {
  vi.useFakeTimers();
  phone.send = () => Promise.resolve();
  seen.undo = true;
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(spoken).toEqual(['Approved · Run it? You can undo it for three seconds.']);
  // The toast reads itself out.
  seen.undo = false;
  useSendAnswer({ ...item, id: 'q2' }, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(spoken).toHaveLength(1);
});

it('brings up no toast when the approval’s own Undo goes with under half a second left', async () => {
  vi.useFakeTimers();
  phone.send = () => Promise.resolve();
  seen.undo = true;
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(2_600);
  seen.undo = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(phone.shown).toEqual([]);
  expect(spoken).toHaveLength(1);
});

it('brings up no toast, and takes one away, once the approval is no longer sent', async () => {
  vi.useFakeTimers();
  phone.send = () => Promise.resolve();
  Object.assign(seen, { undo: true, state: 'sent' });
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(1_000);
  Object.assign(seen, { undo: false, state: 'answered' });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(phone.shown).toEqual([]);
  expect(spoken).toHaveLength(1);
  seen.state = 'sent';
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(500);
  expect(phone.shown).toHaveLength(1);
  seen.state = 'answered';
  await vi.advanceTimersByTimeAsync(100);
  expect(phone.dismissed).toEqual([1]);
});

it('still offers Undo when the list could not be read again and says the approval waits', async () => {
  vi.useFakeTimers();
  phone.send = () => Promise.resolve();
  seen.state = 'waiting';
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(500);
  expect(phone.shown).toHaveLength(1);
  expect(phone.dismissed).toEqual([]);
});

// SAFETY: only its id is read.
const studio = { id: 'studio' } as RemotePaneConnectionProfile;
/** The computer takes the answer at once; reading its list again then takes `ms`. */
const slowList = (ms: number) => (taken: () => void) => { taken(); return new Promise(resolve => setTimeout(resolve, ms)); };

it.each([['another computer', studio], ['the connected one', null]])('counts the three seconds from the reply of %s, not from the slow list after it', async (_where, machine) => {
  vi.useFakeTimers();
  phone.send = slowList(1_500);
  useSendAnswer(item, reply, machine).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(1_600);
  expect(phone.shown).toHaveLength(1);
  expect(phone.shown[0].action).toBeDefined();
  expect(phone.shown[0].duration).toBe(1_400);
  await vi.advanceTimersByTimeAsync(1_400);
  expect(phone.dismissed).toEqual([1]);
});

it.each([2_600, 5_000])('says what went without an Undo when the list took %i ms, too long for one', async ms => {
  vi.useFakeTimers();
  phone.send = slowList(ms);
  useSendAnswer(item, reply, studio).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(ms + 5_000);
  expect(phone.shown).toEqual([{ message: 'Approved · Run it?', tone: 'success' }]);
});

it('offers no Undo once another computer’s list says the answer is gone, from the first look on', async () => {
  vi.useFakeTimers();
  phone.send = slowList(200);
  Object.assign(seen, { on: 'studio', state: 'answered' });
  useSendAnswer(item, reply, studio).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(phone.shown).toEqual([{ message: 'Approved · Run it?', tone: 'success' }]);
  seen.state = 'sent';
  useSendAnswer(item, reply, studio).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(400);
  expect(phone.shown[1].action).toBeDefined();
  seen.state = 'answered';
  await vi.advanceTimersByTimeAsync(100);
  expect(phone.dismissed).toEqual([2]);
});

it('closes “Couldn’t undo” by itself, unless the Undo may have arrived', async () => {
  phone.undo = () => Promise.reject(new Error('Already answered by you'));
  useSendAnswer(item, reply, studio).undo();
  await vi.waitFor(() => expect(phone.stays).toEqual([6_000]));
  phone.undo = () => Promise.reject(new RemoteUnconfirmedResultError('Your Undo may have reached Studio.'));
  useSendAnswer(item, reply, studio).undo();
  await vi.waitFor(() => expect(phone.stays).toEqual([6_000, undefined]));
  expect(phone.failures).toEqual(['Couldn’t undo', 'Couldn’t undo']);
  phone.undo = () => Promise.resolve();
});
