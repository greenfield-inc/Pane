/** What the system keeps clear down the left and right of the display, in dp. */
export interface Sides {
  left: number;
  right: number;
}

export const NO_SIDES: Sides = { left: 0, right: 0 };

/**
 * The side insets a route pads itself.
 * - A screen fills the window, so it pads both. Beside the docked Home its left edge meets Home's
 *   column, which keeps clear of the left inset itself, so it pads the right alone.
 * - A sheet or modal reaches the display's sides in a phone-sized window, so it pads both. In a wide
 *   window it is a card in the middle and pads neither.
 * - A route that draws under the display's sides (the camera) pads all four edges itself.
 */
export function routeSides(insets: Sides, route: { overlay: boolean; fullBleed: boolean; wide: boolean; docked: boolean }): Sides {
  if (route.fullBleed) return NO_SIDES;
  if (route.overlay) return route.wide ? NO_SIDES : { left: insets.left, right: insets.right };
  return { left: route.docked ? 0 : insets.left, right: insets.right };
}

/** The share of a screen's sides that one of its columns touches: the left one, the right one, or both when it is alone. */
export function columnSides(sides: Sides, column: 'left' | 'right' | 'only'): Sides {
  return { left: column === 'right' ? 0 : sides.left, right: column === 'left' ? 0 : sides.right };
}

/**
 * Margins and padding that carry a background out over the sides a screen keeps clear, while what
 * it holds stays where it was. `padding` is the side padding the view has anyway.
 */
export function bleedSides(sides: Sides, padding = 0): { marginLeft: number; marginRight: number; paddingLeft: number; paddingRight: number } {
  return { marginLeft: 0 - sides.left, marginRight: 0 - sides.right, paddingLeft: sides.left + padding, paddingRight: sides.right + padding };
}

/**
 * Whether the window has a status column: the iPhone Duo draws its clock and signal down the top
 * right and reports them as a right inset with no top inset. A phone on its side has no top inset
 * either, but keeps a left inset as wide as the right one.
 */
export function hasStatusColumn(insets: Sides & { top: number }): boolean {
  return insets.top === 0 && insets.left === 0 && insets.right > 0;
}
