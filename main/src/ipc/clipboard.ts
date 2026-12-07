import { IpcMain, clipboard } from 'electron';
import type { AppServices } from './types';

export function registerClipboardHandlers(ipcMain: IpcMain, { getMainWindow }: AppServices): void {
  // The terminal's paste key: pastes the system clipboard into whatever has
  // focus in the asking window, as the Edit and right-click menus' Paste do.
  // The page gets a real paste event, which carries text, bitmaps and copied
  // files alike, whatever letter the keyboard layout types for the key.
  ipcMain.handle('clipboard:paste-focused', (event) => {
    event.sender.paste();
  });

  ipcMain.handle('clipboard:paste', (_event, text: string) => {
    try {
      clipboard.writeText(text);
      const win = getMainWindow();
      if (win) {
        win.webContents.paste();
      }
      return { success: true };
    } catch (error) {
      console.error('Failed to paste from clipboard:', error);
      return { success: false, error: 'Failed to paste' };
    }
  });
}
