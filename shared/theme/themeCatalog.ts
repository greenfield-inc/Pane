import type { Theme } from '../types/appearance';

/**
 * The shipped themes as both apps list them: picker order, labels, families and
 * shape, sharp or rounded corners (the light or dark base is themeBase in
 * ../types/appearance). The desktop's colours live in
 * frontend/src/styles/tokens/colors.css; generatedThemePalettes.ts carries
 * them resolved, for the phone.
 */

export type ThemeFamily = 'Standard' | 'Neon' | 'Editorial' | 'Retro' | 'Atmosphere' | 'Accessibility';

/**
 * Which window base the desktop's new look draws: `sharp` themes get flat,
 * borderless blocks (the Hybrid), `rounded` themes get rounded platforms over a
 * wash (Layers). It follows the theme's card corners (--card-radius in
 * frontend/src/styles/tokens/effects.css): sharp at SHARP_THEME_MAX_CARD_RADIUS_PX
 * or less. themeCorners.test.ts keeps the two in step. The phone ignores it.
 */
export type ThemeCorners = 'sharp' | 'rounded';

/** The 4 px and 6 px card corners are sharp (D-30); 8 px and up are rounded. */
export const SHARP_THEME_MAX_CARD_RADIUS_PX = 6;

export interface ThemeOption {
  id: Theme;
  label: string;
  /** One-line vibe shown under the label in theme pickers. */
  description: string;
  /** Picker group. The Appearance Select renders one labelled group per family; the Home dropdown is flat. */
  family: ThemeFamily;
  corners: ThemeCorners;
}

// Picker order: the original themes first (their long-standing order), then the
// 15 batch themes grouped by family — neon, editorial, retro, atmosphere,
// accessibility. Every Theme id must appear here exactly once.
const THEME_OPTIONS = [
  { id: 'light-rounded', label: 'Light (rounded)', description: 'Clean white with rounded, islanded panels', family: 'Standard', corners: 'rounded' },
  { id: 'light', label: 'Light (sharp)', description: 'Clean white, flat edge-to-edge chrome', family: 'Standard', corners: 'sharp' },
  { id: 'forge', label: 'Forge', description: 'IntelliJ-style two-tone graphite with a blue accent', family: 'Standard', corners: 'sharp' },
  { id: 'night-owl', label: 'Night Owl', description: 'Warm rose and crimson, no blue light', family: 'Standard', corners: 'sharp' },
  { id: 'night-owl-oled', label: 'Night Owl (OLED)', description: 'Night Owl on pure-black foundations', family: 'Standard', corners: 'sharp' },
  { id: 'graphite', label: 'Graphite', description: 'Plain neutral grays with a blue accent', family: 'Standard', corners: 'rounded' },
  { id: 'dusk', label: 'Dusk', description: 'Achromatic navy-gray with soft radii', family: 'Standard', corners: 'rounded' },
  { id: 'dusk-oled', label: 'Dusk (OLED)', description: 'Dusk on pure-black foundations', family: 'Standard', corners: 'rounded' },
  { id: 'ember', label: 'Ember', description: 'Synthwave graphite with a copper-pink glow', family: 'Standard', corners: 'rounded' },
  { id: 'aurora', label: 'Aurora', description: 'Rosé Pine-inspired romantic dark', family: 'Standard', corners: 'rounded' },
  { id: 'terracotta', label: 'Terracotta', description: 'Warm dusty earth tones, no blue light', family: 'Standard', corners: 'sharp' },
  { id: 'dark', label: 'Dark (sharp)', description: 'GitHub-style dark, flat edge-to-edge chrome', family: 'Standard', corners: 'sharp' },
  { id: 'oled', label: 'OLED Black (sharp)', description: 'True black for OLED displays', family: 'Standard', corners: 'sharp' },
  { id: 'synthwave', label: 'Synthwave', description: 'Violet-black with magenta and cyan neon accents.', family: 'Neon', corners: 'rounded' },
  { id: 'acid', label: 'Acid Terminal', description: 'Charcoal-black with electric lime and amber accents.', family: 'Neon', corners: 'sharp' },
  { id: 'tokyo-rain', label: 'Tokyo Rain', description: 'Blue-black with pink and blue signage accents.', family: 'Neon', corners: 'rounded' },
  { id: 'folio', label: 'Folio', description: 'Paper & ink — warm cream, near-black type, one vermilion accent.', family: 'Editorial', corners: 'sharp' },
  { id: 'newsprint', label: 'Newsprint', description: 'Cool grey stock, graphite type, halftone surfaces, ink-blue accent.', family: 'Editorial', corners: 'sharp' },
  { id: 'walnut', label: 'Walnut', description: 'Vellum & walnut — warm brown-black, parchment type, brass accent.', family: 'Editorial', corners: 'rounded' },
  { id: 'amber-crt', label: 'Amber CRT', description: 'Amber phosphor on black-brown glass', family: 'Retro', corners: 'rounded' },
  { id: 'teletype', label: 'Teletype', description: 'Brown ink on warm paper, burnt-orange accents', family: 'Retro', corners: 'rounded' },
  { id: 'dot-matrix', label: 'Dot Matrix', description: 'Monochrome LCD green on olive-black', family: 'Retro', corners: 'sharp' },
  { id: 'haar', label: 'Haar', description: 'Pre-dawn sea fog — cold blue-white surfaces, ink text', family: 'Atmosphere', corners: 'rounded' },
  { id: 'abyss', label: 'Abyss', description: 'Deep ocean — near-black navy, bioluminescent teal accent', family: 'Atmosphere', corners: 'rounded' },
  { id: 'understory', label: 'Understory', description: 'Forest floor — moss greens, bark-brown chrome, lichen accent', family: 'Atmosphere', corners: 'rounded' },
  { id: 'colorblind-safe', label: 'Colorblind Safe', description: 'Dark. Okabe-Ito status, diff and terminal colors, readable with any color-vision deficiency.', family: 'Accessibility', corners: 'rounded' },
  { id: 'low-fatigue', label: 'Low Fatigue', description: 'Warm sepia-dark for long sessions: low blue, no pure white, soft ≥4.5:1 text.', family: 'Accessibility', corners: 'rounded' },
  { id: 'high-legibility', label: 'High Legibility', description: 'Light. 7:1+ body text, crisp 3:1 borders and focus rings, color only for state.', family: 'Accessibility', corners: 'rounded' },
] as const satisfies readonly ThemeOption[];

