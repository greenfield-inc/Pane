/** The window's safe-area insets that say whether it has a status column. */
export interface ColumnInsets {
  top: number;
  left: number;
  right: number;
}

/**
 * How far down the window the iPhone Duo's status column reaches, in points. iOS reports the column
 * only as a right inset as tall as the window: it gives no height (the status bar's frame reads 2pt,
 * `expo-constants` reads 0). Measured on the iPhone Duo simulator's cover display (iOS 27.1, 466 x 678pt):
 * the column's pill runs from y = 20 to y = 156, its last mark (the dots under the Wi-Fi ring) ends at
 * y = 150, and 8pt is left under it.
 */
export const STATUS_COLUMN_HEIGHT = 164;

/**
 * Whether the window has a status column: the iPhone Duo draws its clock and signal down the top
 * right and reports them as a right inset with no top inset. A phone on its side has no top inset
 * either, but keeps a left inset as wide as the right one.
 */
export function hasStatusColumn(insets: ColumnInsets): boolean {
  return insets.top === 0 && insets.left === 0 && insets.right > 0;
}

/**
 * The width the app keeps clear beside the status column, or 0 where it pads the window's sides as a
 * whole. On the folded Duo the right inset is the column alone, so screens run the full width and
 * only what rests beside the column keeps clear of it (`BesideColumn`). A wide window (unfolded, a
 * tablet) and a phone on its side keep their side padding.
 */
export function columnWidth(insets: ColumnInsets, wide: boolean): number {
  return hasStatusColumn(insets) && !wide ? insets.right : 0;
}

/**
 * How far down the column reaches while the pill at its top shows a Live Activity: the clock and the
 * Wi-Fi ring move down under the pill. Measured on an iPhone Duo's cover display (iOS 27.3): the pill
 * ends at y = 147 and the ring's dots at y = 235. Nothing tells the app which state the column is in,
 * so what must never be covered is placed for this one.
 */
export const STATUS_COLUMN_TALL = 236;

/**
 * The control strip: on the Duo iOS stacks a screen's toolbar and navigation controls in the sidebar
 * under the status column, and the app's own screens do the same (`ControlStrip`): Back at the top,
 * the screen's actions at the bottom, within reach of a thumb. A button is the size of the native
 * Back button (a 48pt circle, its centre 48pt from the window's right edge, on the column's axis).
 *
 * Where the top starts is taken from a real Duo (iOS 27.3) with a Live Activity in the pill, where
 * iOS puts its own Back button about 25pt under the Wi-Fi ring: 260pt down the cover display, 224pt
 * down the inner one. Without a Live Activity the column is shorter and there is a gap above Back.
 */
export const STRIP_BUTTON = 48;
export const STRIP_TOP = 260;
export const STRIP_TOP_INNER = 224;
export const STRIP_GAP = 8;
/** From the window's bottom edge to the strip's last action. */
export const STRIP_BOTTOM = 25;
/** From the window's right edge to the strip's buttons. */
export const STRIP_TRAILING = 24;

/**
 * What a full-width screen on the folded Duo leaves free at its bottom, so its last row scrolls clear
 * of the strip's floating buttons: the "…" button over a group of three, and a gap.
 */
export const STRIP_CLEARANCE = STRIP_BOTTOM + 4 * STRIP_BUTTON + 2 * STRIP_GAP;

/** How far down the window the status column and `controls` strip buttons under it reach, in points. */
export function stripBottom(controls: number): number {
  if (controls <= 0) return STATUS_COLUMN_TALL;
  return STRIP_TOP + controls * STRIP_BUTTON + (controls - 1) * STRIP_GAP + STRIP_GAP;
}

/**
 * Whether something whose top edge rests at `top` in the window sits beside the status column or the
 * strip's first control: every screen has one there (Back, or Home's Settings).
 */
export function restsBesideColumn(top: number): boolean {
  return top < stripBottom(1);
}

/**
 * Where the bottom zone rests: on the window's bottom edge, or just above the keyboard. Never lower
 * than at rest, so it does not dip as the keyboard starts to rise.
 */
