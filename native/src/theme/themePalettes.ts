import { THEME_PALETTES } from '@shared/theme/generatedThemePalettes';
import type { ThemeColorToken, ThemePalette } from '@shared/theme/resolveThemePalettes';
import { themeBase, type Theme } from '@shared/types/appearance';

import { syntaxColors } from './syntaxColors';

/**
 * The phone's colours for each of the desktop's 28 themes, read from the desktop's own tokens
 * (shared/theme/generatedThemePalettes.ts, generated from frontend/src/styles/tokens/colors.css).
 * One mapping per kind says which desktop token feeds each phone colour; nothing here is copied
 * by hand. Plain TypeScript, no React Native, so tokens.test.ts can check every theme.
 */

type Base = 'light' | 'dark';
type Source = ThemeColorToken | { light: string; dark: string };

/**
 * Which desktop token draws each phone colour. A `{ light, dark }` pair is a phone-only colour the
 * desktop has no token for, picked by the theme's light or dark base.
 */
const UI_TOKENS = {
  background: '--color-bg-primary',
  surface: '--color-surface-primary',
  surfaceRaised: '--color-surface-secondary',
  // The desktop's hover overlay, drawn here over a raised surface so the phone gets an opaque
  // colour: the toast card and pressed rows and tiles fill with it (set below).
  surfacePressed: '--color-surface-hover',
  border: '--color-border-primary',
  text: '--color-text-primary',
  // Secondary and muted text are moved toward the main text colour only as far as 4.5:1 on every
  // surface needs (readableOn below); in most themes they are the desktop's own.
  textSecondary: '--color-text-secondary',
  textMuted: '--color-text-muted',
  accent: '--color-interactive-primary',
  accentText: '--color-interactive-text',
  onAccent: '--color-text-on-interactive',
  success: '--color-status-success',
  warning: '--color-status-warning',
  // Text on a warning fill (a waiting count's badge).
  onWarning: '--color-text-on-status-warning',
  danger: '--color-status-error',
  // The theme's error colour as a faint tint (set below).
  dangerSoft: '--color-status-error',
  info: '--color-status-info',
  neutral: '--color-status-neutral',
  skeleton: '--color-surface-tertiary',
  scrim: '--color-modal-overlay',
  selected: '--color-surface-navigation-selected',
  // Grouped screens (Settings): the page behind the cards. `card` is a platform on any page (Home's
  // cards, tiles and grouped rows too), white in light themes, raised in dark ones. Set by base below.
  grouped: '--color-bg-secondary',
  card: '--color-card-bg',
  // The unfolded Duo's sidebar: the page's own colour, a step above it in Graphite (set below).
  sidebar: '--color-bg-primary',
  // A message you sent, tinted with the accent in Graphite (set below).
  bubble: '--color-surface-tertiary',
  // Layers (muted): the faint wash behind the platforms, made only of the page's colour and the
  // theme's accent. It runs from this colour at the top to the page (`wash` over `background`,
  // `washGrouped` over `grouped`); black themes and High Legibility stay plain (set below).
  wash: '--color-bg-primary',
  washGrouped: '--color-bg-secondary',
  // A card of what waits on you: a platform (`card`) with a little of the theme's amber (set below).
  waitingCard: '--color-status-warning',
  cardBorder: '--color-card-border',
  // Glass (Layers, muted): what floats over content (Home's bottom island, the approval pager, sheets).
  // A platform's colour, translucent just enough that text on it reads over anything that scrolls
  // under it (set below); `glassEdge` is its faint edge, made of the theme's text colour.
  glass: '--color-card-bg',
  glassEdge: '--color-text-primary',
  // Glass buttons and the strips that hold them: `glass`, or a lighter gray in Graphite (set below).
  glassControl: '--color-card-bg',
  // Reduce transparency: the scrim over a screen that steps back, at 92% of the page.
  scrimSolid: '--color-bg-primary',
  // Autopilot's violet: its row, its own items, the walk's current Session.
  autopilot: '--color-autopilot',
  autopilotText: '--color-autopilot-on-tint',
  // A phone's bezel and dark screen in a device tab: black hardware in every theme.
  deviceBezel: '--color-device-bezel',
  deviceScreen: '--color-device-screen',
  // What a raised surface's shadow is cast in (the open screen over Home's column).
  shadow: { light: '#000000', dark: '#000000' },
  // Home's All panes tile. Purple, clear of machine slot 0's violet (machineColors).
  allPanes: { light: '#a855f7', dark: '#c084fc' },
  // Home's Pinned tile: its pin mark and its ring, a quiet silver beside the status colours.
  pinned: '--color-text-secondary',
} as const satisfies Record<string, Source>;

