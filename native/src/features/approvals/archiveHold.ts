import type { NotifySharedState } from '@shared/types/notify';

import { dismissToast, showToast } from '@/ui/toast';

/** A swiped approval: its row's key (what the list hides), its question's id (what is closed) and title. */
export interface HeldArchive {
  key: string;
  id: string;
  title: string;
  /** Sent as the close's reason: the words of a reply recorded as it was dismissed. */
  reason?: string;
  /** Dismissed from its own screen: the app's toast offers its Undo, so a list's Undo bar leaves it out. */
  toast?: boolean;
}

interface ArchiveHoldState {
  /** Archived and still undoable, oldest first. */
  held: readonly HeldArchive[];
  /** Row keys the list and its counts leave out: held, or sent and not yet settled. */
  hidden: ReadonlySet<string>;
  /** Why a row's close was refused, by row key, until the person dismisses it or archives the row again. */
  failed: ReadonlyMap<string, string>;
}

const ARCHIVE_HOLD_MS = 5_000;

/** The Approvals row key of question `id` on machine `machineKey`, as `buildAllMachinesList` keys its rows. */
export const questionRowKey = (machineKey: string, id: string): string => `${machineKey}:question:${id}`;

/**
 * Holds swiped approvals on the phone for `delayMs` before closing them, so Undo can cancel. Another
 * archive joins the hold and restarts its timer. `flush` sends what is held now, through `send` when
 * `close` no longer can; a close that fails shows its row again. State is replaced on every change, for `useSyncExternalStore`.
 */
export function createArchiveHold(close: (id: string, reason?: string) => Promise<unknown>, delayMs = ARCHIVE_HOLD_MS) {
  let state: ArchiveHoldState = { held: [], hidden: new Set(), failed: new Map() };
  let sending: readonly HeldArchive[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  const update = (held: readonly HeldArchive[], nextSending: readonly HeldArchive[], failed = state.failed) => {
    sending = nextSending;
    state = { held, hidden: new Set([...held, ...sending].map(entry => entry.key)), failed };
    listeners.forEach(listener => listener());
  };
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const flush = (send = (entry: HeldArchive) => close(entry.id, entry.reason)) => {
    stop();
    const batch = state.held;
    if (batch.length === 0) return;
    update([], [...sending, ...batch]);
    for (const entry of batch) {
      // Settled once the next snapshot is read: gone when it closed, back when it failed.
      void send(entry).then(
        () => update(state.held, sending.filter(sent => sent !== entry)),
        (error: unknown) => update(state.held, sending.filter(sent => sent !== entry), new Map(state.failed).set(entry.key, error instanceof Error ? error.message : String(error))),
      );
    }
  };

  return {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    archive: (entry: HeldArchive) => {
      stop();
      const failed = new Map(state.failed);
      failed.delete(entry.key);
      update([...state.held, entry], sending, failed);
      timer = setTimeout(() => flush(), delayMs);
    },
    undo: () => {
      stop();
      update([], sending);
    },
    /** The person read why a close was refused. */
    dismiss: (key: string) => {
      const failed = new Map(state.failed);
      failed.delete(key);
      update(state.held, sending, failed);
    },
    flush,
  };
}

/** The Undo bar's line: "Archived <title>", or "Archived 3 approvals". */
export function archivedLine(held: readonly HeldArchive[]): string {
  return held.length === 1 ? `Archived ${held[0].title}` : `Archived ${held.length} approvals`;
}

/** The line under a row whose close was refused, on Home and on History: "Not archived: <reason>". */
export function notArchivedLine(reason: string): string {
  return reason ? `Not archived: ${reason}` : 'Not archived.';
}

/**
 * Dismisses the approval on screen (its trash button): held for Undo as a swiped row is, with the
 * app's one toast offering Undo for as long as the hold lasts. The toast goes once the hold ends,
 * by Undo anywhere or by the close going out.
 */
export function dismissWithUndo(hold: Pick<ReturnType<typeof createArchiveHold>, 'archive' | 'undo' | 'subscribe' | 'snapshot'>, machineKey: string, item: { id: string; title: string }, reason = ''): void {
  const entry: HeldArchive = { key: questionRowKey(machineKey, item.id), id: item.id, title: item.title, toast: true, ...(reason ? { reason } : {}) };
  hold.archive(entry);
  const toast = showToast({
    message: `Dismissed ${entry.title}`,
    duration: ARCHIVE_HOLD_MS,
    action: { label: 'Undo', onPress: () => hold.undo() },
  });
  const stop = hold.subscribe(() => {
    if (hold.snapshot().held.includes(entry)) return;
    dismissToast(toast);
    stop();
  });
}

/** This machine's Approvals snapshot without the questions held for Undo, as its lists and counts show it. */
export function withoutHeld(state: NotifySharedState | undefined, hidden: ReadonlySet<string>, machineKey: string): NotifySharedState | undefined {
  if (!state || hidden.size === 0) return state;
  return { ...state, items: state.items.filter(item => !hidden.has(questionRowKey(machineKey, item.id))) };
}
