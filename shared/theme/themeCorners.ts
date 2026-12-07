import { THEME_CLASSES, type Theme } from '../types/appearance';
import { getThemeCorners, SHARP_THEME_MAX_CARD_RADIUS_PX, type ThemeCorners } from './themeCatalog';
import { themeCustomProperty } from './resolveThemePalettes';

const ROOT_FONT_SIZE_PX = 16;

/** A theme's card corner radius in px, from frontend/src/styles/tokens/effects.css. */
export function cardRadiusPx(effectsCss: string, theme: Theme): number {
  const value = themeCustomProperty(effectsCss, theme, '--card-radius');
  if (value === undefined) throw new Error(`${theme}: --card-radius is not defined in effects.css`);
  const length = /^(-?[\d.]+)(px|rem)?$/.exec(value.trim());
  if (!length || (length[2] === undefined && Number(length[1]) !== 0)) {
    throw new Error(`${theme}: --card-radius is "${value}", not a px or rem length`);
  }
  return Number(length[1]) * (length[2] === 'rem' ? ROOT_FONT_SIZE_PX : 1);
}

/** The shape a theme's corners imply: sharp at SHARP_THEME_MAX_CARD_RADIUS_PX or less. */
export const cornersForCardRadius = (radiusPx: number): ThemeCorners =>
  radiusPx <= SHARP_THEME_MAX_CARD_RADIUS_PX ? 'sharp' : 'rounded';

/**
 * One line per theme whose stated shape (themeCatalog.ts) disagrees with its
 * card corners in effects.css; empty when every theme agrees.
 */
export function themeCornerMismatches(
  effectsCss: string,
  cornersOf: (theme: Theme) => ThemeCorners = getThemeCorners,
): string[] {
  // SAFETY: THEME_CLASSES is a closed object literal, so its keys are exactly Theme.
  return (Object.keys(THEME_CLASSES) as Theme[]).flatMap((theme) => {
    const radius = cardRadiusPx(effectsCss, theme);
    const implied = cornersForCardRadius(radius);
    return implied === cornersOf(theme)
      ? []
      : [`${theme} is marked ${cornersOf(theme)} but its card corners are ${radius} px, which is ${implied} (sharp is ${SHARP_THEME_MAX_CARD_RADIUS_PX} px or less). Change its corners in shared/theme/themeCatalog.ts, or its --card-radius.`];
  });
}
