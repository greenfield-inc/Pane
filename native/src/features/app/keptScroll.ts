/**
 * How far down each pushed list was, so a list that a fold's restart reopens comes back at the
 * same row (`ReopenLastScreen`). Kept in memory only, like the screens themselves. A list opened
 * by hand always starts at the top: its place is given back only right after a restart.
 */

/** The restart reopens its screens in one frame; a list mounting later than this was opened by hand. */
const REOPEN_WINDOW_MS = 5_000;

const offsets = new Map<string, number>();
let restorable = new Set<string>();
let restartedAt = Number.NEGATIVE_INFINITY;

/** A list scrolled. `list` names the list; a restart replays one computer's screens, so it names no computer. */
export function noteScroll(list: string, offset: number): void {
  offsets.set(list, Math.max(0, offset));
}

/** The app's screen restarted and its screens are reopening: the lists scrolled so far may take their place back. */
export function noteRestart(now: number = Date.now()): void {
  restorable = new Set(offsets.keys());
  restartedAt = now;
}

/** Where a mounting list starts: its place before the restart, once, or the top. */
export function takeScroll(list: string, now: number = Date.now()): number {
  if (restorable.delete(list) && now - restartedAt <= REOPEN_WINDOW_MS) return offsets.get(list) ?? 0;
  // Opened by hand: it starts at the top and fires no scroll, so its place from the last visit goes now.
  offsets.delete(list);
  return 0;
}

/** Forgets every list's place. */
export function forgetScrolls(): void {
  offsets.clear();
  restorable = new Set();
  restartedAt = Number.NEGATIVE_INFINITY;
}
