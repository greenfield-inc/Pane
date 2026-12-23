/** One press of a zoom control or key: a step in or out, or back to 100%. */
export type ZoomStep = 'in' | 'out' | 'reset';

/** The next of `steps` (ascending) up or down from `zoom`; the same value at either end. */
export function nextZoom(steps: readonly number[], zoom: number, direction: 1 | -1): number {
  if (direction === 1) return steps.find((step) => step > zoom + 0.001) ?? zoom;
  return [...steps].reverse().find((step) => step < zoom - 0.001) ?? zoom;
}

/**
 * A browser tab's zoom. 100% is the least: the page is enlarged as it stands (like a pinch on a
 * phone), so there is nothing to show around it below that. 800% makes the text of a mock-up
 * several screens tall readable when the page fits it to one.
 */
export const BROWSER_ZOOM_STEPS = [1, 1.25, 1.5, 2, 3, 4, 6, 8] as const;
export const BROWSER_ZOOM_MAX = BROWSER_ZOOM_STEPS[BROWSER_ZOOM_STEPS.length - 1];

/**
 * How much one wheel turn of a trackpad pinch zooms: Chromium sends a pinch to pages as wheel turns
 * with Ctrl held, sized so that this gives the pinch's own scale. A mouse wheel's notch with Ctrl
 * is far larger, so it is held to a small step.
 */
export function pinchFactor(deltaY: number): number {
  return Math.exp(-Math.max(-25, Math.min(25, deltaY)) / 100);
}
