import type { ViewStyle } from 'react-native';

import type { ThemeColors } from '@/theme';

/**
 * A page's background in Layers (muted): the page colour with a faint wash of the theme's accent
 * running from the top. Black themes and High Legibility have no wash (themePalettes.ts), so their
 * page is one plain colour. `grouped` is a grouped page's (Settings) colour.
 */
export function pageStyle(colors: Pick<ThemeColors, 'background' | 'grouped' | 'wash' | 'washGrouped'>, grouped = false): ViewStyle {
  const page = grouped ? colors.grouped : colors.background;
  const top = grouped ? colors.washGrouped : colors.wash;
  if (top === page) return { backgroundColor: page };
  return { backgroundColor: page, experimental_backgroundImage: `linear-gradient(165deg, ${top} 0%, ${page} 55%)` };
}
