import { systemPreferences, type IpcMain } from 'electron';
import { openMicrophoneSettings, readMicrophoneAccess, type MicrophoneSystem } from '../services/microphoneAccess';
import { openSystemSettings } from '../utils/openExternalUrl';

/**
 * The desktop mic's questions about this computer's own microphone: what the OS allows
 * (asking on macOS the first time) and opening the settings page that fixes a refusal.
 * These answer for this computer even while the window shows a remote host.
 */
export function registerMicrophoneHandlers(ipcMain: IpcMain): void {
  const system: MicrophoneSystem = {
    platform: process.platform,
    status: () => systemPreferences.getMediaAccessStatus('microphone'),
    ask: () => systemPreferences.askForMediaAccess('microphone'),
    open: openSystemSettings,
  };
  ipcMain.handle('microphone:access', (_event, ask?: boolean) => readMicrophoneAccess(system, ask === true));
  ipcMain.handle('microphone:open-settings', (_event, page?: string) => openMicrophoneSettings(system, page === 'sound' ? 'sound' : 'privacy'));
}