export function stripActionsBottom(keyboard: number): number {
  'worklet';
  return Math.max(STRIP_BOTTOM, keyboard + STRIP_GAP);
}

/**
 * Whether `buttons` buttons stacked above a keyboard `keyboard` points tall clear the control at the
 * strip's top (`top` down a window `windowHeight` tall). A tall keyboard on a short display leaves
 * little room: a button that would cover Back is left out.
 */
export function fitsAboveKeyboard(windowHeight: number, keyboard: number, top: number, buttons = 1): boolean {
  if (keyboard <= 0) return true;
  const stack = buttons * STRIP_BUTTON + (buttons - 1) * STRIP_GAP;
  return windowHeight - stripActionsBottom(keyboard) - stack >= top + STRIP_BUTTON + STRIP_GAP;
}

/** A strip button's top and bottom edges, in points down the window. */
export interface StripSource {
  top: number;
  bottom: number;
}

/**
 * Where a strip button rests: the first control `offset` points under the window's top edge, or a
 * bottom action whose lower edge is `offset` points above the window's bottom edge.
 */
export interface StripSlot {
  edge: 'top' | 'bottom';
  offset: number;
}

/**
 * The slots of the strip's bottom zone at rest, with `group` actions in the capsule (one alone is a
 * plain button): the button above the group (`more`) and each of the group's, top first.
 */
export function bottomSlots(group: number): { more: StripSlot; group: StripSlot[] } {
  const groupHeight = group * STRIP_BUTTON;
  return {
    more: { edge: 'bottom', offset: STRIP_BOTTOM + (group > 0 ? groupHeight + STRIP_GAP : 0) },
    group: Array.from({ length: group }, (_, index) => ({ edge: 'bottom' as const, offset: STRIP_BOTTOM + (group - 1 - index) * STRIP_BUTTON })),
  };
}

/** The edges of the button in `slot`, down a window `windowHeight` tall. */
export function slotSource(windowHeight: number, slot: StripSlot): StripSource {
  if (slot.edge === 'top') return { top: slot.offset, bottom: slot.offset + STRIP_BUTTON };
  return { top: windowHeight - slot.offset - STRIP_BUTTON, bottom: windowHeight - slot.offset };
}

/** Where a strip menu's card goes, and the point on it that it grows from. */
export interface StripMenuPlace {
  /** The card's top edge, down the window. */
  top: number;
  /** The most the card may be tall before its rows scroll. */
  maxHeight: number;
  /** The source button's centre, down the card: the menu grows out of it and shrinks back to it. */
  originY: number;
  /** Whether the card drops from its button (one in the window's top half) or rises from it. */
  down: boolean;
}

/**
 * Places a strip menu's card, `height` points tall, on the button that opened it, as the system's
 * pull-down menu sits on its button: a button in the window's top half has the card's top edge on its
 * own and the card drops from it; one in the bottom half has the card's bottom edge on its own and
 * the card rises. A card with no room that way slides along until it fits: it never goes under the
 * tall status column, which takes the taps on anything under it, nor past the strip's bottom margin.
 */
export function placeStripMenu(windowHeight: number, source: StripSource, height: number): StripMenuPlace {
  const centre = (source.top + source.bottom) / 2;
  const down = centre < windowHeight / 2;
  const floor = windowHeight - STRIP_BOTTOM;
  const ceiling = down ? Math.min(source.top, floor - STRIP_MENU_ROW * 2) : Math.min(STATUS_COLUMN_TALL, floor - STRIP_MENU_ROW * 2);
  const maxHeight = floor - ceiling;
  const tall = Math.min(height, maxHeight);
  const wanted = down ? source.top : source.bottom - tall;
  const top = Math.min(Math.max(wanted, ceiling), floor - tall);
  return { top, maxHeight, originY: Math.min(Math.max(centre - top, 0), tall), down };
}

/** A strip menu row's least height: the system menu's 44pt row. */
export const STRIP_MENU_ROW = 44;

/** A badge shows at most two digits. */
export function badgeCount(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count > 99 ? '99+' : String(count);
}
