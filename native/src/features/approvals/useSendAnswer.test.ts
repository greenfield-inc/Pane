import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import type { ApprovalReply } from '@/features/notify/replyDrafts';

interface Shown { message: string; duration?: number; action?: { onPress: () => void } }
const phone = vi.hoisted((): { failures: string[]; dismissed: number[]; shown: Shown[]; undone: unknown[]; by: string[]; sent: unknown[]; send: (taken: () => void) => Promise<unknown>; undo: () => Promise<unknown>; stays: unknown[] } => ({ failures: [], dismissed: [], shown: [], undone: [], by: [], sent: [], send: () => Promise.resolve(), undo: () => Promise.resolve(), stays: [] }));

const spoken = vi.hoisted((): string[] => []);
const seen = vi.hoisted((): { undo: boolean; state: NotifyItem['state'] | undefined; on: string | undefined } => ({ undo: false, state: undefined, on: undefined }));
vi.mock('react-native', () => ({ AccessibilityInfo: { announceForAccessibility: (line: string) => void spoken.push(line) } }));
vi.mock('expo-haptics', () => ({ notificationAsync: () => Promise.resolve(), NotificationFeedbackType: {} }));
vi.mock('@/features/notify/hooks', () => ({
  useNotifyCommand: (taken: () => void) => ({ isPending: false, mutateAsync: ([command]: [unknown]) => { phone.by.push('connection'); phone.sent.push(command); return phone.send(taken); } }),
  useMachineNotifyCommand: (machine: { id: string } | null, taken: () => void) => ({ isPending: false, mutateAsync: ([command]: [unknown]) => { phone.by.push(String(machine?.id)); phone.sent.push(command); return phone.send(taken); } }),
  useUndoAnswer: (machine: { id: string } | null) => ({ isPending: false, mutateAsync: (id: string) => { phone.undone.push([machine?.id, id]); return phone.undo(); } }),
}));
const box = vi.hoisted(() => ({ picks: [] as string[], text: '' }));
vi.mock('@/features/notify/replyDrafts', () => ({ carried: (_item: unknown, draft: unknown) => draft, draftOf: () => box, setBoxText: (_card: string, _box: string, text: string) => { box.text = text; } }));
vi.mock('@/ui', () => ({ toastFailure: (what: string, _error: unknown, duration?: number) => { phone.failures.push(what); phone.stays.push(duration); } }));
vi.mock('@/ui/toast', () => ({ showToast: (toast: Shown) => phone.shown.push(toast), dismissToast: (id: number) => void phone.dismissed.push(id) }));

vi.mock('./commentsGoing', async importOriginal => {
  const real = await importOriginal<typeof import('./commentsGoing')>();
  return { ...real, useCommentGoing: real.commentGoing };
});

const { useSendAnswer } = await import('./useSendAnswer');
const { useCommentsGoing } = await import('./commentsGoing');

