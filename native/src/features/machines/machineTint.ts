import { withAlpha } from '@/theme/withAlpha';

/** How strongly a row is washed in its machine's colour: enough to tell two machines apart, little enough to leave its text alone. */
export const MACHINE_WASH = { light: 0.05, dark: 0.09 } as const;

/**
 * A row's machine, shown without words: a light wash of the machine's colour over the row, and
 * the colour itself in a short bar on its leading edge. The row's spoken label still names the
 * machine, and so does the screen the row opens.
 */
export function machineRowTint(palette: readonly string[], slot: number, scheme: 'light' | 'dark'): { wash: string; edge: string } {
  const color = palette[slot % palette.length] ?? palette[0] ?? '#000000';
  return { wash: withAlpha(color, MACHINE_WASH[scheme]), edge: color };
}
