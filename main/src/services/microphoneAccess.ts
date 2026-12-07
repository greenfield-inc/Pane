import {
  microphoneSettingsUrl,
  type MicrophoneAccess,
  type MicrophoneAccessStatus,
  type MicrophonePlatform,
  type MicrophoneSettingsPage,
} from '../../../shared/voice/microphoneAccess';

/** The OS calls the microphone handlers make, so a test can stand in for Electron. */
export interface MicrophoneSystem {
  platform: NodeJS.Platform;
  /** Electron's systemPreferences.getMediaAccessStatus('microphone'); macOS and Windows only. */
  status(): string;
  /** Electron's systemPreferences.askForMediaAccess('microphone'): shows the macOS prompt the first time. */
  ask(): Promise<boolean>;
  /** Opens one of the OS's own settings pages. */
  open(url: string): Promise<void>;
}

const STATUSES: readonly MicrophoneAccessStatus[] = ['granted', 'denied', 'restricted', 'not-determined'];

function platformOf(platform: NodeJS.Platform): MicrophonePlatform {
  return platform === 'darwin' || platform === 'win32' ? platform : 'linux';
}

function statusOf(system: MicrophoneSystem): MicrophoneAccessStatus {
  if (platformOf(system.platform) === 'linux') return 'unknown';
  const status = system.status();
  return STATUSES.find(known => known === status) ?? 'unknown';
}

/**
 * What this OS allows Pane to do with the microphone. With `ask`, macOS shows its
 * prompt first when the person has never been asked; every other state is only read.
 */
export async function readMicrophoneAccess(system: MicrophoneSystem, ask: boolean): Promise<MicrophoneAccess> {
  const platform = platformOf(system.platform);
  let status = statusOf(system);
  if (ask && platform === 'darwin' && status === 'not-determined') {
    await system.ask();
    status = statusOf(system);
  }
  return { platform, status };
}

/** Opens the OS's microphone privacy page or its sound page. The address is Pane's own, never the caller's. */
export async function openMicrophoneSettings(system: MicrophoneSystem, page: MicrophoneSettingsPage): Promise<{ success: boolean; error?: string }> {
  const url = microphoneSettingsUrl(platformOf(system.platform), page);
  if (url === null) {
    return { success: false, error: 'Pane has no settings page to open on this system. Open your desktop\'s sound or privacy settings yourself, then try again.' };
  }
  try {
    await system.open(url);
    return { success: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { success: false, error: `Pane could not open your system settings (${reason}). Open them yourself, then try again.` };
  }
}