type CoveredTheme = (typeof THEME_OPTIONS)[number]['id'];

// SAFETY: the cast narrows Object.fromEntries' string-keyed result to the ids that are
// literally present in THEME_OPTIONS; assigning that to Record<Theme, string> is a
// compile-time check that every Theme id has an entry (a missing id fails typecheck).
const THEME_LABELS: Record<Theme, string> = Object.fromEntries(
  THEME_OPTIONS.map((option) => [option.id, option.label]),
) as Record<CoveredTheme, string>;

export const getThemeLabel = (theme: Theme): string => THEME_LABELS[theme];

// SAFETY: as THEME_LABELS above; a missing id fails typecheck.
const THEME_CORNERS: Record<Theme, ThemeCorners> = Object.fromEntries(
  THEME_OPTIONS.map((option) => [option.id, option.corners]),
) as Record<CoveredTheme, ThemeCorners>;

export const getThemeCorners = (theme: Theme): ThemeCorners => THEME_CORNERS[theme];

/** Every theme, in picker order. Any theme can fill either System slot, so pickers never filter. */
export const ALL_THEME_OPTIONS: readonly ThemeOption[] = THEME_OPTIONS;

/** THEME_OPTIONS partitioned by family, in first-appearance order. */
export const THEME_OPTION_GROUPS: ReadonlyArray<{ family: ThemeFamily; options: readonly ThemeOption[] }> = (() => {
  const groups: Array<{ family: ThemeFamily; options: ThemeOption[] }> = [];
  for (const option of THEME_OPTIONS) {
    const group = groups.find((g) => g.family === option.family);
    if (group) group.options.push(option);
    else groups.push({ family: option.family, options: [option] });
  }
  return groups;
})();


/**
 * The window base the desktop draws for a theme, stamped as data-pane-base on
 * <html> (frontend/index.html for the first frame, ThemeProvider after that):
 * `layers` for rounded themes, `hybrid` for sharp ones. A Custom theme takes
 * its own corners when it sets them, else its base palette's (customTheme.ts).
 */
export type WindowBase = 'layers' | 'hybrid';

export const windowBaseForCorners = (corners: ThemeCorners): WindowBase => (corners === 'sharp' ? 'hybrid' : 'layers');

export const windowBaseFor = (theme: Theme): WindowBase => windowBaseForCorners(getThemeCorners(theme));

/** The sharp themes, in picker order: the ones that draw the Hybrid. */
export const SHARP_THEMES: readonly Theme[] = THEME_OPTIONS.filter((option) => option.corners === 'sharp').map((option) => option.id);
