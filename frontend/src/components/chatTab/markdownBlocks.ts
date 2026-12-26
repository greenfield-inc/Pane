/** A code fence opener or closer. A backtick fence's info string has no backtick, or the line is a paragraph. */
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
/** A line that, after a blank line, can still belong to the block before it: indented, or a list item. */
const CONTINUES = /^(\s|[-*+](\s|$)|\d{1,9}[.)](\s|$))/;
/**
 * Keeps a message whole: link reference definitions and footnotes resolve across it, and
 * these raw HTML blocks (<pre>, <script>, <style>, <textarea>, <?, <!) can span blank lines.
 * A definition's name is at most 999 characters.
 */
const WHOLE = /^ {0,3}(\[[^\]]{1,999}\]:|<(!(?!--)|\?|(pre|script|style|textarea)\b))/im;
/** An HTML comment opens; it stays in one block up to its end. */
const COMMENT = /^ {0,3}<!--/;

/**
 * Splits a message into top-level markdown blocks that render the same alone as together,
 * so a streaming reply re-parses only its last block. A cut goes only at a blank line,
 * outside fenced code, before a line that starts a new block at the left margin.
 */
export function markdownBlocks(text: string): string[] {
  if (WHOLE.test(text)) return [text];
  const blocks: string[] = [];
  const lines = text.split('\n');
  let start = 0;
  let fence: string | undefined;
  let fenceIndent = 0;
  let comment = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (comment) { comment = !line.includes('-->'); continue; }
    if (!fence && COMMENT.test(line)) comment = !line.includes('-->');
    const match = FENCE.exec(line);
    const marker = match?.[1];
    const indent = match ? match[0].length - marker!.length : 0;
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
        // A closer left of its opener may end a list item instead, and then opens a fence of its own: keep the rest whole.
        if (indent < fenceIndent) break;
        fence = undefined;
      }
      continue;
    }
    fence = marker;
    fenceIndent = indent;
    if (index === 0 || line === '' || CONTINUES.test(line) || lines[index - 1].trim() !== '') continue;
    blocks.push(`${lines.slice(start, index).join('\n')}\n`);
    start = index;
  }
  blocks.push(lines.slice(start).join('\n'));
  return blocks;
}
