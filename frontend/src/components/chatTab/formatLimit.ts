import { markdownBlocks } from './markdownBlocks';

const LONGEST = 256 * 1024;
/** Spaces and markers that open a line: each marker, or two columns, is one more level of quote or list. */
const LINE_START = /^(?:[ \t>]|[*+-][ \t]|\d{1,9}[.)][ \t])+/gm;
const DEEPEST = 100;
/** What a Markdown parser stops at. A run of one mark (`**`) is one. */
const MARKS = /[*_]+|~+|`+|[[\]|<>\r\n]/g;
/** Parsing a block takes time by the square of its marks: 1,500 in one block come to this, and so do 5,000 short blocks. */
const MOST_WORK = 1500 ** 2;
const PER_BLOCK = 20;

/**
 * Someone else's Markdown as the blocks to format, or undefined when formatting it could freeze the
 * window or overflow its stack: it is then shown as plain text.
 */
export function formattableBlocks(text: string): string[] | undefined {
  if (text.length > LONGEST) return undefined;
  for (const [start] of text.matchAll(LINE_START)) if (start.length > DEEPEST) return undefined;
  const blocks = markdownBlocks(text);
  let work = 0;
  for (const block of blocks) {
    let marks = PER_BLOCK;
    // Emphasis can nest, which costs the most.
    for (const [mark] of block.matchAll(MARKS)) marks += /[*_~]/.test(mark) ? 2 : 1;
    work += marks ** 2;
    if (work > MOST_WORK) return undefined;
  }
  return blocks;
}
