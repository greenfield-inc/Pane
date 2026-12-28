import { expect, it, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import type { AppConfig } from '../types/config';
import { PaneCommandRegistry } from './commandRegistry';
import { registerComputerCommands } from './computerCommands';

function setup() {
  const registry = new PaneCommandRegistry();
  const config = { remoteDaemon: createDefaultRemoteDaemonConfig() };
  const forgetMachine = vi.fn(async (id: string) => {
    expect(config.remoteDaemon.client.computers.map(computer => computer.id)).toContain(id);
    return 2;
  });
  const readStatus = vi.fn(async () => JSON.stringify({
    BackendState: 'Running', MagicDNSSuffix: 'tail1.ts.net', CurrentTailnet: { Name: 'example.org' },
    Self: { DNSName: 'hub.tail1.ts.net.', UserID: 1, OS: 'linux', Online: true },
    Peer: { a: { DNSName: 'my-mac.tail1.ts.net.', UserID: 1, OS: 'linux', Online: true, TailscaleIPs: ['100.64.0.2'] } },
    User: { 1: { LoginName: 'me@example.org' } },
  }));
  registerComputerCommands(registry, {
    getConfig: () => config,
    updateConfigWith: async (update: (current: AppConfig) => Partial<AppConfig>) => Object.assign(config, update(config)),
    assertConfigRead: () => undefined,
  }, { relay: () => undefined, tailnet: () => null }, { forgetMachine }, readStatus);
  return { registry, config, forgetMachine, readStatus };
}

it('saves the desktop Tailscale route once and detaches members before forgetting it', async () => {
  const { registry, config, forgetMachine } = setup();
  const id = 'tailnet-tail1.ts.net-my-mac';
  const saved = { id, label: 'my-mac' };
  expect(await registry.invoke('computers:save', [{ name: 'MY-MAC' }])).toEqual(saved);
  expect(config.remoteDaemon.client.computers).toMatchObject([{ id, routes: [{ kind: 'tailscale', baseUrl: 'https://my-mac.tail1.ts.net:8443', token: '' }] }]);
  config.remoteDaemon.client.computers[0].routes[0].token = 'private';
  expect(await registry.invoke('computers:save', [{ name: 'my-mac' }])).toEqual(saved);
  expect(config.remoteDaemon.client.computers[0].routes[0].token).toBe('private');
  expect(await registry.invoke('computers:forget', [{ name: 'my-mac' }])).toEqual({ ...saved, detached: 2 });
  expect(forgetMachine).toHaveBeenCalledWith(id);
  expect(config.remoteDaemon.client.computers).toEqual([]);
});

it('keeps namesakes on different tailnets separate, including their credentials', async () => {
  const { registry, config, readStatus } = setup();
  await registry.invoke('computers:save', [{ name: 'my-mac' }]);
  config.remoteDaemon.client.computers[0].routes[0].token = 'private';
  readStatus.mockResolvedValueOnce((await readStatus()).replaceAll('tail1.ts.net', 'tail2.ts.net'));
  await registry.invoke('computers:save', [{ name: 'my-mac' }]);
  expect(config.remoteDaemon.client.computers).toMatchObject([
    { id: 'tailnet-tail1.ts.net-my-mac', routes: [{ tailnetDomain: 'tail1.ts.net', token: 'private' }] },
    { id: 'tailnet-tail2.ts.net-my-mac', routes: [{ tailnetDomain: 'tail2.ts.net', token: '' }] },
  ]);
});

it('rejects remote writes, invalid names and ambiguous removals before any change', async () => {
  const { registry, config, readStatus, forgetMachine } = setup();
  for (const verb of ['save', 'forget']) {
    await expect(registry.invokeRemote(`computers:${verb}`, [{ name: 'my-mac' }])).rejects.toMatchObject({ code: 'ERR_COMPUTERS_LOCAL_ONLY' });
  }
  await expect(registry.invoke('computers:save', [{ name: 'https://host/?token=private' }])).rejects.toMatchObject({ code: 'ERR_MACHINE_NAME' });
  expect(readStatus).not.toHaveBeenCalled();
  readStatus.mockRejectedValueOnce(new Error('private'));
  await expect(registry.invoke('computers:save', [{ name: 'my-mac' }])).rejects.toThrow(/^((?!private).)*$/u);
  config.remoteDaemon.client.computers = ['one', 'two'].map(id => ({ id, label: 'build', routes: [] }));
  await expect(registry.invoke('computers:forget', [{ name: 'build' }])).rejects.toMatchObject({ code: 'ERR_MACHINE_SELECTOR' });
  expect(forgetMachine).not.toHaveBeenCalled();
});
