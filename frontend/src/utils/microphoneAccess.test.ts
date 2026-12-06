import { describe, expect, it } from 'vitest';
import { microphoneAdvice, microphoneFailure, microphoneSettingsUrl } from '../../../shared/voice/microphoneAccess';

describe('a microphone that did not open', () => {
  it('is blocked, missing or busy by getUserMedia\'s error name', () => {
    expect(microphoneFailure('NotAllowedError')).toBe('blocked');
    expect(microphoneFailure('SecurityError')).toBe('blocked');
    expect(microphoneFailure('NotFoundError')).toBe('missing');
    expect(microphoneFailure('OverconstrainedError')).toBe('missing');
    expect(microphoneFailure('NotReadableError')).toBe('busy');
    expect(microphoneFailure('AbortError')).toBe('busy');
  });

  it('is not a microphone problem for any other error', () => {
    expect(microphoneFailure('Error')).toBeNull();
    expect(microphoneFailure('TypeError')).toBeNull();
    expect(microphoneFailure('')).toBeNull();
  });
});

describe('what to do about it', () => {
  it('on Windows names both toggles and opens the microphone privacy page', () => {
    expect(microphoneAdvice('blocked', { platform: 'win32', status: 'denied' })).toEqual({
      text: 'Windows is blocking the microphone. Turn on "Microphone access" and "Let desktop apps access your microphone" in Settings › Privacy & security › Microphone, then try again.',
      page: 'privacy',
      label: 'Open microphone settings',
    });
    expect(microphoneSettingsUrl('win32', 'privacy')).toBe('ms-settings:privacy-microphone');
  });

  it('on macOS names the Microphone list and opens Privacy & Security', () => {
    expect(microphoneAdvice('blocked', { platform: 'darwin', status: 'denied' })).toEqual({
      text: 'macOS is blocking the microphone for Pane. Turn Pane on in System Settings › Privacy & Security › Microphone, then try again.',
      page: 'privacy',
      label: 'Open Privacy & Security',
    });
    expect(microphoneSettingsUrl('darwin', 'privacy')).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
  });

  it('on Linux says where to look, with no page to open', () => {
    const advice = microphoneAdvice('blocked', { platform: 'linux', status: 'unknown' });
    expect(advice.text).toBe('Your system is blocking the microphone. Allow Pane to use it in your desktop\'s privacy or sound settings, then try again.');
    expect(advice.page).toBeNull();
    expect(advice.label).toBeNull();
    expect(microphoneSettingsUrl('linux', 'privacy')).toBeNull();
    expect(microphoneSettingsUrl('linux', 'sound')).toBeNull();
  });

  it('does not send the person to a privacy page that already allows the microphone', () => {
    expect(microphoneAdvice('blocked', { platform: 'win32', status: 'granted' })).toEqual({
      text: 'Pane could not open the microphone, although Windows allows it. Restart Pane, then try again.',
      page: null,
      label: null,
    });
  });

  it('is blocked whenever the OS says it refuses the microphone, whatever error the recording gave', () => {
    expect(microphoneAdvice('busy', { platform: 'win32', status: 'denied' }).label).toBe('Open microphone settings');
    expect(microphoneAdvice('missing', { platform: 'darwin', status: 'restricted' }).label).toBe('Open Privacy & Security');
  });

  it('says no microphone was found and opens the sound settings', () => {
    expect(microphoneAdvice('missing', { platform: 'win32', status: 'granted' })).toEqual({
      text: 'No microphone was found. Plug one in, or turn it on in your sound settings, then try again.',
      page: 'sound',
      label: 'Open sound settings',
    });
    expect(microphoneSettingsUrl('win32', 'sound')).toBe('ms-settings:sound');
    expect(microphoneAdvice('missing', { platform: 'linux', status: 'unknown' }).page).toBeNull();
  });

  it('says another app may hold the microphone and opens the sound settings', () => {
    expect(microphoneAdvice('busy', { platform: 'darwin', status: 'granted' })).toEqual({
      text: 'The microphone did not start. Another app may be holding it: close that app, or choose another input in your sound settings, then try again.',
      page: 'sound',
      label: 'Open sound settings',
    });
  });
});
