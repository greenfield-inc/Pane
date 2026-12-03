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

/**
 * Machine colors by slot for the widgets and the Watch, which draw in the system's light or dark rather than
 * the chosen theme. Screens use the theme's own (useTheme().machine, from --color-machine-*).
 */
export const machineColors = {
  // The desktop's Light and Dark machine colours (--color-machine-* in frontend/src/styles/tokens/colors.css).
  light: ['#7c3aed', '#0e7490', '#db2777', '#4d7c0f', '#c2410c', '#e11d48'],
  dark: ['#c4b5fd', '#67e8f9', '#f9a8d4', '#bef264', '#fdba74', '#fb7185'],
} as const;

/**
 * Code colors by highlight.js scope, from GitHub's light and dark themes (github.css,
 * github-dark.css), picked by the theme's light or dark base: the desktop has no per-theme code
 * colours. Scopes not listed draw in the text color.
 */
export const syntaxColors = {
  light: {
    keyword: '#cf222e', 'meta keyword': '#cf222e', doctag: '#cf222e', 'template-tag': '#cf222e',
    title: '#8250df', 'title.function': '#8250df',
    type: '#953800', built_in: '#953800', 'title.class': '#953800', variable: '#953800', params: '#1f2328',
    attr: '#0550ae', attribute: '#0550ae', literal: '#0550ae', meta: '#0550ae', number: '#0550ae', operator: '#0550ae', selector: '#0550ae', property: '#0550ae',
    string: '#0a3069', regexp: '#0a3069', symbol: '#0a3069',
    comment: '#6e7781', quote: '#6e7781',
    name: '#116329', 'selector-tag': '#116329', tag: '#116329',
    addition: '#116329', deletion: '#82071e', section: '#0550ae', bullet: '#953800',
  },
  dark: {
    keyword: '#ff7b72', 'meta keyword': '#ff7b72', doctag: '#ff7b72', 'template-tag': '#ff7b72',
    title: '#d2a8ff', 'title.function': '#d2a8ff',
    type: '#ffa657', built_in: '#ffa657', 'title.class': '#ffa657', variable: '#ffa657', params: '#c9d1d9',
    attr: '#79c0ff', attribute: '#79c0ff', literal: '#79c0ff', meta: '#79c0ff', number: '#79c0ff', operator: '#79c0ff', selector: '#79c0ff', property: '#79c0ff',
    string: '#a5d6ff', regexp: '#a5d6ff', symbol: '#a5d6ff',
    comment: '#8b949e', quote: '#8b949e',
    name: '#7ee787', 'selector-tag': '#7ee787', tag: '#7ee787',
    addition: '#aff5b4', deletion: '#ffdcd7', section: '#1f6feb', bullet: '#f2cc60',
  },
} as const satisfies Record<'light' | 'dark', Record<string, string>>;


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
