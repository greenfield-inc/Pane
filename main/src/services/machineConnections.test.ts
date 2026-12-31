import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigManager } from './configManager';
import { MachineConnections, type CreateMachineClient, type MachineClient } from './machineConnections';
import { SharedCredentialSync } from './sharedCredentialSync';
import { readingMachines } from '../daemon/readingMachines';
import { createDefaultRemoteDaemonConfig, normalizeRemoteDaemonConfig, type RemotePaneConnectionProfile } from '../../../shared/types/remoteDaemon';
import type { MachineConnectionsEvent } from '../../../shared/types/machineConnections';
import { uploadToHost } from '../../../shared/chunkedUpload';
import type { RemoteComputer } from '../../../shared/types/remoteComputers';
import type { AppConfig } from '../types/config';
import type { JsonValue } from '../../../shared/validation/boundaryDecoder';

type ClientOptions = Parameters<CreateMachineClient>[1];

interface FakeClient extends MachineClient {
  options: ClientOptions;
  invoke: ReturnType<typeof vi.fn<MachineClient['invoke']>>;
  lastHeardAt: ReturnType<typeof vi.fn<MachineClient['lastHeardAt']>>;
}

function profile(id: string): RemotePaneConnectionProfile {
  return { id, label: id, baseUrl: `http://${id}.tail1234.ts.net:4800/`, token: id === 'tyler' ? 'pane_read_tyler' : `token-${id}`, transport: 'http+sse' };
}

const started: MachineConnections[] = [];

afterEach(async () => {
  await Promise.all(started.splice(0).map(machines => machines.stop()));
});

function setup(ids: string[]) {
  const configManager = new ConfigManager();
  const defaults = createDefaultRemoteDaemonConfig();
  vi.spyOn(configManager, 'getConfig').mockReturnValue({
    gitRepoPath: '',
    verbose: false,
    // Saved before computers: each entry converts to one computer.
    remoteDaemon: normalizeRemoteDaemonConfig({ ...defaults, client: { ...defaults.client, computers: undefined, profiles: ids.map(profile) } }),
  });
  const clients = new Map<string, FakeClient>();
  const invokeLocal = vi.fn(async () => ({ success: true }));
  const machines = new MachineConnections({
    configManager,
    invokeLocal,
    createClient: (saved, options) => {
      const client: FakeClient = {
        options,
        invoke: vi.fn<MachineClient['invoke']>(async (): Promise<JsonValue | undefined> => ({ success: true })),
        connect: vi.fn(async () => undefined),
        disconnect: vi.fn(async () => undefined),
        retryNow: vi.fn(async () => undefined),
        suspend: vi.fn(),
        resume: vi.fn(),
        openPortStream: vi.fn(),
        openScreenStream: vi.fn(),
        measureLatency: vi.fn(async () => 4),
        lastHeardAt: vi.fn<MachineClient['lastHeardAt']>(() => null),
        profile: { ...saved, baseUrl: `https://${saved.id}.tail1234.ts.net:8443` },
      };
      clients.set(saved.id, client);
      return client;
    },
  });
  const events: MachineConnectionsEvent[] = [];
  machines.subscribe(event => events.push(event));
  machines.start();
  started.push(machines);
  const client = (id: string): FakeClient => {
    const found = clients.get(id);
    if (!found) throw new Error(`no client for ${id}`);
    return found;
  };
  const connect = (id: string) => client(id).options.onConnectionStateChange?.('connected');
  return { configManager, machines, events, client, connect, invokeLocal };
}

