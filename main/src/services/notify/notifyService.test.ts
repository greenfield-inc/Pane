import { EventEmitter } from 'events';
import { app, BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigManager } from '../configManager';
import type { AppConfig } from '../../types/config';
import { NotifyService } from './notifyService';
import { NotifyQueue } from './notifyQueue';
import { PaneError } from '../../../../shared/paneError';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyAgentState } from '../../../../shared/types/notify';
import Database from 'better-sqlite3-multiple-ciphers';
import type { TerminalAgentReport } from '../../../../shared/types/panels';
import type { RunpaneInboxItem } from '../../../../shared/types/runpaneOrchestration';
import { TodoService } from '../todos/todoService';
import { FakeHost } from '../todos/todoTestHost';
import { TodoStore } from '../todos/todoStore';
import { activeTodoService } from '../todos/todosFeature';

describe('NotifyService in-use poll', () => {
  const publish = vi.fn();
  const onQuestion = vi.fn();
  let idleSeconds: number;
  let reads: number;
  let service: NotifyService;
  let config: AppConfig;
  let configManager: EventEmitter;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    // Away when Pane starts: the start-up sweep reads that.
    idleSeconds = 600;
    reads = 0;
    config = { machineId: 'mini' };
    class FakeConfigManager extends EventEmitter {
      getConfig(): AppConfig { return config; }
    }
    configManager = new FakeConfigManager();
    service = new NotifyService({
      // SAFETY: NotifyService reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: configManager as ConfigManager,
      getMainWindow: () => null,
      findPane: () => undefined,
      rendererArguments: () => [],
      headless: true,
      machine: 'mini',
      publish: publish.mockReset(),
      onQuestion: onQuestion.mockReset(),
      sendToMachine: async () => {},
      refreshMachine: async () => {},
      idleSeconds: () => { reads += 1; return idleSeconds; },
    });
    service.queue.setPaneFocused(true);
  });

  afterEach(() => {
    service.dispose();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('stops listening to config changes when disposed', () => {
    expect(configManager.listenerCount('config-updated')).toBe(1);
    service.dispose();
    expect(configManager.listenerCount('config-updated')).toBe(0);
  });

  it('starts fresh phone alerts for a card that left this machine and came back', async () => {
    const queue = service.queue;
    void queue.ask({ question: { ui: 'approve', title: 'Ready?' }, source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId: 'one' } });
    await vi.advanceTimersByTimeAsync(1100);
    const [id] = queue.snapshot().queue;
    const revision = { asked: 'When?', whatChanged: 'Added timing', context: 'Tomorrow' };
    const now = Date.now();
    void queue.update({ panelId: 'one' }, id, revision);
    await vi.advanceTimersByTimeAsync(10);
    const { carried } = queue.takeForMove('move', [id], 'studio');
    await vi.advanceTimersByTimeAsync(10);
    onQuestion.mockClear();
    queue.takeIn([{ ...carried[0], pushed: false, readyAgain: undefined, createdAt: now }]);
    await vi.advanceTimersByTimeAsync(10);
    vi.setSystemTime(now);
    void queue.update({ panelId: 'one' }, id, revision);
    await vi.advanceTimersByTimeAsync(10);
    queue.run({ type: 'answer', id, answer: { approved: true }, version: 3 });
    await vi.advanceTimersByTimeAsync(10);
    // It rings, its new version rings again, and the answer takes the alert back.
    expect(onQuestion.mock.calls.map(([event]) => event.open)).toEqual([true, true, false]);
  });

  it('cancels only the answered phone alert even if sharing the answer fails', async () => {
    for (const panelId of ['one', 'two']) {
      void service.queue.ask({ question: { ui: 'approve', title: panelId }, source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId } });
    }
    await vi.advanceTimersByTimeAsync(10);
    const [id] = service.queue.snapshot().queue;
    onQuestion.mockClear();
    publish.mockImplementationOnce(() => { throw new Error('offline'); });
    service.queue.run({ type: 'answer', id, answer: { approved: true } });
    await vi.advanceTimersByTimeAsync(1100);
    expect(onQuestion.mock.calls.map(([event]) => [event.item.id, event.open])).toEqual([[id, false]]);
  });

  it('does not read whether the computer is in use while nothing waits', async () => {
    reads = 0;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(reads).toBe(0);
  });

  it('redraws within 5 seconds when the person leaves after a question arrives, though they came back unpolled', async () => {
    idleSeconds = 0;
    await vi.advanceTimersByTimeAsync(30_000);
    void service.queue.ask({ question: { ui: 'ask', title: 'Ship it?' }, source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId: 't1' } });
    expect(service.queue.snapshot().stripSurface).toBe('pane');

    const changes = vi.fn();
    service.queue.on('change', changes);
    idleSeconds = 600;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(changes).toHaveBeenCalled();
    expect(service.queue.snapshot().stripSurface).toBeNull();
  });

  it('reads in use again when Approvals come back on with a saved question', async () => {
    idleSeconds = 0;
    // Asked an hour ago, so it is past its quiet grace and on the strip.
    service.queue.addWorkerQuestion({ id: 'q1', question: 'Ship it?', source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId: 't1' }, at: Date.now() - 3_600_000 });
    const setApprovals = (enabled: boolean) => {
      config = { ...config, notify: { ...config.notify, enabled } };
      configManager.emit('config-updated', config);
    };
    setApprovals(false);
    await vi.advanceTimersByTimeAsync(10_000);
    setApprovals(true);
    reads = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toBeGreaterThanOrEqual(2);
  });
});

