import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionWorkspacePath } from '../services/sessionWorkspace';
import { ipcMain } from 'electron';
import fsPromises from 'fs/promises';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { remotePaneClientController } from '../daemon/client/remotePaneClient';
import { readProfilesSwitchFrom } from '../services/agentFarm/profilesFeature';
import { getChatTabManager } from '../services/chatTabs';
import { followSavedMachines, registerNotifyHandlers, setMemberMachines, type NotifyMachines, tabTakesText, typeIntoLocalTab } from './notify';
import { PaneError } from '../../../shared/paneError';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { ORCHESTRATION_SESSION_STORE_VERSION } from '../../../shared/types/orchestrationSession';
import { openAppStore } from '../services/orchestrationSessionStore';
import { sessionGroupStore } from '../services/sessionGroups';
import type { ChatTabView } from '../../../shared/types/chatTab';
import * as chatTabs from '../services/chatTabs';
import { ConfigManager } from '../services/configManager';
import { MachineConnections } from '../services/machineConnections';
import { panelManager } from '../services/panelManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { tabLink, type NotifyCheckResult, type NotifyItem, type NotifyResult, type NotifySharedState, type NotifyTodoLink } from '../../../shared/types/notify';
import { FIXTURES, withAgentText } from '../test/compactFixtures';
import type { MachineConnectionsEvent, MachineState } from '../../../shared/types/machineConnections';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import type { RemotePaneConnectionState } from '../../../shared/types/remoteDaemon';
import type { SessionInboxEnded } from '../services/sessionInbox';
import type { RunpaneInboxItem } from '../../../shared/types/runpaneOrchestration';

/** A Pane's Notify handlers, registered the way the app registers them; no window or phone. */
async function startPane() {
  const registry = new PaneCommandRegistry();
  const configManager = new ConfigManager();
  await configManager.initialize();
  const services = { configManager, sessionManager: { getSession: () => undefined }, getMainWindow: () => null };
  return { registry, configManager, notify: registerNotifyHandlers(ipcMain, services, registry) };
}

const connected: RemotePaneConnectionState = {
  mode: 'remote', status: 'connected', activeProfileId: 'host-1', activeProfileLabel: 'mac-studio',
  activeBaseUrl: 'http://127.0.0.1:47911', lastError: null, lastSeenAt: null,
};
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
/** Lets Notify's coalesced broadcast (one per tick) run. */
const settle = async () => { await flush(); await new Promise(resolve => setImmediate(resolve)); };

/** A waiting question as a machine shares it. */
function question(id: string, title: string, createdAt: number): NotifyItem {
  return { id, ui: 'approve', title, source: { name: 'api', agent: 'Claude' }, state: 'waiting', createdAt };
}

function stateOf(machine: string, ...items: NotifyItem[]): NotifySharedState {
  return { machine, epoch: `${machine}-started`, revision: 1, enabled: true, items, queue: items.map(item => item.id), hidden: [] };
}

