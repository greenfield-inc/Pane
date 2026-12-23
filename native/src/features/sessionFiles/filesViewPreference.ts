import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import type { FilesView } from './sessionFiles';

const KEY = 'sessionFiles.view';

/** Grid or list, for every Session, remembered on this device (read synchronously, so the first frame has it). */
export const useFilesView = create<{ view: FilesView; setView(view: FilesView): void }>(set => ({
  view: SecureStore.getItem(KEY) === 'list' ? 'list' : 'grid',
  setView: view => {
    set({ view });
    void SecureStore.setItemAsync(KEY, view).catch(() => undefined);
  },
}));
