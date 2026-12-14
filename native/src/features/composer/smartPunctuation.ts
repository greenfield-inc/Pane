/**
 * iOS smart punctuation, which can stay on with autocorrect off, swaps characters a
 * shell reads for look-alikes it doesn't: curly quotes, an em dash for `--`,
 * an ellipsis for `...`. React Native has no prop to turn it off, so the
 * boxes that take commands swap them back as they're typed.
 */
const REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/[“”„‟]/g, '"'],
  [/[‘’‚‛]/g, '\''],
  [/—/g, '--'],
  [/…/g, '...'],
];

export function straightenSmartPunctuation(text: string): string {
  return REPLACEMENTS.reduce((result, [pattern, plain]) => result.replace(pattern, plain), text);
}

/**
 * Straightens only the span one keyboard edit changed. Text already in the draft, such as a
 * path inserted with the Paste button, keeps its exact characters.
 */
export function straightenKeyboardEdit(previous: string, next: string): string {
  const { before, typed, after } = keyboardEdit(previous, next);
  return before + straightenSmartPunctuation(typed) + after;
}

/**
 * For names and searches, where a long dash, curly quotes and an ellipsis can be meant: only puts back
 * the hyphens iOS swapped for a long dash as the second one was typed. A pasted or picked dash stays.
 */
export function restoreTypedHyphens(previous: string, next: string): string {
  const { before, replaced, typed, after } = keyboardEdit(previous, next);
  return /^-+$/.test(replaced) && typed.startsWith('—') ? `${before}--${typed.slice(1)}${after}` : next;
}

/** What one edit changed, found by trimming what both texts share at each end. */
function keyboardEdit(previous: string, next: string) {
  const shortest = Math.min(previous.length, next.length);
  let start = 0;
  while (start < shortest && previous[start] === next[start]) start += 1;
  let shared = 0;
  while (shared < shortest - start && previous[previous.length - 1 - shared] === next[next.length - 1 - shared]) shared += 1;
  const end = next.length - shared;
  return { before: next.slice(0, start), replaced: previous.slice(start, previous.length - shared), typed: next.slice(start, end), after: next.slice(end) };
}
