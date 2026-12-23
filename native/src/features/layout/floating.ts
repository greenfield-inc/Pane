import { createContext } from 'react';

/** The row a phone's floating ‹ stands in, under the safe area. */
export const TOP_ROW = 52;
/** A floating round control (‹, the Session's menu button) or the page bar, and the space under it, above the bottom gap. */
export const FLOAT_SIZE = 48;
export const FLOAT_BOTTOM = 6;
export const FLOAT_SIDE = 12;

/**
 * How far down an open Session's view starts clear of what floats over its top (the status bar and ‹).
 * A list scrolls under it and adds it to its own padding; other views stop short of it.
 */
export const FloatTop = createContext(0);

/** How much of a page bar's right end the Session's menu button takes. 0 where it has none (the iPhone Duo's rail has it, and a Pane outside a Session). */
export const SwitchSpace = createContext(0);
