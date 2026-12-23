import { memo, useMemo } from 'react';
import { DEFAULT_TERMINAL_FONT_SIZE } from '../../../../shared/types/appearance';
import { useConfigStore } from '../../stores/configStore';
import { buildTerminalFontFamily, DEFAULT_TERMINAL_FONT_FAMILY } from '../../utils/terminalTheme';
import { wasTerminalRevealed } from '../../utils/revealedTerminals';
import { measureTerminalCell } from '../../utils/terminalCellSize';
import { Skeleton } from '../ui/Skeleton';

/** Where xterm draws its first cell (index.css `.xterm` padding plus `.xterm-screen` margin). */
const SCREEN_LEFT_PX = 12;
const SCREEN_TOP_PX = 9;
/** Bones cover the middle of a cell's height, like a line of text. */
const BONE_HEIGHT_RATIO = 0.5;

/** One row's text extent in cells, [first non-blank, end); [0, 0] is a blank row. */
type RowExtent = readonly [number, number];

/**
 * A screen of transcript for a terminal never shown in this window: wrapped
 * paragraphs with blank lines between them, the way an agent's output reads.
 */
const TRANSCRIPT: readonly RowExtent[] = [
  [0, 46], [2, 71], [2, 64], [0, 0],
  [0, 58], [2, 77], [2, 69], [2, 40], [0, 0],
  [0, 36], [2, 74], [2, 52], [0, 0],
  [0, 62], [2, 80], [2, 75], [2, 66], [2, 28], [0, 0],
  [0, 49], [2, 72], [2, 57], [0, 0],
];
/** Enough rows for a tall window; the surface clips the rest. */
const TRANSCRIPT_SCREEN = [...TRANSCRIPT, ...TRANSCRIPT, ...TRANSCRIPT];
const DEFAULT_VISIBLE_ROWS = 48;

/**
 * The loading skeleton of a terminal: one bone per line of text, on xterm's
 * own cell grid. A terminal this window revealed before is cached content and
 * gets the plain surface, with no bones.
 */
export const TerminalSkeleton = memo(function TerminalSkeleton({ panelId, chain, rows = DEFAULT_VISIBLE_ROWS }: {
  /** The terminal this stands in for, when known. */
  panelId?: string;
  /** The Pane or Session being opened (Skeleton's `chain`). */
  chain?: string;
  /** Maximum rows to draw (clipped by the container); keeps short docks light. */
  rows?: number;
}) {
  const fontFamily = useConfigStore(state => state.config?.terminalFontFamily) || DEFAULT_TERMINAL_FONT_FAMILY;
  const fontSize = useConfigStore(state => state.config?.terminalFontSize) || DEFAULT_TERMINAL_FONT_SIZE;
  const cell = useMemo(() => measureTerminalCell(buildTerminalFontFamily(fontFamily), fontSize), [fontFamily, fontSize]);
  const boneHeight = Math.round(cell.height * BONE_HEIGHT_RATIO);
  const revealed = Boolean(panelId && wasTerminalRevealed(panelId));
  const boneRows = useMemo(() => {
    if (revealed) return null;
    const count = Math.min(rows, TRANSCRIPT_SCREEN.length);
    const items = [];
    for (let row = 0; row < count; row += 1) {
      const [start, end] = TRANSCRIPT_SCREEN[row];
      items.push(
        <div key={row} className="relative" style={{ height: cell.height }}>
          {end > start && (
            <div className="skeleton-bone absolute rounded-sm bg-surface-tertiary" style={{
              left: start * cell.width,
              width: (end - start) * cell.width,
              top: (cell.height - boneHeight) / 2,
              height: boneHeight,
            }} />
          )}
        </div>
      );
    }
    return items;
  }, [revealed, rows, cell.height, cell.width, boneHeight]);

  if (revealed) return <div aria-hidden="true" className="absolute inset-0" />;

  return (
    <Skeleton testId="terminal-skeleton" chain={chain} className="absolute inset-0"
      style={{ paddingLeft: SCREEN_LEFT_PX, paddingTop: SCREEN_TOP_PX }}>
      {boneRows}
    </Skeleton>
  );
});