export type ThemeColors = { -readonly [Key in keyof typeof UI_TOKENS]: string };

/** The xterm palette: the theme's terminal colours, light in light themes. */
const TERMINAL_TOKENS = {
  background: '--color-terminal-bg',
  foreground: '--color-terminal-fg',
  cursor: '--color-terminal-cursor',
  cursorAccent: '--color-terminal-bg',
  black: '--color-terminal-black',
  red: '--color-terminal-red',
  green: '--color-terminal-green',
  yellow: '--color-terminal-yellow',
  blue: '--color-terminal-blue',
  magenta: '--color-terminal-magenta',
  cyan: '--color-terminal-cyan',
  white: '--color-terminal-white',
  brightBlack: '--color-terminal-bright-black',
  brightRed: '--color-terminal-bright-red',
  brightGreen: '--color-terminal-bright-green',
  brightYellow: '--color-terminal-bright-yellow',
  brightBlue: '--color-terminal-bright-blue',
  brightMagenta: '--color-terminal-bright-magenta',
  brightCyan: '--color-terminal-bright-cyan',
  brightWhite: '--color-terminal-bright-white',
} as const satisfies Record<string, ThemeColorToken>;

type TerminalColors = { -readonly [Key in keyof typeof TERMINAL_TOKENS]: string } & { selectionBackground: string };

/** The chat tab's colours, from the same theme (it had its own fixed gray palette before). */
const CHAT_TOKENS = {
  background: '--color-bg-primary',
  foreground: '--color-text-primary',
  primary: '--color-button-primary-bg',
  onPrimary: '--color-button-primary-text',
  // What stands out from the page: loading bones, code, buttons. Five themes, Folio among them, paint
  // surface-secondary as the page itself.
  muted: '--color-surface-tertiary',
  mutedForeground: '--color-text-muted',
  border: '--color-border-primary',
  card: '--color-card-bg',
  danger: '--color-status-error',
  // The theme's error colour as a faint tint (set below).
  dangerSoft: '--color-status-error',
  // Behind a file or skill named in a sent message: the text colour as a tint (set below).
  mark: '--color-text-primary',
} as const satisfies Record<string, Source>;

type ChatColors = { -readonly [Key in keyof typeof CHAT_TOKENS]: string };

/** Machine colours by slot (shared/utils/machineColor.ts), the theme's --color-machine-1 to 6. */
const MACHINE_TOKENS = [
  '--color-machine-1', '--color-machine-2', '--color-machine-3',
  '--color-machine-4', '--color-machine-5', '--color-machine-6',
] as const satisfies readonly ThemeColorToken[];

/** A profile's initials by tone (shared/profileAvatar.ts), the theme's --color-avatar-1 to 8. */
const AVATAR_TOKENS = [
  '--color-avatar-1', '--color-avatar-2', '--color-avatar-3', '--color-avatar-4',
  '--color-avatar-5', '--color-avatar-6', '--color-avatar-7', '--color-avatar-8',
] as const satisfies readonly ThemeColorToken[];

/** Everything a screen draws a theme with. */
export interface PhoneTheme {
  theme: Theme;
  scheme: Base;
  colors: ThemeColors;
  terminal: TerminalColors;
  chat: ChatColors;
  machine: readonly string[];
  /** The letters and circle of a profile without a picture, by tone. */
  avatar: readonly { ink: string; fill: string }[];
  /** Code colours by highlight.js scope, readable on the page and on a code block. */
  syntax: Readonly<Record<string, string>>;
}

/** Secondary and muted text keep this contrast on every surface they sit on. */
export const MIN_TEXT_CONTRAST = 4.5;
/** The surfaces small text sits on: pages, cards, grouped pages (Settings) and a pressed row. */
export const TEXT_SURFACES = ['background', 'surface', 'surfaceRaised', 'surfacePressed', 'grouped', 'card', 'sidebar', 'wash', 'washGrouped', 'waitingCard'] as const;

/** How strongly a danger tint (an error banner) shows the theme's error colour. */
const DANGER_SOFT_ALPHA = 0.12;

/** How strongly a file or skill name's mark shows the text colour, as the desktop's `.chat-mark` does. */
const MARK_ALPHA = 0.13;

