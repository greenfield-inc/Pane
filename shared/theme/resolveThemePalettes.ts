import { THEME_CLASSES, type Theme } from '../types/appearance';
import { THEME_COLOR_TOKENS } from '../types/customTheme';

/**
 * Resolves every shipped theme's colour tokens from the desktop's authored CSS
 * (frontend/src/styles/tokens/colors.css) to plain colours, the way Chromium
 * computes them on <html>. scripts/generate-theme-palettes.mjs writes the result
 * to shared/theme/generatedThemePalettes.ts, and themePalettes.test.ts fails when
 * that checked-in copy is stale. Pure: it takes the CSS text, never a file path,
 * so the phone could import it, though it only needs the generated file.
 */

export type ThemeColorToken = (typeof THEME_COLOR_TOKENS)[number];
/**
 * A theme's tokens as plain colours. `null` is a token this theme does not set
 * (the diff colours, --color-interactive and a few more are set only by some
 * themes); the desktop falls back where it uses them, so a consumer picks its own.
 */
export type ThemePalette = Record<ThemeColorToken, string | null>;
export type ThemePalettes = Record<Theme, ThemePalette>;

// SAFETY: THEME_CLASSES is a closed object literal, so its keys are exactly Theme.
const SHIPPED_THEMES = Object.keys(THEME_CLASSES) as Theme[];

/** sRGB channels on 0-255, unclipped; alpha on 0-1. */
type Srgb = { space: 'srgb'; r: number; g: number; b: number; a: number };
/** A color-mix() in OKLCh stays in OKLCh, so a mix of mixes sees the unclipped colour. `h` null is a powerless hue. */
type Oklch = { space: 'oklch'; l: number; c: number; h: number | null; a: number };
type Color = Srgb | Oklch;

interface CssRule {
  /** The classes a `:root.a.b` selector needs on <html>; empty for bare `:root`. */
  classes: string[];
  declarations: Map<string, string>;
}

/** Top-level `:root` rules, in source order. Rules inside at-rules (none today) are not theme tokens. */
function parseRootRules(css: string): CssRule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of match[1].split(',').map((part) => part.trim())) {
      const root = /^:root((?:\.[\w-]+)*)$/.exec(selector);
      if (!root) continue;
      const declarations = new Map<string, string>();
      for (const declaration of match[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);?/g)) {
        declarations.set(declaration[1], declaration[2].trim());
      }
      rules.push({ classes: root[1].split('.').filter(Boolean), declarations });
    }
  }
  return rules;
}

/**
 * The custom properties <html> ends up with for a class list: every matching
 * rule, ordered by specificity (one per class) and then source order, as the
 * cascade does. All live on one element, so var() resolves against this map.
 */
function declarationsFor(rules: CssRule[], classes: readonly string[]): Map<string, string> {
  const merged = new Map<string, string>();
  const matching = rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule.classes.every((cls) => classes.includes(cls)))
    .sort((left, right) => left.rule.classes.length - right.rule.classes.length || left.index - right.index);
  for (const { rule } of matching) for (const [name, value] of rule.declarations) merged.set(name, value);
  return merged;
}

function substituteVars(value: string, tokens: Map<string, string>, token: string, depth = 0): string {
  if (depth > 32) throw new Error(`${token}: var() references nest too deep in "${value}"`);
  const next = value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (_match, name: string, fallback?: string) => {
    const resolved = tokens.get(name) ?? fallback?.trim();
    if (resolved === undefined) throw new Error(`${token}: ${name} is not defined`);
    return resolved;
  });
  return next.includes('var(') ? substituteVars(next, tokens, token, depth + 1) : next;
}

