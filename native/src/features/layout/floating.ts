import { createContext } from 'react';

/** The row a phone's floating ‹ stands in, under the safe area. */
export const TOP_ROW = 52;
/** A floating bottom control (the switch button, the page bar) and the space under it, above the bottom gap. */
export const FLOAT_SIZE = 48;
export const FLOAT_BOTTOM = 6;
export const FLOAT_SIDE = 12;

/**
 * How far down an open Session's view starts clear of what floats over its top (the status bar and ‹).
 * A list scrolls under it and adds it to its own padding; other views stop short of it.
 */
export const FloatTop = createContext(0);

/**
 * How much of the bottom row's left the Session's switch button takes: a text box or page bar there
 * starts after it, and takes the whole row as the keyboard comes up (`useRowPadding`). 0 where there is none (the iPhone Duo's rail is the switch).
 */
export const SwitchSpace = createContext(0);
