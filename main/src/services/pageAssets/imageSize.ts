/** An image's width and height from its header, read without decoding it: PNG, JPEG, GIF and WebP. */
export function imageSize(bytes: Buffer): { width: number; height: number } | undefined {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString('latin1', 12, 16) === 'IHDR') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length >= 10 && (bytes.toString('latin1', 0, 6) === 'GIF87a' || bytes.toString('latin1', 0, 6) === 'GIF89a')) {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  if (bytes.length >= 30 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
    if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = bytes.readUInt32LE(21);
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
    }
    return undefined;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let index = 2;
    while (index + 9 < bytes.length) {
      if (bytes[index] !== 0xff) return undefined;
      const marker = bytes[index + 1];
      // Fill bytes and markers without a length.
      if (marker === 0xff) { index++; continue; }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { index += 2; continue; }
      const length = bytes.readUInt16BE(index + 2);
      // A start-of-frame marker: SOF0–SOF15 except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: bytes.readUInt16BE(index + 7), height: bytes.readUInt16BE(index + 5) };
      }
      if (length < 2) return undefined;
      index += 2 + length;
    }
  }
  return undefined;
}

/** Whether a JPEG's EXIF tag turns it on its side to be shown, so its shown width is its stored height: a phone's portrait photo. */
export function isTurned(bytes: Buffer): boolean {
  let index = 2;
  while (bytes.length >= index + 18 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[index] === 0xff) {
    const length = bytes.readUInt16BE(index + 2);
    if (bytes[index + 1] === 0xda || length < 2) return false;
    if (bytes[index + 1] === 0xe1 && bytes.toString('latin1', index + 4, index + 10) === 'Exif\0\0') {
      const tiff = bytes.subarray(index + 10, index + 2 + length);
      const little = tiff.toString('latin1', 0, 2) === 'II';
      const short = (at: number) => (at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
      const tags = tiff.length < 8 ? 0 : little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
      for (let entry = 0; entry < short(tags); entry++) {
        const at = tags + 2 + entry * 12;
        if (short(at) === 0x0112) return short(at + 8) >= 5 && short(at + 8) <= 8;
      }
      return false;
    }
    index += 2 + length;
  }
  return false;
}