/** How much of the theme's amber tints a card of what waits on you. */
const WAITING_TINT = 0.09;
/** How much of the theme's accent tints the top of the wash behind the platforms. */
export const WASH_ACCENT = { light: 0.06, dark: 0.1 } as const;
/** Themes whose page stays one plain colour: a theme for reading at the highest contrast. */
const PLAIN_PAGE_THEMES: ReadonlySet<Theme> = new Set(['high-legibility']);

/** Themes of plain grays: no accent in the page, and the sidebar is a step lighter than the page. */
const NEUTRAL_THEMES: ReadonlySet<Theme> = new Set(['graphite']);
/** How much of the accent tints a sent message's bubble in those themes. */
const BUBBLE_TINT = 0.14;

/** Glass starts this translucent and turns more opaque, a step at a time, until its text reads (glassAlpha). */
export const GLASS_ALPHA = { light: 0.78, dark: 0.76 } as const;
/** How strongly the theme's text colour draws the glass's own faint edge. */
const GLASS_EDGE = { light: 0.08, dark: 0.12 } as const;
/** Reduce transparency: a receding screen's scrim, at this share of the page colour. */
export const SOLID_SCRIM = 0.92;

/** How strongly a row is washed in its computer's colour (machineTint.ts): enough to tell two apart. */
export const MACHINE_WASH = { light: 0.05, dark: 0.09 } as const;
/** The surfaces a washed row rests on: the page, a raised surface and a platform (Home's grouped rows). */
const WASHED_SURFACES = ['background', 'surfaceRaised', 'card'] as const satisfies ReadonlyArray<(typeof TEXT_SURFACES)[number]>;

const built = new Map<Theme, PhoneTheme>();

/** A theme's phone colours, built once per theme. */
export function phoneTheme(theme: Theme): PhoneTheme {
  let found = built.get(theme);
  if (!found) {
    found = buildPhoneTheme(theme);
    built.set(theme, found);
  }
  return found;
}

