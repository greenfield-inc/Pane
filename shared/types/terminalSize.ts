import { boundary } from '../validation/boundaryDecoder';

/**
 * Who sets a terminal's size. Several screens can show one terminal, and it has one size: the
 * screen the person last used sets it, and every other screen draws at that size.
 */
interface TerminalSize {
  cols: number;
  rows: number;
  /** The owner's viewer id, without the device it belongs to; empty for a client too old to send one. */
  viewerId: string;
  /** The owner's device, as a person knows it ("iPhone"). A read-only device isn't told. */
  label?: string;
}

/** `terminal:size`: a terminal's size, or the screen that sets it, changed. */
export interface TerminalSizeEvent extends TerminalSize { panelId: string }

/** What `terminal:resize` answers: the size the terminal has now. Older hosts answer nothing. */
export interface TerminalSizeAnswer extends TerminalSize { owned: boolean }

const terminalSizeFields = {
  cols: boundary.number,
  rows: boundary.number,
  viewerId: boundary.string,
  label: boundary.optional(boundary.string),
};

export const terminalSizeEventSchema = boundary.object({ panelId: boundary.string, ...terminalSizeFields });
export const terminalSizeAnswerSchema = boundary.object({ ...terminalSizeFields, owned: boundary.boolean });

export interface TerminalResizeOptions {
  /** Makes the program redraw even at the size it has. */
  force?: boolean;
  /** The screen asking. Without one the host can't tell a resize from a use, so it counts as both. */
  viewerId?: string;
  /** The person just opened, returned to, clicked or typed in this terminal here. */
  claim?: boolean;
}

/**
 * How often a client on another device re-announces the terminal it shows. The host gives the size
 * back after missing two, so a phone that loses its network holds the desktop's terminal under a minute.
 */
export const SCREEN_ANNOUNCE_MS = 20_000;

/** The largest grid a screen may ask for: well past any real screen, and small enough for every viewer to draw. */
export const MAX_TERMINAL_GRID = { cols: 1_000, rows: 500 } as const;

/** A grid a screen can draw: whole, positive and within `MAX_TERMINAL_GRID`. */
export function isDrawableGrid(grid: { cols: number; rows: number } | null | undefined): grid is { cols: number; rows: number } {
  return !!grid && Number.isInteger(grid.cols) && Number.isInteger(grid.rows) && grid.cols >= 1 && grid.rows >= 1
    && grid.cols <= MAX_TERMINAL_GRID.cols && grid.rows <= MAX_TERMINAL_GRID.rows;
}