describe('NotifyService answering another machine\'s question when the reply is lost', () => {
  let host: NotifyQueue;
  let service: NotifyService;
  let lands: boolean;
  let sends: number;
  let key: string;
  /** The code a send fails with. */
  let failure: string;
  let refreshes: number;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    lands = true;
    sends = 0;
    failure = 'ERR_REMOTE_DELIVERY_UNKNOWN';
    refreshes = 0;
    host = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: false, shortcutRegistered: () => true, instructionFiles: () => [], machine: 'mac-studio' });
    class FakeConfigManager extends EventEmitter {
      getConfig(): AppConfig { return { machineId: 'laptop' }; }
    }
    const readStudio = () => service.queue.setRemote('studio', { machine: 'mac-studio', online: true, state: host.sharedState() });
    service = new NotifyService({
      // SAFETY: NotifyService reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: new FakeConfigManager() as ConfigManager,
      getMainWindow: () => null,
      findPane: () => undefined,
      rendererArguments: () => [],
      headless: true,
      machine: 'laptop',
      publish: () => {},
      sendToMachine: async (_machineId, command) => {
        sends += 1;
        if (lands && command.type !== 'open-link') await host.runRemote(command, 'laptop', null);
        throw new PaneError(failure, 'Delivery unknown: the remote response was interrupted.', 'Check the destination before trying again.');
      },
      refreshMachine: async () => { refreshes += 1; readStudio(); },
    });
    void host.ask({ question: { ui: 'approve', title: 'Apply migration 0042 to staging?' }, source: { paneId: 'p1', panelId: 't1', name: 'billing', agent: 'Claude' } });
    readStudio();
    key = `studio:${host.snapshot().queue[0]}`;
  });

  afterEach(() => {
    service.dispose();
    host.dispose();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  const card = () => service.snapshot().items.find(item => item.id === key);

  it('keeps the card as sent from here when the machine took the answer', async () => {
    await service.run({ type: 'answer', id: key, answer: { approved: true } });
    // "Sent to mac-studio", with Undo: no other device is named as the one that answered.
    expect(card()).toMatchObject({ state: 'sent' });
    expect(card()?.answeredOn).toBeUndefined();
  });

  it('leaves the card waiting and answerable when the machine never got the answer', async () => {
    lands = false;
    await expect(service.run({ type: 'answer', id: key, answer: { approved: true } })).rejects.toMatchObject({ code: 'ERR_REMOTE_DELIVERY_UNKNOWN' });
    expect(card()).toMatchObject({ state: 'waiting' });
    await expect(service.run({ type: 'answer', id: key, answer: { approved: true } })).rejects.toMatchObject({ code: 'ERR_REMOTE_DELIVERY_UNKNOWN' });
    expect(sends).toBe(2);
  });

  it('takes an Undo as done when the machine took it and only its reply was lost', async () => {
    await service.run({ type: 'answer', id: key, answer: { approved: true } });
    await service.run({ type: 'undo', id: key });
    expect(card()).toMatchObject({ state: 'waiting' });
  });

  it('says so when an Undo never reached the machine, and leaves the card sent', async () => {
    await service.run({ type: 'answer', id: key, answer: { approved: true } });
    lands = false;
    await expect(service.run({ type: 'undo', id: key })).rejects.toMatchObject({ code: 'ERR_REMOTE_DELIVERY_UNKNOWN' });
    expect(card()).toMatchObject({ state: 'sent' });
  });

  it('says the machine went offline when the link drops under an Undo, after reading the machine once', async () => {
    await service.run({ type: 'answer', id: key, answer: { approved: true } });
    lands = false;
    failure = 'ERR_REMOTE_TRANSPORT';
    refreshes = 0;
    await expect(service.run({ type: 'undo', id: key })).rejects.toMatchObject({ code: 'ERR_APPROVALS_MACHINE_OFFLINE' });
    expect(card()).toMatchObject({ state: 'sent' });
    expect(refreshes).toBe(1);
  });

  it('says so when an Undo is pressed for a machine that went offline', async () => {
    await service.run({ type: 'answer', id: key, answer: { approved: true } });
    service.queue.setRemote('studio', { machine: 'mac-studio', online: false, state: host.sharedState() });
    await expect(service.run({ type: 'undo', id: key })).rejects.toMatchObject({ code: 'ERR_APPROVALS_MACHINE_OFFLINE' });
    expect(sends).toBe(1);
  });
});

