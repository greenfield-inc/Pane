import { create } from 'zustand';
import { useEffect } from 'react';
import type { SessionGroupInput } from '../../../../shared/types/sessionGroups';
import { useSessionGroupsStore } from '../../stores/sessionGroupsStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';

const SAVE_DELAY_MS = 600;

/** One group's edits. `draft` is everything not saved yet, what is on its way included. */
interface GroupEdits { draft: SessionGroupInput; status: 'idle' | 'saving' | 'saved'; error: string | null }
const NO_EDITS: GroupEdits = { draft: {}, status: 'idle', error: null };

/** Kept here and not in the page, so closing a group before its save answers, or a save that fails then, loses nothing. */
const useGroupEdits = create<Record<string, GroupEdits>>(() => ({}));
const set = (groupId: string, change: Partial<GroupEdits>) => useGroupEdits.setState(all => ({ [groupId]: { ...(all[groupId] ?? NO_EDITS), ...change } }));

interface Queue { pending: SessionGroupInput; sending: boolean; timer?: ReturnType<typeof setTimeout> }
const queues = new Map<string, Queue>();

function send(groupId: string, queue: Queue): void {
  clearTimeout(queue.timer);
  const sent = queue.pending;
  if (Object.keys(sent).length === 0) return;
  queue.pending = {};
  queue.sending = true;
  set(groupId, { status: 'saving' });
  useSessionGroupsStore.getState().update(groupId, sent).then(() => {
    queue.sending = false;
    // Anything typed since is still unsaved.
    set(groupId, { draft: { ...queue.pending }, status: 'saved', error: null });
  }, cause => {
    queue.sending = false;
    // Kept, so the next edit or closing the page tries it again.
    queue.pending = { ...sent, ...queue.pending };
    set(groupId, { status: 'idle', error: ipcErrorMessage(cause, 'The change was not saved.') });
  });
}

/** One save at a time: the answer to an earlier one must not pass for the answer to this. */
function sendAfter(groupId: string, queue: Queue, delay: number): void {
  clearTimeout(queue.timer);
  queue.timer = setTimeout(() => { if (queue.sending) sendAfter(groupId, queue, 50); else send(groupId, queue); }, delay);
}

function save(groupId: string, change: SessionGroupInput): void {
  const queue = queues.get(groupId) ?? { pending: {}, sending: false };
  queues.set(groupId, queue);
  queue.pending = { ...queue.pending, ...change };
  set(groupId, { draft: { ...useGroupEdits.getState()[groupId]?.draft, ...change } });
  sendAfter(groupId, queue, SAVE_DELAY_MS);
}

// A closing window can't wait for a save on its way.
globalThis.window?.addEventListener('beforeunload', () => queues.forEach((queue, groupId) => send(groupId, queue)));

/** Saves a group's edits a moment after the last one, and at once when its page closes. */
export function useAutosave(groupId: string): GroupEdits & { save: (change: SessionGroupInput) => void } {
  const edits = useGroupEdits(all => all[groupId]) ?? NO_EDITS;
  useEffect(() => () => {
    const queue = queues.get(groupId);
    if (queue) sendAfter(groupId, queue, 0);
    if (useGroupEdits.getState()[groupId]?.status === 'saved') set(groupId, { status: 'idle' });
  }, [groupId]);
  return { ...edits, save: change => save(groupId, change) };
}