/** Splits a function's arguments on top-level commas. */
function splitArguments(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index];
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === ',' && depth === 0) {
      parts.push(body.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(body.slice(start).trim());
  return parts;
}

const clampByte = (value: number): number => Math.min(255, Math.max(0, value));

function parseAlpha(raw: string | undefined): number {
  if (raw === undefined) return 1;
  return raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
}

function parseColor(raw: string, token: string): Color {
  const value = raw.trim();
  if (value === 'transparent') return { space: 'srgb', r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value);
  if (hex && hex[1].length !== 5 && hex[1].length !== 7) {
    const digits = hex[1].length <= 4 ? hex[1].split('').map((digit) => digit + digit).join('') : hex[1];
    const byte = (offset: number) => Number.parseInt(digits.slice(offset, offset + 2), 16);
    return { space: 'srgb', r: byte(0), g: byte(2), b: byte(4), a: digits.length === 8 ? byte(6) / 255 : 1 };
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(value);
  if (rgb) return { space: 'srgb', r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: parseAlpha(rgb[4]) };
  const mix = /^color-mix\(([\s\S]*)\)$/i.exec(value);
  if (mix) return colorMix(mix[1], token);
  throw new Error(`${token}: cannot read "${raw}" as a colour`);
}

// --- OKLCh, per CSS Color 4 (sRGB <-> OKLab through linear light) ----------

const toLinear = (channel: number): number => {
  const value = channel / 255;
  return Math.abs(value) <= 0.04045 ? value / 12.92 : Math.sign(value) * ((Math.abs(value) + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (value: number): number => 255 * (Math.abs(value) <= 0.0031308
  ? value * 12.92
  : Math.sign(value) * (1.055 * Math.abs(value) ** (1 / 2.4) - 0.055));

/** Chromium drops an sRGB colour's hue below this chroma when converting it to OKLCh (measured, not specified). */
const OKLCH_POWERLESS_CHROMA = 0.02;

function toOklch(color: Color): Oklch {
  if (color.space === 'oklch') return color;
  const [lr, lg, lb] = [toLinear(color.r), toLinear(color.g), toLinear(color.b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const lightness = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bAxis = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const chroma = Math.hypot(a, bAxis);
  // A near-grey's hue is powerless, so interpolation takes the other colour's hue (CSS Color 4 §12.4).
  const hue = chroma < OKLCH_POWERLESS_CHROMA ? null : ((Math.atan2(bAxis, a) * 180) / Math.PI + 360) % 360;
  return { space: 'oklch', l: lightness, c: chroma, h: hue, a: color.a };
}

/** Unclipped: a mix's intermediate result may lie outside sRGB, as it does in the browser. */
function toSrgb(color: Color): Srgb {
  if (color.space === 'srgb') return color;
  const radians = ((color.h ?? 0) * Math.PI) / 180;
  const a = color.c * Math.cos(radians);
  const bAxis = color.c * Math.sin(radians);
  const l = (color.l + 0.3963377774 * a + 0.2158037573 * bAxis) ** 3;
  const m = (color.l - 0.1055613458 * a - 0.0638541728 * bAxis) ** 3;
  const s = (color.l - 0.0894841775 * a - 1.2914855480 * bAxis) ** 3;
  return {
    space: 'srgb',
    r: fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
    a: color.a,
  };
}

/** `color-mix(in srgb|oklch, A p%, B q%)`, premultiplied, shorter hue, as CSS Color 5 defines it. */
function colorMix(body: string, token: string): Color {
  const [space, ...stops] = splitArguments(body);
  const method = /^in\s+(srgb|oklch)$/i.exec(space.trim());
  if (!method || stops.length !== 2) throw new Error(`${token}: unsupported color-mix(${body})`);
  const parsed = stops.map((stop) => {
    const percent = /\s+([\d.]+)%$/.exec(stop);
    return {
      color: parseColor(percent ? stop.slice(0, percent.index) : stop, token),
      percent: percent ? Number.parseFloat(percent[1]) : undefined,
    };
  });
  let [p1, p2] = [parsed[0].percent, parsed[1].percent];
  if (p1 === undefined && p2 === undefined) [p1, p2] = [50, 50];
  else if (p1 === undefined) p1 = 100 - (p2 ?? 0);
  else if (p2 === undefined) p2 = 100 - p1;
  const total = p1 + (p2 ?? 0);
  if (total <= 0) throw new Error(`${token}: color-mix percentages add up to 0`);
  const [w1, w2] = [p1 / total, (p2 ?? 0) / total];
  const alpha = parsed[0].color.a * w1 + parsed[1].color.a * w2;
  const resultAlpha = alpha * Math.min(1, total / 100);
  const premixed = (left: number, right: number) => (alpha === 0
    ? 0
    : (left * parsed[0].color.a * w1 + right * parsed[1].color.a * w2) / alpha);

  if (method[1].toLowerCase() === 'srgb') {
    const [first, second] = [toSrgb(parsed[0].color), toSrgb(parsed[1].color)];
    return { space: 'srgb', r: premixed(first.r, second.r), g: premixed(first.g, second.g), b: premixed(first.b, second.b), a: resultAlpha };
  }

  const [one, two] = [toOklch(parsed[0].color), toOklch(parsed[1].color)];
  let hue: number | null;
  if (one.h === null || two.h === null) hue = one.h ?? two.h;
  else {
    let delta = two.h - one.h;
    if (delta > 180) delta -= 360;
    else if (delta < -180) delta += 360;
    hue = (one.h + delta * w2 + 360) % 360;
  }
  return { space: 'oklch', l: premixed(one.l, two.l), c: premixed(one.c, two.c), h: hue, a: resultAlpha };
}

/**
 * `#rrggbb` when opaque, `rgba(r, g, b, a)` when not: both forms CSS and React Native read.
 * Channels clip to sRGB as the screen does; alpha keeps two decimals when they name the same
 * 8-bit value, as Chromium prints it.
 */
function serialize(color: Color): string {
  const { r, g, b, a } = toSrgb(color);
  const bytes = [r, g, b].map((channel) => Math.round(clampByte(channel)));
  if (a >= 1) return `#${bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  const alphaByte = Math.round(a * 255);
  const short = Math.round(a * 100) / 100;
  const shown = Math.round(short * 255) === alphaByte ? short : Math.round(a * 1000) / 1000;
  return `rgba(${bytes.join(', ')}, ${shown})`;
}

/**
 * One custom property as <html> has it for a theme, with var() references
 * substituted; undefined when the theme does not set it. Reads any token file
 * written as `:root` blocks (colors.css, effects.css).
 */
export function themeCustomProperty(css: string, theme: Theme, name: string): string | undefined {
  const tokens = declarationsFor(parseRootRules(css), THEME_CLASSES[theme]);
  const raw = tokens.get(name);
  return raw === undefined ? undefined : substituteVars(raw, tokens, `${theme} ${name}`);
}

/** Every shipped theme's tokens in THEME_COLOR_TOKENS, resolved from colors.css. */
export function resolveThemePalettes(colorsCss: string): ThemePalettes {
  const rules = parseRootRules(colorsCss);
  const entries = SHIPPED_THEMES.map((theme) => {
    const tokens = declarationsFor(rules, THEME_CLASSES[theme]);
    const palette = Object.fromEntries(THEME_COLOR_TOKENS.map((token) => {
      const raw = tokens.get(token);
      if (raw === undefined) return [token, null];
      return [token, serialize(parseColor(substituteVars(raw, tokens, `${theme} ${token}`), `${theme} ${token}`))];
    }));
    // SAFETY: built from THEME_COLOR_TOKENS just above, so it has exactly the ThemeColorToken keys.
    return [theme, palette as ThemePalette] as const;
  });
  // SAFETY: one entry per THEME_CLASSES key, which is exactly Theme.
  return Object.fromEntries(entries) as ThemePalettes;
}

/** Where the checked-in palettes and colors.css disagree, one line per theme and token. */
export function staleThemePalettes(checkedIn: Partial<Record<string, Partial<Record<string, string | null>>>>, fresh: ThemePalettes): string[] {
  const problems: string[] = [];
  for (const theme of SHIPPED_THEMES) {
    const stored = checkedIn[theme];
    if (!stored) {
      problems.push(`${theme}: missing from the generated file`);
      continue;
    }
    for (const token of THEME_COLOR_TOKENS) {
      if (stored[token] !== fresh[theme][token]) {
        const shown = (value: string | null | undefined) => (value === undefined ? 'nothing' : value === null ? 'not set' : value);
        problems.push(`${theme} ${token}: generated file has ${shown(stored[token])}, colors.css gives ${shown(fresh[theme][token])}`);
      }
    }
  }
  for (const theme of Object.keys(checkedIn)) {
    if (!SHIPPED_THEMES.some((shipped) => shipped === theme)) problems.push(`${theme}: in the generated file but not a shipped theme`);
  }
  return problems;
}

const THEME_PALETTES_GENERATOR = 'scripts/generate-theme-palettes.mjs';

/** The text of shared/theme/generatedThemePalettes.ts. */
export function renderThemePalettesModule(palettes: ThemePalettes): string {
  const body = SHIPPED_THEMES.map((theme) => {
    const lines = THEME_COLOR_TOKENS.map((token) => {
      const value = palettes[theme][token];
      return `    '${token}': ${value === null ? 'null' : `'${value}'`},`;
    });
    return `  '${theme}': {\n${lines.join('\n')}\n  },`;
  });
  return [
    `// Generated by ${THEME_PALETTES_GENERATOR} from frontend/src/styles/tokens/colors.css. Do not edit by hand:`,
    '// change colors.css and run `pnpm generate-theme-palettes`. themePalettes.test.ts fails when this is stale.',
    '',
    "import type { ThemePalettes } from './resolveThemePalettes';",
    '',
    'export const THEME_PALETTES: ThemePalettes = {',
    ...body,
    '};',
    '',
  ].join('\n');
}
