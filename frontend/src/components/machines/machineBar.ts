import type { CSSProperties } from 'react';
import { machineColorVar } from './MachineMark';

/**
 * A row's machine as a faint bar of its colour on the leading edge, with the `pane-machine-bar` class
 * (index.css). The row has no wash, and its hover and selected shades are the sidebar's own (D-122).
 */
export function machineBarStyle(slot: number): CSSProperties & Record<'--pane-machine-color', string> {
  return { '--pane-machine-color': machineColorVar(slot) };
}
