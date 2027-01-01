import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig } from '../../../../shared/types/remoteDaemon';
import { ConfigManager } from '../../services/configManager';
import { getAppDirectory } from '../../utils/appDirectory';
import { authenticateRemoteDaemonBearerToken, hashDeviceToken } from '../auth';
import { RelayLinks } from './relayLinks';

let dir = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-links-race-'));
  vi.stubEnv('PANE_DIR', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('leaves no token a computer asked for while Pane was writing that it is unlinked', async () => {
  expect(getAppDirectory()).toBe(dir);
  const config = new ConfigManager();
  await config.initialize();
  const base = createDefaultRemoteDaemonConfig();
  const computerId = 'yyyyyyyyyyyyyyyy';
  await config.updateConfig({ remoteDaemon: {
    ...base,
    host: { ...base.host, clients: [{ id: 'y', label: 'Y', createdAt: new Date().toISOString(), tokenHash: hashDeviceToken('y-token'), kind: 'computer', computerId }] },
    client: { ...base.client, computers: [{ id: 'y', label: 'Y', routes: [{ id: 'relay:https://y.relay.test', kind: 'relay', source: 'link', baseUrl: 'https://y.relay.test', token: 'out', relay: { computerId, fingerprint: 'fp' } }] }] },
  } });
  const tokens: string[] = [];
  const refusals: string[] = [];
  let asking = Promise.resolve();
  const links: RelayLinks = new RelayLinks({
    config,
    self: () => ({ id: 'hhhhhhhhhhhhhhhh', name: 'Host', domain: 'relay.test', address: 'https://hhhhhhhhhhhhhhhh.relay.test', local: [], fingerprint: 'fp' }),
    disconnect: () => undefined,
    connectedClientIds: () => new Set(),
    sharerConfirmed: () => undefined,
    // Y is told it is being unlinked, and starts asking.
    call: async () => {
      asking = (async () => {
        const grants: Promise<void>[] = [];
        for (let n = 0; n < 60; n += 1) {
          grants.push(links.grantPhone({ label: 'Phone', phoneId: `p${n}` }, 'y').then(({ token }) => { tokens.push(token); }, (error: Error & { code?: string }) => { refusals.push(error.code ?? error.message); }));
          await new Promise((resolve) => { setImmediate(resolve); });
        }
        await Promise.all(grants);
      })();
      return undefined;
    },
  });
  await links.unlinkComputerEverywhere('y');
  await asking;
  const clients = config.getConfig().remoteDaemon?.host.clients ?? [];
  // It got to ask, before and after the write.
  expect(tokens.length + refusals.length).toBe(60);
  expect(new Set(refusals)).toEqual(new Set(['ERR_RELAY_CALLER_UNKNOWN']));
  expect(tokens.filter((token) => authenticateRemoteDaemonBearerToken(`Bearer ${token}`, clients).ok)).toEqual([]);
  expect(clients).toEqual([]);
}, 30_000);
