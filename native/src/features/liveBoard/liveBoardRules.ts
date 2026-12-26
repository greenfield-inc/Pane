import type { WidgetSnapshot } from '@/features/widgets/widgetSnapshot';

import { anyComputerAnswered, boardIsBusy, buildLiveBoard, LIVE_BOARD_REMOVE_MS, LIVE_BOARD_STALE_MS, type LiveBoard } from './liveBoard';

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
  /** The question the board last showed: a different one leading is the loud needs-you moment (S-5). */
  questionId: string | null;
  /** Epoch ms of the newest read a computer answered while the board is up: it goes `LIVE_BOARD_REMOVE_MS` after. */
  heardAt: number | null;
}

export const NO_BOARD: BoardMemory = { since: null, startedAt: null, quietSince: null, dismissed: false, sentKey: null, sentStaleAt: null, questionId: null, heardAt: null };

export type BoardStep =
  | { kind: 'none' }
  /** Put a board up. iPhone: only while Pane is on screen. */
  /**
   * `alert`: a question leads that the board did not show before, so this one is loud: the iPhone
   * opens the Dynamic Island and lights the Lock Screen (S-5). Every other start or update is quiet.
   */
  | { kind: 'start'; board: LiveBoard; alert: boolean }
  | { kind: 'update'; board: LiveBoard; alert: boolean }
  /** End the board on screen and start a fresh one with the same `since` (the 8-hour limit). */
  | { kind: 'renew'; board: LiveBoard; alert: boolean }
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
  const built = buildLiveBoard(snapshot, { since: memory.since ?? now, clock });
  // Nothing read yet: nothing to say.
  if (!built) return { step: { kind: 'none' }, memory };
  const busy = boardIsBusy(built);
  // With no computer answering, nothing is known: the board neither starts nor counts as quiet.
  const known = anyComputerAnswered(snapshot);
  // Only a read a computer answered is news. With none answering the snapshot's own time can be
  // the time of this failed read, so the board's age is measured from the newest answer it had.
  const heardAt = known ? Math.max(built.updatedAt, memory.heardAt ?? 0) : memory.heardAt ?? memory.startedAt ?? now;
  const heardRemoveAt = heardAt + LIVE_BOARD_REMOVE_MS;
  const quietSince = !up || !known || busy ? null : memory.quietSince ?? now;
  // A quiet board carries its ten-minute end, so Android takes it down on time with Pane in the
  // background, when no second run comes to end it.
  const removeAt = quietSince === null ? heardRemoveAt : Math.min(heardRemoveAt, quietSince + BOARD_IDLE_END_MS);
  const board: LiveBoard = { ...built, staleAt: Math.min(built.staleAt, heardAt + LIVE_BOARD_STALE_MS), removeAt };

  if (!up) {
    // Going quiet ends a dismissal: the next work brings the board back.
    const dismissed = memory.dismissed && (busy || !known);
    if (!busy || dismissed || !canStart) return { step: { kind: 'none' }, memory: { ...memory, dismissed } };
    return { step: { kind: 'start', board, alert: loud(memory, board) }, memory: sent({ ...NO_BOARD, since: now, startedAt: now, heardAt }, board) };
  }

  // Nothing fresh for an hour (the phone offline, every computer asleep): the board goes, and
  // Android's copy takes itself down at the same time with Pane not running (D-37).
  if (now >= heardRemoveAt) return { step: { kind: 'end', lingerMs: 0 }, memory: { ...NO_BOARD } };
  if (quietSince !== null && now - quietSince >= BOARD_IDLE_END_MS) {
    return { step: { kind: 'end', lingerMs: BOARD_LINGER_MS }, memory: { ...NO_BOARD } };
  }
  const next = { ...memory, quietSince, heardAt };
  if (canStart && memory.startedAt !== null && now - memory.startedAt >= BOARD_RENEW_AFTER_MS) {
    return { step: { kind: 'renew', board, alert: loud(memory, board) }, memory: sent({ ...next, startedAt: now }, board) };
  }
  const changed = keyOf(board) !== memory.sentKey;
  const ageing = memory.sentStaleAt !== null && board.staleAt > memory.sentStaleAt && memory.sentStaleAt - now <= BOARD_RESEND_BEFORE_STALE_MS;
  if (!changed && !ageing) return { step: { kind: 'none' }, memory: next };
  return { step: { kind: 'update', board, alert: loud(memory, board) }, memory: sent(next, board) };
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
  return { ...memory, sentKey: keyOf(board), sentStaleAt: board.staleAt, questionId: board.question?.id ?? null };
}

/** A question leads that the board did not show before. */
function loud(memory: BoardMemory, board: LiveBoard): boolean {
  return board.question !== null && board.question.id !== memory.questionId;
}

/** The memory as saved by any build, with what an older one lacks filled in; anything unreadable is no board. */
export function parseBoardMemory(text: string | null): BoardMemory {
  if (!text) return { ...NO_BOARD };
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return { ...NO_BOARD };
    const saved = value as Record<string, unknown>;
    const num = (key: string) => (typeof saved[key] === 'number' ? saved[key] : null);
    const str = (key: string) => (typeof saved[key] === 'string' ? saved[key] : null);
    return { since: num('since'), startedAt: num('startedAt'), quietSince: num('quietSince'), dismissed: saved.dismissed === true, sentKey: str('sentKey'), sentStaleAt: num('sentStaleAt'), questionId: str('questionId'), heardAt: num('heardAt') };
  } catch {
    return { ...NO_BOARD };
  }
}

/** The board without the times that move on every read: what decides whether it changed. */
function keyOf(board: LiveBoard): string {
  return JSON.stringify({ ...board, updatedAt: 0, staleAt: 0, removeAt: 0, updatedClock: '' });
}
