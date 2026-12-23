import { boundary, decodeOptionalBoundary, type JsonValue } from './validation/boundaryDecoder';

const written = (character: string): string => `\\u{${character.codePointAt(0)?.toString(16)}}`;

/**
 * A stranger's text with everything a person couldn't tell from the screen written out as its code: what
 * moves the cursor, what shows as nothing or as a gap, and a lookalike letter inside a word in Latin
 * letters. The same rule as Agent Farm's `visible`, for text that didn't come through it. `lines` keeps
 * line breaks and tabs.
 */
export function visibleText(text: string, lines = false): string {
  return text
    .replace(/(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\u{1d159}]/gu, character => (lines && (character === '\n' || character === '\t') ? character : written(character)))
    .replace(/[\p{L}\p{M}\p{N}]+/gu, word => (/\p{Script=Latin}/u.test(word)
      ? word.replace(/[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Lisu}]/gu, written)
      : word));
}

/** JSON with every text in it made visible, as `visibleText` does. */
export function parseVisible(json: string, lines = false): JsonValue {
  return JSON.parse(json, (_key, value: JsonValue) => {
    const text = decodeOptionalBoundary(value, boundary.string);
    return text === undefined ? value : visibleText(text, lines);
  });
}
