/**
 * The line height of a message's text, for a 24 pt line. How far down a long chat a text sits can make React
 * Native round its box to a little less than its lines need (47.9999 pt for two of 24). iOS then has no room for
 * the last line, and draws the line before it unwrapped, cut off at the box's edge. The box is rounded up to whole
 * pixels from the lines' own height, so lines a hair under 24 always leave room.
 */
export const CHAT_LINE_HEIGHT = 23.99;

const line = { lineHeight: CHAT_LINE_HEIGHT };

/**
 * The same for the parts of a reply the Markdown library gives a line of their own: 24 pt, and 20 to 40 for headings.
 * A paragraph takes the line of its first words, so bold or a link at its start counts. Anything else takes `text`'s.
 */
export const MARKDOWN_LINES = {
  strong: line, em: line, strikethrough: line, link: line, codespan: line, codeText: line, li: line,
  h1: { lineHeight: 39.99 }, h2: { lineHeight: 35.99 }, h3: { lineHeight: 31.99 }, h4: { lineHeight: 27.99 }, h5: line, h6: { lineHeight: 19.99 },
} as const;
