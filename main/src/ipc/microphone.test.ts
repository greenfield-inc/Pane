import { describe, expect, it } from 'vitest';
import type { MicrophoneSystem } from '../services/microphoneAccess';
import { registerMicrophoneHandlers } from './microphone';

type Handler = (event: null, ...args: Array<string | boolean | undefined>) => Promise<object> | object;

/** The two handlers as the window reaches them, over an OS that records what was asked of it. */
function handlers(platform: NodeJS.Platform, status: string) {
  const registered = new Map<string, Handler>();
  const opened: string[] = [];
  const os = { asked: 0, opened };
  const system: MicrophoneSystem = {
    platform,
    status: () => status,
    ask: async () => { os.asked += 1; return true; },
    open: async (url) => { opened.push(url); },
  };
  registerMicrophoneHandlers({ handle: (channel: string, handler: Handler) => { registered.set(channel, handler); } }, system);
  return { call: (channel: string, ...args: Array<string | boolean | undefined>) => registered.get(channel)?.(null, ...args), channels: [...registered.keys()], os };
}

describe('the microphone handlers', () => {
  it('answer on the two channels the desktop mic calls', () => {
    expect(handlers('win32', 'granted').channels).toEqual(['microphone:access', 'microphone:open-settings']);
  });

  it('read what the OS allows for its microphone', async () => {
    expect(await handlers('win32', 'denied').call('microphone:access', false)).toEqual({ platform: 'win32', status: 'denied' });
  });

  it('show the macOS prompt only when asked with true', async () => {
    const mac = handlers('darwin', 'not-determined');
    await mac.call('microphone:access');
    await mac.call('microphone:access', false);
    await mac.call('microphone:access', 'true');
    expect(mac.os.asked).toBe(0);
    await mac.call('microphone:access', true);
    expect(mac.os.asked).toBe(1);
  });

  it('open the sound page for "sound" and the privacy page for anything else, never the caller\'s own address', async () => {
    const windows = handlers('win32', 'denied');
    expect(await windows.call('microphone:open-settings', 'sound')).toEqual({ success: true });
    expect(await windows.call('microphone:open-settings', 'privacy')).toEqual({ success: true });
    expect(await windows.call('microphone:open-settings', 'https://example.invalid/')).toEqual({ success: true });
    expect(await windows.call('microphone:open-settings')).toEqual({ success: true });
    expect(windows.os.opened).toEqual([
      'ms-settings:sound',
      'ms-settings:privacy-microphone',
      'ms-settings:privacy-microphone',
      'ms-settings:privacy-microphone',
    ]);
  });
});
