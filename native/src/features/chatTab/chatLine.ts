/**
 * The line height of a message's text, for a 24 pt line. How far down a long chat a text sits can make React
 * Native round its box to a little less than its lines need (47.9999 pt for two of 24). iOS then has no room for
 * the last line, and draws the line before it unwrapped, cut off at the box's edge. The box is rounded up to whole
 * pixels from the lines' own height, so lines a hair under 24 always leave room.
 */
export const CHAT_LINE_HEIGHT = 23.99;
