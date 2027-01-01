import Database from 'better-sqlite3-multiple-ciphers';
import { ipcMain } from 'electron';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { registerNotifyHandlers } from '../ipc/notify';
import { ApprovalStore } from '../services/approvals/approvalStore';
import { ConfigManager } from '../services/configManager';
import type { OrchestrationSessionManager, RemoteMachineAccess } from '../services/orchestrationSessionManager';
import { SessionInbox } from '../services/sessionInbox';
import { WorkspaceJournal } from '../services/workspaceJournal';
import { hashRemoteDaemonToken } from './auth';
import type { PaneDaemonHost } from './bootstrap';
import { PaneCommandRegistry } from './commandRegistry';
import { PaneRemoteHttpApiServer } from './httpApiServer';
import { startHeadlessHost } from './startHeadless';

it('follows remote Session members through credential changes until headless shutdown', async () => {
  vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const registry = new PaneCommandRegistry();
  const typeAnswer = vi.fn(() => 'delivered');
  registry.register('notify:type-into-tab', typeAnswer);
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
  const route = { id: 'route', kind: 'public' as const, source: 'manual' as const, baseUrl, token: 'first' };
  config.client.computers = [{ ...machine, routes: [{ ...route, id: 'invalid', baseUrl: 'invalid' }, route] }];
  vi.spyOn(configManager, 'getConfig').mockReturnValue({ gitRepoPath: '', verbose: false, remoteDaemon: config, notify: { enabled: true } });
  const journal = new WorkspaceJournal({
    resolveSessionMembership: () => ({ panes: new Map([['build', []]]), ownPaneIds: new Set(), ownPanelIds: new Set() }),
  });
  const db = new Database(':memory:');
  const inbox = new SessionInbox(new ApprovalStore(db, 'mini'), { sessionIdsFor: () => ['hub'], itemsPerSession: () => 5 });
  inbox.attach(journal);
  let access: RemoteMachineAccess | undefined;
  const sessions: Pick<OrchestrationSessionManager, 'on' | 'off' | 'approvalSession' | 'approvalSessionRecord' |
    'remoteConnectionChanged' | 'setRemoteMachines' | 'remoteMember' | 'remoteMemberPaneIds' | 'remoteCursor' | 'saveRemoteCursor' | 'notifyPaneOverview'> = {
    on: vi.fn(), off: vi.fn(), approvalSession: vi.fn(), approvalSessionRecord: vi.fn(),
    remoteConnectionChanged: vi.fn(),
    setRemoteMachines: (value: RemoteMachineAccess | undefined) => { access = value; },
    remoteMember: id => id === 'build' ? { machine, sessionId: 'hub', ...pane } : undefined,
    remoteMemberPaneIds: () => ['build'], remoteCursor: vi.fn(), saveRemoteCursor: vi.fn(), notifyPaneOverview: vi.fn(),
  };
  const commandRegistry = new PaneCommandRegistry();
  const notify = registerNotifyHandlers(ipcMain, {
    configManager, sessionInbox: inbox, orchestrationSessionManager: sessions,
    sessionManager: { getSession: () => undefined }, getMainWindow: () => null,
  }, commandRegistry);
  const configListeners = configManager.listenerCount('config-updated');
  const calls: string[] = [];
  const host = await startHeadlessHost(async () => {
    calls.push('host');
    // SAFETY: The headless lifecycle only uses the Session services and shutdown on this host.
    return {
      services: { configManager, workspaceJournal: journal, orchestrationSessionManager: sessions },
      commandRegistry,
      shutdown: async () => { calls.push('shutdown'); },
    } as PaneDaemonHost;
  }, { start: async () => { calls.push('usage'); }, stop: () => { calls.push('stop'); } });
  try {
    expect(calls).toEqual(['host', 'usage']);
    await vi.waitFor(() => expect(access?.forwardsReports('vm')).toBe(true));
    expect(await access?.readPane('vm', 'build')).toEqual(pane);

    route.token = 'second';
    configManager.emit('config-updated', configManager.getConfig());
    await vi.waitFor(() => expect(server.getConnectedClients()).toMatchObject([{ clientId: 'second' }]));
    const sink = server.getEventSink();
    const entry = { paneId: 'build', paneName: 'Build', panelId: 'tab', source: 'agent', at: '2026-11-14T12:00:00.000Z' };
    const report = { state: 'blocked', question: 'Which region?', reportedAt: entry.at };
    sink.send('workspace:entry', { ...entry, gen: 1, kind: 'agent.report', report }, 'epoch');
    sink.send('workspace:entry', { ...entry, gen: 2, kind: 'agent.blocked' }, 'epoch');
    await vi.waitFor(() => expect(inbox.list('hub')).toMatchObject([{ kind: 'report', report }, { kind: 'blocked' }]));
    const [card] = notify.snapshot().items;
    expect(card).toMatchObject({ title: 'Which region?', originKind: 'worker' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    notify.queue.run({ type: 'answer', id: card.id, answer: { text: 'Oregon' } });
    await vi.advanceTimersByTimeAsync(3_000); // The answer's Undo period.
    vi.useRealTimers();
    await vi.waitFor(() => expect(typeAnswer).toHaveBeenCalledWith(expect.objectContaining({ panelId: 'tab', text: expect.stringContaining('Oregon') })));
    sink.send('workspace:entry', { ...entry, gen: 3, kind: 'panel.exited', exitCode: 0 }, 'epoch');
    await vi.waitFor(() => expect(inbox.list('hub').map(item => item.kind)).toEqual(['report']));
    expect(journal.readAfter(0, { sessionId: 'hub' }, 10).entries).toMatchObject([
      { kind: 'agent.report', machine }, { kind: 'agent.blocked', machine }, { kind: 'panel.exited', exitCode: 0, machine },
    ]);
  } finally {
    vi.useRealTimers();
    await host.shutdown();
    expect(configManager.listenerCount('config-updated')).toBe(configListeners);
    notify.dispose();
    inbox.dispose();
    journal.dispose();
    db.close();
  }
  expect(calls).toEqual(['host', 'usage', 'stop', 'shutdown']);
  expect(access).toBeUndefined();
  await vi.waitFor(() => expect(server.getConnectedClients()).toEqual([]));
});
