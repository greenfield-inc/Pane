/**
 * Soft surfaces (T-160, Settings > Appearance): a shape and elevation layer over any theme. With it
 * on, `soft-surfaces` sits on <html> and <body> beside the theme classes, and
 * styles/tokens/softSurfaces.css rescales radii, trades outlines for soft shadows, fills inputs and
 * turns the primary button into a neutral pill. The theme keeps its own colours.
 *
 * The setting lives in config (`softSurfaces`); this key mirrors it in localStorage so the launch
 * bootstrap in index.html and the Notify window draw the first frame with it.
 */
export const SOFT_SURFACES_CLASS = 'soft-surfaces';
export const SOFT_SURFACES_KEY = 'soft-surfaces';
