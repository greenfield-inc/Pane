import { Directory, File, Paths } from 'expo-file-system';
import { Platform, Share } from 'react-native';

import { copyFileName } from './fileDoc';

/** The copies handed to the share sheet; emptied before each new one, and the system may clear it. */
const SHARED_FOLDER = 'pane-shared-docs';

/**
 * Hands a file read from the computer to the person. On iPhone and iPad the share sheet takes a
 * copy from the app's cache: open it in another app, save it to Files, print it. On Android the
 * person picks a folder and the copy is written there (sharing a file with another Android app
 * needs native code this build doesn't have). Resolves `false` when the person backed out.
 */
export async function handOverFile(file: { name: string; mime: string; data: string; encoding?: 'base64' | 'utf8' }): Promise<boolean> {
  const name = copyFileName(file.name);
  const encoding = file.encoding ?? 'base64';
  if (Platform.OS === 'android') {
    let folder: Directory;
    try {
      folder = await Directory.pickDirectoryAsync();
    } catch {
      // Backing out of the picker rejects too.
      return false;
    }
    folder.createFile(name, file.mime).write(file.data, { encoding });
    return true;
  }
  const folder = new Directory(Paths.cache, SHARED_FOLDER);
  if (folder.exists) folder.delete();
  folder.create({ intermediates: true, idempotent: true });
  const copy = new File(folder, name);
  copy.write(file.data, { encoding });
  const result = await Share.share({ url: copy.uri });
  return result.action !== Share.dismissedAction;
}
