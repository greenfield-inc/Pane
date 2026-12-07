import type { CSSProperties } from 'react';
import { machineColorVar } from './MachineMark';

/** Where a tinted row sits in its run of rows of one machine: it rounds the band's ends (index.css, `.pane-machine-tint`). */
export type MachineRun = 'only' | 'first' | 'middle' | 'last';

/**
 * A row's machine as a tint: with the `pane-machine-tint` class (index.css), the row is washed in
 * the machine's tint (`--color-machine-N-tint`) with a short bar of its colour on the leading edge.
 */
export function machineTintStyle(slot: number): CSSProperties & Record<'--pane-machine-tint' | '--pane-machine-wash', string> {
  return { '--pane-machine-tint': machineColorVar(slot), '--pane-machine-wash': `var(--color-machine-${slot + 1}-tint)` };
}

/**
 * Each row's place in its run, for rows shown one under the other: a run is the rows of one machine
 * next to each other. A row with `breakAfter` (a Session showing its Panes under it) ends its run,
 * and the rows of a list start a run of their own, so a list is passed on its own.
 */
export function machineRuns(rows: ReadonlyArray<{ machineId: string; breakAfter?: boolean }>): MachineRun[] {
  return rows.map((row, index) => {
    const previous = rows[index - 1];
    const next = rows[index + 1];
    const joinsPrevious = previous !== undefined && !previous.breakAfter && previous.machineId === row.machineId;
    const joinsNext = next !== undefined && !row.breakAfter && next.machineId === row.machineId;
    if (joinsPrevious && joinsNext) return 'middle';
    if (joinsPrevious) return 'last';
    if (joinsNext) return 'first';
    return 'only';
  });
}

/** `machineRuns` keyed by each row's key. */
export function machineRunsByKey(rows: ReadonlyArray<{ key: string; machineId: string; breakAfter?: boolean }>): Map<string, MachineRun> {
  const runs = machineRuns(rows);
  return new Map(rows.map((row, index) => [row.key, runs[index] ?? 'only']));
}
