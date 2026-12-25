import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultRemoteDaemonHostRuntimeState } from '../../../shared/types/remoteDaemon';
import { PaneCommandRegistry } from './commandRegistry';
import { LIVE_HOST_PORT_COMMAND, readLiveHostPort } from './liveHostPort';
import { registerRelayCommands } from './relay/relayCommands';
import { remoteHostRuntimeStateStore } from './remoteHostRuntimeState';
import { PaneDaemonServer } from './server';

describe('readLiveHostPort', () => {
  let paneDir: string;
  beforeEach(async () => { paneDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-live-host-')); });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(paneDir, { recursive: true, force: true });
  });

  /** What setup reads from a running Pane whose host state is `state`. */
  async function portOf(state: { status: 'live' | 'error' | 'inactive'; listenPort: number | null }) {
    vi.spyOn(remoteHostRuntimeStateStore, 'getState').mockReturnValue({ ...createDefaultRemoteDaemonHostRuntimeState(), ...state });
    const registry = new PaneCommandRegistry();
    // SAFETY: Registering calls none of these, and the port's command reads only the host's state.
    const unused = {} as never;
    registerRelayCommands(registry, unused, unused, unused, unused, unused);
    const server = new PaneDaemonServer(registry, paneDir);
    await server.start();
    try {
      return await readLiveHostPort(paneDir);
    } finally {
      await server.stop();
    }
  }

  it('returns the port the running Pane serves other devices on', async () => {
    expect(await portOf({ status: 'live', listenPort: 42_140 })).toBe(42_140);
  });

  it('returns nothing for a Pane that does not serve them', async () => {
    expect(await portOf({ status: 'error', listenPort: 42_140 })).toBeUndefined();
    expect(await portOf({ status: 'inactive', listenPort: null })).toBeUndefined();
  });

  it('returns nothing when no Pane runs', async () => {
    expect(await readLiveHostPort(paneDir)).toBeUndefined();
  });

  it('tells a running Pane that gives no answer from none', async () => {
    const busy = new PaneCommandRegistry();
    busy.register(LIVE_HOST_PORT_COMMAND, () => new Promise<null>(() => undefined));
    // An older Pane has no such command; a busy one answers too late.
    for (const registry of [new PaneCommandRegistry(), busy]) {
      const server = new PaneDaemonServer(registry, paneDir);
      await server.start();
      try {
        expect(await readLiveHostPort(paneDir, 1_000)).toBe('unsaid');
      } finally {
        await server.stop();
      }
    }
  });
});
