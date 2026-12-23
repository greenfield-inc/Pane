import type { Terminal } from '@xterm/xterm';

/** Where a terminal was left scrolled up: the rows on screen, and how far they were from its end. */
interface TerminalPlace {
  rows: string[];
  up: number;
}

/**
 * The terminals left scrolled up, kept across unmounts: switching Sessions or Panes unmounts them, and
 * a new one starts empty at its end. One that has not been put back yet is still where it was left.
 */
const places = new Map<string, TerminalPlace>();

const rowAt = (terminal: Terminal, line: number) => terminal.buffer.active.getLine(line)?.translateToString(true) ?? '';

/** Notes where a terminal that goes away was scrolled to. A full-screen program keeps its own place. */
export function keepTerminalPlace(panelId: string, terminal: Terminal): void {
  if (places.has(panelId)) return;
  const { type, baseY, viewportY } = terminal.buffer.active;
  if (type !== 'normal' || viewportY >= baseY) return;
  places.set(panelId, { rows: Array.from({ length: terminal.rows }, (_, row) => rowAt(terminal, viewportY + row)), up: baseY - viewportY });
}

export function terminalPlace(panelId: string): TerminalPlace | undefined {
  return places.get(panelId);
}

export function forgetTerminalPlace(panelId: string): void {
  places.delete(panelId);
}

/** The line that puts the same rows back on screen, however much came in below them. Rows that are gone, or wrapped at another width, leave it as far from the end. */
export function lineOfPlace(terminal: Terminal, { rows, up }: TerminalPlace): number {
  const { baseY } = terminal.buffer.active;
  for (let top = baseY; top >= 0; top--) if (rows.every((text, row) => rowAt(terminal, top + row) === text)) return top;
  return Math.max(0, baseY - up);
}
