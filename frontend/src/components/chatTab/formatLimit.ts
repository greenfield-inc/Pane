import type { SavedMessage } from '../../../../shared/types/paneCloud';
import { markdownBlocks } from './markdownBlocks';

const LONGEST = 256 * 1024;
/** Longer than any word, path or address; the parser looks at such a run again from each of its characters. */
const LONGEST_RUN = 2000;
/** What opens a line: each quote or list marker is one more level, and so are two columns before one. */
const LINE_START = /^(?:[ \t>]|[*+-][ \t]|\d{1,9}[.)][ \t])+/;
const DEEPEST = 100;
/** What a Markdown parser stops at. A run of one mark (`**`) is one. */
const MARKS = /[*_]+|~+|[`[\]|<>@&\n]|www\.|:\/\//g;
/** Emphasis can nest, and an address is read again at each `&`: these cost the most. */
const COSTLY = /[*_~&]/;
/** Formatting a block takes time by the square of its marks: 4,000 in one block, or 7,500 short blocks, come to this (about a third of a second). */
const MOST_WORK = 4000 ** 2;
/** And for the messages that arrive together: about a second. */
const MOST_WORK_TOGETHER = 40_000_000;
const PER_BLOCK = 45;
/** In a person's message, `@` files and code are what is looked for. */
const PERSONS_MARKS = /[@`]/g;
const MOST_PERSONS_MARKS = 200;

/**
 * A block's lines without its fenced code, which costs nothing to format. Only a fence at the left
 * margin is surely one: from anything that could hold it (HTML, an indented fence) on, all lines count.
 */
export function linesOutsideCode(block: string): string[] {
  const outside: string[] = [];
  let fence: string | undefined;
  let sure = true;
  for (const line of block.split(/\r\n|\r|\n/)) {
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closer && closer[0] === fence[0] && closer.length >= fence.length) fence = undefined;
      continue;
    }
    fence = sure ? /^(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1] : undefined;
    if (fence) continue;
    if (/^ {0,3}(?:<|`{3}|~{3})/.test(line)) sure = false;
    outside.push(line);
  }
  return outside;
}

/** How much work formatting this Markdown is; Infinity when it could overflow the stack or hold the window. */
function formattingWork(text: string): number {
  if (text.length > LONGEST) return Infinity;
  let work = 0;
  for (const block of markdownBlocks(text)) {
    const lines = linesOutsideCode(block);
    let marks = PER_BLOCK;
    for (const line of lines) {
      const start = LINE_START.exec(line)?.[0] ?? '';
      if (start.length > DEEPEST && /\S/.test(start)) return Infinity;
      // Each level after the first is a list in a list, whether markers or indentation opens it.
      marks += Math.max(0, Math.floor(start.length / 2) - 1);
      if (line.length > LONGEST_RUN && line.split(/\s+/).some(run => run.length > LONGEST_RUN)) return Infinity;
    }
    for (const [mark] of lines.join('\n').matchAll(MARKS)) marks += COSTLY.test(mark) ? 2 : 1;
    work += marks ** 2;
  }
  return work;
}

/** Of messages someone else wrote that are shown together, the texts to leave plain: formatting them would hold the window. */
export function textsToLeavePlain(messages: ReadonlyArray<Pick<SavedMessage, 'role' | 'text'>>): Set<string> {
  const plain = new Set<string>();
  let left = MOST_WORK_TOGETHER;
  for (const { role, text } of messages) {
    if (role === 'tool') continue;
    if (role === 'user') {
      if ((text.match(PERSONS_MARKS)?.length ?? 0) > MOST_PERSONS_MARKS) plain.add(text);
      continue;
    }
    const work = formattingWork(text);
    if (work > Math.min(MOST_WORK, left)) plain.add(text);
    else left -= work;
  }
  return plain;
}
