import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineCommand, MachineConnectionsEvent, MachineState } from '../../../shared/types/machineConnections';
import type { MachineEntry } from './machineList';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import {
  createPaneOn,
  createSessionOn,
  newMachineRow,
  newMachines,
  readProfiles,
  readRepositories,
  readSessionNames,
  rememberNewMachine,
  startingNewMachineId,
} from './newOnMachine';

const states: MachineState[] = [
  { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
  { id: 'build-box', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
  { id: 'travel-laptop', label: 'travel-laptop', kind: 'remote', status: 'offline', offlineSince: '2026-10-30T09:14:00.000Z' },
];

const entry = (id: string, name: string, os: MachineEntry['os'], active = false): MachineEntry => ({
  id, name, os, kind: id === 'local' ? 'local' : 'tailnet', slot: 2, letters: name.slice(0, 1).toUpperCase(), markKey: name, customMark: false, active, presence: 'solid',
  stateText: '', subtitle: '', action: active ? 'none' : 'switch',
});
const entries = [entry('local', 'studio-mac', 'macOS', true), entry('build-box', 'build-box', 'Linux')];

// What each machine answers, by machine and channel, as the host commands answer today.
const replies = new Map([
  ['build-box', new Map([['projects:get-all', { success: true, data: [{ id: 4, name: 'infra', path: '/srv/infra' }] }]])],
  ['office-pc', new Map([['projects:get-all', { success: true, data: [{ id: 1, name: 'acme-web', path: 'C:\\code\\acme-web' }, { id: 2, name: 'blog', path: 'C:\\code\\blog' }] }]])],
]);

let runs: Array<{ machineId: string; command: MachineCommand }>;
let machineEvents: Array<(event: MachineConnectionsEvent) => void>;
let storage: Map<string, string>;

beforeEach(() => {
  runs = [];
  machineEvents = [];
  storage = new Map();
  vi.stubGlobal('window', {
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } },
    electronAPI: { machines: {
      onEvent: (listener: (event: MachineConnectionsEvent) => void) => {
        machineEvents.push(listener);
        return () => { machineEvents = machineEvents.filter(other => other !== listener); };
      },
      read: async (machineId: string, channel: string) => ({ machineId, data: replies.get(machineId)?.get(channel) ?? { success: false, error: 'not served' } }),
      run: async (machineId: string, command: MachineCommand) => {
        runs.push({ machineId, command });
        return { machineId, data: command.type === 'create-session' ? { success: true, data: { session: { id: 'session-7', name: 'Rotate keys' }, agent: 'codex', started: true } } : { success: true, data: { jobId: 'job-1' } } };
      },
    } },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('the New dialog machine picker', () => {
  it('names each machine as the machine menu does and keeps offline machines out of reach', () => {
    expect(newMachines(states, entries, 'local').map(({ id, name, status, current }) => ({ id, name, status, current }))).toEqual([
      { id: 'local', name: 'studio-mac', status: 'online', current: true },
      { id: 'build-box', name: 'build-box', status: 'online', current: false },
      { id: 'travel-laptop', name: 'travel-laptop', status: 'offline', current: false },
    ]);
  });

  it('under All machines, starts on the machine the app is on the first time, then on the last machine used', () => {
    const machines = newMachines(states, entries, 'local');
    expect(startingNewMachineId(machines, { allMachines: true })).toBe('local');

    rememberNewMachine('build-box');
    expect(storage.get('pane.new.lastMachine')).toBe('build-box');
    expect(startingNewMachineId(machines, { allMachines: true })).toBe('build-box');
  });

  it('under All machines, starts on the machine the app is on when the last machine used is offline', () => {
    rememberNewMachine('travel-laptop');
    expect(startingNewMachineId(newMachines(states, entries, 'local'), { allMachines: true })).toBe('local');
  });

  it('starts on the machine picked in the sidebar over the last machine used', () => {
    rememberNewMachine('build-box');
    expect(startingNewMachineId(newMachines(states, entries, 'local'), { allMachines: false })).toBe('local');
  });
});

describe('reading and creating on the picked machine', () => {
  it("reads the picked machine's repositories", async () => {
    expect(await readRepositories({ id: 'build-box', name: 'build-box' })).toEqual([{ id: 4, name: 'infra' }]);
    expect(await readRepositories({ id: 'office-pc', name: 'office-pc' })).toEqual([{ id: 1, name: 'acme-web' }, { id: 2, name: 'blog' }]);
  });

  it("reads the picked machine's Session names from its summary list (T-127)", async () => {
    const read = vi.fn(async (machineId: string, _channel: string, _args: unknown[]) => ({ machineId, data: { success: true, data: { sessions: [{ id: 's1', name: 'Session 3' }] } } }));
    vi.stubGlobal('window', { ...window, electronAPI: { machines: { ...window.electronAPI.machines, read } } });

    expect(await readSessionNames({ id: 'build-box', name: 'build-box' })).toEqual([{ name: 'Session 3' }]);
    expect(read).toHaveBeenCalledWith('build-box', 'orchestration-sessions:list', [{ summary: true }]);
  });

  // Build 13: chat-tab:profiles answers with the list itself, not { success, data }, so reading it as a
  // reply failed with "input.success: expected boolean" and To said "Profiles unavailable: …".
  it("reads the picked machine's profiles, which chat-tab:profiles answers as the list itself", async () => {
    const list = { profiles: [{ ref: 'greenfield/orchestrator', plugin: 'greenfield', version: '0.1.0', harness: 'claude', hidden: false }] };
    const read = vi.fn(async (machineId: string, _channel: string, _args: unknown[]) => ({ machineId, data: list }));
    vi.stubGlobal('window', { ...window, electronAPI: { machines: { ...window.electronAPI.machines, read } } });

    expect(await readProfiles({ id: 'build-box', name: 'build-box' })).toEqual(list);
    expect(read).toHaveBeenCalledWith('build-box', 'chat-tab:profiles', []);
  });

  it("explains a machine whose profiles can't be read", async () => {
    const read = vi.fn(async (machineId: string) => ({ machineId, data: { profile: 'not a list' } }));
    vi.stubGlobal('window', { ...window, electronAPI: { machines: { ...window.electronAPI.machines, read } } });

    await expect(readProfiles({ id: 'build-box', name: 'build-box' })).rejects.toThrow(/^build-box's profiles weren't readable: .*profiles/);
  });

  it("explains a machine that can't list its repositories", async () => {
    await expect(readRepositories({ id: 'travel-laptop', name: 'travel-laptop' }))
      .rejects.toThrow('travel-laptop did not answer: not served. Pick the machine again to retry.');
  });

  it('creates Panes on the picked machine and collects the ids that machine reports for this request', async () => {
    const { reply, createdIds, stop } = await createPaneOn({ id: 'build-box' }, { prompt: '', worktreeTemplate: 'rotate-backup-keys', count: 2, projectId: 4, baseBranch: 'origin/main', toolType: 'none' });
    const sent = runs[0].command;
    const { clientRequestId } = decodeBoundary(sent, boundary.object({ request: boundary.object({ clientRequestId: boundary.nonEmptyString }) })).request;
    const created = (machineId: string, id: string, name: string, requestId: string) =>
      machineEvents.forEach(listener => listener({ type: 'event', machineId, channel: 'session:created', args: [{ id, name, clientRequestId: requestId }] }));

    created('build-box', 'pane-old', 'rotate-backup-keys', 'someone-else');
    created('studio-mac', 'pane-elsewhere', 'rotate-backup-keys-1', clientRequestId);
    created('build-box', 'pane-21', 'rotate-backup-keys-1', clientRequestId);
    created('build-box', 'pane-22', 'rotate-backup-keys-2', clientRequestId);
    stop();
    created('build-box', 'pane-23', 'rotate-backup-keys-3', clientRequestId);

    expect(reply.success).toBe(true);
    expect(runs).toHaveLength(1);
    expect(runs[0].machineId).toBe('build-box');
    expect(sent).toMatchObject({ type: 'create-pane', request: { worktreeTemplate: 'rotate-backup-keys', projectId: 4, baseBranch: 'origin/main' } });
    expect(createdIds).toEqual(['pane-21', 'pane-22']);
  });

  it('creates a Session on the picked machine and returns its id', async () => {
    expect(await createSessionOn({ id: 'build-box', name: 'build-box' }, { name: 'Rotate keys', agent: 'codex' })).toBe('session-7');
    expect(runs).toEqual([{ machineId: 'build-box', command: { type: 'create-session', input: { name: 'Rotate keys', agent: 'codex' } } }]);
  });
});

describe('newMachineRow', () => {
  it('shows no machine row when New can create on only one machine', () => {
    expect(newMachineRow({ machines: 1, allMachines: true, changing: true })).toBe('none');
  });

  it('shows one line naming the machine when one machine is picked in the sidebar', () => {
    expect(newMachineRow({ machines: 2, allMachines: false, changing: false })).toBe('line');
  });

  it('shows the picker under All machines, and once the person presses Change', () => {
    expect(newMachineRow({ machines: 2, allMachines: true, changing: false })).toBe('picker');
    expect(newMachineRow({ machines: 3, allMachines: false, changing: true })).toBe('picker');
  });
});