describe('NotifyService in the background', () => {
  let dictate = false;
  it('sends one system notification per question, whose click opens it in Approvals, and counts what waits on the app badge', async () => {
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    const navigated = vi.fn();
    // The main window, with only what navigating uses.
    const window: BrowserWindow = Object.assign(Object.create(BrowserWindow.prototype), { isDestroyed: () => false, isMinimized: () => false, restore: () => {}, show: () => {}, showInactive: () => {}, focus: () => {}, webContents: { send: navigated } });
    class FakeConfigManager extends EventEmitter {
      getConfig(): AppConfig { return { machineId: 'mini' }; }
    }
    const alerts: Array<{ title: string; body: string; click: () => void }> = [];
    const service = new NotifyService({
      // SAFETY: NotifyService reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: new FakeConfigManager() as ConfigManager,
      getMainWindow: () => window,
      findPane: () => undefined,
      rendererArguments: () => [],
      headless: false,
      machine: 'mini',
      publish: () => {},
      sendToMachine: async () => {},
      refreshMachine: async () => {},
      alert: (title, body, click) => { alerts.push({ title, body, click }); },
      dictateShowsTabs: () => dictate,
      isChatTab: (panelId) => panelId === 'chat-1',
    });
    const settle = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));
    try {
      void service.queue.ask({ question: { ui: 'ask', title: 'Ship it?' }, source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId: 't1' } });
      await settle();
      service.queue.setActiveMachine('devbox');
      await settle();
      expect(alerts.map(({ title, body }) => [title, body])).toEqual([['feature needs your answer', 'Ship it?']]);
      expect(app.setBadgeCount).toHaveBeenLastCalledWith(1);

      const id = service.queue.snapshot().queue[0];
      alerts[0].click();
      expect(navigated).toHaveBeenCalledWith('notify:navigate', { approval: id });

      service.queue.run({ type: 'close', id });
      await settle();
      expect(app.setBadgeCount).toHaveBeenLastCalledWith(0);

      // While Dictate shows this computer's blocked tabs, a tab's prompt is left to it; anything else still notifies.
      dictate = true;
      service.queue.setActiveMachine('local');
      void service.queue.ask({ question: { ui: 'options', title: 'Run npm test?', choices: [{ label: 'Yes' }, { label: 'No' }], agentPrompt: { yes: 'Yes', no: 'No' } }, source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId: 't1' } });
      void service.queue.ask({ question: { ui: 'ask', title: 'Which colour?' }, source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId: 'chat-1' } });
      void service.queue.ask({ question: { ui: 'ask', title: 'Deploy now?' }, source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId: 't2' } });
      await settle();
      expect(alerts.slice(1).map(({ title, body }) => [title, body])).toEqual([['feature needs your answer', 'Deploy now?']]);
    } finally {
      service.dispose();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });
});

