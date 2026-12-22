import { closeSync, constants, openSync } from 'fs';
import type * as pty from '@lydell/node-pty';

/**
 * macOS and Linux drop a terminal's unread output when its last program exits, so a Pane too busy to
 * read at that moment would lose it. With the terminal open here too, node-pty reads the rest before
 * it reports the exit (200 ms later).
 */
export function holdOpenUntilExit(terminal: pty.IPty): void {
  // SAFETY: node-pty's Unix terminal has ptsName, the terminal's device path; its types leave it out.
  const { ptsName } = terminal as pty.IPty & { ptsName?: string };
  if (!ptsName) return;
  try {
    const held = openSync(ptsName, constants.O_RDWR | constants.O_NOCTTY);
    terminal.onExit(() => closeSync(held));
  } catch (error) {
    console.warn('[Terminal] Could not hold a command\'s terminal open; its last output may be cut:', error);
  }
}
