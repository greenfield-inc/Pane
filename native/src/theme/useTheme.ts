import { useColorScheme } from 'react-native';

import { activeTheme } from './appearance';
import { useAppearancePreferences } from './appearancePreferences';
import { scaleType } from './display';
import { useDisplayPreferences } from './displayPreferences';
import { phoneTheme } from './themePalettes';
import { radius, spacing, syntaxColors, typography } from './tokens';

type Typography = typeof typography;
const scaledTypography = new Map<number, Typography>();

/** The type scale at a UI scale, made once per scale so every screen shares it. */
function typographyAt(scale: number): Typography {
  let scaled = scaledTypography.get(scale);
  if (!scaled) {
    // SAFETY: built from every entry of `typography`, so it has exactly its keys.
    scaled = Object.fromEntries(Object.entries(typography).map(([name, style]) => [name, scaleType(style, scale)])) as Typography;
    scaledTypography.set(scale, scaled);
  }
  return scaled;
}

/**
 * The chosen theme (Settings › Display › Appearance) and the sizes every screen draws with. With
 * "Follow system" on, the phone's light or dark setting picks between the two chosen themes, and a
 * change redraws at once. `scheme` is the theme's own base, light or dark, not the system's.
 */
export function useTheme() {
  const system = useColorScheme() === 'light' ? 'light' : 'dark';
  const appearance = useAppearancePreferences(state => state.appearance);
  const { theme, scheme, colors, terminal, chat, machine } = phoneTheme(activeTheme(appearance, system));
  /** Settings › Display › UI scale: text and icons draw at this multiple. */
  const uiScale = useDisplayPreferences(state => state.uiScale);
  return { theme, scheme, chat, colors, machine, terminal, syntax: syntaxColors[scheme] as Readonly<Record<string, string>>, spacing, radius, typography: typographyAt(uiScale), uiScale } as const;
}
