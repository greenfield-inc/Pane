/**
 * Pure PTY-stream filter shared by terminalPanelManager. Kept separate so the
 * scanning rules are unit-testable without spawning a terminal.
 */
export interface SyncBlockClearFilterState {
  /** Inside a DEC 2026 synchronized-output block — persists across chunks. */
  inSyncBlock: boolean;
  /** Alternate screen active, tracked in stream order — persists across chunks. */
  filterInAltScreen: boolean;
  /** The previous chunk's unfinished escape sequence, so a marker split across two reads still counts. */
  filterSequenceTail?: string;
}

/** Ends a DEC 2026 synchronized-output block: the frame before it is complete. */
export const SYNC_END = '\x1b[?2026l';

/** The sequences that change filter state, each with the change it makes. All are the same length. */
const STATE_MARKERS: ReadonlyMap<string, (state: SyncBlockClearFilterState) => void> = new Map([
  ['\x1b[?2026h', (state: SyncBlockClearFilterState) => { state.inSyncBlock = true; }],
  [SYNC_END, state => { state.inSyncBlock = false; }],
  ['\x1b[?1049h', state => { state.filterInAltScreen = true; }],
  ['\x1b[?1049l', state => { state.filterInAltScreen = false; }],
]);
const MARKER_LENGTH = SYNC_END.length;

/** Every state marker, and the clear-screen this filter strips. */
// oxlint-disable-next-line eslint/no-control-regex -- ESC starts the sequences this finds
const MARKER_OR_CLEAR = /\x1b\[(?:\?(?:2026|1049)[hl]|2J)/g;

/**
 * Strips \x1b[2J (clear-screen) sequences that appear inside DEC Mode 2026
 * synchronized-output blocks while the NORMAL buffer is active. Claude Code
 * uses these blocks for its inline (normal-buffer) redraws; the clear-screen
 * causes xterm.js to reset scroll position, yanking users away from where
 * they were reading.
 *
 * On the ALTERNATE screen (Claude Code fullscreen mode, vim, etc.) the clear
 * is passed through untouched: there is no scrollback to protect, and the
 * app relies on \x1b[2J to wipe the previous frame when it repaints after a
 * resize. Stripping it left stale glyphs from the old geometry behind the new
 * frame — visible as duplicated/overlapping text after resizing the pane.
 *
 * Alt-screen transitions (\x1b[?1049h / \x1b[?1049l) are tracked inside the
 * scan so a chunk containing both an alt-screen enter and a clear is handled
 * in stream order. State (inSyncBlock, filterInAltScreen, and a marker cut
 * off at the end of a chunk) persists across chunk boundaries on the
 * terminal object.
 */
export function filterSyncBlockClears(terminal: SyncBlockClearFilterState, data: string): string {
  // A marker split across two reads: its first bytes already went out with
  // the previous chunk, so only its state change applies here.
  const tail = terminal.filterSequenceTail ?? '';
  const joined = tail + data;
  let scanFrom = 0;
  const splitMarker = tail ? STATE_MARKERS.get(joined.slice(0, MARKER_LENGTH)) : undefined;
  if (splitMarker) {
    splitMarker(terminal);
    scanFrom = MARKER_LENGTH - tail.length;
  }
  const end = joined.slice(1 - MARKER_LENGTH);
  const escape = end.lastIndexOf('\x1b');
  terminal.filterSequenceTail = escape >= 0 ? end.slice(escape) : '';

  let result = '';
  let copied = 0;
  MARKER_OR_CLEAR.lastIndex = scanFrom;
  for (let match = MARKER_OR_CLEAR.exec(data); match; match = MARKER_OR_CLEAR.exec(data)) {
    const applyMarker = STATE_MARKERS.get(match[0]);
    if (applyMarker) {
      applyMarker(terminal);
    } else if (terminal.inSyncBlock && !terminal.filterInAltScreen) {
      // Strip the clear-screen: scroll position preserved in xterm.js
      result += data.slice(copied, match.index);
      copied = MARKER_OR_CLEAR.lastIndex;
    }
  }

  return copied === 0 ? data : result + data.slice(copied);
}