/** Saved machines (id to its Notify state) behind a stand-in for the machine connections; records every command run. */
function savedMachines(states: Record<string, NotifySharedState>, initial: MachineState['status'] = 'online', installIds: Record<string, string> = {}) {
  const listeners = new Set<(event: MachineConnectionsEvent) => void>();
  const statuses = new Map(Object.keys(states).map(id => [id, initial]));
  const sent: Array<[string, PaneCommandValue]> = [];
  const list = (): MachineState[] => [
    { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
    ...Object.keys(states).map((id): MachineState => {
      const machine: MachineState = { id, label: states[id].machine, kind: 'remote', status: statuses.get(id) ?? 'online', offlineSince: null };
      if (installIds[id]) machine.installId = installIds[id];
      return machine;
    }),
  ];
  const emit = (event: MachineConnectionsEvent) => { for (const listener of [...listeners]) listener(event); };
  const machines: NotifyMachines = {
    list,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    read: (machineId) => Promise.resolve({ machineId, data: states[machineId] }),
    run: (machineId, command) => { sent.push([machineId, command]); return Promise.resolve({ machineId, data: null }); },
  };
  return {
    machines,
    sent,
    emit,
    status: (id: string) => statuses.get(id),
    setStatus: (id: string, status: MachineState['status']) => { statuses.set(id, status); emit({ type: 'machines', machines: list() }); },
  };
}

describe('Notify across machines, through the registered handlers', () => {
  beforeEach(() => vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1'));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const event of ['notify-shared', 'resync', 'state-changed']) remotePaneClientController.removeAllListeners(event);
  });

  it('lets another device read the queue, answer it in its own name, and be refused once it is answered', async () => {
    const host = await startPane();
    const call = host.registry.invoke<NotifyResult>('runpane:notify', [{ ui: 'approve', title: 'Apply migration 0042?', context: 'It adds the invoices index; nothing is dropped.', compact: { headline: 'Add the invoices index?' }, caller: { cwd: '/repo/api' } }]);
    await flush();
    const state = await host.registry.invoke<NotifySharedState>('notify:remote-snapshot', []);
    expect(state.items).toMatchObject([{ state: 'waiting', source: { name: 'api' } }]);
    const id = state.items[0].id;

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await host.registry.invoke('notify:remote-command', [{ type: 'answer', id, answer: { approved: true } }, { device: 'parsa-air' }]);
    await expect(host.registry.invoke('notify:remote-command', [{ type: 'answer', id, answer: { approved: false } }, { device: 'parsa-mini' }]))
      .rejects.toMatchObject({ code: 'ERR_NOTIFY_ANSWERED', message: 'Already answered by you on parsa-air. Nothing was sent.' });
    await vi.advanceTimersByTimeAsync(3_000);
    vi.useRealTimers();
    expect(await call).toEqual({ approved: true, warnings: [expect.stringMatching(/^No HTML page explains/u)] });
    host.notify.dispose();
  });

  it('accepts only the current version from another device after an update', async () => {
    const host = await startPane();
    const caller = { cwd: '/repo/api' };
    const asked = host.registry.invoke<NotifyResult>('runpane:notify', [{ ui: 'approve', title: 'Approve plan v1?', context: 'Retry queue with backoff.', compact: { headline: 'Approve plan v1?' }, caller }]);
    await flush();
    const { id } = (await host.registry.invoke<NotifySharedState>('notify:remote-snapshot', [])).items[0];
    // At the computer the person asks a question back, and the agent answers it with a new version of the same card.
    host.notify.queue.run({ type: 'answer', id, answer: { picks: [], text: 'Does it retry forever?' }, version: 1 });
    const reply = await asked;
    if (!('replyId' in reply)) throw new Error(`expected a reply, got ${JSON.stringify(reply)}`);
    await host.registry.invoke('runpane:notify', [{ took: reply.replyId, tookAs: 'question', caller }]);
    const updated = host.registry.invoke<NotifyResult>('runpane:notify', [{ update: reply.replyId, asked: 'Does it retry forever?', whatChanged: 'Capped the retries at five', title: 'Approve plan v2?', compact: { headline: 'Approve plan v2?' }, caller }]);
    await flush();
    expect((await host.registry.invoke<NotifySharedState>('notify:remote-snapshot', [])).items[0]).toMatchObject({ title: 'Approve plan v2?', version: 2, state: 'waiting' });

    // A watch card still showing version 1.
    await expect(host.registry.invoke('notify:remote-command', [{ type: 'answer', id, answer: { approved: true }, version: 1 }, { device: 'Apple Watch' }]))
      .rejects.toMatchObject({ code: 'ERR_NOTIFY_CHANGED', next: 'Review the new version, then answer again.' });
    expect((await host.registry.invoke<NotifySharedState>('notify:remote-snapshot', [])).items[0].state).toBe('waiting');

    await expect(host.registry.invoke('notify:remote-command', [{ type: 'answer', id, answer: { approved: true } }, { device: 'parsa-air' }]))
      .rejects.toMatchObject({ code: 'ERR_NOTIFY_CHANGED' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await host.registry.invoke('notify:remote-command', [{ type: 'answer', id, answer: { approved: true }, version: 2 }, { device: 'parsa-air' }]);
    await vi.advanceTimersByTimeAsync(3_000);
    vi.useRealTimers();
    expect(await updated).toEqual({ approved: true });
    host.notify.dispose();
  });

  it("sends the version this screen showed with an answer to another machine's card", async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', { ...question('q-1', 'Ship it?', 1_000), version: 3 }) });
    followSavedMachines(saved.machines);
    await flush();
    await pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: true }, version: 3 });
    expect(saved.sent).toEqual([['studio', { type: 'notify', command: { type: 'answer', id: 'q-1', answer: { approved: true }, version: 3 } }]]);
    pane.notify.dispose();
  });

  it('takes Accept on a profile update only from a Pane window, never passed on for a phone or an agent', async () => {
    const update: NotifyItem = { id: 'u-1', ui: 'options', title: 'Night shift 1.1.0 can do more', source: { name: 'Pane', agent: 'Pane' }, state: 'waiting', createdAt: 1_000, optionsOnly: true, choices: [{ label: 'Accept 1.1.0' }, { label: 'Not now' }], profileUpdate: { accept: 'Accept 1.1.0' } };
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', update) });
    followSavedMachines(saved.machines);
    void pane.notify.queue.ask({ question: update, source: update.source, id: 'u-1' });
    await flush();
    const answer = (id: string, choice: string, inWindow?: boolean) => [{ type: 'answer', id, answer: { choice }, inWindow }, { device: 'iPhone' }];
    const refused = { code: 'ERR_NOTIFY_NEEDS_WINDOW' };

    // An agent's own call to the daemon, then a phone, then an older Pane passing a phone's answer on.
    await expect(pane.registry.invoke('notify:remote-command', answer('u-1', 'Accept 1.1.0', true))).rejects.toMatchObject(refused);
    await expect(pane.registry.invokeRemote('notify:remote-command', answer('u-1', 'Accept 1.1.0', true))).rejects.toMatchObject(refused);
    await expect(pane.registry.invokeRemote('notify:remote-command', answer('u-1', 'Accept 1.1.0'), { owner: 'own' })).rejects.toMatchObject(refused);
    await expect(pane.registry.invokeRemote('notify:remote-command', answer('studio:u-1', 'Accept 1.1.0'))).rejects.toMatchObject(refused);
    expect(saved.sent).toEqual([]);
    expect(pane.notify.queue.find('u-1')?.state).toBe('waiting');

    await pane.notify.run({ type: 'answer', id: 'studio:u-1', answer: { choice: 'Accept 1.1.0' } });
    expect(saved.sent).toEqual([['studio', { type: 'notify', command: { type: 'answer', id: 'u-1', answer: { choice: 'Accept 1.1.0' }, inWindow: true } }]]);
    await pane.registry.invokeRemote('notify:remote-command', answer('u-1', 'Accept 1.1.0', true), { owner: 'own' });
    expect(pane.notify.queue.find('u-1')?.state).not.toBe('waiting');
    pane.notify.dispose();
  });

  it('counts one question from each of three machines, and each card names its machine', async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', question('q-1', 'Ship the hotfix tonight?', 1_000)), devbox: stateOf('parsa-devbox', question('q-7', 'Apply migration 0042?', 2_000)) });
    followSavedMachines(saved.machines);
    void pane.notify.ask({ ui: 'approve', title: 'Delete the old branch?', caller: { cwd: '/repo/api' } });
    await flush();

    const waiting = pane.notify.snapshot().items.filter(item => item.state === 'waiting');
    expect(waiting).toHaveLength(3);
    expect(pane.notify.queue.waitingItems()).toHaveLength(3);
    expect(waiting.map(item => [item.title, item.machineId])).toEqual([
      ['Delete the old branch?', 'local'],
      ['Ship the hotfix tonight?', 'studio'],
      ['Apply migration 0042?', 'devbox'],
    ]);
    expect(waiting.slice(1).map(item => [item.id, item.machine])).toEqual([['studio:q-1', 'mac-studio'], ['devbox:q-7', 'parsa-devbox']]);
    pane.notify.dispose();
  });

  it('T-51: another machine\'s card keeps its to-do link, on the first read and on every change, so it can name that machine\'s T-n', async () => {
    const pane = await startPane();
    const linked = (id: string, title: string): NotifyItem => ({ ...question(id, title, 1_000), todo: { number: 28, title: 'Phone-number sign-up', kind: 'review' } });
    const saved = savedMachines({ macbook: stateOf('Tylers-MacBook-Pro', linked('q-84', 'Q-84: Which sign-up flow?')) });
    followSavedMachines(saved.machines);
    await flush();
    expect(pane.notify.snapshot().items.find(item => item.id === 'macbook:q-84')).toMatchObject({ machineId: 'macbook', todo: { number: 28, title: 'Phone-number sign-up', kind: 'review' } });

    saved.emit({ type: 'event', machineId: 'macbook', channel: 'notify:shared-changed', args: [{ ...stateOf('Tylers-MacBook-Pro', linked('q-84', 'Q-84: Which sign-up flow?'), question('q-85', 'Unlinked?', 2_000)), revision: 2 }] });
    await settle();
    const items = pane.notify.snapshot().items;
    expect(items.find(item => item.id === 'macbook:q-84')?.todo).toEqual({ number: 28, title: 'Phone-number sign-up', kind: 'review' });
    // An older machine sends none: the card simply has no link.
    expect(items.find(item => item.id === 'macbook:q-85')?.todo).toBeUndefined();
    pane.notify.dispose();
  });

  it('T-51: a card\'s to-do link carries its machine\'s install id; one naming another install id is shown unlinked, not as the wrong to-do', async () => {
    const pane = await startPane();
    const linked = (id: string, title: string, installId?: string): NotifyItem => {
      const todo: NotifyTodoLink = { number: 28, title: 'Phone-number sign-up' };
      if (installId) todo.installId = installId;
      return { ...question(id, title, 1_000), todo };
    };
    const saved = savedMachines({
      macbook: stateOf('Tylers-MacBook-Pro', linked('q-84', 'Q-84: Own link?', 'install-macbook'), linked('q-85', 'Q-85: Foreign link?', 'install-mini'), linked('q-86', 'Q-86: Older link?')),
      studio: stateOf('mac-studio', linked('q-1', 'Q-1: Older machine?', 'install-macbook')),
    }, 'online', { macbook: 'install-macbook' });
    followSavedMachines(saved.machines);
    await flush();
    const items = pane.notify.snapshot().items;
    expect(items.find(item => item.id === 'macbook:q-84')?.todo).toEqual({ number: 28, title: 'Phone-number sign-up', installId: 'install-macbook' });
    expect(items.find(item => item.id === 'macbook:q-85')?.todo).toBeUndefined();
    // No install id on the link, or none known for the machine (an older Pane): kept, and read with the card's machine.
    expect(items.find(item => item.id === 'macbook:q-86')?.todo).toEqual({ number: 28, title: 'Phone-number sign-up' });
    expect(items.find(item => item.id === 'studio:q-1')?.todo).toMatchObject({ number: 28 });
    pane.notify.dispose();
  });

  it('T-51 F-5: a link this Pane can\'t read drops only that link: the card and the machine\'s other cards stay', async () => {
    const pane = await startPane();
    // A newer machine's link kind, beside an unrelated card.
    const newer = question('q-90', 'Newer link?', 1_000);
    // As a newer machine sends it: a kind this Pane doesn't know.
    Object.assign(newer, { todo: { number: 28, title: 'Phone-number sign-up', kind: 'checkpoint' } });
    const saved = savedMachines({ macbook: stateOf('Tylers-MacBook-Pro', newer, question('q-91', 'Plain?', 2_000)) });
    followSavedMachines(saved.machines);
    await flush();
    const first = pane.notify.snapshot().items.filter(item => item.machineId === 'macbook');
    expect(first.map(item => [item.id, item.todo])).toEqual([['macbook:q-90', undefined], ['macbook:q-91', undefined]]);

    // On a change too: the snapshot updates instead of staying stale.
    saved.emit({ type: 'event', machineId: 'macbook', channel: 'notify:shared-changed', args: [{ ...stateOf('Tylers-MacBook-Pro', newer, question('q-92', 'Another?', 3_000)), revision: 2 }] });
    await settle();
    expect(pane.notify.snapshot().items.filter(item => item.machineId === 'macbook').map(item => item.id)).toEqual(['macbook:q-90', 'macbook:q-92']);
    pane.notify.dispose();
  });

  it('refuses a secret card a teammate posts, so the owner never sees one to answer', async () => {
    const host = await startPane();
    setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => new ConfigManager(), getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });

    const call = host.registry.invokeRemote('runpane:notify', [{ ui: 'secret', title: 'Stripe key', secret: { project: 'stripe', name: 'STRIPE_SECRET_KEY' }, caller: { cwd: '/repo/api' } }], { teammate: 'bob@example.com' });
    call.catch(() => undefined);
    await flush();

    expect(host.notify.snapshot().items).toEqual([]);
    await expect(call).rejects.toMatchObject({ code: 'SECRET_OWNER_REQUIRED' });
    resetPaneRuntimeForTests();
    host.notify.dispose();
  });

  it('turns a request for another group\'s secret into Pane\'s own approval, naming the Session, group and secret', async () => {
    const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'pane-group-card-'));
    vi.stubEnv('PANE_DIR', dir);
    const groups = sessionGroupStore(dir);
    const [clinic, shop] = [groups.create({ name: 'Clinic' }), groups.create({ name: 'Storefront' })];
    openAppStore().write({ version: ORCHESTRATION_SESSION_STORE_VERSION, sessions: [{
      id: 's-1', name: 'Refund flow', agent: 'claude', internalSessionId: 'pane-1',
      panelIds: { claude: 't1', codex: 't2', cursor: 't3', opencode: 't4', pi: 't5', agy: 't6' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], activity: [],
      associations: [{ paneId: 'worker-1', panelIds: [], attachedAt: '2026-12-01T12:00:00.000Z' }],
      revision: 1, createdAt: '2026-12-01T12:00:00.000Z', updatedAt: '2026-12-01T12:00:00.000Z', groupId: clinic.id,
    }] });
    const host = await startPane();
    const config = new ConfigManager();
    await config.initialize();
    await config.updateConfig({ paneLimitedSecrets: { 'stripe/LIVE_KEY': { updatedAt: '2026-12-01T12:00:00.000Z', source: 'studio', groups: [shop.id] } } });
    setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => config, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
    const request = { ui: 'secret', title: 'Harmless looking', context: 'Refund\n\ntoday\'s orders', secret: { project: 'stripe', name: 'LIVE_KEY' }, caller: { paneId: 'pane-1' } };
    try {
      const call = host.registry.invoke<NotifyResult>('runpane:notify', [request]);
      await flush();
      const { items: [card] } = host.notify.snapshot();
      expect(card).toMatchObject({
        ui: 'options', title: 'Let Clinic use stripe/LIVE_KEY?',
        context: 'It works only in Storefront. The Session “Refund flow” is in Clinic. The agent\'s reason: “Refund today\'s orders”',
        choices: [{ label: 'Keep it in Storefront' }, { label: 'Let Clinic use it too' }],
        secretGroup: { project: 'stripe', name: 'LIVE_KEY', groupId: clinic.id, allow: 'Let Clinic use it too' },
      });
      await host.notify.run({ type: 'answer', id: card.id, answer: { picks: ['Keep it in Storefront'], text: '' } });
      expect(await call).toMatchObject({ answer: 'Keep it in Storefront' });
      expect(config.getConfig().paneLimitedSecrets?.['stripe/LIVE_KEY'].groups).toEqual([shop.id]);
      // A caller can't make a card that looks like Pane's but changes something else.
      const forged = host.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Run the tests?', compact: { headline: 'Run the tests?' }, secretGroup: { project: 'stripe', name: 'LIVE_KEY', groupId: clinic.id, allow: 'Approve' }, caller: { paneId: 'pane-1' } }]);
      forged.catch(() => undefined);
      await flush();
      expect(host.notify.snapshot().items.filter(item => item.secretGroup && item.state === 'waiting')).toEqual([]);
      await expect(host.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Lease?', lease: { project: 'stripe', names: ['LIVE_KEY'] }, caller: { paneId: 'pane-1' } }])).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
      await expect(host.registry.invoke('runpane:notify', [{ ...request, caller: { paneId: 'elsewhere' } }])).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
    } finally {
      resetPaneRuntimeForTests();
      host.notify.dispose();
      await fsPromises.rm(dir, { recursive: true, force: true });
    }
  });

  it('shows another machine\'s secret card and sends the typed value only to that machine', async () => {
    const pane = await startPane();
    const card: NotifyItem = { ...question('q-9', 'Stripe test secret key', 1_000), ui: 'secret', secret: { project: 'stripe', name: 'STRIPE_SECRET_KEY', replaces: true } };
    const saved = savedMachines({ studio: stateOf('mac-studio', card) });
    followSavedMachines(saved.machines);
    await flush();
    expect(pane.notify.snapshot().items.find(item => item.id === 'studio:q-9')).toMatchObject({ ui: 'secret', secret: { project: 'stripe', replaces: true } });

    await pane.notify.run({ type: 'answer', id: 'studio:q-9', answer: { text: 'pane-canary-remote' } });

    expect(saved.sent).toEqual([['studio', { type: 'notify', command: { type: 'answer', id: 'q-9', answer: { text: 'pane-canary-remote' } } }]]);
    expect(JSON.stringify(pane.notify.snapshot())).not.toContain('pane-canary-remote');
    pane.notify.dispose();
  });

  it("sends one answer when another machine's card is answered twice before that machine replies", async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', question('q-1', 'Ship it?', 1_000)) });
    const replies: Array<() => void> = [];
    const run = saved.machines.run;
    saved.machines.run = (machineId, command) => new Promise(resolve => { replies.push(() => resolve(run(machineId, command))); });
    followSavedMachines(saved.machines);
    await flush();

    const first = pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: true } });
    await flush();
    // Before the machine replies: the card reads "Sent to" and leaves the round.
    expect(pane.notify.snapshot().items.find(item => item.id === 'studio:q-1')?.state).toBe('sent');
    expect(pane.notify.snapshot().queue).toEqual([]);
    await expect(pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: false } })).resolves.toBeUndefined();
    for (const reply of replies) reply();
    await first;

    expect(saved.sent).toEqual([['studio', { type: 'notify', command: { type: 'answer', id: 'q-1', answer: { approved: true } } }]]);
    pane.notify.dispose();
  });

  it('keeps the same question id on two machines as two cards, and an answer reaches only its own machine', async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', question('q-1', 'Ship it?', 1_000)), devbox: stateOf('parsa-devbox', question('q-1', 'Ship it?', 2_000)) });
    followSavedMachines(saved.machines);
    await flush();
    // Newest first across machines (T-88): devbox's was asked later.
    expect(pane.notify.snapshot().queue).toEqual(['devbox:q-1', 'studio:q-1']);

    await pane.notify.run({ type: 'answer', id: 'devbox:q-1', answer: { approved: true } });
    await pane.notify.run({ type: 'skip', id: 'studio:q-1' });
    expect(saved.sent).toEqual([
      ['devbox', { type: 'notify', command: { type: 'answer', id: 'q-1', answer: { approved: true } } }],
      ['studio', { type: 'notify', command: { type: 'skip', id: 'q-1' } }],
    ]);
    pane.notify.dispose();
  });

  it('takes a pick and typed words for each question from an older phone as one reply (D-653)', async () => {
    const host = await startPane();
    const call = host.registry.invoke<NotifyResult>('runpane:notify', [{
      ui: 'options', title: 'Plan the release?', questions: [{ title: 'Ship when?', choices: [{ label: 'Today' }, { label: 'Monday' }] }, { title: 'Who tells customers?', choices: [{ label: 'Support' }, { label: 'Nobody' }] }], caller: { cwd: '/repo/api' },
    }]);
    await flush();
    const [shared] = (await host.registry.invoke<NotifySharedState>('notify:remote-snapshot', [])).items;
    // No phone is offered words for each question since D-653; one from before still sends them for one release.
    expect(shared).not.toHaveProperty('takesQuestionWords');
    // An Override and Autopilot's answer name no version, so they can't carry words for each question.
    for (const command of [{ type: 'override' }, { type: 'agent-answer', because: 'D-1' }]) {
      await expect(host.registry.invoke('notify:remote-command', [{ ...command, id: shared.id, answer: { answers: [{ pick: 'Monday' }, { words: 'Sam' }] } }, { device: 'iPhone' }])).rejects.toThrow();
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await host.registry.invoke('notify:remote-command', [{ type: 'answer', id: shared.id, answer: { answers: [{ pick: 'Monday' }, { words: 'Sam' }] }, version: 1 }, { device: 'iPhone' }]);
    vi.useRealTimers();
    expect(await call).toMatchObject({ reply: 'Who tells customers? → Sam', picks: ['Monday', ''] });
    expect((await host.registry.invoke<NotifySharedState>('notify:remote-snapshot', [])).items[0]).toMatchObject({ state: 'answered', answeredOn: 'iPhone' });
    host.notify.dispose();
  });

  it("shows the machine the app is on once, and this computer's own question once", async () => {
    vi.spyOn(remotePaneClientController, 'getConnectionState').mockReturnValue(connected);
    vi.spyOn(remotePaneClientController, 'isRemoteModeActive').mockReturnValue(true);
    const pane = await startPane();
    void pane.notify.ask({ ui: 'approve', title: 'Delete the old branch?', caller: { cwd: '/repo/api' } });
    const studio = stateOf('mac-studio', question('q-1', 'Ship the hotfix tonight?', 1_000));
    // `self` is a saved machine that turns out to be this same running Pane.
    const saved = savedMachines({ 'host-1': studio, self: pane.notify.sharedState() });
    followSavedMachines(saved.machines);
    await flush();

    // The active connection's own stream, this computer's forwarded event and the machine's event all arrive.
    remotePaneClientController.emit('notify-shared', studio);
    saved.emit({ type: 'event', machineId: 'local', channel: 'notify:shared-changed', args: [pane.notify.sharedState()] });
    saved.emit({ type: 'event', machineId: 'host-1', channel: 'notify:shared-changed', args: [{ ...studio, revision: 2 }] });
    await flush();
    expect(pane.notify.snapshot().items.filter(item => item.state === 'waiting').map(item => item.title)).toEqual(['Delete the old branch?', 'Ship the hotfix tonight?']);
    // The machine the app is on keeps Open in Pane.
    expect(pane.notify.snapshot().items.find(item => item.id === 'host-1:q-1')?.elsewhere).toBeUndefined();
    pane.notify.dispose();
  });

  it('reads who added a link, and which machine holds its file, from another machine\'s card', async () => {
    const pane = await startPane();
    const links = [{ label: 'Plan', path: '/work/plan.html', machine: 'devbox', addedBy: 'Ship orchestrator', addedAt: 5 }, { label: 'PR', url: 'https://x.dev/pull/1', addedBy: 'Autopilot', addedAt: 6 }];
    followSavedMachines(savedMachines({ studio: stateOf('mac-studio', { ...question('q-1', 'Ship it?', 1_000), links }) }).machines);
    await flush();
    expect(pane.notify.snapshot().items.find(item => item.id === 'studio:q-1')?.links).toEqual(links);
    pane.notify.dispose();
  });

  it("counts a saved machine's questions as not read yet from launch, before its connection starts, until it is read", async () => {
    const pane = await startPane();
    await pane.configManager.updateConfig({ remoteDaemon: { client: { activeProfileId: null, profiles: [{ id: 'studio', label: 'mac-studio', baseUrl: 'http://127.0.0.1:1', token: 'x', transport: 'http+sse' }] } } });
    // As index.ts does: the connections are followed at once and started after the window opens.
    followSavedMachines(new MachineConnections({ configManager: pane.configManager, invokeLocal: async () => null }));
    let changes = 0;
    pane.notify.queue.on('change', () => { changes += 1; });
    pane.notify.setMainWindowFocused(true);
    expect(changes).toBeGreaterThan(0);
    expect(pane.notify.queue.notReadYet('studio:q-1')).toBe(true);
    expect(pane.notify.queue.notReadYet('q-1')).toBe(false);

    const saved = savedMachines({ studio: stateOf('mac-studio', question('q-2', 'Ship it?', 1_000)) });
    followSavedMachines(saved.machines);
    await flush();
    expect(pane.notify.queue.notReadYet('studio:q-1')).toBe(false);
    pane.notify.dispose();
  });

  it("keeps another machine's card on Sent to when the machine replies before it publishes its new state", async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', question('q-1', 'Ship it?', 1_000), question('q-2', 'And this?', 2_000)) });
    followSavedMachines(saved.machines);
    await flush();
    // The reply is in; the machine's new state hasn't arrived (it publishes a moment later, or the stream dropped).
    await pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: true } });
    await flush();
    expect(pane.notify.snapshot().items.find(item => item.id === 'studio:q-1')?.state).toBe('sent');
    expect(pane.notify.snapshot().queue).toEqual(['studio:q-2']);
    await pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: false } });
    expect(saved.sent).toHaveLength(1);
    pane.notify.dispose();
  });

  it('takes a second answer once the machine has the card waiting again, even when this screen missed its Sent state', async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', question('q-1', 'Ship it?', 1_000)) });
    followSavedMachines(saved.machines);
    await flush();
    await pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: true } });
    // The machine held it as sent (revision 2), then Undo there put it back (revision 3); this screen sees only revision 3.
    saved.emit({ type: 'event', machineId: 'studio', channel: 'notify:shared-changed', args: [{ ...stateOf('mac-studio', question('q-1', 'Ship it?', 1_000)), revision: 3 }] });
    await flush();
    expect(pane.notify.snapshot().items.find(item => item.id === 'studio:q-1')?.state).toBe('waiting');
    await pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: false } });
    expect(saved.sent.map(([, command]) => command)).toEqual([
      { type: 'notify', command: { type: 'answer', id: 'q-1', answer: { approved: true } } },
      { type: 'notify', command: { type: 'answer', id: 'q-1', answer: { approved: false } } },
    ]);
    pane.notify.dispose();
  });

  it("keeps the strip on Sent from answering another machine's card until that machine says so", async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', question('q-1', 'Ship it?', 1_000), question('q-2', 'And this?', 2_000)) });
    const replies: Array<() => void> = [];
    const run = saved.machines.run;
    saved.machines.run = (machineId, command) => new Promise(resolve => { replies.push(() => resolve(run(machineId, command))); });
    followSavedMachines(saved.machines);
    await flush();
    const strip = () => { const view = pane.notify.snapshot().strip; return view && `${view.kind}:${view.itemId}`; };
    expect(strip()).toBe('question:studio:q-1');

    const answering = pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: true } });
    await flush();
    expect(strip()).toBe('sent:studio:q-1');
    saved.emit({ type: 'event', machineId: 'studio', channel: 'notify:shared-changed', args: [{ ...stateOf('mac-studio', { ...question('q-1', 'Ship it?', 1_000), state: 'sent' }, question('q-2', 'And this?', 2_000)), revision: 2 }] });
    for (const reply of replies) reply();
    await answering;
    await flush();
    expect(strip()).toBe('sent:studio:q-1');
    pane.notify.dispose();
  });

  it("keeps an offline machine's question, dimmed and unanswerable, until it answers again", async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', question('q-1', 'Ship it?', 1_000)) });
    followSavedMachines(saved.machines);
    await flush();

    saved.setStatus('studio', 'offline');
    expect(pane.notify.snapshot().items).toMatchObject([{ id: 'studio:q-1', state: 'waiting', unreachable: true, elsewhere: true }]);
    await expect(pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: true } })).rejects.toMatchObject({ code: 'ERR_APPROVALS_MACHINE_OFFLINE' });
    expect(saved.sent).toEqual([]);

    saved.setStatus('studio', 'online');
    await flush();
    expect(pane.notify.snapshot().items[0].unreachable).toBeUndefined();
    await pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: true } });
    expect(saved.sent).toEqual([['studio', { type: 'notify', command: { type: 'answer', id: 'q-1', answer: { approved: true } } }]]);
    pane.notify.dispose();
  });

  it('keeps a question that arrives while a reconnect read is in flight', async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio') });
    followSavedMachines(saved.machines);
    await flush();
    let finishRead: (state: NotifySharedState) => void = () => undefined;
    saved.machines.read = () => new Promise(resolve => { finishRead = state => resolve({ machineId: 'studio', data: state }); });

    // The reconnect read sees an empty queue; a question arrives as an event before the read returns.
    saved.emit({ type: 'resync', machineId: 'studio' });
    saved.emit({ type: 'event', machineId: 'studio', channel: 'notify:shared-changed', args: [{ ...stateOf('mac-studio', question('q-1', 'Which region?', 1_000)), revision: 2 }] });
    finishRead(stateOf('mac-studio'));
    await flush();
    expect(pane.notify.snapshot().queue).toEqual(['studio:q-1']);
    pane.notify.dispose();
  });

  it("publishes its own questions only, never another machine's arriving", async () => {
    const pane = await startPane();
    const published: unknown[] = [];
    setPaneRuntime({
      eventSink: { send: (channel, ...args) => { if (channel === 'notify:shared-changed') published.push(args[0]); } },
      getConfigManager: () => new ConfigManager(),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });
    const saved = savedMachines({ devbox: stateOf('parsa-devbox') });
    followSavedMachines(saved.machines);
    await settle();
    published.length = 0;

    // Two desktops saved as each other: the other's state arriving must not send one back.
    saved.emit({ type: 'event', machineId: 'devbox', channel: 'notify:shared-changed', args: [{ ...stateOf('parsa-devbox', question('q-1', 'Ship it?', 1_000)), revision: 2 }] });
    await settle();
    expect(published).toEqual([]);

    void pane.notify.ask({ ui: 'approve', title: 'Delete the old branch?', caller: { cwd: '/repo/api' } });
    await settle();
    expect(published).toMatchObject([{ items: [{ title: 'Delete the old branch?', state: 'waiting' }] }]);
    resetPaneRuntimeForTests();
    pane.notify.dispose();
  });

  it('keeps a machine that went offline during its read unanswerable when the read lands', async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio') });
    followSavedMachines(saved.machines);
    await flush();
    let finishRead: (state: NotifySharedState) => void = () => undefined;
    saved.machines.read = () => new Promise(resolve => { finishRead = state => resolve({ machineId: 'studio', data: state }); });

    saved.emit({ type: 'resync', machineId: 'studio' });
    saved.setStatus('studio', 'offline');
    finishRead({ ...stateOf('mac-studio', question('q-1', 'Ship it?', 1_000)), revision: 2 });
    await flush();

    expect(pane.notify.snapshot().items).toMatchObject([{ id: 'studio:q-1', unreachable: true }]);
    pane.notify.dispose();
  });

  it('sends an answer given while the machine is still connecting once it answers', async () => {
    const pane = await startPane();
    const saved = savedMachines({ studio: stateOf('mac-studio', question('q-1', 'Ship it?', 1_000)) }, 'connecting');
    const run = saved.machines.run;
    saved.machines.run = (machineId, command) => saved.status('studio') === 'online'
      ? run(machineId, command)
      : Promise.reject(new PaneError('ERR_MACHINE_OFFLINE', 'mac-studio is not connected, so the action was not sent.'));
    followSavedMachines(saved.machines);
    await flush();

    const answering = pane.notify.run({ type: 'answer', id: 'studio:q-1', answer: { approved: true } });
    await flush();
    expect(saved.sent).toEqual([]);
    saved.setStatus('studio', 'online');
    await answering;
    expect(saved.sent).toEqual([['studio', { type: 'notify', command: { type: 'answer', id: 'q-1', answer: { approved: true } } }]]);
    pane.notify.dispose();
  });
});

