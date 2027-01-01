import { Platform } from 'react-native';

/** The Pane app icon's own colors (main/assets/icon-source.svg), the same in both themes. */
export const brandColors = { tile: '#080a0c', silver: ['#ffffff', '#f5f7f9', '#d7dce1'] } as const;

/**
 * The launch's colors, the same in both themes: the splash screen's background (app.json's
 * expo-splash-screen config, which must match), the cursor's accent, the swarm's agent statuses,
 * and the full stop's silver once it lands.
 */
export const launchColors = {
  background: '#010409',
  text: '#e6edf3',
  edge: 'rgba(230, 237, 243, 0.16)',
  cursor: '#2563eb',
  blue: '#58a6ff',
  green: '#3fb950',
  amber: '#d29922',
  violet: '#c084fc',
  white: '#ffffff',
  dot: '#eef1f4',
} as const;

/** The file viewer's colors, the same in both themes: dark like Photos, so a page or a picture stands out. */
export const viewerColors = {
  background: '#101113',
  text: '#ffffff',
  textMuted: 'rgba(255, 255, 255, 0.7)',
  fill: 'rgba(255, 255, 255, 0.12)',
  edge: 'rgba(255, 255, 255, 0.14)',
  dot: 'rgba(255, 255, 255, 0.35)',
  shadow: '#000000',
} as const;

/**
 * Machine colors by slot for the widgets and the Watch, which draw in the system's light or dark rather than
 * the chosen theme. Screens use the theme's own (useTheme().machine, from --color-machine-*).
 */
export const machineColors = {
  // The desktop's Light and Dark machine colours (--color-machine-* in frontend/src/styles/tokens/colors.css).
  light: ['#7c3aed', '#0e7490', '#bb3398', '#4d7c0f', '#975d01', '#ae5a70'],
  dark: ['#c4b5fd', '#67e8f9', '#fe8cc5', '#bef264', '#ffc762', '#fd7466'],
} as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
// --button-radius / --input-radius / --modal-radius 8, --card-radius 12.
export const radius = { sm: 6, md: 8, lg: 12, card: 14, hero: 20, pill: 999 } as const;

/** System fonts; sizes are the PWA's Tailwind scale (text-xs 12 … text-2xl 24). */
export const typography = {
  largeTitle: { fontSize: 24, lineHeight: 32, fontWeight: '700' }, // text-2xl bold
  title: { fontSize: 20, lineHeight: 28, fontWeight: '600' }, // text-xl semibold
  headline: { fontSize: 16, lineHeight: 24, fontWeight: '600' }, // text-base semibold
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' }, // text-base
  callout: { fontSize: 14, lineHeight: 20, fontWeight: '500' }, // text-sm medium
  subhead: { fontSize: 14, lineHeight: 20, fontWeight: '400' }, // text-sm
  footnote: { fontSize: 12, lineHeight: 16, fontWeight: '400' }, // text-xs
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '600' }, // text-xs section labels
  // Grouped lists (Settings), on the iOS Settings scale.
  rowTitle: { fontSize: 17, lineHeight: 22, fontWeight: '400' },
  rowValue: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  rowDetail: { fontSize: 13, lineHeight: 18, fontWeight: '400' }, // row subtitles, section footers
  sectionLabel: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
} as const;
export type TypographyVariant = keyof typeof typography;

export const monoFontFamily = Platform.select({ ios: 'Menlo', default: 'monospace' });
