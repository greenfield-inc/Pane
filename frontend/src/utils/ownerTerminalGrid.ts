import type { FitAddon, ITerminalDimensions } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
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

/** The grid that would fill `container` while another screen's grid is drawn in it. */
export function proposeOwnGrid(container: HTMLElement, fit: FitAddon): ITerminalDimensions | undefined {
  const { scrollLeft, scrollTop } = container;
  scrollOverOwnerGrid(container, false);
  container.style.overflow = 'hidden';
  const grid = fit.proposeDimensions();
  scrollOverOwnerGrid(container, true);
  container.scrollTo(scrollLeft, scrollTop);
  return grid;
}
