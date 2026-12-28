import Database from 'better-sqlite3-multiple-ciphers';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { ApprovalStore } from '../services/approvals/approvalStore';
import { ConfigManager } from '../services/configManager';
import type { RemoteMachineAccess } from '../services/orchestrationSessionManager';
import { SessionInbox } from '../services/sessionInbox';
import { WorkspaceJournal } from '../services/workspaceJournal';
import { hashRemoteDaemonToken } from './auth';
import type { PaneDaemonHost } from './bootstrap';
import { PaneCommandRegistry } from './commandRegistry';
import { PaneRemoteHttpApiServer } from './httpApiServer';
import { startHeadlessHost } from './startHeadless';

it('follows remote Session members through credential changes until headless shutdown', async () => {
  const registry = new PaneCommandRegistry();
  const pane = { paneId: 'build', name: 'Build', archived: false, missing: false, panels: [] };
  registry.register('runpane:panes:overview', () => ({ pane }));
  registry.register('runpane:workspace:wait', () => ({ epoch: 'epoch', entries: [] }));
  const remote = createDefaultRemoteDaemonConfig();
  remote.host.config = { ...remote.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
  remote.host.clients = ['first', 'second'].map(id => ({ id, label: id, createdAt: new Date(0).toISOString(), tokenHash: hashRemoteDaemonToken(id) }));
  const server = new PaneRemoteHttpApiServer(registry, { getConfig: () => ({ remoteDaemon: remote }) });
  await server.start();
  onTestFinished(() => server.stop());

  const configManager = new ConfigManager();
  const config = createDefaultRemoteDaemonConfig();
  const machine = { id: 'vm', label: 'Build VM' };
  const baseUrl = `http://127.0.0.1:${server.getAddress()!.port}`;
  config.client.computers = [{ ...machine, routes: [{ id: 'route', kind: 'public', source: 'manual', baseUrl, token: 'first' }] }];
  vi.spyOn(configManager, 'getConfig').mockReturnValue({ gitRepoPath: '', verbose: false, remoteDaemon: config });
  const journal = new WorkspaceJournal({
    resolveSessionMembership: () => ({ panes: new Map([['build', []]]), ownPaneIds: new Set(), ownPanelIds: new Set() }),
  });
  const db = new Database(':memory:');
  const inbox = new SessionInbox(new ApprovalStore(db, 'mini'), { sessionIdsFor: () => ['hub'], itemsPerSession: () => 5 });
  inbox.attach(journal);
  let access: RemoteMachineAccess | undefined;
  const sessions = {
    setRemoteMachines: (value: RemoteMachineAccess | undefined) => { access = value; },
    remoteMember: (id: string) => id === 'build' ? { machine } : undefined,
    remoteMemberPaneIds: () => ['build'], remoteCursor: vi.fn(), saveRemoteCursor: vi.fn(),
  };
  const calls: string[] = [];
  const host = await startHeadlessHost(async () => {
    calls.push('host');
    // SAFETY: The headless lifecycle only uses the Session services and shutdown on this host.
    return {
      services: { configManager, workspaceJournal: journal, orchestrationSessionManager: sessions },
      commandRegistry: new PaneCommandRegistry(),
      paneDaemonServer: null,
      shutdown: async () => { calls.push('shutdown'); },
    } as PaneDaemonHost;
  }, { start: async () => { calls.push('usage'); }, stop: () => { calls.push('stop'); } });
  try {
    expect(calls).toEqual(['host', 'usage']);
    await vi.waitFor(() => expect(access?.forwardsReports('vm')).toBe(true));
    expect(await access?.readPane('vm', 'build')).toEqual(pane);

    config.client.computers[0].routes[0].token = 'second';
    configManager.emit('config-updated');
    await vi.waitFor(() => expect(server.getConnectedClients()).toMatchObject([{ clientId: 'second' }]));
    const sink = server.getEventSink();
    const entry = { paneId: 'build', paneName: 'Build', panelId: 'tab', source: 'agent', at: '2026-11-14T12:00:00.000Z' };
    sink.send('workspace:entry', { ...entry, gen: 1, kind: 'agent.report', report: { state: 'ready', reportedAt: entry.at } }, 'epoch');
    sink.send('workspace:entry', { ...entry, gen: 2, kind: 'agent.blocked' }, 'epoch');
    await vi.waitFor(() => expect(inbox.list('hub')).toMatchObject([{ kind: 'report', report: { state: 'ready' } }, { kind: 'blocked' }]));
    sink.send('workspace:entry', { ...entry, gen: 3, kind: 'panel.exited', exitCode: 0 }, 'epoch');
    await vi.waitFor(() => expect(inbox.list('hub').map(item => item.kind)).toEqual(['report']));
    expect(journal.readAfter(0, { sessionId: 'hub' }, 10).entries).toMatchObject([
      { kind: 'agent.report', machine }, { kind: 'agent.blocked', machine }, { kind: 'panel.exited', exitCode: 0, machine },
    ]);
  } finally {
    await host.shutdown();
    inbox.dispose();
    journal.dispose();
    db.close();
  }
  expect(calls).toEqual(['host', 'usage', 'stop', 'shutdown']);
  expect(access).toBeUndefined();
  expect(configManager.listenerCount('config-updated')).toBe(0);
  await vi.waitFor(() => expect(server.getConnectedClients()).toEqual([]));
});
