import { generateKeyPairSync } from 'crypto';
import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig, normalizeRemoteDaemonConfig, type RemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import type { NotifyItem } from '../../../shared/types/notify';
import type { IpcMain } from 'electron';
import type { AppConfig } from '../types/config';
import { registerPanelHandlers } from '../ipc/panels';
import type { AppServices } from '../ipc/types';
import type { ConfigManager } from '../services/configManager';
import { MachineConnections } from '../services/machineConnections';
import { NotifyService } from '../services/notify/notifyService';
import { PersonActivity } from '../services/personActivity';
import { tokenAccess } from '../../../shared/types/accessLevel';
import { hashDeviceToken } from './auth';
import { RemotePaneClient } from './client/remotePaneClient';
import { PaneCommandRegistry } from './commandRegistry';
import { PaneRemoteHttpApiServer } from './httpApiServer';
import { MobilePushSender, HELD_RETRY_MS, STABLE_IDLE_MS, type MobilePushRegistrationRequest, type MobilePushSenderOptions } from './mobilePushSender';
import { connectedComputers, PersonPresence, personPresence } from './personPresence';

const privateKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const phone: MobilePushRegistrationRequest = { platform: 'ios', token: 'token', installationId: 'install-1', hostProfileId: 'profile-1' };

/** The JSON file a real host keeps, so a second host on the same store is a restart. */
class ConfigStub {
  constructor(public remoteDaemon: RemoteDaemonConfig) {}
  getConfig() { return { remoteDaemon: this.remoteDaemon, apns: { teamId: 'TEAM', keyId: 'KEY', privateKey, topic: 'com.example.pane', environment: 'production' as const } }; }
  async updateConfigWith(update: (current: { remoteDaemon?: RemoteDaemonConfig }) => { remoteDaemon: RemoteDaemonConfig }) {
    this.remoteDaemon = normalizeRemoteDaemonConfig(JSON.parse(JSON.stringify(update(this.getConfig()).remoteDaemon)));
    return { remoteDaemon: this.remoteDaemon };
  }
}

function hostConfig(): RemoteDaemonConfig {
  const config = createDefaultRemoteDaemonConfig();
  config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2027-01-01T00:00:00.000Z' }];
  return config;
}

async function host(presence: PersonPresence, options: MobilePushSenderOptions = {}, store = new ConfigStub(hostConfig()), registration: Partial<MobilePushRegistrationRequest> = {}) {
  const provider = { status: 200 };
  const alerts: Array<{ title?: unknown; subtitle?: unknown; body?: unknown }> = [];
  const silent: unknown[] = [];
  const sender = new MobilePushSender(store, {
    apns: async ({ payload, pushType }) => {
      if (pushType === 'background') silent.push(payload);
      else if (provider.status === 200) {
        // SAFETY: every visible push the sender builds has aps.alert.
        const { alert } = payload.aps as { alert: (typeof alerts)[number] };
        alerts.push(alert);
      }
      return { status: provider.status, body: '' };
    },
    fcm: async () => ({ status: 200, body: '' }),
  }, { presence, resolveSubject: paneId => ({ title: paneId, groupPaneId: paneId }), ...options });
  await sender.register('client-1', { ...phone, ...registration });
  const status = (pane: string, state: 'blocked' | 'working' | 'idle', workedVisibly = false) => sender.observeStatus({ sessionId: pane, panelId: `${pane}-tab`, state, reason: null, agentType: 'claude', workedVisibly });
  const finish = async (pane: string) => {
    sender.arm(`${pane}-tab`);
    await status(pane, 'working');
    await status(pane, 'idle', true);
    await vi.advanceTimersByTimeAsync(STABLE_IDLE_MS);
  };
  return { sender, store, provider, alerts, silent, status, finish, bodies: () => alerts.map(alert => alert.body) };
}

const question = (id: string, extra: Partial<NotifyItem> = {}): NotifyItem => ({ id, ui: 'approve', title: `Ship ${id}?`, state: 'waiting', createdAt: 0, source: { name: 'billing', agent: 'Claude', paneId: 'billing', panelId: 'billing-tab' }, ...extra });

