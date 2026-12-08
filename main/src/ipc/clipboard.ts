import type { IpcMain } from 'electron';

export function registerClipboardHandlers(ipcMain: IpcMain): void {
  // The terminal's paste key: pastes the system clipboard into whatever has
  // focus in the asking window, as the Edit and right-click menus' Paste do.
  // The page gets a real paste event, which carries text, bitmaps and copied
  // files alike, whatever letter the keyboard layout types for the key.
  ipcMain.handle('clipboard:paste-focused', (event) => {
    event.sender.paste();
  });
}