describe('MachineConnections', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tags an event with the machine it came from, and a reconnect asks only that machine to be read again', () => {
    const { events, client } = setup(['studio-mac', 'build-box']);
    events.length = 0;

    client('build-box').options.eventSink?.send('session:updated', { id: 'pane-1', name: 'fix checkout' });
    client('build-box').options.onResyncRequired?.();

    expect(events).toEqual([
      { type: 'event', machineId: 'build-box', channel: 'session:updated', args: [{ id: 'pane-1', name: 'fix checkout' }] },
      { type: 'resync', machineId: 'build-box' },
    ]);
  });

  it('closes the connection of a computer that stays listed only because it is turned off, and opens none', () => {
    const { configManager, machines } = setup(['studio-mac', 'build-box']);
    const config = configManager.getConfig();
    const remote = normalizeRemoteDaemonConfig(config.remoteDaemon);
    const computers = remote.client.computers.map((computer): RemoteComputer => (computer.id === 'build-box'
      ? { ...computer, mineOverride: false, routes: [{ id: 'relay:https://build.example', kind: 'relay', source: 'link', baseUrl: 'https://build.example', token: '', relay: { computerId: 'build', fingerprint: 'f' } }] }
      : computer));
    vi.mocked(configManager.getConfig).mockReturnValue({ ...config, remoteDaemon: { ...remote, client: { ...remote.client, computers } } });
    configManager.emit('config-updated');
    expect(machines.machineState('build-box')).toBeUndefined();
    expect(machines.machineState('studio-mac')).toBeDefined();
  });

  it('waits up to 2 seconds for a command on its way before it closes the connections', async () => {
    for (const answers of [true, false]) {
      const { machines, client, connect } = setup(['build-box']);
      connect('build-box');
      let answer = () => {};
      client('build-box').invoke.mockReturnValue(new Promise(resolve => { answer = () => resolve({ success: true }); }));
      void machines.run('build-box', { type: 'notify', command: { type: 'close', id: 'q1' } });
      void machines.stop();
      await vi.advanceTimersByTimeAsync(1_999);
      expect(client('build-box').disconnect).not.toHaveBeenCalled();

      if (answers) answer();
      await vi.advanceTimersByTimeAsync(answers ? 0 : 1);
      expect(client('build-box').disconnect).toHaveBeenCalledOnce();
      answer();
    }
  });

  it('never forwards terminal output', () => {
    const { events, client } = setup(['build-box']);
    events.length = 0;

    client('build-box').options.eventSink?.send('terminal:output', { panelId: 'p1', data: 'secret bytes' });

    expect(events).toEqual([]);
  });

  it('passes on only the chat a window follows, from its machine, and never on machines:event (T-116 PR 6)', () => {
    const { machines, events, client } = setup(['studio-mac', 'build-box']);
    events.length = 0;
    const heard: Array<{ channel: string; payload: unknown }> = [];
    const stop = machines.followChat('build-box', 'chat-1', (channel, payload) => heard.push({ channel, payload }));
    const shown = { panelId: 'chat-1', generation: 2, revision: 7, index: 0, change: { type: 'append' } };

    client('build-box').options.eventSink?.send('chat-tab:event', shown);
    client('build-box').options.eventSink?.send('chat-tab:view', { panelId: 'chat-1', status: 'working' });
    // Another chat on the same machine, and the same panel id on another machine, are not followed.
    client('build-box').options.eventSink?.send('chat-tab:event', { ...shown, panelId: 'chat-2' });
    client('studio-mac').options.eventSink?.send('chat-tab:event', shown);
    stop();
    client('build-box').options.eventSink?.send('chat-tab:event', shown);

    expect(heard).toEqual([
      { channel: 'chat-tab:event', payload: shown },
      { channel: 'chat-tab:view', payload: { panelId: 'chat-1', status: 'working' } },
    ]);
    expect(events).toEqual([]);
  });

  it('passes on this computer\'s followed chat too, for its rows in a window showing another machine (T-116 D-20)', () => {
    const { machines } = setup(['build-box']);
    const heard: Array<{ channel: string; payload: unknown }> = [];
    const stop = machines.followChat('local', 'chat-1', (channel, payload) => heard.push({ channel, payload }));
    const shown = { panelId: 'chat-1', generation: 2, revision: 7, index: 0, change: { type: 'append' } };

    machines.forwardLocal('chat-tab:event', [shown]);
    machines.forwardLocal('chat-tab:event', [{ ...shown, panelId: 'chat-2' }]);
    stop();
    machines.forwardLocal('chat-tab:event', [shown]);

    expect(heard).toEqual([{ channel: 'chat-tab:event', payload: shown }]);
  });

  it('runs a rename on the named machine only', async () => {
    const { machines, client, connect } = setup(['studio-mac', 'build-box']);
    connect('build-box');

    const result = await machines.run('build-box', { type: 'rename', target: { kind: 'pane', id: 'pane-1' }, name: 'Checkout fix' });

    expect(client('build-box').invoke).toHaveBeenCalledWith('sessions:rename', ['pane-1', 'Checkout fix']);
    expect(client('studio-mac').invoke).not.toHaveBeenCalled();
    expect(result).toEqual({ machineId: 'build-box', data: { success: true } });
  });

  it('previews and switches a Session to chat on that machine, with the tabs the person confirmed', async () => {
    const { machines, client, connect } = setup(['build-box']);
    connect('build-box');

    await machines.run('build-box', { type: 'preview-switch-to-chat', sessionId: 's-1' });
    await machines.run('build-box', { type: 'switch-to-chat', sessionId: 's-1', panelIds: ['p-1', 'p-2'] });

    expect(client('build-box').invoke.mock.calls).toEqual([
      ['chat-tab:preview-session-switch', ['s-1']],
      ['chat-tab:switch-session', ['s-1', ['p-1', 'p-2']]],
    ]);
  });

  it('switches and reloads a Session\'s profile on this computer, whichever machine the window shows (T-218)', async () => {
    const { machines, invokeLocal } = setup(['build-box']);
    const request = { ref: 'greenfield/planner', agent: 'claude', expect: { agent: 'claude', ref: 'greenfield/orchestrator', effect: 'kept' } };

    await machines.run('local', { type: 'switch-profile', sessionId: 's-1', request });
    await machines.run('local', { type: 'reload-profile', sessionId: 's-1', request: { expect: request.expect } });

    expect(invokeLocal.mock.calls).toEqual([
      ['orchestration-sessions:switch-profile', [{ sessionId: 's-1' }, request]],
      ['orchestration-sessions:reload-profile', [{ sessionId: 's-1' }, { expect: request.expect }]],
    ]);
  });

  it('sends another machine a profile change only while that machine says it takes them from here (T-220)', async () => {
    const { machines, client, connect, invokeLocal } = setup(['build-box']);
    const request = { ref: 'greenfield/planner', expect: { agent: 'claude', effect: 'kept' } };
    const commands = [{ type: 'switch-profile', sessionId: 's-1', request }, { type: 'reload-profile', sessionId: 's-1', request: { expect: { agent: 'claude' } } }];
    const says = (hostProfileChanges: boolean | undefined) => {
      client('build-box').options.onConnectionStateChange?.('restoring', null, { hostWorkspaceEntries: true, hostProfileChanges });
      connect('build-box');
    };

    client('build-box').options.onConnectionStateChange?.('restoring', null, { hostWorkspaceEntries: true, hostProfileChanges: false, hostProfileChangesLoginOff: true });
    connect('build-box');
    expect(machines.machineState('build-box')).toMatchObject({ profileChanges: false, profileChangesLoginOff: true });

    // An older Pane says nothing, and one that doesn't know this computer as its owner's says no.
    for (const answer of [undefined, false]) {
      says(answer);
      expect(machines.machineState('build-box')?.profileChanges).toBe(answer);
      for (const command of commands) await expect(machines.run('build-box', command)).rejects.toMatchObject({ code: 'SESSION_PROFILE_LOCAL_ONLY' });
    }
    expect(client('build-box').invoke).not.toHaveBeenCalled();

    says(true);
    for (const command of commands) await machines.run('build-box', command);
    expect(client('build-box').invoke.mock.calls).toEqual([
      ['orchestration-sessions:switch-profile', [{ sessionId: 's-1' }, request]],
      ['orchestration-sessions:reload-profile', [{ sessionId: 's-1' }, { expect: { agent: 'claude' } }]],
    ]);
    expect(invokeLocal).not.toHaveBeenCalled();

    // Back on an older version after a restart: nothing is sent again.
    says(undefined);
    await expect(machines.run('build-box', commands[0])).rejects.toMatchObject({ code: 'SESSION_PROFILE_LOCAL_ONLY' });
    expect(client('build-box').invoke).toHaveBeenCalledTimes(2);
  });

  it('sends a Session\'s agent a message on that machine as the person, for Move to machine…', async () => {
    const { machines, client, connect } = setup(['build-box']);
    connect('build-box');

    await machines.run('build-box', { type: 'submit-to-agent', panelId: 's-1-c', input: 'Hand this Session off.' });

    expect(client('build-box').invoke.mock.calls).toEqual([
      ['runpane:panels:submit', [{ panelId: 's-1-c', input: 'Hand this Session off.', source: 'user' }]],
    ]);
    await expect(machines.run('build-box', { type: 'submit-to-agent', panelId: 's-1-c', input: '' }))
      .rejects.toThrow(/Pane can't send "submit-to-agent" to another machine/);
  });

  it('copies a file for an approval reply to the machine that asked, in chunks, and returns its path there', async () => {
    const { machines, client, connect } = setup(['studio-mac', 'build-box']);
    connect('build-box');
    // The host's side of a chat paste: it holds what arrived and lands the file in the asking Pane's folder.
    let held = '';
    client('build-box').invoke.mockImplementation(async (channel, args) => {
      if (channel === 'terminal:upload-start') return { receivedBytes: 0 };
      if (channel === 'terminal:upload-chunk') {
        held += String(args[2]);
        return { receivedBytes: Buffer.from(held, 'base64').length };
      }
      if (channel === 'terminal:upload-commit') return { filePath: '/Users/build/.pane/files/pane-1/shot.png' };
      return undefined;
    });

    const path = await uploadToHost({
      // SAFETY: the fake host above answers only JSON.
      invoke: async (channel, args) => (await machines.run('build-box', { type: 'upload', channel, args })).data as JsonValue,
      file: { name: 'shot.png', mimeType: 'image/png', size: 5, md5: '', read: async (offset, length) => Buffer.from('hello').subarray(offset, offset + length).toString('base64') },
      sessionId: 'pane-1',
      uploadId: 'desktop-1',
      keepName: true,
    });

    expect(path).toBe('/Users/build/.pane/files/pane-1/shot.png');
    expect(Buffer.from(held, 'base64').toString()).toBe('hello');
    expect(client('build-box').invoke.mock.calls[0]).toEqual(['terminal:upload-start', [{ uploadId: 'desktop-1', sessionId: 'pane-1', fileName: 'shot.png', mimeType: 'image/png', size: 5, md5: '', keepName: true }]]);
    expect(client('studio-mac').invoke).not.toHaveBeenCalled();
    await expect(machines.run('build-box', { type: 'upload', channel: 'terminal:write', args: [] }))
      .rejects.toThrow(/Pane can't send "upload" to another machine/);
  });

  it('runs a machine health cleanup on the named machine through that machine\'s own engine', async () => {
    const { machines, client, connect } = setup(['studio-mac', 'build-box']);
    connect('build-box');

    await machines.run('build-box', { type: 'machine-health', action: 'cleanup', request: { kinds: ['agent-temp'], source: 'ui' } });
    await machines.run('build-box', { type: 'machine-health', action: 'pause-idle', request: { source: 'card' } });

    expect(client('build-box').invoke.mock.calls).toEqual([
      ['resource-monitor:machine-cleanup', [{ kinds: ['agent-temp'], source: 'ui' }]],
      ['resource-monitor:machine-pause-idle', [{ source: 'card' }]],
    ]);
    expect(client('studio-mac').invoke).not.toHaveBeenCalled();
  });

  it('sets a Pane\'s pin to the requested state in one host call', async () => {
    const { machines, client, connect } = setup(['build-box']);
    connect('build-box');

    await machines.run('build-box', { type: 'pin', target: { kind: 'pane', id: 'pane-1' }, pinned: true });

    expect(client('build-box').invoke.mock.calls).toEqual([['runpane:panes:pin', [{ paneId: 'pane-1', pinned: true }]]]);
  });

  it('resumes one tab, as opening a Session does, and pauses no single tab', async () => {
    const { machines, client, connect } = setup(['build-box']);
    connect('build-box');

    await machines.run('build-box', { type: 'resume', target: { kind: 'panel', id: 'chat-1' } });
    // SAFETY: a command the type refuses, as a window could still send it.
    await expect(machines.run('build-box', { type: 'pause', target: { kind: 'panel', id: 'chat-1' } } as never)).rejects.toThrow();

    expect(client('build-box').invoke.mock.calls).toEqual([['runpane:panels:resume', [{ panelId: 'chat-1' }]]]);
  });

  it('drops the pending retry once the machine is back', async () => {
    const { client, connect } = setup(['build-box']);
    client('build-box').options.onConnectionStateChange?.('error');
    connect('build-box');
    vi.mocked(client('build-box').connect).mockClear();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(client('build-box').connect).not.toHaveBeenCalled();
  });

  it('refuses a command outside its list without sending anything', async () => {
    const { machines, client, connect } = setup(['build-box']);
    connect('build-box');

    await expect(machines.run('build-box', { type: 'permanent-delete', id: 'pane-1' }))
      .rejects.toMatchObject({ code: 'ERR_MACHINE_COMMAND_REFUSED', next: 'Switch to that machine to do this there.' });
    await expect(machines.read('build-box', 'sessions:permanent-delete-archived'))
      .rejects.toMatchObject({ code: 'ERR_MACHINE_READ_REFUSED' });
    expect(client('build-box').invoke).not.toHaveBeenCalled();
  });

  it('records when a machine went offline and keeps that time through its retries', () => {
    const { machines, client, connect } = setup(['build-box']);
    connect('build-box');

    vi.setSystemTime(new Date('2026-10-30T09:14:00.000Z'));
    client('build-box').options.onConnectionStateChange?.('reconnecting');
    vi.setSystemTime(new Date('2026-10-30T09:16:00.000Z'));
    client('build-box').options.onConnectionStateChange?.('error');

    expect(machines.list()).toEqual([
      { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
      { id: 'build-box', label: 'build-box', kind: 'remote', status: 'offline', offlineSince: '2026-10-30T09:14:00.000Z' },
    ]);
  });

  it('says when an offline machine was last heard from, and forgets it once the machine is back', () => {
    const { machines, client, connect } = setup(['build-box']);
    connect('build-box');
    const build = () => machines.list().find(machine => machine.id === 'build-box');

    // The last heartbeat came at 9:13:50; the stream was called dead 12 s later.
    client('build-box').lastHeardAt.mockReturnValue(Date.parse('2026-10-30T09:13:50.000Z'));
    vi.setSystemTime(new Date('2026-10-30T09:14:02.000Z'));
    client('build-box').options.onConnectionStateChange?.('reconnecting');
    expect(build()).toMatchObject({ status: 'offline', offlineSince: '2026-10-30T09:14:02.000Z', lastHeardAt: '2026-10-30T09:13:50.000Z' });

    connect('build-box');
    expect(build()).not.toHaveProperty('lastHeardAt');
  });

  it('counts no outage for the time this computer slept: a machine last heard before the sleep is offline from the wake', () => {
    const { machines, client, connect } = setup(['build-box']);
    connect('build-box');
    const build = () => machines.list().find(machine => machine.id === 'build-box');

    // This computer slept for an hour; on wake the stream reopens and has not answered yet.
    client('build-box').lastHeardAt.mockReturnValue(Date.parse('2026-10-30T09:14:00.000Z'));
    vi.setSystemTime(new Date('2026-10-30T10:14:00.000Z'));
    client('build-box').options.onConnectionStateChange?.('reconnecting');

    expect(build()).toMatchObject({ status: 'offline', offlineSince: '2026-10-30T10:14:00.000Z' });
    expect(build()).not.toHaveProperty('lastHeardAt');

    // The edge: 30 s of silence still counts as the machine's, 31 s does not.
    connect('build-box');
    client('build-box').lastHeardAt.mockReturnValue(Date.parse('2026-10-30T10:13:30.000Z'));
    client('build-box').options.onConnectionStateChange?.('reconnecting');
    expect(build()).toMatchObject({ lastHeardAt: '2026-10-30T10:13:30.000Z' });
    connect('build-box');
    client('build-box').lastHeardAt.mockReturnValue(Date.parse('2026-10-30T10:13:29.000Z'));
    client('build-box').options.onConnectionStateChange?.('reconnecting');
    expect(build()).not.toHaveProperty('lastHeardAt');
  });

  it('learns each machine\'s install id from its ready event, and when it came online', () => {
    vi.setSystemTime(new Date('2026-11-12T20:00:00.000Z'));
    const { machines, client, connect } = setup(['build-box']);
    client('build-box').options.onConnectionStateChange?.('restoring', null, { hostMachineId: 'c3d4-book' });
    connect('build-box');

    expect(machines.list().find(machine => machine.id === 'build-box')).toMatchObject({ installId: 'c3d4-book', status: 'online', onlineSince: '2026-11-12T20:00:00.000Z' });
  });

  it('offers nothing to share with a machine it only watches, and sends it no actions', async () => {
    const { machines, client, connect } = setup(['tyler', 'build-box']);
    client('tyler').options.onConnectionStateChange?.('restoring', null, { hostMachineId: 'tyler-install' });
    connect('tyler');
    connect('build-box');

    expect(machines.machineState('tyler')?.access).toBe('read');
    expect(machines.remotes().map(machine => machine.id)).toEqual(['build-box']);
    await expect(machines.run('tyler', { type: 'pin', target: { kind: 'pane', id: 'pane-1' }, pinned: true })).rejects.toMatchObject({ code: 'ERR_READ_ONLY_ACCESS' });
    expect(client('tyler').invoke).not.toHaveBeenCalled();
  });

  it('wakes only the returning install and limits repeated arrivals during the same outage', () => {
    const { client } = setup(['devbox', 'mini']);
    for (const id of ['devbox', 'mini']) {
      client(id).options.onConnectionStateChange?.('connected', undefined, { hostMachineId: `${id}-install` });
      client(id).options.onConnectionStateChange?.('reconnecting');
    }
    const arrive = (id: string) => {
      readingMachines.add(id);
      readingMachines.remove(id);
    };
    arrive('devbox-install');
    arrive('devbox-install');
    expect(client('devbox').retryNow).toHaveBeenCalledTimes(1);
    expect(client('mini').retryNow).not.toHaveBeenCalled();
    arrive('mini-install');
    expect(client('mini').retryNow).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    arrive('devbox-install');
    expect(client('devbox').retryNow).toHaveBeenCalledTimes(2);
  });

  it('retries an offline machine at once when the window connects to it, and leaves a connected or unknown one alone', () => {
    const { machines, client, connect } = setup(['devbox', 'mini']);
    connect('mini');
    client('devbox').options.onConnectionStateChange?.('reconnecting');

    machines.retryIfOffline('devbox');
    machines.retryIfOffline('mini');
    machines.retryIfOffline('nowhere');

    expect(client('devbox').retryNow).toHaveBeenCalledTimes(1);
    expect(client('mini').retryNow).not.toHaveBeenCalled();
  });

  it('asks each saved machine\'s connection to slow down after two minutes without a first answer', () => {
    const { client } = setup(['devbox']);
    expect(client('devbox').options.unansweredSlowAfterMs).toBe(2 * 60_000);
  });

  it('closes every saved machine\'s stream while this computer sleeps, and reopens them on wake', () => {
    const { machines, client } = setup(['build-box', 'mini']);
    machines.suspend();
    expect([client('build-box').suspend, client('mini').suspend].map(fn => fn.mock.calls.length)).toEqual([1, 1]);
    machines.resume();
    expect([client('build-box').resume, client('mini').resume].map(fn => fn.mock.calls.length)).toEqual([1, 1]);
  });

  it('measures a machine only once it is online, names the route it measured, and shares a measurement already running', async () => {
    const { machines, client } = setup(['build-box']);
    expect(await machines.measureLatency('build-box')).toEqual({ ms: null, routeId: null });
    expect(client('build-box').measureLatency).not.toHaveBeenCalled();
    client('build-box').options.onConnectionStateChange?.('connected', undefined, { routeId: 'relay:https://bb.runpane.net' });
    const [first, second] = await Promise.all([machines.measureLatency('build-box'), machines.measureLatency('build-box')]);
    expect(first).toEqual({ ms: 4, routeId: 'relay:https://bb.runpane.net' });
    expect(second).toEqual(first);
    expect(client('build-box').measureLatency).toHaveBeenCalledTimes(1);
  });

  it('says a machine answered recently only while it is online and heard from inside the window, and names its route', () => {
    const { machines, client } = setup(['build-box']);
    const heard = client('build-box').lastHeardAt;
    expect(machines.answeredWithin('build-box', 30_000)).toBeNull();
    client('build-box').options.onConnectionStateChange?.('connected', undefined, { routeId: 'lan:https://bb.local' });
    // Online, but not one event or heartbeat yet.
    expect(machines.answeredWithin('build-box', 30_000)).toBeNull();
    heard.mockReturnValue(Date.now());
    vi.advanceTimersByTime(29_000);
    expect(machines.answeredWithin('build-box', 30_000)).toEqual({ routeId: 'lan:https://bb.local', baseUrl: 'https://build-box.tail1234.ts.net:8443' });
    vi.advanceTimersByTime(2_000);
    expect(machines.answeredWithin('build-box', 30_000)).toBeNull();
    heard.mockReturnValue(Date.now());
    client('build-box').options.onConnectionStateChange?.('reconnecting');
    expect(machines.answeredWithin('build-box', 30_000)).toBeNull();
    expect(machines.answeredWithin('nowhere', 30_000)).toBeNull();
  });

  it('refuses to move a Session into a group on a machine with Session Groups off, saying so instead of "not connected"', async () => {
    const { machines, client, connect } = setup(['build-box']);
    connect('build-box');
    const enabled = { success: true, data: false };
    client('build-box').invoke.mockImplementation(async channel => (channel === 'session-groups:enabled' ? enabled : { success: true }));
    const move = () => machines.run('build-box', { type: 'group-session', sessionId: 's-1', groupId: 'g-1' });

    await expect(move()).rejects.toMatchObject({
      code: 'ERR_SESSION_GROUPS_OFF_THERE',
      message: 'Session Groups is off on build-box. Nothing was changed.',
      next: expect.stringContaining('Turn on Session Groups on build-box'),
    });
    expect(client('build-box').invoke.mock.calls.map(call => call[0])).toEqual(['session-groups:enabled']);

    enabled.data = true;
    await move();
    expect(client('build-box').invoke).toHaveBeenLastCalledWith('session-groups:assign', [{ sessionIds: ['s-1'], group: 'g-1' }]);
  });

  it('refuses a write to an offline machine before sending it', async () => {
    const { machines, client } = setup(['build-box']);
    client('build-box').options.onConnectionStateChange?.('reconnecting');

    await expect(machines.run('build-box', { type: 'archive', target: { kind: 'pane', id: 'pane-1' } }))
      .rejects.toMatchObject({ code: 'ERR_MACHINE_OFFLINE' });
    expect(client('build-box').invoke).not.toHaveBeenCalled();
  });

  it('answers a Notify card on this computer through its own commands', async () => {
    const { machines, invokeLocal } = setup([]);

    await machines.run('local', { type: 'notify', command: { type: 'answer', id: 'card-1', answer: { choice: 'Ship it' } } });

    expect(invokeLocal).toHaveBeenCalledWith('notify:remote-command', [
      { type: 'answer', id: 'card-1', answer: { choice: 'Ship it' } },
      { device: expect.any(String) },
    ]);
  });
});

describe('SharedCredentialSync over MachineConnections', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('syncs keys when a saved machine reports a settings change', async () => {
    const { configManager, machines, client } = setup(['build-box']);
    const sync = new SharedCredentialSync(configManager, machines);
    sync.start();
    await vi.advanceTimersByTimeAsync(1_000);
    client('build-box').invoke.mockClear();

    client('build-box').options.eventSink?.send('remote:settings-changed');
    await vi.advanceTimersByTimeAsync(1_000);

    expect(client('build-box').invoke).toHaveBeenCalledWith('credentials:shared:get', []);
    await sync.stop();
  });

  it('leaves out a machine this computer only watches: no keys, no Approvals switch', async () => {
    const { configManager, machines, client } = setup(['tyler', 'build-box']);
    client('tyler').options.onConnectionStateChange?.('restoring', null, { hostMachineId: 'tyler-install' });
    const sync = new SharedCredentialSync(configManager, machines);
    sync.start();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(client('build-box').invoke).toHaveBeenCalledWith('credentials:shared:get', []);
    expect(client('tyler').invoke).not.toHaveBeenCalled();
    await sync.stop();
  });
});

