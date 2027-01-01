/**
 * Bytes as base64. The engine's own encoder is many times faster. Engines without it (older
 * browsers, the phone app) get 32 KiB slices, so a large buffer never becomes one huge argument
 * list. So does a view of part of a buffer: V8 13.6 ignores its offset and encodes the wrong bytes.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const encodable: Uint8Array & { toBase64?: () => string } = bytes;
  const encoded = bytes.byteLength === bytes.buffer.byteLength ? encodable.toBase64?.() : undefined;
  if (encoded !== undefined) return encoded;
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