describe('phone alerts while the person is active', () => {
  let person: PersonPresence;
  const active = () => person.set('this-computer', 3_600_000);
  const leave = async () => { person.set('this-computer', 0); await vi.advanceTimersByTimeAsync(0); };

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-01T09:00:00Z') });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    person = new PersonPresence();
    active();
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('sends nothing for a blocked tab, a finish or an approval, then one alert that says how many', async () => {
    const { sender, alerts, status, finish } = await host(person);
    await status('api', 'blocked');
    await finish('web');
    await sender.observeQuestion({ item: question('q-1'), open: true });
    await status('docs', 'blocked');
    expect(alerts).toEqual([]);

    await leave();
    expect(alerts).toEqual([{ title: '4 things need you', body: 'api is blocked\nweb needs your attention\nShip q-1?\nand 1 more' }]);

    // Reading without touching the mouse flaps between active and away: nothing goes twice.
    active();
    await leave();
    expect(alerts).toHaveLength(1);
  });

  it('sends right away when the person is already away', async () => {
    const { sender, alerts, status } = await host(person);
    await leave();
    await status('api', 'blocked');
    await sender.observeQuestion({ item: question('q-1'), open: true });
    expect(alerts.map(alert => alert.title)).toEqual(['api', 'Ship q-1?']);
  });

  it('sends a single held alert as it would have been, with its buttons\' question', async () => {
    const { sender, alerts } = await host(person);
    let sent = 0;
    let now: NotifyItem | undefined = question('q-1');
    await sender.observeQuestion({ item: now, open: true, current: () => now, sent: () => { sent += 1; } });
    // The asker rewrote it meanwhile.
    now = question('q-1', { title: 'Ship it on Friday?', version: 2 });
    expect(sent).toBe(0);
    await leave();
    expect(alerts).toEqual([{ title: 'Ship it on Friday?', subtitle: 'billing' }]);
    expect(sent).toBe(1);
  });

  it('drops what was answered, moved on, typed to, opened or closed before the person left', async () => {
    const closed = new Set<string>();
    const { sender, alerts, silent, status, finish } = await host(person, { tabAlive: paneId => !closed.has(paneId) });
    await sender.observeQuestion({ item: question('q-1'), open: true });
    await sender.observeQuestion({ item: question('q-1', { state: 'answered' }), open: false });
    await status('api', 'blocked');
    await status('api', 'working');
    await finish('typed');
    sender.observeInput('typed-tab', 'next\r');
    await finish('opened');
    sender.seen(event => event.sessionId === 'opened');
    await finish('closed');
    closed.add('closed');
    await leave();
    expect(alerts).toEqual([]);
    // No alert went out, so there is none to take back either.
    expect(silent).toEqual([]);
  });

  it('alerts for a finish in a tab hidden behind another, whose mounted terminal reports itself on screen', async () => {
    const { store, bodies, finish } = await host(person);
    const registry = new PaneCommandRegistry();
    // SAFETY: registering the panel commands reads only `handle`, and terminal:setVisibility only the ConfigManager.
    const partial = <Contract>(value: Partial<Contract>) => value as Contract;
    registerPanelHandlers(partial<IpcMain>({ handle: () => {} }), partial<AppServices>({ configManager: partial<ConfigManager>({ getConfig: () => store.getConfig() }) }), registry);
    await finish('web');
    const seen = vi.spyOn(MobilePushSender.prototype, 'seen');
    await registry.invoke('terminal:setVisibility', ['web-tab', true]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(seen).not.toHaveBeenCalled();
    await leave();
    expect(bodies()).toEqual(['web needs your attention']);
    await registry.invoke('terminal:setVisibility', ['web-tab', false]);
  });

  it('sends one alert for a tab\'s prompt that is also a question', async () => {
    const { sender, alerts, status } = await host(person);
    await status('billing', 'blocked');
    await sender.observeQuestion({ item: question('q-1', { agentPrompt: { yes: 'Yes', no: 'No' } }), open: true });
    await leave();
    expect(alerts.map(alert => alert.title)).toEqual(['Ship q-1?']);

    await status('billing', 'working');
    await status('billing', 'blocked');
    expect(alerts).toHaveLength(1);
  });

  it('alerts a phone with the switch off at once, and only once', async () => {
    const { sender, alerts, status } = await host(person, {}, undefined, { onlyWhenAway: false });
    expect(sender.getStatus('client-1', 'ios', 'install-1').onlyWhenAway).toBe(false);
    await status('api', 'blocked');
    await sender.observeQuestion({ item: question('q-1'), open: true });
    expect(alerts).toHaveLength(2);
    await leave();
    expect(alerts).toHaveLength(2);
  });

  it('is on for a phone app that has no such switch', async () => {
    const { sender } = await host(person);
    expect(sender.getStatus('client-1', 'ios', 'install-1').onlyWhenAway).toBe(true);
  });

  it('keeps alerts the provider would not take for the next time the person leaves', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { bodies, provider, status } = await host(person);
    await status('api', 'blocked');
    provider.status = 500;
    await leave();
    provider.status = 200;
    active();
    await leave();
    expect(bodies()).toEqual(['api is blocked']);
  });

  it('tries failed alerts again while the person is still away, then stops', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { alerts, bodies, provider, status, sender } = await host(person);
    await status('api', 'blocked');
    provider.status = 500;
    await leave();
    await vi.advanceTimersByTimeAsync(HELD_RETRY_MS[0] - 1);
    provider.status = 200;
    expect(alerts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(bodies()).toEqual(['api is blocked']);

    active();
    await sender.observeQuestion({ item: question('q-1'), open: true });
    provider.status = 500;
    await leave();
    await vi.advanceTimersByTimeAsync(HELD_RETRY_MS.reduce((sum, ms) => sum + ms, 0) + 1_000);
    provider.status = 200;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(alerts).toHaveLength(1);
  });

  it('still alerts for a held finish and a held blocked tab after a restart', async () => {
    const before = await host(person);
    await before.finish('web');
    await before.status('api', 'blocked');

    person = new PersonPresence();
    active();
    const after = await host(person, {}, before.store);
    await after.status('api', 'blocked');
    await leave();
    expect(after.bodies()).toEqual(['web needs your attention\napi is blocked']);
    expect(before.store.remoteDaemon.host.mobilePush.heldFinished).toEqual({});
  });

  it('wakes a phone\'s widgets while its alerts wait', async () => {
    const { silent, status } = await host(person, {}, undefined, { widgets: true });
    await status('api', 'blocked');
    expect(silent).toHaveLength(1);
  });

  it('holds an approval from the queue, keeps a worker\'s question back for its 10 minutes, and marks only what went out', async () => {
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    const { sender, alerts } = await host(person);
    class FakeConfigManager extends EventEmitter { getConfig(): AppConfig { return { machineId: 'mini' }; } }
    const service = new NotifyService({
      // SAFETY: NotifyService reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: new FakeConfigManager() as ConfigManager,
      getMainWindow: () => null, findPane: () => undefined, rendererArguments: () => [], headless: true, machine: 'mini',
      publish: () => {}, sendToMachine: async () => {}, refreshMachine: async () => {},
      onQuestion: event => { void sender.observeQuestion(event); },
    });
    const source = { name: 'billing', agent: 'Claude', paneId: 'p1', panelId: 't1' };
    void service.queue.ask({ question: { ui: 'ask', title: 'Ship it?' }, source });
    service.queue.addWorkerQuestion({ id: 'w-1', question: 'Which port?', source: { ...source, panelId: 't2' }, at: Date.now() });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(alerts).toEqual([]);
    const pushed = () => service.queue.sharedState().items.filter(item => item.pushed).map(item => item.title);
    expect(pushed()).toEqual([]);

    await leave();
    expect(alerts.map(alert => alert.title)).toEqual(['Ship it?']);
    expect(pushed()).toEqual(['Ship it?']);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(alerts).toHaveLength(2);
    service.dispose();
    vi.unstubAllEnvs();
  });
});

