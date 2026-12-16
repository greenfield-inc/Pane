import { describe, expect, it } from 'vitest';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import type { AppConfig } from '../types/config';
import { PaneCommandRegistry } from './commandRegistry';
import { buildRoutesReport, registerComputerCommands } from './computerCommands';

function computer(initial: Partial<AppConfig> = {}) {
  // SAFETY: these commands read and write only machineId, remoteDaemon and keepSeparate.
  let config = { machineId: 'install-1', remoteDaemon: createDefaultRemoteDaemonConfig(), ...initial } as AppConfig;
  const registry = new PaneCommandRegistry();
  registerComputerCommands(registry, {
    getConfig: () => config,
    updateConfigWith: async (update) => {
      config = { ...config, ...update(config) };
      return config;
    },
  }, { relay: () => undefined, tailnet: () => null });
  /** As an agent's tab calls over the control socket: the transport names the tab. */
  const fromAgentTab = (channel: string, request: { separate: boolean }) => registry.invokeConnected(channel, [request], new AbortController().signal, { paneId: 'pane-1', panelId: 'tab-1' });
  return { registry, fromAgentTab, separate: () => config.keepSeparate };
}

describe('"Keep this computer separate"', () => {
  it('is off until someone turns it on, and only an explicit true in config counts', () => {
    computer();
    expect(buildRoutesReport()).not.toHaveProperty('separate');

    // SAFETY: a hand-edited config.json can hold any JSON value.
    const handEdited: Partial<AppConfig> = JSON.parse('{"keepSeparate":"yes"}');
    computer(handEdited);
    expect(buildRoutesReport()).not.toHaveProperty('separate');
  });

  it('is turned on and off on the computer itself, and the computer then says so to its clients', async () => {
    const { registry, separate } = computer();

    await expect(registry.invoke('computers:set-separate', [{ separate: true }])).resolves.toEqual({ separate: true });
    expect(separate()).toBe(true);
    expect(buildRoutesReport()).toMatchObject({ separate: true });
    await expect(registry.invoke('computers:separate', [])).resolves.toEqual({ separate: true });

    await expect(registry.invoke('computers:set-separate', [{ separate: false }])).resolves.toEqual({ separate: false });
    expect(buildRoutesReport()).not.toHaveProperty('separate');
  });

  it.each([
    ['a paired phone or linked computer', {}],
    ['one of the owner\'s own devices', { owner: 'own' as const }],
    ['a teammate on the tailnet', { teammate: 'teammate@example.com' }],
    ['a read-only device', { readOnly: true }],
    ['a remote caller that names an agent tab', { caller: { paneId: 'pane-1', panelId: 'tab-1' } }],
  ])('cannot be turned off, on or read by %s', async (_who, from) => {
    const { registry, separate } = computer({ keepSeparate: true });

    await expect(registry.invokeRemote('computers:set-separate', [{ separate: false }], from)).rejects.toMatchObject({ code: 'ERR_SEPARATE_LOCAL_ONLY' });
    expect(separate()).toBe(true);
    await expect(registry.invokeRemote('computers:separate', [], from)).rejects.toMatchObject({ code: 'ERR_COMPUTERS_LOCAL_ONLY' });

    const off = computer();
    await expect(off.registry.invokeRemote('computers:set-separate', [{ separate: true }], from)).rejects.toMatchObject({ code: 'ERR_SEPARATE_LOCAL_ONLY' });
    expect(off.separate()).toBeUndefined();
  });

  it('lets an agent\'s tab on this computer turn it on, never off', async () => {
    const { fromAgentTab, separate } = computer();

    await expect(fromAgentTab('computers:set-separate', { separate: true })).resolves.toEqual({ separate: true });
    await expect(fromAgentTab('computers:set-separate', { separate: false })).rejects.toMatchObject({ code: 'ERR_SEPARATE_PERSON_ONLY' });

    expect(separate()).toBe(true);
  });

  it('refuses a request that does not say on or off, and changes nothing', async () => {
    const { registry, separate } = computer({ keepSeparate: true });

    await expect(registry.invoke('computers:set-separate', [{ separate: 'false' }])).rejects.toThrow();
    await expect(registry.invoke('computers:set-separate', [{}])).rejects.toThrow();

    expect(separate()).toBe(true);
  });
});
