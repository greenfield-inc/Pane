import { forgetUnsavedText, type OpenTextFile } from '../../services/openTextFile';

/**
 * Text files with unsaved or still saving text, by `unsavedFileKey`, until the app closes: switching tabs
 * or Panes unmounts the Explorer that shows them.
 */
export const unsavedFiles = new Map<string, OpenTextFile>();

export const unsavedFileKey = (address: string, paneId: string, path: string) => `${address}:${paneId}:${path}`;

/** Deletes the unsaved text of every file on the computer at `address`, from this window's memory too. */
export function forgetUnsavedFiles(address: string, keepNoMore: boolean): void {
  // The same address with a port is another computer.
  const isThere = (key: string) => key.startsWith(`${address}:`) && !/^\d+[:/]/u.test(key.slice(address.length + 1));
  for (const key of unsavedFiles.keys()) if (isThere(key)) unsavedFiles.delete(key);
  forgetUnsavedText(isThere, keepNoMore);
}
