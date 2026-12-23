import { withOpacity } from './themePalettes';

/** A theme colour (`#rrggbb` or `rgba(...)`) at `alpha` times its own opacity, for tints and translucent controls. */
export function withAlpha(color: string, alpha: number): string {
  return withOpacity(color, alpha);
}
