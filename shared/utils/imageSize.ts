/** An image file's bytes, read one at a time, so a reader can decode only the few that are asked for. */
interface ImageBytes {
  length: number;
  at: (index: number) => number;
}

const fromArray = (bytes: Uint8Array): ImageBytes => ({ length: bytes.length, at: index => bytes[index] ?? 0 });

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Decodes a byte when it is read: a header is a few bytes of a file that can be megabytes. */
const fromBase64 = (data: string): ImageBytes => ({
  length: Math.floor(data.length * 3 / 4),
  at: index => {
    const start = Math.floor(index * 4 / 3);
    const pair = (Math.max(0, BASE64.indexOf(data.charAt(start))) << 6) | Math.max(0, BASE64.indexOf(data.charAt(start + 1)));
    return (pair >> (4 - 2 * (index % 3))) & 0xff;
  },
});

function reader({ at }: ImageBytes) {
  const be16 = (index: number) => at(index) * 0x100 + at(index + 1);
  const le16 = (index: number) => at(index + 1) * 0x100 + at(index);
  return {
    be16, le16,
    be32: (index: number) => be16(index) * 0x10000 + be16(index + 2),
    le24: (index: number) => at(index + 2) * 0x10000 + le16(index),
    le32: (index: number) => le16(index + 2) * 0x10000 + le16(index),
    text: (start: number, end: number) => Array.from({ length: end - start }, (_, offset) => String.fromCharCode(at(start + offset))).join(''),
  };
}

export interface ImageSize { width: number; height: number }

/** An image's width and height from its header, read without decoding it: PNG, JPEG, GIF and WebP. */
export function imageSize(bytes: Uint8Array): ImageSize | undefined {
  return sizeOf(fromArray(bytes));
}

/** The size an image is shown at: a photo its camera turned on its side has its width and height swapped. */
export function shownImageSize(base64: string): ImageSize | undefined {
  const bytes = fromBase64(base64);
  const size = sizeOf(bytes);
  return size && turned(bytes) ? { width: size.height, height: size.width } : size;
}

/** Whether a JPEG's EXIF tag turns it on its side to be shown, so its shown width is its stored height: a phone's portrait photo. */
export function isTurned(bytes: Uint8Array): boolean {
  return turned(fromArray(bytes));
}

function sizeOf(bytes: ImageBytes): ImageSize | undefined {
  const { length, at } = bytes;
  const { be16, be32, le16, le24, le32, text } = reader(bytes);
  if (length >= 24 && be32(0) === 0x89504e47 && text(12, 16) === 'IHDR') return { width: be32(16), height: be32(20) };
  if (length >= 10 && (text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a')) return { width: le16(6), height: le16(8) };
  if (length >= 30 && text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') {
    const chunk = text(12, 16);
    if (chunk === 'VP8X') return { width: 1 + le24(24), height: 1 + le24(27) };
    if (chunk === 'VP8 ') return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = le32(21);
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
    }
    return undefined;
  }
  if (length >= 4 && be16(0) === 0xffd8) {
    let index = 2;
    while (index + 9 < length) {
      if (at(index) !== 0xff) return undefined;
      const marker = at(index + 1);
      // Fill bytes and markers without a length.
      if (marker === 0xff) { index++; continue; }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { index += 2; continue; }
      const segment = be16(index + 2);
      // A start-of-frame marker: SOF0–SOF15 except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: be16(index + 7), height: be16(index + 5) };
      }
      if (segment < 2) return undefined;
      index += 2 + segment;
    }
  }
  return undefined;
}

function turned(bytes: ImageBytes): boolean {
  const { length, at } = bytes;
  const { be16, be32, le16, le32, text } = reader(bytes);
  let index = 2;
  while (length >= index + 18 && be16(0) === 0xffd8 && at(index) === 0xff) {
    const segment = be16(index + 2);
    if (at(index + 1) === 0xda || segment < 2) return false;
    if (at(index + 1) === 0xe1 && text(index + 4, index + 10) === 'Exif\0\0') {
      const tiff = index + 10;
      const end = Math.min(length, index + 2 + segment);
      const little = text(tiff, tiff + 2) === 'II';
      const short = (offset: number) => (tiff + offset + 2 > end ? 0 : little ? le16(tiff + offset) : be16(tiff + offset));
      const tags = end - tiff < 8 ? 0 : little ? le32(tiff + 4) : be32(tiff + 4);
      for (let entry = 0; entry < short(tags); entry++) {
        const tag = tags + 2 + entry * 12;
        if (short(tag) === 0x0112) return short(tag + 8) >= 5 && short(tag + 8) <= 8;
      }
      return false;
    }
    index += 2 + segment;
  }
  return false;
}