describe('an approval that waits on its agent', () => {
  it.each([['after its first alert', true], ['whose first alert never went out', false]])('leaves the badge and the phone, and comes back with an alert for trouble, once, and none for a comment only read (%s)', async (_when, sentFirst) => {
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    class FakeConfigManager extends EventEmitter {
      getConfig(): AppConfig { return { machineId: 'mini' }; }
    }
    const alerts: string[] = [];
    const pushes: boolean[] = [];
    let state: NotifyAgentState = 'working';
    const service = new NotifyService({
      // SAFETY: NotifyService reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: new FakeConfigManager() as ConfigManager,
      getMainWindow: () => null,
      findPane: () => undefined,
      rendererArguments: () => [],
      headless: false,
      machine: 'mini',
      publish: () => {},
      sendToMachine: async () => {},
      refreshMachine: async () => {},
      alert: (title) => { alerts.push(title); },
      agentState: async () => state,
      onQuestion: ({ open, sent }) => { pushes.push(open); if (sentFirst) sent?.(); },
    });
    const { queue } = service;
    const settle = () => new Promise(resolve => setTimeout(resolve, 20));
    const badge = () => vi.mocked(app.setBadgeCount).mock.lastCall?.[0];
    const now = async (next: NotifyAgentState) => { state = next; queue.noteAgent('c1', next); await settle(); };
    const comment = async (text: string) => { queue.run({ type: 'comment', id: 'c1', text, version: 1 }); await settle(); };
    try {
      void queue.ask({ id: 'c1', question: { ui: 'options', title: 'Q-20: Which page?', choices: [{ label: 'Grid' }, { label: 'List' }] }, source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId: 't1' } });
      await settle();
      expect([badge(), pushes, alerts.length]).toEqual([1, [true], 1]);
      await comment('Does it fit?');
      expect([badge(), pushes, alerts.length]).toEqual([0, [true, false], 1]);
      await now('limit');
      expect([badge(), pushes]).toEqual([1, [true, false, true]]);
      expect(alerts[1]).toBe('Claude is at its usage limit');
      // The same words in and out of trouble again: counted, and no second alert.
      await now('working');
      await now('prompt');
      expect([badge(), alerts.length]).toEqual([1, 2]);

      await now('working');
      const before = pushes.filter(Boolean).length;
      vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      await now('idle');
      vi.mocked(Date.now).mockReturnValue(Date.now() + 21_000);
      await now('idle');
      expect(queue.snapshot().items[0].talk?.[0].ended).toBe('silent');
      expect([badge(), alerts.length, pushes.filter(Boolean).length]).toEqual([1, 2, before]);
    } finally {
      service.dispose();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });
});

