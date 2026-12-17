import { StyleSheet } from 'react-native';

import { Glass } from '@/ui';

import { useFolded } from './BesideColumn';
import { STATUS_COLUMN_HEIGHT, STRIP_BUTTON, STRIP_TRAILING } from './statusColumn';

/**
 * Glass behind the status column's clock and Wi-Fi, for a screen that runs under the column (the folded
 * Duo's Home and Sessions): what scrolls under them blurs, so they stay readable.
 */
export function ClockGlass() {
  if (!useFolded()) return null;
  return <Glass pointerEvents="none" style={styles.clock} />;
}

const WIDTH = STRIP_BUTTON + 16;

const styles = StyleSheet.create({
  // Over the column's pill (y = 20 to 156), on the strip's axis.
  clock: { position: 'absolute', top: 14, right: STRIP_TRAILING - 8, width: WIDTH, height: STATUS_COLUMN_HEIGHT - 6, borderRadius: WIDTH / 2, zIndex: 9 },
});