const item: NotifyItem = { id: 'q1', ui: 'approve', title: 'Run it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
const clear = vi.fn();
// SAFETY: sending reads the draft and clears it, nothing else.
const reply = { read: () => ({ answer: { picks: ['Approve'] }, sent: { picks: ['Approve'], text: '' } }), clear } as unknown as ApprovalReply;

beforeEach(() => { Object.assign(phone, { failures: [], dismissed: [], shown: [], undone: [], by: [], sent: [], stays: [], undo: () => Promise.resolve() }); clear.mockClear(); useCommentsGoing.setState({}, true); spoken.length = 0; seen.undo = false; seen.state = undefined; seen.on = undefined; });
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

// SAFETY: only its id is read.
const studio = { id: 'studio' } as RemotePaneConnectionProfile;

/** The computer takes the answer at once; reading its list again then takes `ms`. */
const slowList = (ms: number) => (taken: () => void) => { taken(); return new Promise(resolve => setTimeout(resolve, ms)); };

it.each([['another computer', studio], ['the connected one', null]])('counts the three seconds from the reply of %s, not from the slow list after it', async (_where, machine) => {
  vi.useFakeTimers();
  phone.send = slowList(1_500);
  useSendAnswer(item, reply, machine).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(phone.shown).toHaveLength(1);
  expect(phone.shown[0].action).toBeDefined();
  expect(phone.shown[0].duration).toBe(1_500);
});

it('shows one toast with Undo for the computer’s hold (D-653)', async () => {
  vi.useFakeTimers();
  phone.send = () => Promise.resolve();
  useSendAnswer(item, reply).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(0);
  expect(phone.shown).toHaveLength(1);
  expect(phone.shown[0]).toMatchObject({ message: 'Approved · Run it?', duration: 3_000 });
  phone.shown[0].action?.onPress();
  expect(phone.undone).toEqual([[undefined, 'q1']]);
});

it.each([2_600, 5_000])('says what went without an Undo when the list took %i ms, too long for one', async ms => {
  vi.useFakeTimers();
  phone.send = slowList(ms);
  useSendAnswer(item, reply, studio).sendPicks(['Approve']);
  await vi.advanceTimersByTimeAsync(ms + 5_000);
  expect(phone.shown).toEqual([{ message: 'Approved · Run it?', tone: 'success' }]);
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

/** What the card's box and picks hold now. */
// SAFETY: sending reads the draft and clears it, nothing else.
const drafted = { card: 'c', read: () => ({ sent: { ...box } }), clear } as unknown as ApprovalReply;
const merge: NotifyItem = { ...item, ui: 'options', title: 'Merge it?', choices: [{ label: 'Merge' }, { label: 'Wait' }] };

it('sends a merge picked with a question to its agent first, never as a yes', async () => {
  phone.send = () => Promise.resolve();
  Object.assign(box, { picks: ['Merge'], text: 'Is CI green?' });
  useSendAnswer({ ...merge, takesComments: true }, drafted).send();
  expect(phone.sent).toEqual([{ type: 'comment', id: 'q1', text: 'Is CI green?', picks: ['Merge'], submit: true, version: 1 }]);
  await vi.waitFor(() => expect(phone.shown.map(toast => toast.message)).toEqual(['Submitted. Waiting on Claude; the card comes back when it replies']));
  // The picks stay for when the card comes back.
  expect(box).toEqual({ picks: ['Merge'], text: '' });
  expect(clear).not.toHaveBeenCalled();
});

it('does not let one tap on a list or Take recommended answer over an open comment', () => {
  phone.send = () => Promise.resolve();
  useSendAnswer({ ...merge, takesComments: true, talk: [{ id: 't1', text: 'Is CI green?', at: 1 }] }, drafted).sendPicks(['Merge']);
  expect(phone.sent).toEqual([expect.objectContaining({ type: 'comment', submit: true, picks: ['Merge'] })]);
});

it('sends a computer too old for comments one answer with both, as before', () => {
  phone.send = () => Promise.resolve();
  Object.assign(box, { picks: ['Merge'], text: 'Is CI green?' });
  useSendAnswer(merge, drafted).send();
  expect(phone.sent).toEqual([{ type: 'answer', id: 'q1', answer: { picks: ['Merge'], text: 'Is CI green?' }, version: 1 }]);
});

it('comments without submitting, shows it at once, and gives the words back if it is refused', async () => {
  phone.send = () => Promise.reject(new Error('Offline'));
  Object.assign(box, { picks: ['Merge'], text: 'Is CI green?' });
  useSendAnswer({ ...merge, takesComments: true }, drafted).comment();
  expect(phone.sent).toEqual([{ type: 'comment', id: 'q1', text: 'Is CI green?', version: 1 }]);
  expect(box.text).toBe('');
  expect(useCommentsGoing.getState().q1).toEqual({ text: 'Is CI green?', after: 0 });
  await vi.waitFor(() => expect(useCommentsGoing.getState().q1).toBeUndefined());
  expect(box).toEqual({ picks: ['Merge'], text: 'Is CI green?' });
  expect(phone.failures).toEqual(['Your comment wasn’t sent']);
});

it('holds Submit and one-tap answers while a comment is on its way, until the card shows it', async () => {
  phone.send = () => Promise.resolve();
  const waiting = { ...merge, takesComments: true as const };
  Object.assign(box, { picks: ['Merge'], text: 'Is CI green?' });
  useSendAnswer(waiting, drafted).comment();
  useSendAnswer(waiting, drafted).send();
  useSendAnswer(waiting, drafted).sendPicks(['Merge']);
  // Taken by the computer, on a list not read again yet.
  await new Promise(resolve => setTimeout(resolve));
  expect(useSendAnswer(waiting, drafted).busy).toBe(true);
  useSendAnswer(waiting, drafted).send();
  expect(phone.sent).toHaveLength(1);
  const shown = { ...waiting, talk: [{ id: 't1', text: 'Is CI green?', at: 1 }] };
  expect(useSendAnswer(shown, drafted).busy).toBe(false);
  useSendAnswer(shown, drafted).send();
  expect(phone.sent[1]).toMatchObject({ type: 'comment', submit: true, picks: ['Merge'] });
});

it('sends no plain yes after a submission the card does not show yet', async () => {
  phone.send = () => Promise.resolve();
  const waiting = { ...merge, takesComments: true as const };
  Object.assign(box, { picks: ['Merge'], text: 'Is CI green?' });
  useSendAnswer(waiting, drafted).send();
  await vi.waitFor(() => expect(box.text).toBe(''));
  useSendAnswer(waiting, drafted).send();
  expect(phone.sent).toHaveLength(1);
});

it('gives a refused comment back with what was typed since', async () => {
  phone.send = () => Promise.reject(new Error('Offline'));
  Object.assign(box, { picks: [], text: 'Is CI green?' });
  useSendAnswer({ ...merge, takesComments: true }, drafted).comment();
  box.text = 'And on Windows?';
  await vi.waitFor(() => expect(box.text).toBe('Is CI green?\nAnd on Windows?'));
});
