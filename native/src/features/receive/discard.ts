import { Directory, File, Paths } from 'expo-file-system';

import { isReceivedCopy, RECEIVED_FOLDER } from './received';

/**
 * Deletes a received copy, with its folder, once nothing needs it: after its upload ended or was
 * cancelled, or when it was refused. Anything else (a file the person picked) is left alone. A
 * delete that fails is no loss: copies over a day old are swept at the next start and copy.
 */
export function discardReceived(uri: string): void {
  if (!isReceivedCopy(uri)) return;
  try {
    new File(uri).parentDirectory.delete();
  } catch {
    // The sweep takes it.
  }
}

/** A file in a new folder of its own among the received copies, so the same cleanup covers it. */
export function newReceivedFile(name: string): File {
  const folder = new Directory(Paths.cache, RECEIVED_FOLDER, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  folder.create({ intermediates: true });
  return new File(folder, name);
}
