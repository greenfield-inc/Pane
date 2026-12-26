import { forgetUnsavedText, type OpenTextFile } from '../../services/openTextFile';

/**
 * Text files with unsaved or still saving text, by `unsavedFileKey`, until the app closes: switching tabs
 * or Panes unmounts the Explorer that shows them.
 */
export const unsavedFiles = new Map<string, OpenTextFile>();

export const unsavedFileKey = (address: string, paneId: string, path: string) => `${address}:${paneId}:${path}`;

/** Finds the files on the computer at `address`; the same address with a port is another computer. */
const isOn = (address: string) => (key: string) => key.startsWith(`${address}:`) && !/^\d+[:/]/u.test(key.slice(address.length + 1));

/**
 * Deletes the unsaved text of every file on the computer at `address` from this browser's storage. This page
 * still has the files open in it, so connecting again before it closes goes on with them.
 */
export function forgetUnsavedFiles(address: string, keepNoMore: boolean): void {
  forgetUnsavedText(isOn(address), keepNoMore);
}

/** Drops the open files too, once the computer is removed here. */
export function dropOpenFiles(address: string): void {
  for (const key of [...unsavedFiles.keys()].filter(isOn(address))) unsavedFiles.delete(key);
}
