import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MachineState } from '../../../shared/types/machineConnections';
import { hasSessionsToMove } from './sessionsToMove';

interface Listed { archived?: boolean; events?: true }

/** Each computer's Sessions; `null` never answers, and a computer called offline must not be read. */
function computers(sessions: Record<string, Listed[] | null>, offline: string[] = []) {
  const machines = Object.keys(sessions).map((id): MachineState => ({
    id, label: id, kind: id === 'local' ? 'local' : 'remote', status: offline.includes(id) ? 'offline' : 'online', offlineSince: null,
  }));
  vi.stubGlobal('window', { electronAPI: { machines: {
    list: async () => machines,
    read: (id: string) => sessions[id] === null
      ? new Promise(() => undefined)
      : Promise.resolve({ machineId: id, data: { success: true, data: { sessions: sessions[id] } } }),
  } } });
}

afterEach(() => vi.unstubAllGlobals());

describe('hasSessionsToMove', () => {
  it('finds an open Session made before the switch, here or on another computer', async () => {
    computers({ local: [{ events: true }, {}] });
    expect(await hasSessionsToMove()).toBe(true);
    computers({ local: [], 'build-box': [{}] });
    expect(await hasSessionsToMove()).toBe(true);
  });

  it('does not wait for a computer that is slow to answer once it found one', async () => {
    computers({ 'build-box': null, local: [{}] });
    expect(await hasSessionsToMove()).toBe(true);
  });

  it('finds none among Sessions already moved, archived ones and offline computers', async () => {
    computers({ local: [{ events: true }, { archived: true }], 'build-box': [{}] }, ['build-box']);
    expect(await hasSessionsToMove()).toBe(false);
  });
});
