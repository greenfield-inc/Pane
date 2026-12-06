/** A short name for a saved host that carries nothing of its token, for storage keys and file names. */
export function hostIdHash(id: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) {
    hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
