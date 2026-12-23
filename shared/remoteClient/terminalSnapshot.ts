/** What `terminal:getState` returns that a remote viewer replays (a subset of `TerminalPanelState`). */
export interface HostTerminalSnapshot {
  scrollbackBuffer?: string | string[];
  alternateScreenBuffer?: string;
  isAlternateScreen?: boolean;
  serializedBuffer?: string;
  /** Only from a host that announces each size (`terminal:size`). */
  grid?: { cols: number; rows: number };
}

const SETTLE_READS = 5;
const SETTLE_WAIT_MS = 25;

/**
 * Reads a terminal's snapshot again while output arrives during the read. The host can send that
 * output after it took the snapshot, so resetting to the snapshot would wipe it: a program that
 * redraws once, as after a resize, would stay half drawn. A terminal that never stops printing gets
 * the last read, and draws over it.
 */
export async function readSettledSnapshot<T>(read: () => Promise<T>, outputSeen: () => number): Promise<T> {
  for (let reads = 1; ; reads++) {
    const before = outputSeen();
    const state = await read();
    if (outputSeen() === before || reads === SETTLE_READS) return state;
    await new Promise(resolve => setTimeout(resolve, SETTLE_WAIT_MS));
  }
}

/** The text a fresh remote terminal writes to show what the host's terminal shows now. */
export function terminalSnapshotText(state: HostTerminalSnapshot | null): string {
  if (!state) return '';
  if (state.isAlternateScreen) return state.serializedBuffer ?? state.alternateScreenBuffer ?? '';
  const scrollback = Array.isArray(state.scrollbackBuffer)
    ? state.scrollbackBuffer.join('')
    : state.scrollbackBuffer ?? '';
  return scrollback || state.serializedBuffer || '';
}