function buildPhoneTheme(theme: Theme): PhoneTheme {
  const palette = THEME_PALETTES[theme];
  const scheme = themeBase(theme);
  const read = (source: Source): string => (typeof source === 'string' ? token(palette, theme, source) : source[scheme]);

  // SAFETY: built from every key of UI_TOKENS, which is exactly ThemeColors' keys.
  const colors = Object.fromEntries(Object.entries(UI_TOKENS).map(([name, source]) => [name, read(source)])) as ThemeColors;
  colors.surfacePressed = flatten(colors.surfacePressed, colors.surfaceRaised);
  // Dark grouped pages sit on the page colour with raised cards; light ones on a tinted page with
  // white cards, as the phone drew them before. Dark cards draw no outline.
  if (scheme === 'dark') {
    colors.grouped = colors.background;
    colors.card = colors.surfaceRaised;
    colors.cardBorder = 'transparent';
  }
  if (NEUTRAL_THEMES.has(theme)) {
    colors.sidebar = token(palette, theme, '--color-bg-secondary');
    colors.bubble = flatten(withOpacity(colors.accent, BUBBLE_TINT), colors.background);
  }
  const washOver = (page: string) => (isBlack(page) || PLAIN_PAGE_THEMES.has(theme) || NEUTRAL_THEMES.has(theme) ? page : flatten(withOpacity(colors.accent, WASH_ACCENT[scheme]), page));
  colors.waitingCard = flatten(withOpacity(colors.warning, WAITING_TINT), flatten(colors.card, colors.background));
  colors.wash = washOver(colors.background);
  colors.washGrouped = washOver(colors.grouped);
  const machine = MACHINE_TOKENS.map(name => token(palette, theme, name));
  // Text sits on the plain surfaces, and on a row washed in its computer's colour (machineTint.ts).
  const surfaces = TEXT_SURFACES.map(name => flatten(colors[name], colors.background));
  const washed = WASHED_SURFACES.flatMap(name => machine.map(color => flatten(withOpacity(color, MACHINE_WASH[scheme]), flatten(colors[name], colors.background))));
  colors.textSecondary = readableOn(colors.textSecondary, colors.text, [...surfaces, ...washed]);
  colors.textMuted = readableOn(colors.textMuted, colors.text, [...surfaces, ...washed]);
  // Error text (a failed row, diff counts) and link text read on every surface; button labels and a
  // waiting count's badge read on their fills. Each moves from the desktop's colour only as far as
  // that theme needs for 4.5:1 (Dusk's accent, for one, is a little darker than the desktop's).
  colors.danger = readableOn(colors.danger, colors.text, surfaces);
  colors.dangerSoft = withOpacity(colors.danger, DANGER_SOFT_ALPHA);
  colors.accentText = readableOn(colors.accentText, colors.text, surfaces);
  colors.accent = fillUnder(colors.accent, colors.onAccent);
  colors.warning = fillUnder(colors.warning, colors.onWarning);
  // After the text colours are final: glass is checked with the text that sits on it.
  const glassBase = flatten(colors.card, colors.background);
  const alpha = PLAIN_PAGE_THEMES.has(theme) ? 1 : glassAlpha(glassBase, [colors.text, colors.textSecondary, colors.textMuted], glassBackdrops(colors), GLASS_ALPHA[scheme]);
  colors.glass = withOpacity(glassBase, alpha);
  colors.glassControl = NEUTRAL_THEMES.has(theme) ? withOpacity(token(palette, theme, '--color-bg-active'), alpha) : colors.glass;
  colors.glassEdge = PLAIN_PAGE_THEMES.has(theme) ? colors.border : withOpacity(colors.text, GLASS_EDGE[scheme]);
  colors.scrimSolid = withOpacity(colors.background, SOLID_SCRIM);
  const codeSurfaces = [colors.background, flatten(colors.surfaceRaised, colors.background)];
  const syntax = Object.fromEntries(Object.entries(syntaxColors[scheme]).map(([scope, color]) => [scope, readableOn(color, colors.text, codeSurfaces)]));

  // SAFETY: built from every key of TERMINAL_TOKENS.
  const terminalBase = Object.fromEntries(Object.entries(TERMINAL_TOKENS).map(([name, source]) => [name, token(palette, theme, source)])) as Omit<TerminalColors, 'selectionBackground'>;
  // Themes that set no selection colour keep a translucent cursor colour, as xterm's own default does.
  const terminal: TerminalColors = { ...terminalBase, selectionBackground: palette['--color-terminal-selection-bg'] ?? withOpacity(terminalBase.cursor, 0.3) };

  // SAFETY: built from every key of CHAT_TOKENS, which is exactly ChatColors' keys.
  const chat = Object.fromEntries(Object.entries(CHAT_TOKENS).map(([name, source]) => [name, read(source)])) as ChatColors;
  const chatSurfaces = [chat.background, flatten(chat.muted, chat.background), flatten(chat.card, chat.background)];
  chat.mutedForeground = readableOn(chat.mutedForeground, chat.foreground, chatSurfaces);
  chat.danger = readableOn(chat.danger, chat.foreground, chatSurfaces);
  chat.dangerSoft = withOpacity(chat.danger, DANGER_SOFT_ALPHA);
  chat.mark = withOpacity(chat.foreground, MARK_ALPHA);
  chat.primary = fillUnder(chat.primary, chat.onPrimary);

  // The desktop's mix (ProfileAvatar.tsx): letters lean toward the text colour, on a light tint.
  const avatar = AVATAR_TOKENS.map(name => {
    const tone = token(palette, theme, name);
    const fill = flatten(withOpacity(tone, 0.18), flatten(colors.surface, colors.background));
    return { ink: readableOn(flatten(withOpacity(tone, 0.55), colors.text), colors.text, [fill]), fill };
  });

  return { theme, scheme, colors, terminal, chat, machine, avatar, syntax };
}

/**
 * The busiest things that can sit under glass: text in every colour a row draws it, the accent (a
 * button, a selected tile), the status colours, and the page and platforms themselves.
 */
export function glassBackdrops(colors: ThemeColors): string[] {
  const under = [colors.text, colors.textSecondary, colors.textMuted, colors.accent, colors.accentText, colors.warning, colors.success, colors.danger, colors.info, colors.allPanes, colors.background, colors.grouped, colors.card, colors.surfaceRaised, colors.waitingCard];
  return under.map(color => flatten(color, colors.background));
}

/**
 * The least opacity, from `start` in steps of 0.02, at which every text colour reads at
 * MIN_TEXT_CONTRAST on `glass` laid over every one of `backdrops`. Opaque when nothing less does.
 */
export function glassAlpha(glass: string, texts: readonly string[], backdrops: readonly string[], start: number): number {
  for (let alpha = start; alpha < 1; alpha = Math.round((alpha + 0.02) * 100) / 100) {
    const tint = withOpacity(glass, alpha);
    if (backdrops.every(backdrop => texts.every(text => contrast(text, tint, backdrop) >= MIN_TEXT_CONTRAST))) return alpha;
  }
  return 1;
}

