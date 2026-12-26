import type { IpcMain } from 'electron';
import type { PaneCommandRegistry } from '../daemon/commandRegistry';
import type { AppServices } from './types';

const DAEMON_PROMPT_CHANNELS = [
  'sessions:get-prompts',
] as const;

export function registerPromptHandlers(
  ipcMain: IpcMain,
  { sessionManager }: AppServices,
  commandRegistry: PaneCommandRegistry,
): void {
  commandRegistry.register('sessions:get-prompts', async (sessionId: string) => {
    try {
      const prompts = sessionManager.getSessionPrompts(sessionId);
      return { success: true, data: prompts };
    } catch (error) {
      console.error('Failed to get session prompts:', error);
      return { success: false, error: 'Failed to get session prompts' };
    }
  });

  commandRegistry.bindChannels(ipcMain, DAEMON_PROMPT_CHANNELS);
}