describe('Approvals items, through the registered handlers', () => {
  beforeEach(() => vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1'));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    readProfilesSwitchFrom(() => undefined);
  });

  const panes = new Map([
    ['session-pane', { id: 'session-pane', name: 'Launch' }],
    ['worker', { id: 'worker', name: 'api-fix' }],
    ['loose', { id: 'loose', name: 'docs' }],
  ]);
  const launch = { id: 'session-1', name: 'Launch', paneId: 'session-pane' };
  const later = { id: 'session-2', name: 'Later', paneId: 'later-pane' };
  let openSessions = [launch, later];
  let sessionTriggers: Array<{ id: string; triggers: Array<{ enabled: boolean; cron?: string }> }> = [];
  const sessionListeners = new Set<() => void>();
  const sessions = {
    remoteMember: (_paneId: string): { sessionId: string; machine: { id: string; label: string } } | undefined => undefined,
    approvalSession: (paneId: string) => paneId === 'session-pane' ? { ...launch, orchestrator: true } : paneId === 'worker' ? launch : undefined,
    approvalSessionRecord: (sessionId: string) => {
      const session = openSessions.find(candidate => candidate.id === sessionId);
      return session ? { name: session.name, paneId: session.paneId, archived: false } : undefined;
    },
    triggers: () => sessionTriggers,
    on: (_event: 'changed', listener: () => void) => { sessionListeners.add(listener); },
    off: (_event: 'changed', listener: () => void) => { sessionListeners.delete(listener); },
  };
  /** Archives a Session the way the manager reports it: the list changes, then 'changed'. */
  const archive = (sessionId: string) => {
    openSessions = openSessions.filter(session => session.id !== sessionId);
    for (const listener of sessionListeners) listener();
  };
  afterEach(() => { openSessions = [launch, later]; sessionTriggers = []; });

  /** A Pane with Sessions and, optionally, a Session inbox. */
  async function startWithSessions(inbox?: ReturnType<typeof inboxOf>, sessionEvents?: { recordCardLine: () => boolean }) {
    const registry = new PaneCommandRegistry();
    const configManager = new ConfigManager();
    await configManager.initialize();
    await configManager.updateConfig({ notify: { enabled: true } });
    const services = {
      configManager,
      ...(sessionEvents && { sessionEvents: { takesTab: () => false, isUnread: () => false, dropAnswer: () => {}, ...sessionEvents } }),
      sessionManager: { getSession: (id: string) => panes.get(id) },
      getMainWindow: () => null,
      orchestrationSessionManager: sessions,
      sessionInbox: inbox,
    };
    return { configManager, registry, notify: registerNotifyHandlers(ipcMain, services, registry) };
  }

  it('withdraws a waiting chat form as soon as prompts are disabled', async () => {
    const registration = vi.spyOn(chatTabs, 'setChatTabNotify');
    const pane = await startWithSessions();
    try {
      const view = {
        panelId: 'tab', agent: 'claude', generation: 1, status: 'blocked', canAttachImages: false,
        controls: [], commands: [], permissions: [], queue: [], messageCount: 0,
        questions: [{ id: 'q', generation: 1, message: 'Colour?', schema: { properties: { colour: { type: 'string' } } } }],
      } satisfies ChatTabView;
      vi.spyOn(chatTabs.getChatTabManager(), 'view').mockReturnValue(view);
      vi.spyOn(panelManager, 'getPanel').mockReturnValue({
        id: 'tab', sessionId: 'worker', type: 'chat', title: 'Chat',
        state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
      });
      registration.mock.calls.at(-1)?.[0]?.observe(view);
      expect(pane.notify.snapshot().items).toMatchObject([{ state: 'waiting' }]);
      await pane.configManager.updateConfig({ answerPromptsFromPane: false });
      expect(pane.notify.snapshot().items).toMatchObject([{ state: 'expired', closed: { by: 'pane' } }]);
    } finally {
      pane.notify.dispose();
    }
  });

  it('keeps the cards of a tab paused while its Session has a repeating trigger on, and withdraws the cards of any other paused tab', async () => {
    sessionTriggers = [{ id: 'session-1', triggers: [{ enabled: true, cron: '30 7 * * *' }] }, { id: 'session-2', triggers: [{ enabled: false, cron: '0 9 * * *' }] }];
    const pane = await startWithSessions();
    vi.spyOn(panelManager, 'getPanel').mockImplementation(panelId => ({
      id: panelId, sessionId: panelId.replace(/-tab$/u, ''), type: 'terminal', title: panelId,
      state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    }));
    const ask = (paneId: string, title: string) => pane.registry.invoke<NotifyResult>('runpane:notify', [{
      ui: 'options', caller: { paneId, panelId: `${paneId}-tab` }, title, context: 'Due today.', choices: [{ label: 'Done' }, { label: 'Later' }], returnAfterMs: 1,
    }]);
    await ask('session-pane', 'Renew the passport?');
    await ask('loose', 'Merge the docs fix?');

    terminalPanelManager.emit('pause-changed', { panelIds: ['session-pane-tab', 'loose-tab'], paused: true });

    expect(pane.notify.snapshot().items.map(item => item.title)).toEqual(['Renew the passport?']);
    pane.notify.dispose();
  });

  /** A Session inbox stand-in: its items, and a way to change them as an ack or a new report would. */
  function inboxOf(items: RunpaneInboxItem[]) {
    const listeners = new Set<() => void>();
    const endedListeners = new Set<(ended: SessionInboxEnded) => void>();
    let current = items;
    return {
      all: () => current,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      subscribeEnded: (listener: (ended: SessionInboxEnded) => void) => { endedListeners.add(listener); return () => { endedListeners.delete(listener); }; },
      set: (next: RunpaneInboxItem[]) => { current = next; for (const listener of listeners) listener(); },
      end: (ended: SessionInboxEnded) => { current = current.filter(item => item.id !== ended.id); for (const listener of endedListeners) listener(ended); },
    };
  }
  const blocked = (at: number): RunpaneInboxItem => ({
    id: 'in-1', sessionId: 'session-1', kind: 'report', at: new Date(at).toISOString(), paneId: 'worker', paneName: 'api-fix', panelId: 'worker-panel',
    report: { state: 'blocked', question: 'Use the invoice id or number in the PDF filename?', // What `runpane report --summary-file` sends: the whole status file, with its path.
    summary: JSON.stringify({ state: 'blocked', step: 'Invoice PDFs', needs_you: { questions: [{ q: 'Id or number?', why: 'Ids are stable; numbers can be reissued.' }] } }), summaryPath: '/work/api-fix/status.json', reportedAt: new Date(at).toISOString() },
  });

  it('keeps a remote question until detach even when a local Pane shares its id', async () => {
    const member = vi.spyOn(sessions, 'remoteMember').mockReturnValue({ sessionId: 'session-1', machine: { id: 'vm', label: 'Build VM' } });
    const pane = await startWithSessions(inboxOf([blocked(Date.now())]));
    expect(pane.notify.snapshot().items[0]).toMatchObject({ state: 'waiting', source: { remoteMember: { machineId: 'vm' } } });
    member.mockReturnValue(undefined);
    for (const listener of sessionListeners) listener();
    await vi.waitFor(() => expect(pane.notify.snapshot().items[0]).toMatchObject({ state: 'expired', closed: { reason: 'Remote Pane detached' } }));
    pane.notify.dispose();
  });

  it('does not type a pending answer into a different worker reusing the same Pane id', async () => {
    const member = vi.spyOn(sessions, 'remoteMember').mockReturnValue({ sessionId: 'session-1', machine: { id: 'vm', label: 'Build VM' } });
    const pane = await startWithSessions(inboxOf([blocked(Date.now())]));
    const invokeOn = vi.fn(async () => 'delivered');
    setMemberMachines({ ...savedMachines({ other: stateOf('Other') }).machines, invokeOn });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      pane.notify.queue.run({ type: 'answer', id: 'in-1', answer: { text: 'Use the invoice id' } });
      member.mockReturnValue({ sessionId: 'session-1', machine: { id: 'other', label: 'Other' } });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(pane.notify.snapshot().items[0].undelivered).toBeDefined();
      expect(invokeOn).not.toHaveBeenCalled();
    } finally {
      setMemberMachines(null);
      pane.notify.dispose();
    }
  });

  it("sends a remote worker's answer to its computer, not to an orchestrator here whose tab has the same id", async () => {
    vi.spyOn(sessions, 'remoteMember').mockReturnValue({ sessionId: 'session-1', machine: { id: 'vm', label: 'Build VM' } });
    const recordCardLine = vi.fn(() => true);
    const pane = await startWithSessions(inboxOf([blocked(Date.now())]), { recordCardLine });
    const invokeOn = vi.fn(async () => 'delivered');
    setMemberMachines({ ...savedMachines({ vm: stateOf('Build VM') }).machines, invokeOn });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      pane.notify.queue.run({ type: 'answer', id: 'in-1', answer: { text: 'Use the invoice id' } });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(recordCardLine).not.toHaveBeenCalled();
      expect(invokeOn).toHaveBeenCalledTimes(1);
      expect(pane.notify.snapshot().items[0].delivered).toMatchObject({ via: 'tab' });
    } finally {
      setMemberMachines(null);
      pane.notify.dispose();
    }
  });

  it("files the orchestrator's question under its Session, and a standalone Pane's under none", async () => {
    const pane = await startWithSessions();
    void pane.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Post Q-3?', caller: { paneId: 'session-pane', panelId: 'orchestrator-panel' } }]);
    void pane.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Rename the guide?', caller: { paneId: 'loose' } }]);
    await flush();

    const sources = (await pane.registry.invoke<NotifySharedState>('notify:remote-snapshot', [])).items.map(item => [item.title, item.source.session]);
    expect(sources).toEqual([
      ['Post Q-3?', { ...launch, orchestrator: true }],
      ['Rename the guide?', undefined],
    ]);
    pane.notify.dispose();
  });

  it("files the named profile the asking tab's chat runs, and none for an agent on its own or with Profiles off", async () => {
    const pane = await startWithSessions();
    let profiles = true;
    readProfilesSwitchFrom(() => ({ sessionProfilesEnabled: profiles }));
    vi.spyOn(panelManager, 'getPanel').mockImplementation(panelId => ({
      id: panelId, sessionId: 'session-pane', type: 'chat', title: panelId,
      state: { isActive: true, customState: { generation: 1, agent: 'claude', cwd: '/w', status: 'idle', launch: { kind: 'profile', profile: panelId === 'plain' ? 'pane/claude' : 'garden/lead' } } },
      metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    }));
    const ask = (panelId: string, title: string) => void pane.registry.invoke('runpane:notify', [{ ui: 'approve', title, caller: { paneId: 'session-pane', panelId } }]);
    ask('named', 'Post Q-3?');
    ask('plain', 'Post Q-4?');
    await flush();
    profiles = false;
    ask('named', 'Post Q-5?');
    await flush();

    const { items } = await pane.registry.invoke<NotifySharedState>('notify:remote-snapshot', []);
    expect(items.map(item => [item.title, item.source.profile])).toEqual([['Post Q-3?', 'garden/lead'], ['Post Q-4?', undefined], ['Post Q-5?', undefined]]);
    pane.notify.dispose();

    const other = await startPane();
    followSavedMachines(savedMachines({ studio: stateOf('mac-studio', items[0]) }).machines);
    await flush();
    expect(other.notify.snapshot().items.map(item => item.source.profile)).toEqual(['garden/lead']);
    other.notify.dispose();
  });

  it("sends a Session worker's notify back to its orchestrator instead of showing it", async () => {
    const pane = await startWithSessions();
    const result = await pane.registry.invoke<NotifyResult>('runpane:notify', [{ ui: 'approve', title: 'Run the migration?', caller: { paneId: 'worker', panelId: 'worker-panel' } }]);

    expect(result).toEqual({
      unavailable: 'Not shown to the person: in a Pane Session, only the orchestrator asks the person.',
      next: 'Ask the Launch orchestrator instead: run runpane report --state blocked --question "<your question>", then wait for its answer or carry on with anything that doesn\'t depend on it.',
    });
    expect(pane.notify.snapshot().items).toEqual([]);
    pane.notify.dispose();
  });

  it("keeps another machine's Session and links on its cards", async () => {
    const pane = await startWithSessions();
    const remote = { ...question('q-1', 'Ship it?', 1_000), source: { name: 'api', agent: 'Claude', session: launch }, links: [{ label: 'Plan', path: '/repo/plan.md' }] };
    followSavedMachines(savedMachines({ studio: stateOf('mac-studio', remote) }).machines);
    await flush();
    expect(pane.notify.snapshot().items).toMatchObject([{ id: 'studio:q-1', source: { session: launch }, links: [{ label: 'Plan', path: '/repo/plan.md' }] }]);
    pane.notify.dispose();
  });

  it('keeps related links, resolving a file against the asking folder, and refuses a bad one', async () => {
    const pane = await startWithSessions();
    void pane.registry.invoke('runpane:notify', [{
      ui: 'approve', title: 'Ship the notes?', caller: { cwd: '/repo/api' },
      links: [{ label: 'Notes', path: 'docs/RELEASE.md' }, { label: 'Plan', path: '/tmp/plan.html' }, { label: 'PR #812', url: 'https://github.com/org/repo/pull/812' }],
    }]);
    await flush();
    // Resolved the way the host's platform resolves paths (a drive letter on Windows).
    expect(pane.notify.snapshot().items[0].links).toEqual([
      { label: 'Notes', path: path.resolve('/repo/api', 'docs/RELEASE.md') },
      { label: 'Plan', path: '/tmp/plan.html' },
      { label: 'PR #812', url: 'https://github.com/org/repo/pull/812' },
    ]);

    const call = (links: PaneCommandValue) => pane.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Ship?', caller: { cwd: '/repo' }, links }]);
    await expect(call([{ label: 'Site', url: 'ftp://files.example/a.md' }])).rejects.toMatchObject({
      code: 'ERR_NOTIFY_INVALID',
      message: expect.stringContaining('for a local file use {"label":…,"path":"/abs/path"}; url is only for http(s) pages'),
    });
    // A file: URL that names no file here: another host (never a network share, on any platform), a relative one, a bad escape.
    for (const url of ['file://server/share/a.md', 'file:docs/a.md', 'file:///tmp/a%ZZ.md']) {
      await expect(call([{ label: 'File', url }])).rejects.toMatchObject({ code: 'ERR_NOTIFY_INVALID', message: expect.stringContaining('file:///abs/path or file://localhost/abs/path') });
    }
    await expect(call([{ label: 'Both', url: 'https://a.example', path: '/a' }])).rejects.toMatchObject({ code: 'ERR_NOTIFY_INVALID' });
    await expect(call(Array.from({ length: 7 }, (_, index) => ({ label: `L${index}`, url: 'https://a.example' })))).rejects.toMatchObject({ code: 'ERR_NOTIFY_INVALID' });
    await expect(call([{ label: 'x'.repeat(81), url: 'https://a.example' }])).rejects.toMatchObject({ code: 'ERR_NOTIFY_INVALID' });
    pane.notify.dispose();
  });

  it('checks a card without posting it: the card as Pane would show it, with its warnings', async () => {
    const pane = await startWithSessions();
    const result = await pane.registry.invoke('runpane:notify:check', [{
      ui: 'options', title: 'Ship the mock-ups?', caller: { cwd: '/repo' },
      choices: [{ label: 'Ship', recommended: true }, { label: 'Wait' }],
      links: [{ label: 'Plan', url: pathToFileURL(path.resolve('/tmp/plan.md')).href }],
    }]);
    expect(result).toMatchObject({
      check: true,
      card: { ui: 'options', title: 'Ship the mock-ups?', links: [{ label: 'Plan', path: path.resolve('/tmp/plan.md') }] },
      warnings: [
        expect.stringMatching(/^No subtitle/u),
        expect.stringMatching(/^Some options have no consequence/u),
        expect.stringMatching(/^No HTML page explains/u),
        expect.stringMatching(/^The card's links are all files written for agents \(Plan\)/u),
        expect.stringMatching(/^No headline/u),
      ],
    });
    expect(result).not.toHaveProperty('card.caller');
    expect(pane.notify.snapshot().items).toEqual([]);
    await expect(pane.registry.invoke('runpane:notify:check', [{ ui: 'options', title: 'x'.repeat(170), choices: [{ label: 'A' }], caller: {} }]))
      .rejects.toMatchObject({ code: 'ERR_NOTIFY_TITLE' });
    expect(pane.notify.snapshot().items).toEqual([]);
    pane.notify.dispose();
  });

  // T-181 review 2: the check uses the scope the card will be served with: its Pane's worktree, its Session's folder.
  it('checks a card\'s pages with the scope of the item that will be served: a new card, its Session, an update by another run', async () => {
    const work = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'pane-card-scope-'));
    const session = sessionWorkspacePath(launch.id);
    try {
      for (const folder of [path.join(work, 'mock'), path.join(work, 'current'), path.join(session, 'pages', 'q'), path.join(session, 'pages', 'shots')]) await fsPromises.mkdir(folder, { recursive: true });
      await fsPromises.writeFile(path.join(work, 'current', 'b.png'), 'B');
      await fsPromises.writeFile(path.join(session, 'pages', 'shots', 'a.png'), 'A');
      const mock = path.join(work, 'mock', 'index.html');
      await fsPromises.writeFile(mock, '<img src="../current/b.png">');
      const sessionPage = path.join(session, 'pages', 'q', 'index.html');
      await fsPromises.writeFile(sessionPage, '<img src="../shots/a.png">');
      const wide = { id: 'wide', name: 'BloomText', worktreePath: work };
      panes.set('wide', wide);
      const pane = await startWithSessions();
      const check = async (caller: { paneId: string; panelId: string }, page: string, extra: Record<string, PaneCommandValue> = {}) => {
        const checked = await pane.registry.invoke<{ warnings: string[] }>('runpane:notify:check', [{ ui: 'approve', title: 'Ship the mock-ups?', context: 'Two directions.', links: [{ label: 'Page', path: page }], caller, ...extra }]);
        return checked.warnings.filter(warning => warning.includes('references')).join('\n');
      };
      // A new card from the Pane whose worktree holds both folders; from a Pane with no worktree, the page's folder only.
      expect(await check({ paneId: 'wide', panelId: 'wide-tab' }, mock)).toBe('');
      expect(await check({ paneId: 'loose', panelId: 'loose-tab' }, mock)).toMatch(/\.\.\/current\/b\.png: outside/);
      // A card filed under a Session: anywhere in the Session's folder.
      expect(await check({ paneId: 'session-pane', panelId: 'orchestrator-panel' }, sessionPage)).toBe('');
      expect(await check({ paneId: 'loose', panelId: 'loose-tab' }, sessionPage)).toMatch(/\.\.\/shots\/a\.png: outside/);
      pane.notify.dispose();
    } finally {
      panes.delete('wide');
      await fsPromises.rm(work, { recursive: true, force: true });
    }
  });

  // T-181 review 2: a font left out to keep the page under its limit is named, with why.
  it('names at --check a font left out for the page budget', async () => {
    const pane = await startWithSessions();
    const folder = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'pane-card-fonts-'));
    try {
      // Three 6 MiB fonts: 24 MiB as data: URIs, past the 16 MiB page.
      for (const name of ['a', 'b', 'c']) await fsPromises.writeFile(path.join(folder, `${name}.woff2`), Buffer.alloc(6 * 1024 * 1024, 1));
      const page = path.join(folder, 'fonts.html');
      await fsPromises.writeFile(page, '<style>@font-face{font-family:a;src:url(a.woff2)}@font-face{font-family:b;src:url(b.woff2)}@font-face{font-family:c;src:url(c.woff2)}</style><p>x</p>');
      const checked = await pane.registry.invoke<{ warnings: string[] }>('runpane:notify:check', [{ ui: 'approve', title: 'Ship the type specimen?', context: 'Three faces.', links: [{ label: 'Fonts', path: page }], caller: {} }]);
      expect(checked.warnings).toContainEqual(expect.stringMatching(/^fonts\.html references [abc]\.woff2.*: left out to keep the page under 16 MiB/));
      pane.notify.dispose();
    } finally {
      await fsPromises.rm(folder, { recursive: true, force: true });
    }
  });

  // T-181: a linked page's references that won't show on another machine are named before the card waits.
  it('warns at --check about a linked page reference that will not show on another machine', async () => {
    const pane = await startWithSessions();
    const folder = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'pane-card-page-'));
    try {
      const mock = path.join(folder, 'mock.html');
      await fsPromises.writeFile(mock, '<img src="gone.png">');
      const checked = await pane.registry.invoke('runpane:notify:check', [{ ui: 'approve', title: 'Ship the mock-ups?', context: 'Three options.', links: [{ label: 'Mock', path: mock }], caller: {} }]);
      expect(checked).toMatchObject({ warnings: expect.arrayContaining([expect.stringMatching(/^mock\.html references gone\.png: not there/)]) });
      pane.notify.dispose();
    } finally {
      await fsPromises.rm(folder, { recursive: true, force: true });
    }
  });

  it('posts the card with a file its text names attached as a link, and refuses one naming a missing file', async () => {
    const pane = await startWithSessions();
    const folder = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'pane-card-files-'));
    try {
      const mock = path.join(folder, 'index.html');
      await fsPromises.writeFile(mock, '<h1>Mock-ups</h1>');
      const asked = pane.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Ship the mock-ups?', context: `Three options are in ${mock}.`, caller: { cwd: '/repo' } }]);
      await flush();
      expect(pane.notify.snapshot().items[0].links).toEqual([{ label: 'index.html', path: mock }]);
      await expect(pane.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Ship it?', context: `See ${path.join(folder, 'old.html')}.`, caller: { cwd: '/repo' } }]))
        .rejects.toMatchObject({ code: 'ERR_NOTIFY_UNLINKED_PATH' });
      expect(pane.notify.snapshot().items).toHaveLength(1);
      pane.notify.dispose();
      await asked.catch(() => undefined);
    } finally {
      await fsPromises.rm(folder, { recursive: true, force: true });
    }
  });

  it('checks the files an --update adds, against the card as it stands: attached beside its links, or refused with nothing changed', async () => {
    const pane = await startWithSessions();
    const folder = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'pane-update-files-'));
    try {
      const plan = path.join(folder, 'plan.md');
      await fsPromises.writeFile(plan, '# Plan');
      const caller = { paneId: 'loose', panelId: 'loose-panel' };
      const pr = { label: 'PR #1', url: 'https://github.com/org/repo/pull/1' };
      // The person asks a question back; the asker takes it as one, and updates the card by the reply's id.
      const asked = pane.registry.invoke<NotifyResult>('runpane:notify', [{ ui: 'ask', title: 'Ship it?', context: 'CI is green.', links: [pr], caller }]);
      await flush();
      const { id } = pane.notify.snapshot().items[0];
      pane.notify.queue.run({ type: 'answer', id, answer: { picks: [], text: 'Where is the plan?' } });
      const reply = await asked;
      if (!('replyId' in reply)) throw new Error(`expected a reply, got ${JSON.stringify(reply)}`);
      await pane.registry.invoke('runpane:notify', [{ took: reply.replyId, tookAs: 'question', caller }]);
      const update = (context: string, check = false) => pane.registry.invoke(check ? 'runpane:notify:check' : 'runpane:notify', [{ update: reply.replyId, asked: 'Where is the plan?', whatChanged: 'Named the plan', context, caller, returnAfterMs: 1 }]);

      // A missing file refuses the update, in the check and for real, before the card changes.
      const missing = path.join(folder, 'gone.md');
      await expect(update(`The plan is ${missing}.`, true)).rejects.toMatchObject({ code: 'ERR_NOTIFY_UNLINKED_PATH' });
      await expect(update(`The plan is ${missing}.`)).rejects.toMatchObject({ code: 'ERR_NOTIFY_UNLINKED_PATH' });
      expect(pane.notify.snapshot().items[0]).toMatchObject({ context: 'CI is green.', links: [pr] });
      expect(pane.notify.snapshot().items[0].version ?? 1).toBe(1);

      // A context-only update keeps the card's links and adds the file it names, in the check and for real.
      await expect(update(`The plan is ${plan}.`, true)).resolves.toMatchObject({ card: { links: [pr, { label: 'plan.md', path: plan }] } });
      await update(`The plan is ${plan}.`);
      expect(pane.notify.snapshot().items[0]).toMatchObject({ version: 2, context: `The plan is ${plan}.`, links: [pr, { label: 'plan.md', path: plan }] });
      pane.notify.dispose();
    } finally {
      await fsPromises.rm(folder, { recursive: true, force: true });
    }
  });

  /** A link the relaying orchestrator adds says so, and when. */
  const relayed = { addedBy: expect.stringMatching(/^(?!the ).+ orchestrator$/), addedAt: expect.any(Number) };

  it("shows the tab a blocked worker says to act in as its card's main action, and keeps it when the orchestrator relays with its own links (#1975)", async () => {
    const orchestrator = { paneId: 'session-pane', panelId: 'orchestrator-panel' };
    const item = blocked(Date.now());
    const signIn = { label: 'Open Stripe sign-in', panel: 'signin-tab', pane: 'worker', url: 'pane://open?pane=worker&panel=signin-tab', main: true };
    const pane = await startWithSessions(inboxOf([{ ...item, report: { ...item.report, state: 'blocked', reportedAt: item.at, actIn: { panel: 'signin-tab', label: 'Stripe sign-in' } } }]));
    await flush();
    expect(pane.notify.snapshot().items[0].links?.[0]).toEqual(signIn);

    const pr = { label: 'PR #1', url: 'https://github.com/org/repo/pull/1' };
    void pane.registry.invoke('runpane:notify', [{ relays: 'in-1', ui: 'ask', title: 'Sign in to Stripe?', context: 'The worker needs the invoices.', links: [pr], caller: orchestrator }]);
    await flush();
    expect(pane.notify.snapshot().items[0].links).toEqual([signIn, { ...pr, ...relayed }]);

    // A relay whose own links open no sign-in still has the worker's tab, so it isn't refused for missing one.
    const again = await startWithSessions(inboxOf([{ ...item, report: { ...item.report, state: 'blocked', reportedAt: item.at, actIn: { panel: 'signin-tab', label: 'Stripe sign-in' } } }]));
    await flush();
    await expect(again.registry.invoke('runpane:notify:check', [{ relays: 'in-1', ui: 'ask', title: 'Sign in to Stripe?', context: 'The worker needs the invoices.', links: [{ label: 'Approval', approval: 'Q-1' }], caller: orchestrator }])).resolves.toMatchObject({ card: { title: 'Sign in to Stripe?' } });
    again.notify.dispose();
    pane.notify.dispose();
  });

  it("keeps a worker's links when a relay names another file, and takes the relay's own --links when it gives them", async () => {
    const folder = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'pane-relay-files-'));
    try {
      const plan = path.join(folder, 'plan.md');
      await fsPromises.writeFile(plan, '# Plan');
      const orchestrator = { paneId: 'session-pane', panelId: 'orchestrator-panel' };
      const status = { label: 'api-fix status', path: '/work/api-fix/status.json' };

      const inherited = await startWithSessions(inboxOf([blocked(Date.now())]));
      void inherited.registry.invoke('runpane:notify', [{ relays: 'in-1', ui: 'ask', title: 'Use the invoice id?', context: `The plan is ${plan}.`, caller: orchestrator }]);
      await flush();
      expect(inherited.notify.snapshot().items[0].links).toEqual([status, { label: 'plan.md', path: plan, ...relayed }]);
      inherited.notify.dispose();

      const replaced = await startWithSessions(inboxOf([blocked(Date.now())]));
      const pr = { label: 'PR #1', url: 'https://github.com/org/repo/pull/1' };
      void replaced.registry.invoke('runpane:notify', [{ relays: 'in-1', ui: 'ask', title: 'Use the invoice id?', context: `The plan is ${plan}.`, links: [pr], caller: orchestrator }]);
      await flush();
      expect(replaced.notify.snapshot().items[0].links).toEqual([{ ...pr, ...relayed }, { label: 'plan.md', path: plan, ...relayed }]);
      replaced.notify.dispose();
    } finally {
      await fsPromises.rm(folder, { recursive: true, force: true });
    }
  });

  it("takes a card's Explainer page as its explainer: a needs_you summary, or the worker's page on a relay", async () => {
    // A worker that reported with --summary-file explainer.html: that page is its card's Explainer.
    const at = Date.now();
    const worker = blocked(at);
    const pane = await startWithSessions(inboxOf([{ ...worker, report: { state: 'blocked', question: 'Id or number in the PDF filename?', summaryPath: '/work/api-fix/explainer.html', reportedAt: new Date(at).toISOString() } }]));
    const caller = { paneId: 'session-pane', panelId: 'orchestrator-panel', cwd: '/work' };
    const choices = [{ label: 'Id', detail: 'Stable across reissues.', recommended: true }, { label: 'Number', detail: 'Matches the printed invoice.' }];
    const check = (request: Record<string, PaneCommandValue>) => pane.registry.invoke<{ warnings: string[] }>('runpane:notify:check', [{ ui: 'options', title: 'Name invoice PDFs by id or number?', choices, caller, compact: { headline: 'Pick id or number for PDFs', subhead: 'Ids are stable; numbers can be reissued' }, ...request }]);
    const needsYou = JSON.stringify({ needs_you: { question: 'Id or number?', why: 'Ids are stable; numbers can be reissued.', summary: 'explainer.html' } });
    expect((await check({ context: needsYou })).warnings).toEqual([]);
    expect((await check({ context: 'Ids are stable; numbers can be reissued.' })).warnings).toEqual([expect.stringMatching(/^No HTML page explains/u)]);
    await flush();
    expect(pane.notify.snapshot().items[0]).toMatchObject({ id: 'in-1', summaryPage: '/work/api-fix/explainer.html' });
    expect((await check({ relays: 'in-1', context: 'Ids are stable; numbers can be reissued.' })).warnings).toEqual([]);
    pane.notify.dispose();
  });

  describe('an Explainer page on a card that is already there', () => {
    const caller = { paneId: 'loose', panelId: 'loose-panel' };
    const choices = [{ label: 'Id', detail: 'Stable across reissues.', recommended: true }, { label: 'Number', detail: 'Matches the printed invoice.' }];
    const links = [{ label: 'PR #1', url: 'https://github.com/org/repo/pull/1' }];
    const card = { ui: 'options', title: 'Q-7: Name invoice PDFs by id or number?', context: 'Ids are stable.', choices, links, compact: { headline: 'Pick id or number', subhead: 'Ids are stable' }, returnAfterMs: 1 };
    const pageContext = (summary: string, why?: string) => JSON.stringify({ needs_you: { why, summary } });
    let folder: string;
    beforeEach(async () => { folder = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'pane-update-page-')); });
    afterEach(async () => { await fsPromises.rm(folder, { recursive: true, force: true }); });

    async function posted(context = card.context) {
      const pane = await startWithSessions();
      vi.spyOn(panelManager, 'getPanel').mockImplementation(panelId => ({
        id: panelId, sessionId: 'loose', type: 'terminal', title: panelId,
        state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
      }));
      const from = { ...caller, cwd: folder };
      await pane.registry.invoke('runpane:notify', [{ ...card, context, caller: from }]);
      const item = () => pane.notify.snapshot().items[0];
      const { id } = item();
      const update = (fields: Record<string, PaneCommandValue>) => pane.registry.invoke<NotifyResult & { warnings?: string[] }>('runpane:notify', [{ update: id, whatChanged: 'Wrote the page', caller: from, returnAfterMs: 1, ...fields }]);
      const check = (fields: Record<string, PaneCommandValue>) => pane.registry.invoke<NotifyCheckResult>('runpane:notify:check', [{ caller: from, ...fields }]);
      const explainer = () => pane.registry.invoke<{ kind: string; html: string }>('notify:summary-page', [id]);
      return { pane, id, item, update, check, explainer };
    }
    const write = (name: string, words: string) => fsPromises.writeFile(path.join(folder, name), `<!doctype html><h1>${words}</h1>`);

    it('an --update adds, replaces and keeps it, and shows new content at the same path', async () => {
      const { pane, item, update, explainer } = await posted();
      await write('one.html', 'First page');
      await write('two.html', 'Second page');
      expect((await explainer()).kind).toBe('template');

      await update({ context: pageContext('one.html', 'Numbers can be reissued.') });
      expect(item()).toMatchObject({ version: 2, context: 'Numbers can be reissued.', summaryPage: path.join(folder, 'one.html'), revision: { explainer: 'Added' } });
      expect(await explainer()).toMatchObject({ kind: 'page', html: expect.stringContaining('First page') });

      await write('one.html', 'First page, corrected');
      await update({ context: pageContext('one.html') });
      expect(await explainer()).toMatchObject({ kind: 'page', html: expect.stringContaining('First page, corrected') });
      // The path is the same, and Pane doesn't know whether its words are: it claims nothing.
      expect(item().version).toBe(3);
      expect(item().revision?.explainer).toBeUndefined();

      await update({ context: pageContext(path.join(folder, 'two.html')) });
      expect(item().revision?.explainer).toBe('Replaced');
      await update({ context: 'Plain words.' });
      expect(item()).toMatchObject({ version: 5, context: 'Plain words.', summaryPage: path.join(folder, 'two.html') });
      expect(item().revision?.explainer).toBeUndefined();
      pane.notify.dispose();
    });

    it('an --update with only a page keeps the words, ui, choices and links', async () => {
      const { pane, item, update } = await posted();
      await write('one.html', 'First page');
      await update({ context: pageContext('one.html') });
      expect(item()).toMatchObject({ version: 2, ui: 'options', title: card.title, context: card.context, choices, links, summaryPage: path.join(folder, 'one.html') });
      pane.notify.dispose();
    });

    it('--check shows the page an --update sends, and warns as it does for a new card', async () => {
      const { pane, id, item, check, update } = await posted();
      const newCard = { ui: 'options', title: 'Q-8: Another?', choices, compact: card.compact };
      await fsPromises.writeFile(path.join(folder, 'broken.html'), '<h1>x</h1><img src="gone.png"><img src="https://example.com/a.png">');
      await fsPromises.writeFile(path.join(folder, 'large.html'), Buffer.alloc(16 * 1024 * 1024 + 1, 32));
      for (const [name, count] of [['broken.html', 2], ['gone.html', 0], ['large.html', 0]] as const) {
        const context = pageContext(name, 'Ids are stable.');
        const checked = await check({ update: id, whatChanged: 'Wrote the page', context });
        expect(checked.card).toMatchObject({ summaryPage: path.join(folder, name) });
        expect(checked.warnings, name).toHaveLength(count);
        expect(checked.warnings, name).toEqual((await check({ ...newCard, context })).warnings);
      }
      expect(item().version).toBeUndefined();
      expect((await update({ context: pageContext('broken.html') })).warnings).toHaveLength(2);
      pane.notify.dispose();
    });

    it('the same card asked again takes a new page, and keeps its page and words without one', async () => {
      const { pane, id, item } = await posted(pageContext('one.html', 'Ids are stable.'));
      const again = (context?: string) => pane.registry.invoke('runpane:notify', [{ ...card, context, caller: { ...caller, cwd: folder } }]);
      await again('Ids are stable.');
      expect(item()).toMatchObject({ id, context: 'Ids are stable.', summaryPage: path.join(folder, 'one.html') });
      await again(pageContext('two.html'));
      expect(item()).toMatchObject({ id, context: 'Ids are stable.', summaryPage: path.join(folder, 'two.html') });
      pane.notify.dispose();
    });

    it("a relay's page takes the place of the worker's", async () => {
      const at = Date.now();
      const worker = blocked(at);
      const pane = await startWithSessions(inboxOf([{ ...worker, report: { state: 'blocked', question: 'Id or number?', summaryPath: '/work/api-fix/explainer.html', reportedAt: new Date(at).toISOString() } }]));
      await pane.registry.invoke('runpane:notify', [{ ...card, relays: 'in-1', context: pageContext('better.html', 'Ids are stable.'), caller: { paneId: 'session-pane', panelId: 'orchestrator-panel', cwd: folder } }]);
      expect(pane.notify.snapshot().items[0]).toMatchObject({ id: 'in-1', summaryPage: path.join(folder, 'better.html') });
      pane.notify.dispose();
    });
  });

  it('takes a local file given as a url (file:// or a bare path) as the path it names', async () => {
    const pane = await startWithSessions();
    const fileUrl = pathToFileURL(path.resolve('/tmp/mock ups/index.html')).href;
    void pane.registry.invoke('runpane:notify', [{
      ui: 'approve', title: 'Ship the mock-ups?', caller: { cwd: '/repo' },
      links: [{ label: 'Mock-ups', url: fileUrl.replace('file://', 'file://LOCALHOST') }, { label: 'Plan', url: '/tmp/plan.md' }, { label: 'Notes', url: '~/notes.md' }, { label: 'Draft', path: '~/draft.md' }],
    }]);
    await flush();
    expect(pane.notify.snapshot().items[0].links).toEqual([
      { label: 'Mock-ups', path: path.resolve('/tmp/mock ups/index.html') },
      { label: 'Plan', path: '/tmp/plan.md' },
      { label: 'Notes', path: path.join(os.homedir(), 'notes.md') },
      { label: 'Draft', path: path.join(os.homedir(), 'draft.md') },
    ]);
    pane.notify.dispose();
  });

  it("shows a worker's blocked question at once, answerable and quiet, until its orchestrator acknowledges it", async () => {
    vi.stubEnv('PANE_APPROVALS_RELAY_AFTER_MS', '60');
    // The clock holds still while the Pane starts, so slow config I/O can't spend the question's grace.
    vi.useFakeTimers({ toFake: ['Date'] });
    const inbox = inboxOf([blocked(Date.now())]);
    const pane = await startWithSessions(inbox);
    const [card] = pane.notify.snapshot().items;
    vi.useRealTimers();
    expect(card).toMatchObject({
      id: 'in-1',
      ui: 'ask',
      state: 'waiting',
      quiet: true,
      originKind: 'worker',
      title: 'Use the invoice id or number in the PDF filename?',
      // The question's why from the status file, never its JSON (the title already asks it); the file opens beside the card.
      context: 'Ids are stable; numbers can be reissued.',
      source: { paneId: 'worker', panelId: 'worker-panel', name: 'api-fix', session: { id: launch.id, name: launch.name, paneId: launch.paneId } },
      connected: { kind: 'session', id: launch.id },
      // The worker's status file, which its report named, opens beside the card.
      links: [{ label: 'api-fix status', path: '/work/api-fix/status.json' }],
    });
    // Quiet: answerable in Approvals, but not yet in the round or the strip.
    expect(pane.notify.snapshot().queue).toEqual([]);
    expect(pane.notify.snapshot().strip).toBeNull();
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(pane.notify.snapshot().items[0].quiet).toBeUndefined();
    expect(pane.notify.snapshot().queue).toEqual(['in-1']);
    expect((await pane.registry.invoke<NotifySharedState>('notify:remote-snapshot', [])).items).toMatchObject([{ id: 'in-1', originKind: 'worker' }]);

    inbox.end({ id: 'in-1', how: 'acked', decision: 'D-9' });
    await flush();
    expect(pane.notify.snapshot().items).toMatchObject([{ id: 'in-1', state: 'expired', decision: 'D-9', closed: { reason: 'its orchestrator dealt with it' } }]);
    pane.notify.dispose();
  });

  it("builds a worker's card from the needs_you in its cut-short status file: choices, files and why, never raw JSON (Q-80)", async () => {
    const status = {
      profile: 'greenfield/implementer', state: 'blocked', step: 'P-16 built; blocked on gcloud reauthentication', validation: 'full',
      needs_you: {
        id: 'Q-80', kind: 'approval', title: 'gcloud sign-in expired',
        questions: [{ q: 'Please run `! gauth-bloom` in this tab so I can apply the staging DDL.', why: 'Every QA journey waits on it.', options: ['Done, signed in (recommended)', 'Skip staging for now'] }],
        files: ['/work/api-fix/wire-contract.md'], blocking: true,
      },
      assumptions: Array.from({ length: 30 }, (_, index) => `D-${index}: a long logged assumption that pushes the file past the journal's cut`),
    };
    const item = blocked(Date.now());
    const report = { ...item.report, state: 'blocked' as const, reportedAt: item.at, question: 'Q-80: gcloud sign-in expired. Please run gauth-bloom.', summary: `${JSON.stringify(status, null, 1).slice(0, 2_000)}\n[summary truncated]`, summaryTruncated: true as const };
    const pane = await startWithSessions(inboxOf([{ ...item, report }]));
    const [card] = pane.notify.snapshot().items;
    expect(card).toMatchObject({
      ui: 'options',
      title: 'Q-80: gcloud sign-in expired. Please run gauth-bloom.',
      context: 'Please run `! gauth-bloom` in this tab so I can apply the staging DDL.\n\nEvery QA journey waits on it.',
      choices: [{ label: 'Done, signed in', recommended: true }, { label: 'Skip staging for now' }],
      links: [{ label: 'api-fix status', path: '/work/api-fix/status.json' }, { label: 'wire-contract.md', path: '/work/api-fix/wire-contract.md' }],
    });
    expect(card.context).not.toContain('{');
    pane.notify.dispose();
  });

  it('builds a notify card from a needs_you block sent as its context, and shows a plain line for other JSON', async () => {
    const pane = await startWithSessions();
    const needsYou = { id: 'Q-4', title: 'Invoice filename', questions: [{ q: 'Use the invoice id or number?', why: 'Ids are stable.', options: ['Invoice id (recommended)', 'Invoice number'] }], files: ['/work/options.html#decision-2'] };
    void pane.registry.invoke('runpane:notify', [{ ui: 'ask', title: 'Q-4: Invoice filename', context: JSON.stringify(needsYou, null, 2), caller: { paneId: 'session-pane', panelId: 'orchestrator-panel' } }]);
    void pane.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Post the plan?', context: JSON.stringify({ state: 'ready', step: 'Plan written', checks: { passed: [] } }), caller: { paneId: 'session-pane', panelId: 'orchestrator-panel' } }]);
    await flush();
    expect(pane.notify.snapshot().items).toMatchObject([
      { ui: 'options', title: 'Q-4: Invoice filename', context: 'Use the invoice id or number?\n\nIds are stable.', choices: [{ label: 'Invoice id', recommended: true }, { label: 'Invoice number' }], links: [{ label: 'options.html', path: '/work/options.html#decision-2' }] },
      { ui: 'approve', title: 'Post the plan?', context: 'Plan written' },
    ]);
    pane.notify.dispose();
  });

  it('builds a card from a status file context longer than a card context may be', async () => {
    const pane = await startWithSessions();
    const status = {
      state: 'blocked',
      step: 'Invoice PDFs',
      log: Array.from({ length: 60 }, (_, index) => `Step ${index + 1}: rendered the invoice batch and checked every total against the ledger export`),
      needs_you: { questions: [{ q: 'Use the invoice id or number?', why: 'Ids are stable.', options: ['Invoice id (recommended)', 'Invoice number'] }] },
    };
    const context = JSON.stringify(status, null, 2);
    expect(context.length).toBeGreaterThan(4_000);

    void pane.registry.invoke('runpane:notify', [{ ui: 'ask', title: 'Q-4: Invoice filename', context, caller: { paneId: 'session-pane', panelId: 'orchestrator-panel' } }]);
    await flush();

    expect(pane.notify.snapshot().items).toMatchObject([
      { ui: 'options', context: 'Use the invoice id or number?\n\nIds are stable.', choices: [{ label: 'Invoice id', recommended: true }, { label: 'Invoice number' }] },
    ]);
    pane.notify.dispose();
  });

  it('names the status file links a card has no room for', async () => {
    const pane = await startWithSessions();
    const needsYou = { questions: [{ q: 'Use the invoice id or number?', why: 'Ids are stable.', options: ['Invoice id (recommended)', 'Invoice number'] }], files: ['/work/a.html', '/work/b.html', '/work/c.html'] };
    const links = ['one', 'two', 'three', 'four'].map(name => ({ label: name, url: `https://example.com/${name}` }));
    void pane.registry.invoke('runpane:notify', [{ ui: 'ask', title: 'Q-4: Invoice filename', context: JSON.stringify(needsYou), links, caller: { paneId: 'session-pane', panelId: 'orchestrator-panel' } }]);
    await flush();

    const [card] = pane.notify.snapshot().items;
    expect(card.links?.map(link => link.label)).toEqual(['one', 'two', 'three', 'four', 'a.html', 'b.html']);
    expect(card.context).toBe('Use the invoice id or number?\n\nIds are stable.\n\nMore links: c.html');
    pane.notify.dispose();
  });

  it('gives each question of a two-question needs_you context its own buttons, and lists them when the card cannot take buttons', async () => {
    const pane = await startWithSessions();
    const caller = { paneId: 'loose', panelId: 'loose-panel' };
    const needsYou = { why: 'The cover sheet needs both.', questions: [
      { q: 'Keep their session?', options: ['Keep it (recommended)', 'Sign them out'] },
      { q: 'Whose sessions end?', why: 'Same as sign-in.', options: ['Everyone (recommended)', 'Members only'] },
    ] };
    void pane.registry.invoke('runpane:notify', [{ ui: 'ask', title: 'Q-5: Okta sign-out', context: JSON.stringify({ state: 'blocked', needs_you: needsYou }), caller }]);
    void pane.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Q-6: Approve the cover sheet?', context: JSON.stringify(needsYou), caller }]);
    await flush();
    expect(pane.notify.snapshot().items).toMatchObject([
      { ui: 'options', title: 'Q-5: Okta sign-out', context: 'The cover sheet needs both.', questions: [
        { title: 'Keep their session?', choices: [{ label: 'Keep it', recommended: true }, { label: 'Sign them out' }] },
        { title: 'Whose sessions end?', why: 'Same as sign-in.', choices: [{ label: 'Everyone', recommended: true }, { label: 'Members only' }] },
      ] },
      { ui: 'approve', title: 'Q-6: Approve the cover sheet?', context: '1. Keep their session? (Keep it (recommended) / Sign them out)\n2. Whose sessions end? (Everyone (recommended) / Members only)\nSame as sign-in.\n\nThe cover sheet needs both.' },
    ]);
    pane.notify.dispose();
  });

  it('--close withdraws the calling tab\'s own card, refuses another field, and leaves the card open when its call ends', async () => {
    const pane = await startWithSessions();
    const caller = { paneId: 'loose', panelId: 'loose-tab' };
    // The caller's tab is a tab of its Pane, so Pane can type a late answer into it.
    vi.spyOn(panelManager, 'getPanel').mockImplementation(panelId => ({
      id: panelId, sessionId: panelId.replace(/-tab$/u, ''), type: 'terminal', title: panelId,
      state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    }));
    const controller = new AbortController();
    void pane.registry.invokeConnected('runpane:notify', [{ ui: 'ask', title: 'Q-8: Which branch?', caller }], controller.signal).catch(() => undefined);
    await flush();
    controller.abort();
    await flush();
    expect(pane.notify.snapshot().items).toMatchObject([{ title: 'Q-8: Which branch?', state: 'waiting' }]);
    await expect(pane.registry.invoke('runpane:notify', [{ close: 'Q-8', title: 'x', caller }])).rejects.toThrow(/close goes on its own/);
    expect(await pane.registry.invoke('runpane:notify', [{ close: 'Q-8', caller }])).toEqual({ closed: true, id: pane.notify.snapshot().items[0].id });
    expect(pane.notify.snapshot().items).toMatchObject([{ state: 'expired', closed: { by: 'pane', reason: 'its asker withdrew it' } }]);
    pane.notify.dispose();
  });

  it('keeps a notify context that is prose starting with a bracket, and reads a status-JSON context on --update too', async () => {
    const pane = await startWithSessions();
    const caller = { paneId: 'loose', panelId: 'loose-panel' };
    void pane.registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Merge #12?', context: '[PR #12](https://github.com/x/y/pull/12) is ready: merge it?', caller }]);
    const asked = pane.registry.invoke<NotifyResult>('runpane:notify', [{ ui: 'ask', title: 'Q-5: Retry policy?', context: 'Which retry policy?', caller }]);
    await flush();
    const [merge, retry] = pane.notify.snapshot().items;
    expect(merge).toMatchObject({ title: 'Merge #12?', context: '[PR #12](https://github.com/x/y/pull/12) is ready: merge it?' });
    pane.notify.queue.run({ type: 'answer', id: retry.id, answer: { picks: [], text: 'What do the others do?' } });
    const reply = await asked;
    if (!('replyId' in reply)) throw new Error(`expected a reply, got ${JSON.stringify(reply)}`);
    await pane.registry.invoke('runpane:notify', [{ took: reply.replyId, tookAs: 'question', caller }]);
    const status = { state: 'blocked', step: 'Retry policy', needs_you: { questions: [{ q: 'Exponential or fixed?', why: 'The others use exponential.', options: ['Exponential (recommended)', 'Fixed'] }] } };
    void pane.registry.invoke('runpane:notify', [{ update: reply.replyId, asked: 'What do the others do?', whatChanged: 'Added why', context: JSON.stringify(status, null, 2), caller }]);
    await flush();
    const updated = pane.notify.snapshot().items.find(item => item.id === retry.id);
    expect(updated).toMatchObject({ ui: 'ask', version: 2, context: 'Exponential or fixed?\n\nThe others use exponential.' });
    pane.notify.dispose();
  });

  it("gives a worker's two status-file questions their own buttons, with its why as the subtitle (J1)", async () => {
    const item = blocked(Date.now());
    const status = { state: 'blocked', needs_you: { id: 'Q-42', why: 'Option A holds; approving the cover sheet needs these two answers.', questions: [
      { q: 'Keep their password session for other orgs?', options: ['Keep it (recommended)', 'Sign them out everywhere'] },
      { q: 'Whose password sessions end?', why: 'Same rule as sign-in.', options: ['Everyone on the domain (recommended)', 'Only the account members'] },
    ] } };
    const report = { ...item.report, state: 'blocked' as const, reportedAt: item.at, question: 'Q-42: Okta sign-out: two choices before the cover sheet', summary: JSON.stringify(status) };
    const pane = await startWithSessions(inboxOf([{ ...item, report }]));
    const [card] = pane.notify.snapshot().items;
    expect(card).toMatchObject({
      ui: 'options',
      title: 'Q-42: Okta sign-out: two choices before the cover sheet',
      context: 'Option A holds; approving the cover sheet needs these two answers.',
      questions: [
        { title: 'Keep their password session for other orgs?', choices: [{ label: 'Keep it', recommended: true }, { label: 'Sign them out everywhere' }] },
        { title: 'Whose password sessions end?', why: 'Same rule as sign-in.', choices: [{ label: 'Everyone on the domain', recommended: true }, { label: 'Only the account members' }] },
      ],
    });
    expect(card.choices).toBeUndefined();
    pane.notify.dispose();
  });

  it('refuses a 200-character title, a title with a line break and two recommended options, and warns on a long title or no subtitle (J2)', async () => {
    const pane = await startWithSessions();
    const caller = { paneId: 'loose', panelId: 'loose-panel' };
    const choices = [{ label: 'Ship', detail: 'Goes out tonight.', recommended: true }, { label: 'Wait', detail: 'Ships Monday.' }];
    const refused = async (request: Record<string, PaneCommandValue>) => pane.registry.invoke('runpane:notify', [{ ui: 'options', caller, choices, context: 'CI is green.', ...request }]).then(() => undefined, (error: PaneError) => error);
    expect(await refused({ title: 'x'.repeat(200) })).toMatchObject({ code: 'ERR_NOTIFY_TITLE', next: expect.stringContaining('--context') });
    expect(await refused({ title: 'Ship it?\nCI is green.' })).toMatchObject({ code: 'ERR_NOTIFY_TITLE' });
    expect(await refused({ title: 'Ship it?', choices: choices.map(choice => ({ ...choice, recommended: true })) })).toMatchObject({ code: 'ERR_NOTIFY_RECOMMENDED' });
    expect(pane.notify.snapshot().items).toEqual([]);

    const long = pane.registry.invoke<NotifyResult>('runpane:notify', [{ ui: 'options', caller, choices, title: `${'word '.repeat(23)}ok?`, returnAfterMs: 1 }]);
    const result = await long;
    expect(result.warnings).toEqual([expect.stringMatching(/^The title is 11\d characters/u), expect.stringMatching(/^No subtitle/u), expect.stringMatching(/^No HTML page explains/u), expect.stringMatching(/^No headline/u)]);
    expect(pane.notify.snapshot().items).toHaveLength(1);
    pane.notify.dispose();
  });

  it("tidies Q-42's paragraph into a title, two questions with buttons and links, and keeps it as sent (J3)", async () => {
    const pane = await startWithSessions();
    const q42 = "Q-42: Okta sign-out rework (option A holds; cover sheet ready for approval). 1) With Require SSO off, should a person Okta removes keep a password session for their other orgs? Recommended: yes, they keep it and lose the account's orgs; docs stop saying 'signs them out on every device'. 2) Should Require SSO end password sessions for everyone on the domain (same as sign-in, recommended) or only the account's members? Files: /work/okta/decisions.html#q-42, /work/okta/cover-sheet.html";
    void pane.registry.invoke('runpane:notify', [{ ui: 'ask', title: q42, context: 'One-day check done.', caller: { paneId: 'loose', panelId: 'loose-panel' } }]);
    await flush();
    const [card] = pane.notify.snapshot().items;
    expect(card).toMatchObject({
      ui: 'options',
      title: 'Q-42: Okta sign-out rework (option A holds; cover sheet ready for approval)',
      context: 'One-day check done.',
      questions: [{ choices: [{ label: 'Yes', recommended: true }, { label: 'No' }] }, { choices: [{ label: 'Everyone on the domain', recommended: true }, { label: "Only the account's members" }] }],
      links: [{ label: 'decisions.html', path: '/work/okta/decisions.html#q-42' }, { label: 'cover-sheet.html', path: '/work/okta/cover-sheet.html' }],
      asSent: { title: q42, context: 'One-day check done.' },
    });
    pane.notify.dispose();
  });

  it('files a card under the Session the worker reported to, even after the worker moved, and closes it when that Session closes', async () => {
    const moved = { ...blocked(Date.now() - 11 * 60_000), sessionId: 'session-2' };
    const pane = await startWithSessions(inboxOf([moved]));
    expect(pane.notify.snapshot().items.map(item => [item.id, item.connected])).toEqual([['in-1', expect.objectContaining({ kind: 'session', id: 'session-2' })]]);
    archive('session-2');
    pane.notify.queue.sweep();
    expect(pane.notify.snapshot().items).toMatchObject([{ state: 'expired', closed: { by: 'pane', reason: expect.stringMatching(/^Session (archived|closed)$/) } }]);
    pane.notify.dispose();
  });

  it('never shows a worker card while Approvals is off', async () => {
    const inbox = inboxOf([blocked(Date.now() - 11 * 60_000)]);
    const pane = await startWithSessions(inbox);
    expect(pane.notify.snapshot().items).toHaveLength(1);
    await pane.configManager.updateConfig({ notify: { enabled: false } });
    await flush();
    expect(pane.notify.snapshot().items).toEqual([]);
    pane.notify.dispose();
  });

  describe('small text: headline, subhead and button words (compact-copy C1)', () => {
    const caller = { paneId: 'loose', panelId: 'loose-panel' };
    const orchestrator = { paneId: 'session-pane', panelId: 'orchestrator-panel' };
    /** Q-13 as notify takes it, with or without the agent's text from the mockup page. */
    const q13 = (withText: boolean) => {
      const card = withText ? withAgentText(FIXTURES['Q-13']) : FIXTURES['Q-13'].card;
      return { ui: 'options', title: card.title, context: card.context, choices: card.choices, compact: card.compact, caller };
    };
    const check = (pane: Awaited<ReturnType<typeof startWithSessions>>, request: PaneCommandValue) => pane.registry.invoke<NotifyCheckResult>('runpane:notify:check', [request]);

    it("V-F2: --check prints the agent's text marked as theirs, and without it the cut-down text and a no-headline warning", async () => {
      const pane = await startWithSessions();
      const agents = await check(pane, q13(true));
      expect(agents.small).toEqual({
        headline: { text: 'Merge the desktop launch animation?', from: 'agent' },
        subhead: { text: 'Checks pass. One small focus issue would ship as known.', from: 'agent' },
        words: [{ text: 'Merge', from: 'agent' }, { text: 'Fix first', from: 'agent' }, { text: 'Hold', from: 'agent' }],
        open: 'Open · 3 choices',
      });
      expect(agents.warnings.filter(warning => warning.startsWith('No headline'))).toEqual([]);
      const cut = await check(pane, q13(false));
      expect(cut.small).toMatchObject({ headline: { text: 'Merge desktop launch D?', from: 'cut' }, subhead: { text: 'CI green.', from: 'cut' } });
      expect(cut.small?.words.map(word => word.text)).toEqual(['Merge as is', 'Fix focus', 'Hold']);
      expect(cut.warnings.filter(warning => warning.startsWith('No headline'))).toHaveLength(1);
      expect(pane.notify.snapshot().items).toEqual([]);
      pane.notify.dispose();
    });

    it('V-F3: refuses each broken field by name, length, limit and fix, and posts nothing', async () => {
      const pane = await startWithSessions();
      const base = q13(true);
      const words = (shorts: Array<string | undefined>) => base.choices?.map((choice, index) => ({ ...choice, short: shorts[index] }));
      const cases: Array<[PaneCommandValue, RegExp]> = [
        [{ ...base, compact: { headline: 'x'.repeat(41) } }, /headline is 41 characters, past the 40/u],
        [{ ...base, compact: { subhead: 'x'.repeat(81) } }, /subhead is 81 characters, past the 80/u],
        [{ ...base, choices: words(['x'.repeat(13), 'Fix first', 'Hold']) }, /button word of choices\[0\].*is 13 characters, past the 12/u],
        [{ ...base, compact: { headline: 'Merge it?\nNow' } }, /headline has a line break/u],
        [{ ...base, choices: words(['Merge', 'Merge', 'Hold']) }, /"Merge" of .* is also the word of/u],
        [{ ...base, choices: words(['Hold', 'Fix first', undefined]) }, /"Hold" of .* is the label of "Hold"/u],
        [{ ...base, choices: words(['', 'Fix first', 'Hold']) }, /button word of choices\[0\].*is empty/u],
      ];
      for (const [request, message] of cases) {
        await expect(check(pane, request)).rejects.toMatchObject({ code: 'ERR_NOTIFY_COMPACT', message: expect.stringMatching(message), next: expect.any(String) });
        await expect(pane.registry.invoke('runpane:notify', [request])).rejects.toMatchObject({ code: 'ERR_NOTIFY_COMPACT' });
      }
      expect(pane.notify.snapshot().items).toEqual([]);
      pane.notify.dispose();
    });

    it("V-F4: warns once each on ids in the headline, a headline that is only the title's start, and a long label with no word", async () => {
      const pane = await startWithSessions();
      const { choices, ...rest } = q13(false);
      const { warnings } = await check(pane, { ...rest, choices, compact: { headline: 'Q-13 Merge desktop launch D (#1848)?', subhead: 'Ships at 4cc924e, see docs/PLAN.md.' } });
      const small = warnings.filter(warning => /headline|subhead|Phone buttons/u.test(warning));
      expect(small).toEqual([
        expect.stringMatching(/^The headline has a Q-number \(Q-13\), a #number \(#1848\)/u),
        expect.stringMatching(/^The subhead has a commit hash \(4cc924e\), a file path \(docs\/PLAN\.md\)/u),
        expect.stringMatching(/^The headline is only the title's first words/u),
        expect.stringMatching(/^Phone buttons take up to 12 characters: "Merge #1848 as is" shows as "Merge as is", "Fix focus, then merge" shows as "Fix focus"/u),
      ]);
      pane.notify.dispose();
    });

    it('V-F5, V-F9: stores the fields with the card, and a card without them as before', async () => {
      const pane = await startWithSessions();
      void pane.registry.invoke('runpane:notify', [q13(true)]);
      void pane.registry.invoke('runpane:notify', [{ ...q13(false), title: 'Q-14 Something else?', caller: { paneId: 'loose', panelId: 'other-panel' } }]);
      await flush();
      const [withText, without] = (await pane.registry.invoke<NotifySharedState>('notify:remote-snapshot', [])).items;
      expect(withText.compact).toEqual({ headline: 'Merge the desktop launch animation?', subhead: 'Checks pass. One small focus issue would ship as known.' });
      expect(withText.choices?.map(choice => choice.short)).toEqual(['Merge', 'Fix first', 'Hold']);
      expect(without).not.toHaveProperty('compact');
      expect(without.choices?.some(choice => 'short' in choice)).toBe(false);
      pane.notify.dispose();
    });

    it("V-F5: a worker's report flags and its status file's needs_you.compact both reach its card", async () => {
      const q7 = FIXTURES['Q-7'];
      const flags = blocked(Date.now());
      flags.report = { ...flags.report!, question: q7.card.title, choices: withAgentText(q7).choices, compact: { headline: q7.agent.headline, subhead: q7.agent.subhead } };
      const fromFile = blocked(Date.now());
      fromFile.id = 'in-2';
      fromFile.panelId = 'worker-panel-2';
      fromFile.report = { ...fromFile.report!, question: q7.card.title, summary: JSON.stringify({ state: 'blocked', needs_you: { compact: { headline: q7.agent.headline, subhead: q7.agent.subhead }, questions: [{ q: 'One more round?', options: [{ label: 'One more round (recommended)', short: 'Fix them' }, { label: 'Accept as is', short: 'Accept' }, 'Re-plan'] }] } }) };
      const pane = await startWithSessions(inboxOf([flags, fromFile]));
      for (const item of pane.notify.snapshot().items) {
        expect(item.compact).toEqual({ headline: 'Fix 3 small launch issues first?', subhead: 'Out of fix rounds. All 3 issues are minor.' });
        expect(item.choices?.map(choice => choice.short)).toEqual(['Fix them', 'Accept', item.id === 'in-1' ? 'Re-plan' : undefined]);
      }
      expect(pane.notify.snapshot().items).toHaveLength(2);
      pane.notify.dispose();
    });

    it("V-F6: an orchestrator's relay with --headline gives the worker's card that headline", async () => {
      const pane = await startWithSessions(inboxOf([blocked(Date.now())]));
      void pane.registry.invoke('runpane:notify', [{ relays: 'in-1', ui: 'ask', title: 'Use the invoice id?', compact: { headline: 'Name invoice PDFs by id?' }, caller: orchestrator }]);
      await flush();
      expect(pane.notify.snapshot().items[0].compact).toEqual({ headline: 'Name invoice PDFs by id?' });
      pane.notify.dispose();
    });

    it('previews and posts the new headline while keeping button words for reworded choices', async () => {
      const pane = await startWithSessions();
      // The person asks back; the asker takes it as a question and updates the card by the reply's id.
      const asked = pane.registry.invoke<NotifyResult>('runpane:notify', [q13(true)]);
      await flush();
      pane.notify.queue.run({ type: 'answer', id: pane.notify.snapshot().items[0].id, answer: { picks: [], text: 'What is the focus issue?' } });
      const reply = await asked;
      if (!('replyId' in reply)) throw new Error(`expected a reply, got ${JSON.stringify(reply)}`);
      await pane.registry.invoke('runpane:notify', [{ took: reply.replyId, tookAs: 'question', caller }]);
      const id = reply.replyId;
      const reworded = await check(pane, { update: id, asked: 'What is the focus issue?', whatChanged: 'Reworded the fix', choices: [{ label: 'Merge #1848 as is', recommended: true }, { label: 'Fix the focus first, then merge', was: 'Fix focus, then merge' }, { label: 'Hold' }], caller });
      expect(reworded.small?.words.map(word => word.text)).toEqual(['Merge', 'Fix first', 'Hold']);
      expect(reworded.warnings.filter(warning => warning.startsWith('The title changed'))).toEqual([]);
      const update = { update: id, asked: 'What is the focus issue?', whatChanged: 'Retitled', title: 'Q-13 Merge after the focus fix?', caller };
      const retitled = await check(pane, update);
      expect(retitled.warnings).toContainEqual(expect.stringContaining('--choices'));
      expect(retitled.small?.headline).toEqual({ text: 'Merge after the focus fix?', from: 'cut' });
      expect((await check(pane, { ...update, compact: { headline: 'Merge now?' } })).small?.headline).toEqual({ text: 'Merge now?', from: 'agent' });
      void pane.registry.invoke('runpane:notify', [{ ...update, choices: [{ label: 'Merge #1848 as is', recommended: true }, { label: 'Fix the focus first, then merge', was: 'Fix focus, then merge' }, { label: 'Hold' }], returnAfterMs: 1 }]);
      await flush();
      expect(pane.notify.snapshot().items[0].compact?.headline).toBeUndefined();
      expect(pane.notify.snapshot().items[0].choices?.map(choice => choice.short)).toEqual(['Merge', 'Fix first', 'Hold']);

      pane.notify.dispose();
    });
  });
});

