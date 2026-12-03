import type { WidgetSnapshot } from '@/features/widgets/widgetSnapshot';

import { boardIsBusy, buildLiveBoard, type LiveBoard } from './liveBoard';

/**
 * When the board starts, updates and ends (the live-activity plan's "Start, end and the 8-hour
 * limit" and S-4, S-12). Pure: the app keeps `BoardMemory` between runs and does what `decideBoard`
 * returns. The timings are starting values that change over the air.
 */

/** With nothing working or waiting, the board ends this long after it went quiet. */
export const BOARD_IDLE_END_MS = 10 * 60_000;
/** An ended board stays on the iPhone's Lock Screen this much longer. */
export const BOARD_LINGER_MS = 15 * 60_000;
/** iOS ends an activity after 8 hours: one older than this is replaced when Pane comes to the front. */
export const BOARD_RENEW_AFTER_MS = 6 * 60 * 60_000;
/** An unchanged board is sent again when its out-of-date time is this close, so fresh data never reads as old. */
const BOARD_RESEND_BEFORE_STALE_MS = 15 * 60_000;

export interface BoardMemory {
  /** Epoch ms the board on screen first went up ("since"), or null with none up. */
  since: number | null;
  /** Epoch ms the board on screen was started; a renewal resets it and keeps `since`. */
  startedAt: number | null;
  /** Epoch ms nothing has worked or waited since, while the board is up. */
  quietSince: number | null;
  /** The person swiped the board away: none starts until agents go quiet and then work again. */
  dismissed: boolean;
  /** What was last sent, without its times, so an unchanged board is not sent again. */
  sentKey: string | null;
  /** The `staleAt` last sent. */
  sentStaleAt: number | null;
}

export const NO_BOARD: BoardMemory = { since: null, startedAt: null, quietSince: null, dismissed: false, sentKey: null, sentStaleAt: null };

export type BoardStep =
  | { kind: 'none' }
  /** Put a board up. iPhone: only while Pane is on screen. */
  | { kind: 'start'; board: LiveBoard }
  | { kind: 'update'; board: LiveBoard }
  /** End the board on screen and start a fresh one with the same `since` (the 8-hour limit). */
  | { kind: 'renew'; board: LiveBoard }
  /** Take the board down; the iPhone leaves its last card up for `lingerMs`. */
  | { kind: 'end'; lingerMs: number };

export interface DecideBoardInput {
  snapshot: WidgetSnapshot;
  memory: BoardMemory;
  /** Pane's Settings switch is on, and this build and phone can show a board. */
  enabled: boolean;
  /** The app may start a board now: on iPhone only while Pane is on screen; on Android always. */
  canStart: boolean;
  now: number;
  clock(at: number): string;
}

/** What to do with the board after a fresh read, and what to remember for the next one. */
export function decideBoard({ snapshot, memory, enabled, canStart, now, clock }: DecideBoardInput): { step: BoardStep; memory: BoardMemory } {
  const up = memory.since !== null;
  // Switched off, or the last computer unpaired: down at once.
  if (!enabled || snapshot.state === 'unpaired') {
    return { step: up ? { kind: 'end', lingerMs: 0 } : { kind: 'none' }, memory: { ...NO_BOARD } };
  }
  const board = buildLiveBoard(snapshot, { since: memory.since ?? now, clock });
  // Nothing read yet: nothing to say.
  if (!board) return { step: { kind: 'none' }, memory };
  const busy = boardIsBusy(board);
  // With no computer answering, nothing is known: the board neither starts nor counts as quiet.
  const known = board.state !== 'offline';

  if (!up) {
    // Going quiet ends a dismissal: the next work brings the board back.
    const dismissed = memory.dismissed && (busy || !known);
    if (!busy || dismissed || !canStart) return { step: { kind: 'none' }, memory: { ...memory, dismissed } };
    return { step: { kind: 'start', board }, memory: sent({ ...NO_BOARD, since: now, startedAt: now }, board) };
  }

  const quietSince = !known || busy ? null : memory.quietSince ?? now;
  if (quietSince !== null && now - quietSince >= BOARD_IDLE_END_MS) {
    return { step: { kind: 'end', lingerMs: BOARD_LINGER_MS }, memory: { ...NO_BOARD } };
  }
  const next = { ...memory, quietSince };
  if (canStart && memory.startedAt !== null && now - memory.startedAt >= BOARD_RENEW_AFTER_MS) {
    return { step: { kind: 'renew', board }, memory: sent({ ...next, startedAt: now }, board) };
  }
  const changed = keyOf(board) !== memory.sentKey;
  const ageing = memory.sentStaleAt !== null && board.staleAt > memory.sentStaleAt && memory.sentStaleAt - now <= BOARD_RESEND_BEFORE_STALE_MS;
  if (!changed && !ageing) return { step: { kind: 'none' }, memory: next };
  return { step: { kind: 'update', board }, memory: sent(next, board) };
}

/** The person swiped the board away (S-12): it stays down until agents go quiet and work again. */
export function boardDismissed(): BoardMemory {
  return { ...NO_BOARD, dismissed: true };
}

/**
 * The system ended the board by itself (the 8-hour limit, or Live Activities turned off): the
 * next run may start a fresh one, which keeps nothing of the old.
 */
export function boardEndedBySystem(memory: BoardMemory): BoardMemory {
  return { ...NO_BOARD, dismissed: memory.dismissed };
}

function sent(memory: BoardMemory, board: LiveBoard): BoardMemory {
  return { ...memory, sentKey: keyOf(board), sentStaleAt: board.staleAt };
}

/** The board without the times that move on every read: what decides whether it changed. */
function keyOf(board: LiveBoard): string {
  return JSON.stringify({ ...board, updatedAt: 0, staleAt: 0, updatedClock: '' });
}
