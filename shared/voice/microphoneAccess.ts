/**
 * Why the desktop's microphone did not open, and what to tell the person:
 * the sentence, and which of the system's settings pages fixes it. The
 * renderer reads the failure from getUserMedia's own error; the main process
 * says what the OS allows and opens the page.
 */

/** The system refuses it; no microphone is connected; one is there but did not start. */
export type MicrophoneFailure = 'blocked' | 'missing' | 'busy';
export type MicrophonePlatform = 'darwin' | 'win32' | 'linux';
/** What the OS says about this app and the microphone; 'unknown' where it does not say (Linux). */
export type MicrophoneAccessStatus = 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
/** The system settings page that fixes a failure: microphone privacy, or sound input. */
export type MicrophoneSettingsPage = 'privacy' | 'sound';

export interface MicrophoneAccess {
  platform: MicrophonePlatform;
  status: MicrophoneAccessStatus;
}

export interface MicrophoneAdvice {
  text: string;
  /** The settings page to offer, or null when this OS has no address for one. */
  page: MicrophoneSettingsPage | null;
  /** The button that opens `page`. */
  label: string | null;
}

/** The failure a getUserMedia error name stands for, or null for one that says nothing about the microphone. */
export function microphoneFailure(errorName: string): MicrophoneFailure | null {
  if (errorName === 'NotAllowedError' || errorName === 'SecurityError') return 'blocked';
  if (errorName === 'NotFoundError' || errorName === 'OverconstrainedError') return 'missing';
  if (errorName === 'NotReadableError' || errorName === 'AbortError') return 'busy';
  return null;
}

const SYSTEM_NAME = { darwin: 'macOS', win32: 'Windows', linux: 'your system' } satisfies Record<MicrophonePlatform, string>;

const SETTINGS_URL = {
  win32: { privacy: 'ms-settings:privacy-microphone', sound: 'ms-settings:sound' },
  darwin: {
    privacy: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    sound: 'x-apple.systempreferences:com.apple.preference.sound?input',
  },
  linux: { privacy: null, sound: null },
} satisfies Record<MicrophonePlatform, Record<MicrophoneSettingsPage, string | null>>;

/** The address of a system settings page, or null on an OS that has none (Linux desktops differ). */
export function microphoneSettingsUrl(platform: MicrophonePlatform, page: MicrophoneSettingsPage): string | null {
  return SETTINGS_URL[platform][page];
}

function blockedAdvice({ platform, status }: MicrophoneAccess): MicrophoneAdvice {
  // The OS allows it, so its privacy page would show nothing to change.
  if (status === 'granted') {
    return { text: `Pane could not open the microphone, although ${SYSTEM_NAME[platform]} allows it. Restart Pane, then try again.`, page: null, label: null };
  }
  if (platform === 'win32') {
    return {
      text: 'Windows is blocking the microphone. Turn on "Microphone access" and "Let desktop apps access your microphone" in Settings › Privacy & security › Microphone, then try again.',
      page: 'privacy',
      label: 'Open microphone settings',
    };
  }
  if (platform === 'darwin') {
    return {
      text: 'macOS is blocking the microphone for Pane. Turn Pane on in System Settings › Privacy & Security › Microphone, then try again.',
      page: 'privacy',
      label: 'Open Privacy & Security',
    };
  }
  return { text: 'Your system is blocking the microphone. Allow Pane to use it in your desktop\'s privacy or sound settings, then try again.', page: null, label: null };
}

/** What to say about a microphone that did not open, and the settings page to offer. */
export function microphoneAdvice(failure: MicrophoneFailure, access: MicrophoneAccess): MicrophoneAdvice {
  // A browser engine may report a microphone the OS refuses as one that did not start: the OS's word wins.
  if (failure === 'blocked' || access.status === 'denied' || access.status === 'restricted') return blockedAdvice(access);
  const sound = microphoneSettingsUrl(access.platform, 'sound') ? { page: 'sound' as const, label: 'Open sound settings' } : { page: null, label: null };
  if (failure === 'missing') {
    return { text: 'No microphone was found. Plug one in, or turn it on in your sound settings, then try again.', ...sound };
  }
  return { text: 'The microphone did not start. Another app may be holding it: close that app, or choose another input in your sound settings, then try again.', ...sound };
}
