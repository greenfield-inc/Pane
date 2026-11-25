import { createContext, use, type ReactNode } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';

import { useTheme } from '@/theme';

import { bleedSides, columnSides, NO_SIDES, type Sides } from './sideInsets';
import { pageStyle } from './wash';

/** The sides the screen around this view keeps clear, and so how far a background has to run to reach the display's edges. */
const KeptClear = createContext<Sides | null>(null);

/**
 * Keeps a screen clear of what the system draws down a side of the display: the iPhone Duo's
 * status column (time, Wi-Fi and the Control Center ring at the top right, folded and unfolded,
 * which also takes the taps on anything under it) and the sensor housing of a phone on its side.
 * The stack wraps every route in it (`routeSides` picks the sides), so a screen pads only its top
 * and bottom itself. `page` draws the page's wash in the strips left clear; a sheet leaves it off
 * and shows its own glass there.
 */
export function SafeAreaSides({ sides, page = false, children }: { sides: Sides; page?: boolean; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <KeptClear value={sides}>
      <View style={[styles.fill, { paddingLeft: sides.left, paddingRight: sides.right }, page && pageStyle(colors, true)]}>{children}</View>
    </KeptClear>
  );
}

/** Whether a `SafeAreaSides` above already pads the sides, so a view under it must not pad them again. */
export function useSidesPadded(): boolean {
  return use(KeptClear) !== null;
}

/**
 * For a bar or panel with its own background inside `SafeAreaSides`: the background runs to the
 * screen's edges while what it holds stays clear of them. `padding` is the side padding it has anyway.
 */
export function useBleedSides(padding = 0): ViewStyle {
  return bleedSides(use(KeptClear) ?? NO_SIDES, padding);
}

/** One column of a screen split in two: what it holds bleeds only to the side that column touches. */
export function BleedColumn({ column, children }: { column: 'left' | 'right' | 'only'; children: ReactNode }) {
  const sides = use(KeptClear);
  return <KeptClear value={sides && columnSides(sides, column)}>{children}</KeptClear>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