describe('MachineConnections: which saved computers are yours (D-500)', () => {
  const tailscaleRoute = (name: string, token = `token-${name}`): RemoteComputer['routes'][number] => ({
    id: `tailscale:https://${name}.tail1.ts.net:4800`, kind: 'tailscale', source: 'found', baseUrl: `https://${name}.tail1.ts.net:4800`, token, tailnetMachine: name, tailnetDomain: 'tail1.ts.net',
  });
  const relayRoute = (name: string): RemoteComputer['routes'][number] => ({
    id: `relay:https://${name}.relay.example`, kind: 'relay', source: 'link', baseUrl: `https://${name}.relay.example`, token: `token-${name}`, relay: { computerId: `${name}-relay`, fingerprint: `fp-${name}` },
  });
  /** A Same network route, pinned like the relay route to the computer's relay key. */
  const lanRoute = (name: string): RemoteComputer['routes'][number] => ({
    id: `lan:https://l192-168-1-20.${name}-relay.relay.example`, kind: 'lan', source: 'found', baseUrl: `https://l192-168-1-20.${name}-relay.relay.example`, token: `token-${name}`, relay: { computerId: `${name}-relay`, fingerprint: `fp-${name}` },
  });
  /** The relay key a machine holds, as it answers over Tailscale. */
  const keyOf = (name: string) => ({ computerId: `${name}-relay`, fingerprint: `fp-${name}` });

  /** Saved computers whose config changes as the mark and the switch are saved; `logins` is who owns each Tailscale name, as Tailscale here reports it. */
  /**
   * `logins`: who owns each Tailscale name, as Tailscale here reports it. `keys`: the relay key each
   * Tailscale name's machine holds, read by the side check. `reached`: the relay key of the machine at
   * the other end of each computer's connection, as `computers:routes-report` answers over it.
   */
  function own(computers: RemoteComputer[], logins: Record<string, boolean | undefined>, keys: Record<string, { computerId: string; fingerprint: string } | null | undefined> = {}, reached: Record<string, { computerId: string; fingerprint: string }> = {}) {
    const configManager = new ConfigManager();
    const defaults = createDefaultRemoteDaemonConfig();
    let config: AppConfig = { gitRepoPath: '', verbose: false, remoteDaemon: { ...defaults, client: { ...defaults.client, computers } } };
    vi.spyOn(configManager, 'getConfig').mockImplementation(() => config);
    const change = (id: string, update: (computer: RemoteComputer) => RemoteComputer) => {
      const remote = config.remoteDaemon!;
      config = { ...config, remoteDaemon: { ...remote, client: { ...remote.client, computers: remote.client.computers.map(computer => (computer.id === id ? update(computer) : computer)) } } };
      configManager.emit('config-updated', config);
    };
    const checks: string[] = [];
    const probes: string[] = [];
    const clients = new Map<string, ClientOptions>();
    const invokes = new Map<string, ReturnType<typeof vi.fn>>();
    const machines = new MachineConnections({
      configManager,
      invokeLocal: vi.fn(async () => ({ success: true })),
      createClient: (saved, options) => {
        clients.set(saved.id, options);
        const invoke = vi.fn(async (channel: string): Promise<JsonValue | undefined> => {
          const key = reached[saved.id];
          if (channel !== 'computers:routes-report' || !key) return undefined;
          return { machineId: `${saved.id}-install`, name: saved.id, relay: { id: key.computerId, address: 'https://relay.example', fingerprint: key.fingerprint, local: [] } };
        });
        invokes.set(saved.id, invoke);
        return { invoke, connect: vi.fn(async () => undefined), disconnect: vi.fn(async () => undefined), retryNow: vi.fn(async () => undefined), suspend: vi.fn(), resume: vi.fn(), openPortStream: vi.fn(), measureLatency: vi.fn(async () => 4), lastHeardAt: vi.fn(() => null) };
      },
      ownership: {
        check: async ({ name }) => { checks.push(name); return logins[name]; },
        relayKey: async ({ name }) => { probes.push(name); return keys[name]; },
        save: async (computerId, mine, relay) => change(computerId, computer => {
          const next = { ...computer };
          delete next.mine;
          delete next.mineRelay;
          if (mine) next.mine = 'tailscale';
          if (mine && relay) next.mineRelay = relay;
          return next;
        }),
      },
    });
    machines.start();
    started.push(machines);
    const mine = (id: string) => machines.machineState(id)?.mine === true;
    /** Connects over the given route (the computer's first by default), as the client reports it. */
    const connect = (id: string, routeId?: string) => {
      const route = routeId ?? config.remoteDaemon?.client.computers.find(computer => computer.id === id)?.routes[0]?.id;
      clients.get(id)?.onConnectionStateChange?.('connected', null, route ? { routeId: route } : undefined);
    };
    const drop = (id: string) => clients.get(id)?.onConnectionStateChange?.('reconnecting');
    return { machines, invokes, mine, connect, drop, checks, probes, keys, reached, change, saved: (id: string) => config.remoteDaemon?.client.computers.find(computer => computer.id === id), logins };
  }

  it('sends account reads and changes only to a computer that is yours', async () => {
    const { machines, invokes, mine, connect } = own([
      { id: 'studio', label: 'studio', routes: [tailscaleRoute('studio')] },
      { id: 'teammate', label: 'teammate', routes: [tailscaleRoute('teammate')] },
    ], { studio: true, teammate: false });
    connect('studio');
    connect('teammate');
    await vi.waitFor(() => expect(mine('studio')).toBe(true));
    const typed = { type: 'account', action: 'sign-in-type', request: { run: 'run-1', data: 'made-up-code' } };
    await machines.run('studio', typed);
    expect(invokes.get('studio')).toHaveBeenCalledWith('accounts:own:sign-in-type', ['run-1', 'made-up-code']);
    await machines.run('studio', { type: 'account', action: 'rename', request: { id: 'claude/work', name: 'job' } });
    expect(invokes.get('studio')).toHaveBeenCalledWith('accounts:own:rename', [{ id: 'claude/work', name: 'job' }]);
    await expect(machines.run('teammate', typed)).rejects.toMatchObject({ code: 'MACHINE_ACCOUNTS_OWNER_ONLY' });
    await expect(machines.read('teammate', 'accounts:own:status', [{ id: 'claude/work' }])).rejects.toMatchObject({ code: 'MACHINE_READ_OWNER_ONLY' });
    expect(invokes.get('teammate')?.mock.calls.filter(([channel]) => String(channel).startsWith('accounts:'))).toEqual([]);
    await expect(machines.run('studio', { type: 'account', action: 'for-tab', request: {} })).rejects.toMatchObject({ code: 'ERR_MACHINE_COMMAND_INVALID' });
  });

  it('marks a saved computer yours once it connects over its Tailscale route and Tailscale names this computer\'s login as its owner', async () => {
    const { mine, saved, connect, checks } = own([{ id: 'studio', label: 'studio', routes: [tailscaleRoute('studio')] }], { studio: true });
    await new Promise(resolve => setImmediate(resolve));
    // Opened, not connected: nothing has proved which machine answers yet.
    expect(checks).toEqual([]);

    connect('studio');
    await vi.waitFor(() => expect(mine('studio')).toBe(true));
    expect(saved('studio')?.mine).toBe('tailscale');
  });

  it('never marks one owned by another login, or one with no Tailscale route (relay only)', async () => {
    const { mine, connect, checks, saved } = own([
      { id: 'teammate', label: 'teammate', mine: 'tailscale', routes: [tailscaleRoute('teammate')] },
      { id: 'linked', label: 'linked', mine: 'tailscale', routes: [relayRoute('linked')] },
    ], { teammate: false });
    connect('teammate');
    connect('linked');
    await vi.waitFor(() => expect(saved('teammate')?.mine).toBeUndefined());
    await vi.waitFor(() => expect(saved('linked')?.mine).toBeUndefined());
    expect(checks).toEqual(['teammate']);
    expect(mine('teammate')).toBe(false);
    expect(mine('linked')).toBe(false);
  });

  it('never trusts a Tailscale name the host reported about itself: a teammate\'s host claiming yours isn\'t marked (review S-6)', async () => {
    // A teammate's host, linked over the relay, reported one of your machines' Tailscale names as its own.
    const claimed = { ...tailscaleRoute('studio'), id: 'tailscale:https://studio.tail1.ts.net:4800#claimed' };
    // Dialed over Tailscale, that name reaches your real studio, which holds its own relay key, not the teammate's.
    const { mine, connect, probes, saved } = own([{ id: 'mallory', label: 'mallory', routes: [relayRoute('mallory'), claimed] }], { studio: true }, { studio: keyOf('studio') });

    connect('mallory', relayRoute('mallory').id);
    await vi.waitFor(() => expect(probes).toEqual(['studio']));
    await new Promise(resolve => setImmediate(resolve));

    expect(saved('mallory')?.mine).toBeUndefined();
    expect(mine('mallory')).toBe(false);
  });

  it('marks a computer connected over Same network through a side check on its Tailscale route, when the machine there holds the same relay key', async () => {
    const { mine, connect, probes, checks } = own([{ id: 'macbook', label: 'macbook', routes: [lanRoute('macbook'), tailscaleRoute('macbook'), relayRoute('macbook')] }], { macbook: true }, { macbook: keyOf('macbook') });

    connect('macbook');
    await vi.waitFor(() => expect(mine('macbook')).toBe(true));
    expect(probes).toEqual(['macbook']);
    expect(checks).toEqual(['macbook']);
  });

  it('never side-checks a relay-only computer, and never marks from a side check whose login is someone else\'s', async () => {
    const { mine, connect, probes } = own([
      { id: 'linked', label: 'linked', routes: [relayRoute('linked')] },
      { id: 'teammate', label: 'teammate', routes: [lanRoute('teammate'), tailscaleRoute('teammate')] },
    ], { teammate: false }, { teammate: keyOf('teammate') });

    connect('linked');
    connect('teammate');
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(probes.filter(name => name === 'linked')).toEqual([]);
    expect(mine('linked')).toBe(false);
    expect(mine('teammate')).toBe(false);
  });

  it('side-checks once per connect, backs off after a failure, and checks a marked computer again only after 24 hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-26T12:00:00.000Z'));
    try {
      const { mine, connect, drop, probes, keys } = own([{ id: 'macbook', label: 'macbook', routes: [lanRoute('macbook'), tailscaleRoute('macbook')] }], { macbook: true });
      const reconnect = async () => {
        drop('macbook');
        connect('macbook');
        await new Promise(resolve => setTimeout(resolve, 10));
      };
      // Unreachable over Tailscale: one try, then none until the backoff passes.
      await reconnect();
      expect(probes).toHaveLength(1);
      await reconnect();
      expect(probes).toHaveLength(1);

      keys.macbook = keyOf('macbook');
      vi.setSystemTime(new Date('2026-11-26T12:05:00.000Z'));
      await reconnect();
      expect(probes).toHaveLength(2);
      await vi.waitFor(() => expect(mine('macbook')).toBe(true));

      // Marked: not again for a day.
      await reconnect();
      expect(probes).toHaveLength(2);
      vi.setSystemTime(new Date('2026-11-27T12:06:00.000Z'));
      await reconnect();
      expect(probes).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks again on each connect over Tailscale, keeps the mark when Tailscale can\'t say or the connection is on another route', async () => {
    const { mine, connect, drop, checks, logins } = own([{ id: 'studio', label: 'studio', routes: [tailscaleRoute('studio'), relayRoute('studio')] }], { studio: true }, {}, { studio: keyOf('studio') });
    connect('studio');
    await vi.waitFor(() => expect(mine('studio')).toBe(true));

    logins.studio = undefined;
    drop('studio');
    connect('studio');
    await vi.waitFor(() => expect(checks).toHaveLength(2));
    expect(mine('studio')).toBe(true);

    // Over the relay, the peer's Tailscale identity is unknown: the mark proved on Tailscale stays.
    drop('studio');
    connect('studio', relayRoute('studio').id);
    await new Promise(resolve => setImmediate(resolve));
    expect(checks).toHaveLength(2);
    expect(mine('studio')).toBe(true);

    logins.studio = false;
    drop('studio');
    connect('studio');
    await vi.waitFor(() => expect(mine('studio')).toBe(false));
    expect(checks).toHaveLength(3);
  });

  it('checks when a live connection moves onto a Tailscale route', async () => {
    const { mine, connect } = own([{ id: 'studio', label: 'studio', routes: [relayRoute('studio'), tailscaleRoute('studio')] }], { studio: true });
    connect('studio');
    await new Promise(resolve => setImmediate(resolve));
    expect(mine('studio')).toBe(false);

    connect('studio', tailscaleRoute('studio').id);
    await vi.waitFor(() => expect(mine('studio')).toBe(true));
  });

  it('follows "This is my computer" over the Tailscale check, both ways', async () => {
    const { mine, change, connect } = own([
      { id: 'studio', label: 'studio', routes: [tailscaleRoute('studio')] },
      { id: 'linked', label: 'linked', routes: [relayRoute('linked')] },
    ], { studio: true });
    connect('studio');
    await vi.waitFor(() => expect(mine('studio')).toBe(true));

    change('linked', computer => ({ ...computer, mineOverride: true }));
    change('studio', computer => ({ ...computer, mineOverride: false }));

    expect(mine('linked')).toBe(true);
    expect(mine('studio')).toBe(false);
  });

  it("reads a chat's earlier messages only from your own machines (T-116 PR 6, D-19)", async () => {
    const { machines, mine, connect } = own([
      { id: 'linked', label: 'linked', mineOverride: true, routes: [relayRoute('linked')] },
      { id: 'teammate', label: 'teammate', routes: [relayRoute('teammate')] },
    ], {});
    connect('linked');
    connect('teammate');
    await vi.waitFor(() => expect(mine('linked')).toBe(true));

    await expect(machines.read('linked', 'chat-tab:history', ['chat-1', 100, 50])).resolves.toMatchObject({ machineId: 'linked' });
    await expect(machines.read('teammate', 'chat-tab:history', ['chat-1', 100, 50])).rejects.toMatchObject({ code: 'MACHINE_READ_OWNER_ONLY' });
  });

  it('never counts a computer it only watches as yours, whatever the switch says', async () => {
    const { mine } = own([{ id: 'shared', label: 'shared', mineOverride: true, mine: 'tailscale', routes: [tailscaleRoute('shared', 'pane_read_shared')] }], { shared: true });
    await new Promise(resolve => setImmediate(resolve));
    expect(mine('shared')).toBe(false);
  });

  it('keeps no mark proved over a Tailscale name a teammate\'s host claimed once the connection moves to its relay (review MF-1, R1)', async () => {
    // The claimed route is dialed first: it reaches your real studio, which proves your login and holds studio's key.
    const claimed = { ...tailscaleRoute('studio'), id: 'tailscale:https://studio.tail1.ts.net:4800#claimed' };
    const { mine, connect, drop, saved } = own([{ id: 'mallory', label: 'mallory', routes: [claimed, relayRoute('mallory')] }], { studio: true }, { studio: keyOf('studio') }, { mallory: keyOf('studio') });
    connect('mallory', claimed.id);
    await vi.waitFor(() => expect(saved('mallory')?.mineRelay).toEqual(keyOf('studio')));
    expect(mine('mallory')).toBe(true);

    // Studio sleeps: the connection moves to the relay, which reaches the teammate's host and its own key.
    drop('mallory');
    connect('mallory', relayRoute('mallory').id);
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(mine('mallory')).toBe(false);
  });

  it('binds a Tailscale proof to the relay key read over that connection, and honours it on Same network only for that key', async () => {
    const { mine, connect, drop, saved } = own([{ id: 'macbook', label: 'macbook', routes: [lanRoute('macbook'), tailscaleRoute('macbook')] }], { macbook: true }, {}, { macbook: keyOf('macbook') });
    connect('macbook', tailscaleRoute('macbook').id);
    await vi.waitFor(() => expect(saved('macbook')?.mineRelay).toEqual(keyOf('macbook')));

    drop('macbook');
    connect('macbook', lanRoute('macbook').id);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(mine('macbook')).toBe(true);
  });

  it('keeps the mark while the computer is offline, so its saved copy stays', async () => {
    const { mine, connect, drop } = own([{ id: 'studio', label: 'studio', routes: [tailscaleRoute('studio')] }], { studio: true }, {}, { studio: keyOf('studio') });
    connect('studio');
    await vi.waitFor(() => expect(mine('studio')).toBe(true));
    drop('studio');
    expect(mine('studio')).toBe(true);
  });

  it('after a side check proves a computer isn\'t yours, checks it again only a day later (review S-7)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-26T12:00:00.000Z'));
    try {
      const { connect, drop, probes } = own([{ id: 'teammate', label: 'teammate', routes: [lanRoute('teammate'), tailscaleRoute('teammate')] }], { teammate: false }, { teammate: keyOf('teammate') });
      const reconnect = async () => { drop('teammate'); connect('teammate'); await new Promise(resolve => setTimeout(resolve, 10)); };
      await reconnect();
      await reconnect();
      vi.setSystemTime(new Date('2026-11-27T11:00:00.000Z'));
      await reconnect();
      expect(probes).toHaveLength(1);
      vi.setSystemTime(new Date('2026-11-27T12:01:00.000Z'));
      await reconnect();
      expect(probes).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
