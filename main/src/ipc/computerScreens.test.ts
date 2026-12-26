import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { registerComputerScreenHandlers } from './computerScreens';

type Channel = Parameters<IpcMain['handle']>[1];

describe('computer screen channels', () => {
  it('answer only Pane’s own page', () => {
    const channels = new Map<string, Channel>();
    const screens = { check: vi.fn(), open: vi.fn(), close: vi.fn(), send: vi.fn(), keys: vi.fn(), paste: vi.fn() };
    let fromPane = false;
    const register = vi.fn((channel: string, listener: Channel) => { channels.set(channel, listener); });
    // SAFETY: `on` is called with the same listeners, and nothing uses what it returns.
    registerComputerScreenHandlers({ handle: register, on: register as Pick<IpcMain, 'on'>['on'] }, screens, () => fromPane);
    // SAFETY: the handlers only hand the event to the check above.
    const event = {} as IpcMainInvokeEvent;
    expect(channels.size).toBe(6);
    for (const [channel, listener] of channels) {
      if (channel === 'computer-screen:check' || channel === 'computer-screen:open') {
        expect(() => listener(event, 'studio', true), channel).toThrow(expect.objectContaining({ code: 'ERR_COMPUTER_SCREEN_SENDER' }));
      } else listener(event, 'studio', true);
    }
    for (const method of Object.values(screens)) expect(method).not.toHaveBeenCalled();

    fromPane = true;
    channels.get('computer-screen:open')?.(event, 'studio', false);
    expect(screens.open).toHaveBeenCalledWith('studio', false);
    channels.get('computer-screen:send')?.(event, 'studio', { t: 'clipboard', text: 'x' });
    expect(screens.send).not.toHaveBeenCalled();
  });
});
