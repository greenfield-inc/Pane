import { StyleSheet, type ViewStyle } from 'react-native';

import { useReducedTransparency, useTheme } from '@/theme';

/**
 * A floating surface's fill and edge (Layers, muted): the bottom island, the approval pager and
 * sheets. Glass is a platform's colour, translucent just enough that its text reads over whatever
 * scrolls under it, with a faint edge of its own. There is no blur until the phone gets a native
 * one (glass M4). With Reduce transparency (Settings › Display, or iOS's setting), it is the
 * theme's solid raised colour; in High Legibility it is opaque with its border drawn.
 */
export function useGlass(): { style: ViewStyle; solid: boolean } {
  const { colors } = useTheme();
  const solid = useReducedTransparency();
  return {
    solid,
    style: {
      backgroundColor: solid ? colors.surfaceRaised : colors.glass,
      borderColor: colors.glassEdge,
      borderWidth: StyleSheet.hairlineWidth * 2,
    },
  };
}
