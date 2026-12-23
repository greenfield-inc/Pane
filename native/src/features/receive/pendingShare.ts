import type { SharedContent } from '../../../modules/pane-content';

/**
 * What another app shared into Pane, held until the message box of the Pane or
 * Session the person picks takes it. Kept in memory only: a share is an action
 * in progress, not a draft.
 */
let pending: SharedContent | null = null;
/** The Pane or Session id the person picked; only a message box there takes the share. */
let destination: string | null = null;
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

/** Holds a share until the person picks where it goes; a share with neither text nor files is ignored. */
export function holdShare(shared: SharedContent): void {
  if (!shared.text.trim() && !shared.files.length) return;
  pending = shared;
  destination = null;
  changed();
}

/** The person picked a Pane or Session: a message box that shows there takes the share. */
export function sendShareTo(id: string): void {
  if (!pending) return;
  destination = id;
  changed();
}

export function hasPendingShare(): boolean {
  return pending !== null;
}

/** What is waiting, without taking it. */
export function peekPendingShare(): SharedContent | null {
  return pending;
}

/** The Pane or Session id a share waits for, or null when none was picked yet. */
export function shareDestination(): string | null {
  return pending ? destination : null;
}

/** Hands the share to a message box in the Pane or Session `id`, once, and only when the person picked that one. */
export function takePendingShare(id: string): SharedContent | null {
  if (!pending || destination !== id) return null;
  const shared = pending;
  pending = null;
  destination = null;
  changed();
  return shared;
}

/** Drops the share: the person closed the picker without choosing, or nothing there could take it. */
export function clearPendingShare(): void {
  if (!pending) return;
  pending = null;
  destination = null;
  changed();
}

/** Calls `listener` when a share arrives, is sent somewhere, is taken or is dropped; returns the unsubscribe. */
export function onPendingShareChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