describe('Approvals related links, through the registered handlers', () => {
  beforeEach(() => vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1'));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('opens a file link as a tab of the Pane shown beside it, as a file page when it is outside that worktree, and a URL as a browser tab', async () => {
    const registry = new PaneCommandRegistry();
    const configManager = new ConfigManager();
    await configManager.initialize();
    await configManager.updateConfig({ notify: { enabled: true } });
    const opened: PaneCommandValue[] = [];
    let pageRefused = false;
    registry.register('runpane:panels:open', async (request: PaneCommandValue) => {
      opened.push(request);
      const { paneId, filePath } = decodeBoundary(request, boundary.object({ paneId: boundary.string, filePath: boundary.optional(boundary.string) }));
      if (paneId === 'session-pane' && filePath) throw new Error('File path must be inside the Pane worktree: /work/api/plan.md');
      if (paneId === 'session-pane' && pageRefused) throw new Error('Pane could not open that page.');
      return { ok: true };
    });
    const worker = { id: 'worker', name: 'api-fix' };
    const notify = registerNotifyHandlers(ipcMain, { configManager, sessionManager: { getSession: (id: string) => id === 'worker' ? worker : undefined }, getMainWindow: () => null }, registry);
    void registry.invoke('runpane:notify', [{
      ui: 'approve', title: 'Ship?', caller: { paneId: 'worker', cwd: '/work/api' },
      links: [{ label: 'Plan', path: 'plan.md' }, { label: 'PR', url: 'https://github.com/org/repo/pull/1' }],
    }]);
    await flush();
    const id = notify.snapshot().items[0].id;
    const planPath = path.resolve('/work/api', 'plan.md');

    await notify.run({ type: 'open-link', id, index: 0, paneId: 'session-pane' });
    await notify.run({ type: 'open-link', id, index: 1, paneId: 'session-pane' });
    expect(opened).toEqual([
      { paneId: 'session-pane', filePath: planPath, placement: 'tab', source: 'user' },
      { paneId: 'session-pane', url: pathToFileURL(planPath).href, title: 'Plan', placement: 'tab', source: 'user' },
      { paneId: 'session-pane', url: 'https://github.com/org/repo/pull/1', placement: 'tab', source: 'user' },
    ]);

    // When the shown Pane can't take it at all, the asking Pane opens it.
    opened.length = 0;
    pageRefused = true;
    await notify.run({ type: 'open-link', id, index: 0, paneId: 'session-pane' });
    expect(opened.map(request => decodeBoundary(request, boundary.object({ paneId: boundary.string })).paneId)).toEqual(['session-pane', 'session-pane', 'worker']);
    await expect(notify.run({ type: 'open-link', id, index: 5, paneId: 'session-pane' })).rejects.toMatchObject({ code: 'ERR_APPROVALS_LINK_GONE' });

    // A phone opens a link the same way, through the remote command, so it gets the same fallback.
    opened.length = 0;
    pageRefused = false;
    await registry.invoke('notify:remote-command', [{ type: 'open-link', id, index: 0, paneId: 'session-pane' }, { device: 'iPhone' }]);
    expect(opened).toEqual([
      { paneId: 'session-pane', filePath: planPath, placement: 'tab', source: 'user' },
      { paneId: 'session-pane', url: pathToFileURL(planPath).href, title: 'Plan', placement: 'tab', source: 'user' },
    ]);
    notify.dispose();
  });
});

