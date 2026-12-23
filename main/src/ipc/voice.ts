import { systemPreferences, type IpcMain } from 'electron';
import type {
  VoiceStreamingFinalizeRequest,
  VoiceTranscriptionRequest,
} from '../../../shared/types/voiceTranscription';
import type { PaneCommandRegistry } from '../daemon/commandRegistry';
import { openMicrophoneSettings, readMicrophoneAccess, type MicrophoneSystem } from '../services/microphoneAccess';
import { VoiceTranscriptionService } from '../services/voiceTranscriptionService';
import { openSystemSettings } from '../utils/openExternalUrl';
import type { AppServices } from './types';

const DAEMON_VOICE_CHANNELS = [
  'voice:transcribe',
  'voice:deepgram-token',
  'voice:finalize-streaming',
] as const;

export function registerVoiceHandlers(
  ipcMain: IpcMain,
  { analyticsManager, configManager }: AppServices,
  commandRegistry: PaneCommandRegistry,
): void {
  const voiceTranscriptionService = new VoiceTranscriptionService(configManager, analyticsManager);

  commandRegistry.register('voice:transcribe', async (request: VoiceTranscriptionRequest) => (
    voiceTranscriptionService.transcribe(request)
  ));
  commandRegistry.register('voice:deepgram-token', async () => (
    voiceTranscriptionService.getDeepgramStreamingToken()
  ));
  commandRegistry.register('voice:finalize-streaming', async (request: VoiceStreamingFinalizeRequest) => (
    voiceTranscriptionService.finalizeStreaming(request)
  ));

  commandRegistry.bindChannels(ipcMain, DAEMON_VOICE_CHANNELS);
}

/** This computer's OS, through Electron. */
function electronMicrophone(): MicrophoneSystem {
  return {
    platform: process.platform,
    status: () => systemPreferences.getMediaAccessStatus('microphone'),
    ask: () => systemPreferences.askForMediaAccess('microphone'),
    open: openSystemSettings,
  };
}

/**
 * The desktop mic's questions about this computer's own microphone: what the OS allows
 * (asking on macOS the first time) and opening the settings page that fixes a refusal.
 * These answer for this computer even while the window shows a remote host.
 */
export function registerMicrophoneHandlers(ipcMain: Pick<IpcMain, 'handle'>, system: MicrophoneSystem = electronMicrophone()): void {
  ipcMain.handle('microphone:access', (_event, ask?: boolean) => readMicrophoneAccess(system, ask === true));
  ipcMain.handle('microphone:open-settings', (_event, page?: string) => openMicrophoneSettings(system, page === 'sound' ? 'sound' : 'privacy'));
}
