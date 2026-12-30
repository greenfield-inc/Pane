import fs from 'node:fs';

export const NO_FILE = 'none';

/** What tells one saved version of a file from the next, whether it was replaced or written in place. */
export function fileStamp(filePath: string): string {
  const stat = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.ino}:${stat.mtimeNs}:${stat.size}` : NO_FILE;
}