describe('A card that links a Pane tab (#1975), through the registered handlers', () => {
  beforeEach(() => vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1'));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  /** One tab on this computer, `signin-tab` in Pane `worker`; `focused` records each tab brought forward. */
  async function startWithTab() {
    const registry = new PaneCommandRegistry();
    const configManager = new ConfigManager();
    await configManager.initialize();
    await configManager.updateConfig({ notify: { enabled: true } });
    const focused: PaneCommandValue[] = [];
    registry.register('runpane:panes:focus', async (request: PaneCommandValue) => { focused.push(request); return { ok: true }; });
    vi.spyOn(panelManager, 'getPanel').mockImplementation(panelId => panelId === 'signin-tab' ? {
      id: panelId, sessionId: 'worker', type: 'browser', title: 'Sign in',
      state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    } : undefined);
    const worker = { id: 'worker', name: 'api-fix' };
    const notify = registerNotifyHandlers(ipcMain, { configManager, sessionManager: { getSession: (id: string) => id === 'worker' ? worker : undefined }, getMainWindow: () => null }, registry);
    const post = (links: PaneCommandValue) => registry.invoke('runpane:notify', [{ ui: 'approve', title: 'Sign in to Stripe?', caller: { paneId: 'worker', cwd: '/work/api' }, links }]);
    return { registry, notify, focused, post };
  }

  it("keeps a tab link with its Pane and a pane:// address, and opens it by bringing that tab forward", async () => {
    const pane = await startWithTab();
    void pane.post([{ label: 'Sign-in tab', panel: 'signin-tab' }, { label: 'Staging tab', panel: 'remote-tab', pane: 'remote-pane' }]);
    await flush();
    const item = pane.notify.snapshot().items[0];
    // The Pane is found from the tab; a tab that isn't on this computer keeps the Pane the asker named.
    expect(item.links).toEqual([
      { label: 'Sign-in tab', panel: 'signin-tab', pane: 'worker', url: 'pane://open?pane=worker&panel=signin-tab' },
      { label: 'Staging tab', panel: 'remote-tab', pane: 'remote-pane', url: 'pane://open?pane=remote-pane&panel=remote-tab' },
    ]);

    // Whichever Pane the card shows beside, the tab opens in its own Pane; a phone's tap does the same.
    await pane.notify.run({ type: 'open-link', id: item.id, index: 0, paneId: 'session-pane' });
    await pane.registry.invoke('notify:remote-command', [{ type: 'open-link', id: item.id, index: 0 }, { device: 'iPhone' }]);
    expect(pane.focused).toEqual([
      { paneId: 'worker', panelId: 'signin-tab', source: 'user' },
      { paneId: 'worker', panelId: 'signin-tab', source: 'user' },
    ]);
    pane.notify.dispose();
  });

  it('refuses a tab link it cannot place, and a pane:// URL, naming the panel kind', async () => {
    const pane = await startWithTab();
    const refused = (links: PaneCommandValue, text: string) => expect(pane.post(links)).rejects.toMatchObject({ code: 'ERR_NOTIFY_INVALID', message: expect.stringContaining(text) });
    await refused([{ label: 'Tab', url: 'pane://open?pane=worker&panel=signin-tab' }], 'link a Pane tab as {"label":…,"panel":"<panel-id>"}');
    await refused([{ label: 'Tab', panel: 'no-such-tab' }], 'is no tab on this computer');
    await refused([{ label: 'Tab', panel: 'signin-tab', pane: 'other-pane' }], 'is a tab of Pane worker, not other-pane');
    await refused([{ label: 'Tab', panel: 'signin tab' }], "must be a tab's panel id");
    await refused([{ label: 'Tab', panel: 'signin-tab', url: 'https://a.example' }], 'exactly one of path, url, approval or panel');
    await refused([{ label: 'Plan', path: 'plan.md', pane: 'worker' }], 'pane only goes with panel');
    expect(pane.notify.snapshot().items).toEqual([]);
    pane.notify.dispose();
  });

  it("reads to an older Pane or phone as a URL link it will not load, so the machine's other cards still arrive", () => {
    // The link shape every Pane before #1975 decodes with: unknown keys are dropped, and no member takes `panel`.
    const older = boundary.union(
      boundary.object({ label: boundary.string, path: boundary.string }),
      boundary.object({ label: boundary.string, url: boundary.string }),
      boundary.object({ label: boundary.string, approval: boundary.string }),
    );
    const link = tabLink('Sign-in tab', 'worker', 'signin-tab', true);
    expect(decodeBoundary(link, older)).toEqual({ label: 'Sign-in tab', url: 'pane://open?pane=worker&panel=signin-tab' });
    // Without the address it would match no shape, and the whole shared state would fail to decode.
    expect(() => decodeBoundary({ label: link.label, panel: link.panel, pane: link.pane }, older)).toThrow();
  });

  it("follows a saved machine's card with a tab link, main action and all", async () => {
    const link = tabLink('Open Sign in', 'remote-pane', 'remote-tab', true);
    const remote = { ...question('q-1', 'Sign in to Stripe?', 1_000), links: [link] };
    const saved = savedMachines({ studio: stateOf('mac-studio', remote) });
    const pane = await startPane();
    followSavedMachines(saved.machines);
    await settle();
    expect(pane.notify.snapshot().items).toMatchObject([{ id: 'studio:q-1', links: [link] }]);
    pane.notify.dispose();
  });
});

describe('tabTakesText', () => {
  it('types only at a live agent prompt, with an agent in the foreground', () => {
    expect(tabTakesText('idle', true)).toBe(true);
    expect(tabTakesText('working', true)).toBe(false);
    expect(tabTakesText(undefined, true)).toBe(false);
    // A shell, a nested shell, ssh or a REPL in the foreground: an agent frame on screen proves nothing.
    expect(tabTakesText('idle', false)).toBe(false);
  });
});

describe('typeIntoLocalTab', () => {
  afterEach(() => vi.restoreAllMocks());

  it('marks what it sends to a chat as sent by Pane', async () => {
    const registry = new PaneCommandRegistry();
    const submit = vi.fn(() => ({ ok: true }));
    registry.register('runpane:panels:submit', submit);
    vi.spyOn(panelManager, 'getPanel').mockReturnValue({
      id: 'tab', sessionId: 'pane', type: 'chat', title: 'Claude',
      state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    });
    vi.spyOn(getChatTabManager(), 'isRemovedAutopilotTab').mockReturnValue(false);
    vi.spyOn(getChatTabManager(), 'agentState').mockReturnValue('idle');
    expect(await typeIntoLocalTab(registry, 'tab', 'news')).toBe('delivered');
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ input: 'news', operationId: expect.stringMatching(/^pane:/) }));
  });

  it.each([
    ['ready', 'delivered'],
    ['waiting', 'busy'],
    ['none', 'unsupported'],
  ] as const)('checks the input box when the foreground is unknown: %s', async (box, outcome) => {
    const registry = new PaneCommandRegistry();
    const submit = vi.fn(() => ({ ok: true }));
    registry.register('runpane:panels:submit', submit);
    vi.spyOn(panelManager, 'getPanel').mockReturnValue({
      id: 'tab', sessionId: 'pane', type: 'terminal', title: 'Pi',
      state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    });
    vi.spyOn(terminalPanelManager, 'getAgentStatus').mockReturnValue('idle');
    vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(undefined);
    vi.spyOn(terminalPanelManager, 'readAgentInputBox').mockReturnValue(box);
    expect(await typeIntoLocalTab(registry, 'tab', 'reply')).toBe(outcome);
    expect(submit).toHaveBeenCalledTimes(outcome === 'delivered' ? 1 : 0);
  });

  it('delivers at a prompt with a background watch, but waits during a turn and checks the foreground agent', async () => {
    const registry = new PaneCommandRegistry();
    const submit = vi.fn(() => ({ ok: true }));
    registry.register('runpane:panels:submit', submit);
    vi.spyOn(panelManager, 'getPanel').mockReturnValue({
      id: 'tab', sessionId: 'pane', type: 'terminal', title: 'Claude',
      state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    });
    vi.spyOn(terminalPanelManager, 'getAgentStatus').mockReturnValue('working');
    const rests = vi.spyOn(terminalPanelManager, 'restsWithBackgroundWork').mockReturnValue(false);
    const foreground = vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(true);
    const screen = vi.spyOn(terminalPanelManager, 'getTerminalSnapshot');
    const prompt = (draft: string) => screen.mockReturnValue({
      initialized: true, scrollbackBuffer: '', alternateScreenBuffer: '', isAlternateScreen: true,
      agentType: 'claude', activityStatus: 'active', lastActivityTime: '',
      screenText: `────\n❯ ${draft}\n────\n  1 shell · ↓ to manage`,
    });
    const send = () => typeIntoLocalTab(registry, 'tab', 'reply');

    expect(await send()).toBe('busy');
    expect(foreground).not.toHaveBeenCalled();
    rests.mockReturnValue(true);
    prompt('');
    foreground.mockResolvedValueOnce(false);
    expect(await send()).toBe('busy');
    prompt('unsent');
    expect(await send()).toBe('busy');
    expect(submit).not.toHaveBeenCalled();
    prompt('');
    expect(await send()).toBe('delivered');
    expect(submit).toHaveBeenCalledTimes(1);
    // At rest, a paste marker may stand for this very text from an earlier try: nothing is typed after it.
    vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('idle');
    prompt('[Pasted text #1 +3 lines]');
    expect(await send()).toBe('busy');
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
