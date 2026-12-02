import { withAlpha } from '@/theme/withAlpha';

/** How strongly a row is washed in its machine's colour: enough to tell two machines apart, little enough to leave its text alone. */
const MACHINE_WASH = { light: 0.05, dark: 0.09 } as const;

/**
 * A row's machine, shown without words: a light wash of the machine's colour over the row, and
 * the colour itself in a short bar on its leading edge. The row's spoken label still names the
 * machine, and so does the screen the row opens.
 */
export function machineRowTint(palette: readonly string[], slot: number, scheme: 'light' | 'dark'): { wash: string; edge: string } {
  const color = palette[slot % palette.length] ?? palette[0] ?? '#000000';
  return { wash: withAlpha(color, MACHINE_WASH[scheme]), edge: color };
}

/** The most of a machine's name a row's detail line gives it, so a long name leaves room for what follows. */
const DETAIL_NAME_MAX = 16;

/** A machine's name for the start of a row's detail line: whole when short, else cut with an ellipsis. */
export function machineDetailName(name: string): string {
  const letters = Array.from(name.trim());
  return letters.length <= DETAIL_NAME_MAX ? letters.join('') : `${letters.slice(0, DETAIL_NAME_MAX - 1).join('').trimEnd()}…`;
}
