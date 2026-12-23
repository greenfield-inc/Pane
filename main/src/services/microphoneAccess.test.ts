import { describe, expect, it, vi } from 'vitest';
import { openMicrophoneSettings, readMicrophoneAccess, type MicrophoneSystem } from './microphoneAccess';

function system(platform: NodeJS.Platform, statuses: string[]): MicrophoneSystem & { opened: string[]; asked: number } {
  const opened: string[] = [];
  const fake = {
    platform,
    opened,
    asked: 0,
    status: () => statuses.length > 1 ? statuses.shift() ?? '' : statuses[0] ?? '',
    ask: async () => { fake.asked += 1; return true; },
    open: async (url: string) => { fake.opened.push(url); },
  };
  return fake;
}

describe('what the OS allows', () => {
  it('is read from the OS on Windows and macOS', async () => {
    expect(await readMicrophoneAccess(system('win32', ['denied']), false)).toEqual({ platform: 'win32', status: 'denied' });
    expect(await readMicrophoneAccess(system('darwin', ['granted']), false)).toEqual({ platform: 'darwin', status: 'granted' });
  });

  it('is unknown on Linux, which is never asked', async () => {
    const linux = system('linux', ['granted']);
    linux.status = vi.fn(() => { throw new Error('not on Linux'); });
    expect(await readMicrophoneAccess(linux, true)).toEqual({ platform: 'linux', status: 'unknown' });
    expect(linux.asked).toBe(0);
  });

  it('shows the macOS prompt once when the person was never asked, and reports the answer', async () => {
    const mac = system('darwin', ['not-determined', 'granted']);
    expect(await readMicrophoneAccess(mac, true)).toEqual({ platform: 'darwin', status: 'granted' });
    expect(mac.asked).toBe(1);
  });

  it('never prompts when only reading, when already answered, or on Windows', async () => {
    const reading = system('darwin', ['not-determined']);
    await readMicrophoneAccess(reading, false);
    const denied = system('darwin', ['denied']);
    await readMicrophoneAccess(denied, true);
    const windows = system('win32', ['not-determined']);
    await readMicrophoneAccess(windows, true);
    expect([reading.asked, denied.asked, windows.asked]).toEqual([0, 0, 0]);
  });

  it('is unknown for a status this Pane does not know', async () => {
    expect(await readMicrophoneAccess(system('win32', ['something-new']), false)).toEqual({ platform: 'win32', status: 'unknown' });
  });
});

describe('opening the system settings', () => {
  it('opens the Windows microphone privacy page and the sound page', async () => {
    const windows = system('win32', ['denied']);
    expect(await openMicrophoneSettings(windows, 'privacy')).toEqual({ success: true });
    expect(await openMicrophoneSettings(windows, 'sound')).toEqual({ success: true });
    expect(windows.opened).toEqual(['ms-settings:privacy-microphone', 'ms-settings:sound']);
  });

  it('opens Privacy & Security › Microphone on macOS', async () => {
    const mac = system('darwin', ['denied']);
    await openMicrophoneSettings(mac, 'privacy');
    expect(mac.opened).toEqual(['x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone']);
  });

  it('opens nothing on Linux and says to open the settings by hand', async () => {
    const linux = system('linux', []);
    expect(await openMicrophoneSettings(linux, 'privacy')).toEqual({
      success: false,
      error: 'Pane has no settings page to open on this system. Open your desktop\'s sound or privacy settings yourself, then try again.',
    });
    expect(linux.opened).toEqual([]);
  });

  it('says why when the OS refuses to open the page', async () => {
    const windows = system('win32', ['denied']);
    windows.open = async () => { throw new Error('no handler for ms-settings'); };
    expect(await openMicrophoneSettings(windows, 'privacy')).toEqual({
      success: false,
      error: 'Pane could not open your system settings (no handler for ms-settings). Open them yourself, then try again.',
    });
  });
});
