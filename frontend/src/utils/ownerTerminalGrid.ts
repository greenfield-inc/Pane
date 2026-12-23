import type { FitAddon, ITerminalDimensions } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import { isModifierOnlyKey } from '../../../shared/utils/keyboardChords';
import type { MissionControlSnapshotRequest, MissionControlSnapshotResult } from '../../../shared/types/missionControl';

/** How often a shown read-only terminal checks whether its owner resized it. */
export const OWNER_GRID_CHECK_MS = 10_000;

type ReadSnapshots = (request: MissionControlSnapshotRequest) => Promise<MissionControlSnapshotResult | undefined>;

const desktopSnapshots: ReadSnapshots = async (request) => (await window.electronAPI.missionControl.snapshots(request)).data;

/** A terminal's size on the computer that runs it; null when it isn't running or that computer didn't answer. */
async function readOwnerGrid(panelId: string, read: ReadSnapshots): Promise<{ cols: number; rows: number } | null> {
  const result = await read({ panelIds: [panelId], maxLines: 1 }).catch(() => undefined);
  const snapshot = result?.snapshots.find((candidate) => candidate.panelId === panelId);
  return snapshot?.cols && snapshot.rows ? { cols: snapshot.cols, rows: snapshot.rows } : null;
}

/**
 * A read-only viewer never resizes the owner's terminal, and its output only lines up at the owner's
 * size: draws at that size instead of fitting this window. True when the grid changed.
 */
export async function adoptOwnerGrid(panelId: string, terminal: Terminal, read: ReadSnapshots = desktopSnapshots): Promise<boolean> {
  const grid = await readOwnerGrid(panelId, read);
  if (!grid || (terminal.cols === grid.cols && terminal.rows === grid.rows)) return false;
  terminal.resize(grid.cols, grid.rows);
  return true;
}

/** Whether the owner's terminal has another size than this one draws at. */
export async function ownerGridChanged(panelId: string, terminal: Terminal, read: ReadSnapshots = desktopSnapshots): Promise<boolean> {
  const grid = await readOwnerGrid(panelId, read);
  return grid !== null && (terminal.cols !== grid.cols || terminal.rows !== grid.rows);
}

/** How far a finger may drift and still be tapping. */
const TAP_SLOP_PX = 10;

/** Room for the line over the last rows that says whose size it is (`TerminalSizeOwnerLine`). */
const OWNER_LINE_ROOM = '2.75rem';

/**
 * Lets `container` scroll over another screen's grid, which can be larger than it, or stops that.
 * Set on the element rather than by a render, since the next fit measures it at once.
 */
export function scrollOverOwnerGrid(container: HTMLElement | null, scrolls: boolean): void {
  if (!container) return;
  container.style.overflow = scrolls ? 'auto' : '';
  container.style.paddingBottom = scrolls ? OWNER_LINE_ROOM : '';
  // xterm's element is as tall as the container; as tall as the grid, the padding starts after the last row.
  const terminal = container.querySelector<HTMLElement>('.xterm');
  if (terminal) terminal.style.height = scrolls ? 'max-content' : '';
}

/** Whether a key types into the terminal. Windows programs can ask for Shift, Ctrl and the lock keys too, which a person presses without using the terminal. */
export function typesInto(event: KeyboardEvent): boolean {
  return !isModifierOnlyKey(event.key) && event.key !== 'NumLock' && event.key !== 'ScrollLock';
}

/**
 * Calls `onTap` for a finger's tap on `container`, and lets a swipe pan a grid larger than it: sideways
 * always, and up and down when `panVertically` says xterm has no scrollback to move instead (a
 * full-screen program). xterm handles touches itself, so the browser sends no click and pans nothing.
 */
export function followTouches(container: HTMLElement, onTap: () => void, panVertically: () => boolean): () => void {
  let from: { x: number; y: number; left: number; top: number } | null = null;
  let moved = false;
  const start = ({ touches: [touch, second] }: TouchEvent) => {
    from = touch && !second ? { x: touch.clientX, y: touch.clientY, left: container.scrollLeft, top: container.scrollTop } : null;
    moved = false;
  };
  const move = ({ touches: [touch] }: TouchEvent) => {
    if (!from || !touch) return;
    const x = touch.clientX - from.x;
    const y = touch.clientY - from.y;
    if (Math.hypot(x, y) > TAP_SLOP_PX) moved = true;
    if (!moved) return;
    container.scrollLeft = from.left - x;
    if (panVertically()) container.scrollTop = from.top - y;
  };
  const end = () => {
    if (from && !moved) onTap();
    from = null;
  };
  const cancel = () => { from = null; };
  const options = { capture: true, passive: true };
  container.addEventListener('touchstart', start, options);
  container.addEventListener('touchmove', move, options);
  container.addEventListener('touchend', end, options);
  container.addEventListener('touchcancel', cancel, options);
  return () => {
    container.removeEventListener('touchstart', start, options);
    container.removeEventListener('touchmove', move, options);
    container.removeEventListener('touchend', end, options);
    container.removeEventListener('touchcancel', cancel, options);
  };
}

/** The grid that would fill `container` while another screen's grid is drawn in it. With `atEnd`, a container that just shrank still shows the last rows. */
export function proposeOwnGrid(container: HTMLElement, fit: FitAddon, atEnd: boolean): ITerminalDimensions | undefined {
  const { scrollLeft, scrollTop } = container;
  scrollOverOwnerGrid(container, false);
  container.style.overflow = 'hidden';
  const grid = fit.proposeDimensions();
  scrollOverOwnerGrid(container, true);
  container.scrollTo(scrollLeft, atEnd ? container.scrollHeight : scrollTop);
  return grid;
}