describe('NotifyService main window', () => {
  let service: NotifyService | undefined;
  afterEach(() => {
    service?.dispose();
    vi.unstubAllEnvs();
  });

  function withSetting(openLinksIn: 'pane' | 'system', publish?: () => void) {
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    const navigated = vi.fn();
    const opened = vi.fn(async () => undefined);
    // The main window, with only what navigating uses.
    const window: BrowserWindow = Object.assign(Object.create(BrowserWindow.prototype), { setOverlayIcon: () => {}, isDestroyed: () => false, isMinimized: () => false, restore: () => {}, show: () => {}, showInactive: () => {}, focus: () => {}, webContents: { send: navigated } });
    class FakeConfigManager extends EventEmitter {
      getConfig(): AppConfig { return { machineId: 'mini' }; }
    }
    service = new NotifyService({
      // SAFETY: NotifyService reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: new FakeConfigManager() as ConfigManager,
      getMainWindow: () => window,
      findPane: () => undefined,
      rendererArguments: () => [],
      headless: !publish,
      machine: 'mini',
      publish: publish ?? (() => {}),
      sendToMachine: async () => {},
      refreshMachine: async () => {},
      linksOpenIn: () => openLinksIn,
      openExternal: opened,
    });
    void service.queue.ask({ question: { ui: 'info', title: 'Preview is up' }, source: { name: 'feature', agent: 'Claude', paneId: 'p1', panelId: 't1' } });
    const id = service.queue.snapshot().items[0]?.id ?? '';
    return { service, id, navigated, opened };
  }

  it('delivers the local snapshot and retries identical shared state after a publish failure', async () => {
    const publish = vi.fn().mockImplementationOnce(() => { throw new Error('offline'); });
    const { service, navigated } = withSetting('pane', publish);
    await new Promise(resolve => setImmediate(resolve));
    expect(navigated).toHaveBeenCalledWith('notify:snapshot', expect.objectContaining({ items: [expect.anything()] }));
    expect(publish).toHaveBeenCalledTimes(1);

    service.queue.setActiveMachine('devbox');
    await new Promise(resolve => setImmediate(resolve));
    expect(publish).toHaveBeenCalledTimes(2);
    service.queue.setActiveMachine('local');
    await new Promise(resolve => setImmediate(resolve));
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('opens a card\'s link beside its Pane in the main window, raised', async () => {
    const { service, id, navigated, opened } = withSetting('pane');
    await service.run({ type: 'open-url', id, url: 'https://example.com/preview' });
    expect(navigated).toHaveBeenCalledWith('notify:navigate', { link: 'https://example.com/preview', paneId: 'p1' });
    expect(opened).not.toHaveBeenCalled();
  });

  it('opens a card\'s link in the system browser when Settings > Links says so', async () => {
    const { service, id, navigated, opened } = withSetting('system');
    await service.run({ type: 'open-url', id, url: 'https://example.com/preview' });
    expect(opened).toHaveBeenCalledWith('https://example.com/preview');
    expect(navigated).not.toHaveBeenCalled();
  });
});

describe('NotifyService: a remote member\'s --todo (T-51, D-1 C, D-4)', () => {
  let service: NotifyService | undefined;
  const dbs: Database.Database[] = [];
  afterEach(() => {
    service?.dispose();
    for (const db of dbs.splice(0)) db.close();
    vi.unstubAllEnvs();
  });

  /** A machine's to-dos up to T-28, its T-28 titled `title`. */
  async function machineWithT28(title: string, installId: string | undefined) {
    const db = new Database(':memory:');
    dbs.push(db);
    const host = new FakeHost();
    host.installIdValue = installId;
    const todos = new TodoService(new TodoStore(db), host, () => Date.UTC(2026, 10, 24, 9, 0));
    for (let i = 1; i < 28; i += 1) await todos.create({ title: `Filler ${i}`, startNow: false }, { kind: 'person' });
    await todos.create({ title, startNow: false }, { kind: 'person' });
    return todos;
  }

  /** Machine A's Notify, holding a blocked report from a member Pane on the MacBook. */
  function sessionMachine(todos: TodoService, report: TerminalAgentReport, todosOn = true) {
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    class FakeConfigManager extends EventEmitter {
      getConfig(): AppConfig { return { machineId: 'install-a', todosEnabled: todosOn }; }
    }
    const entry: RunpaneInboxItem = { id: 'in-1', sessionId: 'sess-a', kind: 'report', at: new Date(Date.UTC(2026, 10, 24, 9, 0)).toISOString(), paneId: 'pane-b', paneName: 'Signup', panelId: 'tab-b', agentType: 'claude', report };
    const configManager = new FakeConfigManager();
    service = new NotifyService({
      // SAFETY: NotifyService reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: configManager as ConfigManager,
      getMainWindow: () => null,
      findPane: () => undefined,
      rendererArguments: () => [],
      headless: true,
      machine: 'mini',
      publish: () => {},
      sendToMachine: async () => {},
      refreshMachine: async () => {},
      memberMachine: (paneId) => (paneId === 'pane-b' ? { id: 'book', label: 'tylers-macbook-pro' } : undefined),
      // As main wires it (ipc/notify.ts): the to-do service only while To-dos is on.
      todoOf: (panelId, explicit) => activeTodoService({ todoService: todos, configManager })?.todoLinkFor(panelId, explicit),
      sessionRecord: () => ({ name: 'Firecracker Grain', paneId: 'owner-a', archived: false }),
      inbox: { all: () => [entry], subscribe: () => () => {}, subscribeEnded: () => () => {} },
    });
    return service.queue.snapshot().items.find(item => item.id === 'in-1');
  }

  it('a file a worker on another machine links names that machine, so this one\'s file at the same path is never taken for it', async () => {
    const session = await machineWithT28('Mine', 'install-a');
    const summary = JSON.stringify({ needs_you: { question: 'Q-3: go?', files: ['/work/plan.html', 'https://x.dev/page'] } });
    const card = sessionMachine(session, { state: 'blocked', question: 'Q-3: go?', summary, reportedAt: new Date().toISOString() });
    expect(card?.links).toMatchObject([{ path: '/work/plan.html', machine: 'tylers-macbook-pro' }, { url: 'https://x.dev/page' }]);
  });

  it('To-dos off on the Session\'s machine: the card shows with no to-do link and its T-28 is untouched', async () => {
    const session = await machineWithT28('Accept Google Cloud\'s HIPAA BAA', 'install-a');
    const before = session.require(28);
    const card = sessionMachine(session, { state: 'blocked', question: 'Q-84: go?', todo: 'T-28', installId: 'install-b', reportedAt: new Date().toISOString() }, false);
    expect(card).toBeDefined();
    expect(card?.todo).toBeUndefined();
    expect(session.require(28)).toEqual(before);
  });
});
