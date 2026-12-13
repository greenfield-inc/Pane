/**
 * Text values in Pane's OSC reports (Program Status, OSC 7501; Program Resume,
 * OSC 7577): standard base64 of UTF-8 text with no control characters.
 */

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** C0, DEL and C1 controls make a report invalid. */
export function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * The text a base64 value holds, or undefined when it is not base64, not valid
 * UTF-8, has a control character or is over a limit. Padding is optional but
 * must be right when present. Limits count bytes: `encoded` of the value as
 * sent, `decoded` of the text.
 */
export function decodeOscText(value: string, limit?: { encoded: number; decoded: number }): string | undefined {
  if (limit && value.length > limit.encoded) return undefined;
  if (!BASE64.test(value)) return undefined;
  const unpadded = value.replace(/=+$/, '');
  if (unpadded.length % 4 === 1) return undefined;
  if (value.length !== unpadded.length && value.length % 4 !== 0) return undefined;
  const bytes = Buffer.from(unpadded, 'base64');
  if (limit && bytes.length > limit.decoded) return undefined;
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    return undefined;
  }
  return hasControlCharacter(text) ? undefined : text;
}