function token(palette: ThemePalette, theme: Theme, name: ThemeColorToken): string {
  const value = palette[name];
  if (value === null) throw new Error(`${theme} sets no ${name}; the phone's mapping (native/src/theme/themePalettes.ts) needs a fallback for it.`);
  return value;
}

/** RGB on 0-255 and alpha on 0-1. */
type Rgba = [number, number, number, number];

/** `#rrggbb`, `#rrggbbaa` or `rgb[a](r, g, b[, a])`: the forms the generated palettes use. */
function parseColor(color: string): Rgba {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (hex) {
    const value = Number.parseInt(hex[1], 16);
    return [value >> 16, (value >> 8) & 255, value & 255, hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/.exec(color);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  throw new Error(`Not a colour the phone reads: "${color}"`);
}

/** The colour at `alpha` times its own opacity. */
export function withOpacity(color: string, alpha: number): string {
  const [red, green, blue, own] = parseColor(color);
  return `rgba(${red}, ${green}, ${blue}, ${Math.round(own * alpha * 1000) / 1000})`;
}

/** WCAG 2 contrast of `text` over `surface`, each composited over the one below it. */
export function contrast(text: string, surface: string, page = '#ffffff'): number {
  const back = over(parseColor(surface), parseColor(page));
  const front = over(parseColor(text), back);
  const [lighter, darker] = [luminance(front), luminance(back)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/** The least contrast a symbol needs on its fill (WCAG 1.4.11, non-text). */
export const MIN_SYMBOL_CONTRAST = 3;

/**
 * The colour of a symbol drawn on a solid `fill` (Autopilot's button): white, as the system draws a
 * symbol on a tinted fill, wherever white reads on it; black on a fill too light for white.
 */
export function symbolOn(fill: string): string {
  return contrast('#ffffff', fill) >= MIN_SYMBOL_CONTRAST ? '#ffffff' : '#000000';
}

/**
 * `color` as it is, or moved toward `toward` (a theme's main text colour) by the least step that
 * reads at MIN_TEXT_CONTRAST on every surface. Translucent surfaces are read over the first.
 */
function readableOn(color: string, toward: string, surfaces: readonly string[]): string {
  const page = surfaces[0];
  return stepToward(color, toward, candidate => surfaces.every(surface => contrast(candidate, surface, page) >= MIN_TEXT_CONTRAST));
}

/** A fill (a button, a badge) as it is, or darkened or lightened away from its label until the label reads on it. */
function fillUnder(fill: string, label: string): string {
  const away = contrast(label, '#000000') > contrast(label, '#ffffff') ? '#000000' : '#ffffff';
  return stepToward(fill, away, candidate => contrast(label, candidate) >= MIN_TEXT_CONTRAST);
}

/** `color`, or the first of twenty steps from it toward `toward` that `reads`; `toward` itself when none does. */
function stepToward(color: string, toward: string, reads: (candidate: string) => boolean): string {
  if (reads(color)) return color;
  const from = parseColor(color);
  const to = parseColor(toward);
  for (let step = 1; step <= 20; step++) {
    const amount = step / 20;
    const mixed = toHex(from.map((channel, index) => channel + (to[index] - channel) * amount) as Rgba);
    if (reads(mixed)) return mixed;
  }
  return toward;
}

/** A pure black page (OLED, Dusk OLED, Night Owl OLED): what sits behind its platforms stays black. */
function isBlack(color: string): boolean {
  const [red, green, blue, alpha] = parseColor(color);
  return red === 0 && green === 0 && blue === 0 && alpha === 1;
}

/** `top` drawn over `under`, as one opaque colour. */
export function flatten(top: string, under: string): string {
  return toHex(over(parseColor(top), over(parseColor(under), [255, 255, 255, 1])));
}

function over([red, green, blue, alpha]: Rgba, [bRed, bGreen, bBlue]: Rgba): Rgba {
  return [red * alpha + bRed * (1 - alpha), green * alpha + bGreen * (1 - alpha), blue * alpha + bBlue * (1 - alpha), 1];
}

function luminance([red, green, blue]: Rgba): number {
  const [r, g, b] = [red, green, blue].map(value => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function toHex([red, green, blue]: Rgba): string {
  return `#${[red, green, blue].map(value => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
}

/** The desktop token behind each phone colour, for tests and docs: `null` for a phone-only colour. */
export function desktopTokenFor(name: keyof ThemeColors): ThemeColorToken | null {
  const source: Source = UI_TOKENS[name];
  return typeof source === 'string' ? source : null;
}
