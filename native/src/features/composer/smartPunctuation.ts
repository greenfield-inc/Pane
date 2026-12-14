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

/** A one-line field's words as the phone has them, and what each of their characters was typed as. */
export interface TypedText { text: string; meant: readonly string[] }

export const plainText = (text: string): TypedText => ({ text, meant: text.split('') });

/**
 * One more keyboard edit, with what it meant. A command gets its plain characters back. A name or a search
 * can mean a long dash, curly quotes and an ellipsis: it only gets back the hyphens iOS swapped for a long
 * dash as the second one was typed, and a pasted or picked dash stays.
 * `bases` are the texts the phone may have had before; the one that takes the smallest edit is right.
 */
export function typedEdit(kind: 'command' | 'name', bases: readonly TypedText[], next: string): TypedText {
  const edits = bases.map(base => ({ base, ...keyboardEdit(base.text, next) }));
  const { base, before, replaced, typed } = edits.reduce((best, edit) => (edit.replaced.length + edit.typed.length < best.replaced.length + best.typed.length ? edit : best));
  const hyphens = /^-+$/.test(replaced) && typed.startsWith('—');
  const meant = typed.split('').map((character, index) => (kind === 'command' ? straightenSmartPunctuation(character) : hyphens && index === 0 ? '--' : character));
  return { text: next, meant: [...base.meant.slice(0, before.length), ...meant, ...base.meant.slice(before.length + replaced.length)] };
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