describe('two connected computers', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    for (const key of ['computer:book-install', 'saved:desk']) personPresence.set(key, 0);
    vi.restoreAllMocks();
  });

  /** A computer nobody sits at that runs the agents, and the person's own, connected to it as a real client. */
  async function pair(token = 'secret-token') {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const store = new ConfigStub(hostConfig());
    store.remoteDaemon.host.config = { ...store.remoteDaemon.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
    const access = tokenAccess(token);
    store.remoteDaemon.host.clients.push({ id: 'book', label: 'Book', tokenHash: hashDeviceToken(token, access), createdAt: '2027-01-01T00:00:00.000Z', ...(access && { access }) });
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), store);
    await server.start();
    cleanups.push(() => server.stop());
    const mini = await host(personPresence, {}, store);

    const address = server.getAddress();
    const saved = normalizeRemoteDaemonConfig({
      ...createDefaultRemoteDaemonConfig(),
      client: { mode: 'local', activeProfileId: null, profiles: [{ id: 'mini', label: 'Mini', baseUrl: `http://${address?.host}:${address?.port}/`, token, transport: 'http+sse' }] },
    });
    class FakeConfigManager extends EventEmitter { getConfig(): AppConfig { return { machineId: 'book-install', remoteDaemon: saved }; } }
    const machines = new MachineConnections({
      // SAFETY: MachineConnections reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: new FakeConfigManager() as ConfigManager,
      invokeLocal: async () => null,
      createClient: (profile, options) => new RemotePaneClient(profile, options),
    });
    cleanups.push(() => machines.stop());
    const book = { idle: 1 };
    const activity = new PersonActivity({ idleSeconds: () => book.idle, presence: new PersonPresence(), computers: () => machines.toldOfActivity() });
    cleanups.push(() => activity.quit());
    machines.subscribe(event => { if (event.type === 'machines') activity.check(); });
    machines.start();
    await vi.waitFor(() => expect(machines.machineState('mini')?.status).toBe('online'), { timeout: 5_000 });
    return { mini, machines, activity, book };
  }

  it.each([
    ['goes idle', async ({ book, activity }: Awaited<ReturnType<typeof pair>>) => { book.idle = 31; activity.check(); }],
    ['locks', async ({ book, activity }: Awaited<ReturnType<typeof pair>>) => { book.idle = Infinity; activity.check(); }],
    ['disconnects', async ({ machines }: Awaited<ReturnType<typeof pair>>) => { await machines.stop(); }],
  ])('activity on one holds the other\'s alert, which goes once that one %s', async (_name, leave) => {
    const both = await pair();
    await vi.waitFor(() => expect(personPresence.isActive()).toBe(true));
    await both.mini.status('api', 'blocked');
    expect(both.mini.bodies()).toEqual([]);

    await leave(both);
    await vi.waitFor(() => expect(both.mini.bodies()).toEqual(['api is blocked']), { timeout: 8_000 });
  }, 20_000);

  it('a computer paired Read only holds nothing back', async () => {
    const { mini } = await pair('pane_read_book');
    await new Promise(resolve => setTimeout(resolve, 200));
    await mini.status('api', 'blocked');
    expect(mini.bodies()).toEqual(['api is blocked']);
  }, 20_000);

  it.each([[undefined, true], [false, false]])('activity on the computer this one saved holds this one\'s alert (This is my computer: %s)', async (mineOverride, holds) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    // The person is at the desk, which saved nothing. The computer running the agents saved the desk.
    const deskStore = new ConfigStub(hostConfig());
    deskStore.remoteDaemon.host.config = { ...deskStore.remoteDaemon.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
    deskStore.remoteDaemon.host.clients = [{ id: 'mini', label: 'Mini', tokenHash: hashDeviceToken('secret-token'), createdAt: '2027-01-01T00:00:00.000Z' }];
    const desk = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), deskStore);
    await desk.start();
    cleanups.push(() => desk.stop());
    const seat = { idle: 1 };
    const activity = new PersonActivity({ idleSeconds: () => seat.idle, presence: new PersonPresence(), computers: () => connectedComputers.list() });
    cleanups.push(connectedComputers.onArrive(() => activity.check()), () => activity.quit());

    const address = desk.getAddress();
    const saved = normalizeRemoteDaemonConfig({
      ...createDefaultRemoteDaemonConfig(),
      client: { mode: 'local', activeProfileId: null, profiles: [{ id: 'desk', label: 'Desk', baseUrl: `http://${address?.host}:${address?.port}/`, token: 'secret-token', transport: 'http+sse' }] },
    });
    if (mineOverride !== undefined) saved.client.computers[0].mineOverride = mineOverride;
    class FakeConfigManager extends EventEmitter { getConfig(): AppConfig { return { machineId: 'mini-install', remoteDaemon: saved }; } }
    const machines = new MachineConnections({
      // SAFETY: MachineConnections reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: new FakeConfigManager() as ConfigManager,
      invokeLocal: async () => null,
      createClient: (profile, options) => new RemotePaneClient(profile, options),
    });
    cleanups.push(() => machines.stop());
    machines.start();
    await vi.waitFor(() => expect(machines.machineState('desk')?.status).toBe('online'), { timeout: 5_000 });
    const mini = await host(personPresence);
    if (holds) await vi.waitFor(() => expect(personPresence.isActive()).toBe(true));
    else await new Promise(resolve => setTimeout(resolve, 200));
    await mini.status('api', 'blocked');
    expect(mini.bodies()).toEqual(holds ? [] : ['api is blocked']);

    seat.idle = 31;
    activity.check();
    await vi.waitFor(() => expect(mini.bodies()).toEqual(['api is blocked']));
  }, 20_000);
});
