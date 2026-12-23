import { diffTokens, splitLines } from './mergeText';

const BOM = '﻿';
const LINE_ENDING = /\r\n|\r|\n/gu;

/** A file's text as editors hold it: LF line endings and no byte mark. */
export function toLf(text: string): string {
  const body = text.startsWith(BOM) ? text.slice(1) : text;
  return body.includes('\r') ? body.replace(LINE_ENDING, '\n') : body;
}

/**
 * `text` (LF) as the file it goes into is written: the same byte mark, and each line that was
 * already there with its own ending. A new line takes the ending of the line above it.
 */
export function withEndingsOf(original: string, text: string): string {
  const mark = original.startsWith(BOM) ? BOM : '';
  const endings = original.match(LINE_ENDING) ?? [];
  const first = endings[0] ?? '\n';
  if (endings.every(ending => ending === first)) return mark + (first === '\n' ? text : text.replace(/\n/gu, first));

  const lines = splitLines(text);
  const written: string[] = [];
  let line = 0;
  let originalLine = 0;
  const copyUntil = (end: number) => {
    for (; line < end; line += 1, originalLine += 1) written.push(lines[line].replace(/\n$/u, endings[originalLine] ?? first));
  };
  for (const hunk of diffTokens(splitLines(toLf(original)), lines)) {
    copyUntil(hunk.b0);
    for (; line < hunk.b1; line += 1) {
      const replaced = Math.min(hunk.a0 + line - hunk.b0, hunk.a1 - 1);
      written.push(lines[line].replace(/\n$/u, endings[Math.max(0, replaced)] ?? first));
    }
    originalLine = hunk.a1;
  }
  copyUntil(lines.length);
  return mark + written.join('');
}
