import { EventEmitter } from 'events';
import Database from 'better-sqlite3-multiple-ciphers';
import { ipcMain } from 'electron';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { setupEventListeners } from '../events';
import { createAgentMessageHost } from '../services/agentMessages/agentMessageHost';
import { AgentMessageService, type AgentMessageHost } from '../services/agentMessages/agentMessageService';
import { AgentMessageStore } from '../services/agentMessages/agentMessageStore';
import { ArchiveCleanupManager } from '../services/archiveCleanupManager';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { ApprovalStore } from '../services/approvals/approvalStore';
import type { SessionWakerHost } from '../services/autoContinue/sessionWaker';
import { createSessionWakerHost } from '../services/autoContinue/sessionWakerHost';
import { getChatTabManager } from '../services/chatTabs';
import { ChatTabRuntime } from '../services/chatTabs/runtime';
import { decodeChatPanelState } from '../services/chatTabs/state';
import { ConfigManager } from '../services/configManager';
import { databaseService } from '../services/database';
import { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { panelManager } from '../services/panelManager';
import type { SessionManager } from '../services/sessionManager';
import { createTriggerHost } from '../services/sessionTriggerHost';
import type { SkillCacheManager } from '../services/skillCacheManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import type { AppServices } from './types';
import type { Session } from '../types/session';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import type { NotifySource } from '../../../shared/types/notify';
import { canCopyAnswer, receiptLine } from '../../../shared/approvalReceipts';
import { sessionIsUnread } from '../../../shared/sessionUnread';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { registerNotifyHandlers } from './notify';
import { registerPanelHandlers } from './panels';
import { registerRunpaneHandlers } from './runpane';
import { registerSessionHandlers } from './session';
import { submitChatTab } from './runpaneChatTabs';

const AGENT = path.join(__dirname, '..', 'services', 'chatTabs', 'testing', 'scriptedAgent.mjs');
const POLL = { timeout: 20_000, interval: 20 };
let sessionCount = 0;
const cleanup: Array<() => Promise<void> | void> = [];

/** A stand-in with only the members these tests reach; any other call fails where it is made. */
function stub<Service>(value: Partial<Service>): Service {
  // SAFETY: as said above, a missing member fails at its own call site.
  return value as Service;
}

/** A service the recorder only subscribes to; it never emits here. */
function silent<Service>(): Service {
  // SAFETY: setupEventListeners calls nothing on it but `on`.
  return Object.assign(new EventEmitter()) as Service;
}

/**
 * A Session whose own agent is a chat tab, wired as the app wires it: Notify types owed answers when the tab
 * goes idle, and it listens before the recorder that keeps the Session's activity (daemon/bootstrap.ts).
 */
async function startPane({ archiveCleanup = false } = {}) {
  const panes = new Map<string, Session>();
  const sessionManager = stub<SessionManager>(Object.assign(new EventEmitter(), {
    getSession: (id: string) => panes.get(id),
    getAllSessions: () => [...panes.values()],
    getProjectForSession: () => undefined,
    createSessionWithId: (id: string, name: string, worktreePath: string, prompt: string) => {
      const pane: Session = {
        id, name, worktreePath, prompt, status: 'stopped', createdAt: new Date(), lastActivity: new Date(), output: [], jsonMessages: [],
        permissionMode: 'ignore', toolType: 'none', archived: false, isHidden: true,
      };
      panes.set(id, pane);
      databaseService.createSession({
        id, name, initial_prompt: prompt, worktree_name: id, worktree_path: worktreePath, project_id: null,
        permission_mode: 'ignore', tool_type: 'none', is_hidden: true,
      });
      return pane;
    },
    updateSession: () => undefined,
    addSessionOutput: () => undefined,
    archiveSession: async (id: string) => {
      databaseService.archiveSession(id);
      sessionManager.emit('session-deleted', { id });
    },
    getProjectContext: () => null,
    getProjectContextByProjectId: () => null,
    getArchiveProcessPids: () => [],
    runArchiveScript: async () => undefined,
    markSessionAsViewed: () => undefined,
  }));
  const configManager = new ConfigManager();
  await configManager.initialize();
  await configManager.updateConfig({ notify: { enabled: true }, chatTabsEnabled: true });
  setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => configManager, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
  const skillCacheManager = stub<SkillCacheManager>({ ensurePaneChatGuide: async () => '/tmp/guide.md', launchCommand: () => 'claude' });
  const orchestrationSessionManager = new OrchestrationSessionManager(configManager, sessionManager, skillCacheManager);
  orchestrationSessionManager.attachChatTabs(getChatTabManager());

  // How every Pane outside WSL is archived; without it, `sessions:delete` takes the WSL route.
  const archiveCleanupManager = archiveCleanup ? new ArchiveCleanupManager(databaseService, sessionManager, new ArchiveProgressManager()) : undefined;

  const db = new Database(':memory:');
  const approvalStore = new ApprovalStore(db, 'mini');
  /** Notify and then the recorder, as each launch of Pane starts them. */
  let commands: PaneCommandRegistry;
  let agentCommands: PaneCommandRegistry;
  let agentHost: AgentMessageHost;
  let waker: SessionWakerHost;
  const launch = () => {
    const registry = new PaneCommandRegistry();
    registry.register('runpane:panels:submit', async (request) => {
      const { panelId: id, input } = decodeBoundary(request, boundary.object({ panelId: boundary.string, input: boundary.string }));
      const panel = panelManager.getPanel(id)!;
      if (panel.type === 'chat') return submitChatTab(getChatTabManager(), panel, input, { interrupt: false });
      // Sooner than any real terminal agent: it reads as working before the send returns.
      terminalPanelManager.emit('agent-status', { panelId: id, sessionId: panel.sessionId, state: 'working', reason: null });
      return { ok: true };
    });
    const services = stub<AppServices>({
      configManager, sessionManager, databaseService, orchestrationSessionManager, archiveProgressManager: undefined, archiveCleanupManager,
      gitStatusManager: stub<AppServices['gitStatusManager']>({ clearSessionCache: () => undefined }),
      runCommandManager: stub<AppServices['runCommandManager']>({ stopRunCommands: async () => undefined, getArchiveProcessPids: () => [], retireRunCommandsForArchive: async () => undefined }),
    });
    registerPanelHandlers(ipcMain, services, registry);
    registerSessionHandlers(ipcMain, services, registry);
    commands = registry;
    // What agents use (`runpane panels submit` and `resume`), as the app registers it.
    agentCommands = new PaneCommandRegistry();
    registerRunpaneHandlers(ipcMain, services, agentCommands);
    agentHost = createAgentMessageHost(services, agentCommands);
    waker = createSessionWakerHost(services, agentCommands, orchestrationSessionManager);
    const started = registerNotifyHandlers(ipcMain, { configManager, sessionManager, getMainWindow: () => null, databaseService, approvalStore, orchestrationSessionManager }, registry);
    setupEventListeners(stub<AppServices>({
      sessionManager, orchestrationSessionManager, claudeCodeManager: silent(), runCommandManager: silent(), gitStatusManager: stub<AppServices['gitStatusManager']>(Object.assign(new EventEmitter(), { getCachedStatus: () => null })),
    }));
    return started;
  };
  let notify = launch();

  const created = await orchestrationSessionManager.create({ name: `Sales ${++sessionCount}`, agent: 'claude' });
  const panelId = created.panel.id;
  const chat = getChatTabManager();
  await chat.ensure(panelId);
  await expect.poll(() => chat.view(panelId).status, POLL).toBe('idle');
  const record = async () => (await orchestrationSessionManager.list()).sessions.find(session => session.id === created.session.id)!;
  const texts = (role: 'user' | 'assistant') => chat.view(panelId).transcript!.messages.filter(message => message.role === role)
    .map(message => message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('')).filter(Boolean);
  const source: NotifySource = { name: 'Session: Sales', agent: 'Claude', paneId: created.internalSession.id, panelId };

  cleanup.push(async () => {
    notify.dispose();
    await chat.stopAll();
    terminalPanelManager.removeAllListeners();
    db.close();
  });
  return {
    chat, panelId, agents: () => ({ commands: agentCommands, host: agentHost, waker }), queue: () => notify.queue, relaunch: () => { notify = launch(); },
    /** Notify stops before the chats do, as when Pane quits. */
    quit: async () => { notify.dispose(); terminalPanelManager.removeAllListeners(); await chat.stopAll(); },
    /** Only a worker's chat can be closed; a Session's own tab is permanent. */
    closable: () => panelManager.updatePanel(panelId, { metadata: { ...panelManager.getPanel(panelId)!.metadata, permanent: false } }),
    /** The app's own commands for closing the tab and archiving its Pane. */
    closeTab: () => commands.invoke('panels:delete', [panelId]),
    archivePane: () => commands.invoke('sessions:delete', [created.internalSession.id]),
    /** The tabs end after `archivePane` returns, on the archive route that has an archiveCleanupManager. */
    archived: () => archiveCleanupManager?.stop(),
    /** The tab's agent asks from its shell, as `runpane notify` does: Pane works out who it is. */
    shellAsk: (title: string) => { void commands.invoke('runpane:notify', [{ ui: 'ask', title, context: 'Nothing else waits.', caller: { paneId: created.internalSession.id, panelId } }]); },
    /** The tab's agent asks with a `notify` call that is still open; `resume` is its next `--resume`. */
    call: (id: string) => notify.queue.ask({ question: { ui: 'ask', title: `${id}: go on?` }, source, id }),
    resume: (id: string) => notify.queue.ask({ resume: id, source }),
    /** The person types words on the card, which go to its reader rather than straight back as the answer. */
    reply: (id: string, text: string) => notify.queue.run({ type: 'answer', id, answer: { picks: [], text } }),
    /** Both answers as the person sees them: what the card says, and whether it offers Copy answer. */
    receipts: () => notify.queue.snapshot().items.map(item => `${receiptLine(item)}${canCopyAnswer(item) ? ' [Copy answer]' : ''}`), record, texts, sessions: orchestrationSessionManager, sessionPaneId: created.internalSession.id,
    say: (text: string) => chat.send(panelId, { operationId: `say-${text}`, text }),
    /** Cards the tab asked and nobody waits on any more, so their answers are typed into it. */
    ask: (...ids: string[]) => { for (const id of ids) notify.queue.addWorkerQuestion({ id, question: `${id}: go on?`, source, at: Date.now() }); },
    /** The person answers, and the answers go once their Undo hold ends. */
    answer: async (...ids: string[]) => {
      for (const id of ids) void notify.queue.run({ type: 'answer', id, answer: { text: 'Yes' } });
      await expect.poll(() => ids.map(id => notify.queue.find(id)?.state ?? 'answered'), { timeout: 10_000 }).toEqual(ids.map(() => 'answered'));
    },
    /** The tab's messages in order, an answer or reply by its Q-n. */
    typed: () => texts('user').map(text => text.replace(/^(?:answer|reply): (Q-\d).*$/u, '$1')),
    answered: () => texts('user').flatMap(text => /^answer: (Q-\d)/u.exec(text)?.[1] ?? []),
    quiet: async (turns: number) => {
      await expect.poll(() => `${texts('assistant').length} ${chat.view(panelId).status}`, POLL).toBe(`${turns} idle`);
      // Nothing owed is typed later, by the next sweep or a late event.
      notify.queue.sweep();
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(texts('assistant')).toHaveLength(turns);
    },
    /** Pane quits and starts again: the agent ends, and the answers still owed come back from the store. */
    restart: async () => {
      notify.dispose();
      await chat.stopAll();
      terminalPanelManager.removeAllListeners();
      notify = launch();
      await chat.ensure(panelId);
    },
    states: async () => (await record()).activity.filter(entry => entry.kind === 'working' || entry.kind === 'idle').map(entry => entry.kind),
    /** Runs `act` once, inside the next `idle` event, before Notify hears it and sends what waits. */
    betweenIdleAndSend: (act: () => void) => {
      const listener = (event: PanelAgentStatusEvent) => {
        if (event.state !== 'idle') return;
        terminalPanelManager.off('agent-status', listener);
        act();
      };
      terminalPanelManager.prependListener('agent-status', listener);
    },
  };
}

/** `turns` turns, each recorded as it began and ended. */
const turnsOf = (turns: number) => Array.from({ length: turns }, () => ['working', 'idle']).flat();

describe('Answers that wait for a chat tab as its turn ends', () => {
  beforeEach(() => {
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    vi.stubEnv('PANE_CHAT_TEST_AGENT', AGENT);
  });
  afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) await step();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPaneRuntimeForTests();
  });

  describe('every turn reaches the Session\'s record, the last one included', () => {
    it.each([
      { name: 'three answers together', first: undefined, ids: ['Q-1', 'Q-2', 'Q-3'], turns: 3 },
      { name: 'two answers inside one turn', first: 'hold 5', ids: ['Q-1', 'Q-2'], turns: 3 },
      { name: 'one answer while the agent works', first: 'hold 5', ids: ['Q-1'], turns: 2 },
    ])('$name', { timeout: 60_000 }, async ({ first, ids, turns }) => {
      const pane = await startPane();
      const before = (await pane.states()).length;
      pane.ask(...ids);
      if (first) {
        pane.say(first);
        await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      }
      let lastEnded = 0;
      terminalPanelManager.on('agent-status', (event: PanelAgentStatusEvent) => { if (event.state === 'idle') lastEnded = Date.now(); });
      await pane.answer(...ids);
      await pane.quiet(turns);
      expect(pane.answered()).toEqual(ids);
      expect((await pane.states()).slice(before)).toEqual(turnsOf(turns));
      expect(Date.parse((await pane.record()).agentRepliedAt!)).toBeGreaterThanOrEqual(lastEnded);
    });
  });

  it("a card the Session's chat asks from its shell names the chat's agent", { timeout: 60_000 }, async () => {
    const pane = await startPane();
    pane.shellAsk('Q-1: go on?');
    await expect.poll(() => pane.queue().snapshot().items.map(item => item.source.agent), POLL).toEqual(['Claude']);
  });

  it('a last reply that ends after the person opened the Session makes it unread', { timeout: 60_000 }, async () => {
    vi.stubEnv('SCRIPTED_AGENT_REPLY_MS', '700');
    const pane = await startPane();
    pane.ask('Q-1', 'Q-2');
    await pane.answer('Q-1', 'Q-2');
    // The first reply is in and recorded, and the second turn runs: the person opens the Session now.
    await expect.poll(async () => `${pane.texts('assistant').length} ${pane.answered().length} ${sessionIsUnread(await pane.record())}`, POLL).toBe('1 2 true');
    await pane.sessions.notifyViewed(pane.sessionPaneId);
    expect(sessionIsUnread(await pane.record())).toBe(false);
    expect(pane.chat.view(pane.panelId).status).toBe('working');
    await pane.quiet(2);
    expect(sessionIsUnread(await pane.record())).toBe(true);
  });

  it('a terminal tab already hears its statuses in order: its answer is sent after the idle event, never inside it', { timeout: 60_000 }, async () => {
    const pane = await startPane();
    const getPanel = panelManager.getPanel.bind(panelManager);
    vi.spyOn(panelManager, 'getPanel').mockImplementation(id => id === 'term-1'
      ? { id, sessionId: pane.sessionPaneId, type: 'terminal', title: 'Claude', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } }
      : getPanel(id));
    let status: 'working' | 'idle' = 'working';
    vi.spyOn(terminalPanelManager, 'getAgentStatus').mockImplementation(() => status);
    vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(true);
    const heard: string[] = [];
    terminalPanelManager.on('agent-status', (event: PanelAgentStatusEvent) => { if (event.panelId === 'term-1') heard.push(event.state); });
    pane.queue().addWorkerQuestion({ id: 'Q-1', question: 'Q-1: go on?', source: { name: 'worker', agent: 'Claude', paneId: pane.sessionPaneId, panelId: 'term-1' }, at: Date.now() });
    await pane.answer('Q-1');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(heard).toEqual([]);
    status = 'idle';
    terminalPanelManager.emit('agent-status', { panelId: 'term-1', sessionId: pane.sessionPaneId, state: 'idle', reason: null });
    await expect.poll(() => heard, POLL).toEqual(['idle', 'working']);
  });

  describe('an answer is typed once and in order when, between idle and the send,', () => {
    it('the tab closes: nothing is typed, and each answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      const send = vi.spyOn(pane.chat, 'send');
      await pane.answer('Q-1', 'Q-2');
      await pane.closable();
      expect(await pane.closeTab()).toEqual({ success: true });
      terminalPanelManager.emit('agent-status', { panelId: pane.panelId, sessionId: pane.sessionPaneId, state: 'idle', reason: null });
      await expect.poll(() => pane.queue().snapshot().items.map(item => item.undelivered?.reason), POLL).toEqual(['its tab closed', 'its tab closed']);
      pane.queue().sweep();
      expect(send).not.toHaveBeenCalled();
    });

    const LOST = 'Answered by you · not delivered to the orchestrator: its tab closed [Copy answer]';

    it.each([
      { what: 'the tab closes', when: 'while its agent ends', end: 'closeTab' as const },
      { what: 'the tab closes', when: 'after its agent ended, before the tab is removed', end: 'closeTab' as const },
      { what: 'its Pane is archived', when: 'while its agent ends', end: 'archivePane' as const },
      { what: 'its Pane is archived', when: 'after its agent ended, before the tab is removed', end: 'archivePane' as const },
    ])('$what, and Notify tries its answers $when: each says so, also after a restart', { timeout: 60_000 }, async ({ when, end }) => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      await pane.answer('Q-1', 'Q-2');
      await pane.closable();
      const started = vi.spyOn(pane.chat, 'ensure');
      // Tried from inside the close itself, so no timer decides whether it lands there.
      let tried = 0;
      const tryNow = async () => { tried += 1; pane.queue().sweep(); await new Promise(resolve => setTimeout(resolve, 20)); };
      if (when === 'while its agent ends') {
        const stop = ChatTabRuntime.prototype.stop;
        vi.spyOn(ChatTabRuntime.prototype, 'stop').mockImplementationOnce(async function (this: ChatTabRuntime) { await tryNow(); await stop.call(this); });
      } else {
        const remove = end === 'closeTab' ? 'deletePanel' as const : 'cleanupSessionPanelsInMemory' as const;
        const removing = panelManager[remove].bind(panelManager);
        vi.spyOn(panelManager, remove).mockImplementationOnce(async id => { await tryNow(); await removing(id); });
      }
      expect(await pane[end]()).toMatchObject({ success: true });
      expect(tried).toBe(1);
      // The app's own sweep after a tab or Pane goes: nothing here asks for one.
      await expect.poll(() => pane.receipts(), POLL).toEqual([LOST, LOST]);
      expect(started).not.toHaveBeenCalled();
      await pane.quit();
      pane.relaunch();
      pane.queue().sweep();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(pane.receipts()).toEqual([LOST, LOST]);
    });

    it('its Pane is archived the usual way: its tab is held from before its agent ends until its panel is released, and each answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane({ archiveCleanup: true });
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      await pane.answer('Q-1', 'Q-2');
      const started = vi.spyOn(pane.chat, 'ensure');
      const steps: string[] = [];
      const step = (name: string) => { steps.push(`${name}: ${pane.chat.isClosing(pane.panelId) ? 'held' : 'not held'}, agent ${pane.chat.isRunning(pane.panelId) ? 'running' : 'gone'}`); pane.queue().sweep(); };
      const stop = ChatTabRuntime.prototype.stop;
      vi.spyOn(ChatTabRuntime.prototype, 'stop').mockImplementationOnce(async function (this: ChatTabRuntime) { step('ending the agent'); await stop.call(this); steps.push('agent ended'); });
      const release = panelManager.cleanupSessionPanelsInMemory.bind(panelManager);
      vi.spyOn(panelManager, 'cleanupSessionPanelsInMemory').mockImplementation(async id => { step('releasing the panel'); await release(id); });
      expect(await pane.archivePane()).toEqual({ success: true });
      await pane.archived();
      expect(steps).toEqual(['ending the agent: held, agent gone', 'agent ended', 'releasing the panel: held, agent gone']);
      expect(pane.chat.isClosing(pane.panelId)).toBe(false);
      await expect.poll(() => pane.receipts(), POLL).toEqual([LOST, LOST]);
      expect(started).not.toHaveBeenCalled();
    });

    const MINE = LOST;
    /** All a call gets from a closing tab: no answer and no reply, and nothing that has the agent ask again. */
    const ENDED = { unavailable: expect.stringContaining('This tab is closing'), next: expect.stringContaining("don't ask again") };

    it.each([
      { what: 'an answer', end: 'closeTab' as const, receipt: LOST },
      { what: 'an answer', end: 'archivePane' as const, receipt: LOST },
      { what: 'a typed reply', end: 'closeTab' as const, receipt: MINE },
      { what: 'a typed reply', end: 'archivePane' as const, receipt: MINE },
    ])('$what arrives during $end while the agent\'s notify call is still open: the call does not take it, and the card says so', { timeout: 60_000 }, async ({ what, end, receipt }) => {
      const pane = await startPane();
      await pane.closable();
      const call = pane.call('Q-1');
      let resumed: unknown;
      const stop = ChatTabRuntime.prototype.stop;
      vi.spyOn(ChatTabRuntime.prototype, 'stop').mockImplementationOnce(async function (this: ChatTabRuntime) {
        if (what === 'an answer') await pane.answer('Q-1');
        else pane.reply('Q-1', 'Yes, but only today');
        // The ending agent may call again before it goes.
        resumed = await pane.resume('Q-1');
        await stop.call(this);
      });
      expect(await pane[end]()).toMatchObject({ success: true });
      await expect.poll(() => { pane.queue().sweep(); return pane.receipts(); }, POLL).toEqual([receipt]);
      expect(await call).toEqual(ENDED);
      expect(resumed).toEqual(ENDED);
      if (what === 'a typed reply') expect(pane.queue().snapshot().items[0].answerSummary).toBe('Yes, but only today');
    });

    it.each(['an answer', 'a typed reply'])('%s arrives while the call is open and the tab closes, and the close fails: it is typed into the tab, once, and no call gets it', { timeout: 60_000 }, async (what) => {
      const pane = await startPane();
      await pane.closable();
      const call = pane.call('Q-1');
      let resumed: unknown;
      vi.spyOn(panelManager, 'deletePanel').mockImplementationOnce(async () => {
        if (what === 'an answer') await pane.answer('Q-1');
        else pane.reply('Q-1', 'Yes, but only today');
        resumed = await pane.resume('Q-1');
        throw new Error('disk full');
      });
      expect(await pane.closeTab()).toEqual({ success: false, error: 'disk full' });
      expect(await call).toEqual(ENDED);
      expect(resumed).toEqual(ENDED);
      await pane.quiet(1);
      expect(pane.typed()).toEqual(['Q-1']);
      expect(pane.queue().snapshot().items[0].delivered?.via).toBe('tab');
    });

    it('its Pane was archived before Pane restarted: no agent starts there, and the answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1');
      pane.say('hold 30');
      await pane.answer('Q-1');
      // Pane quit right after the archive was saved: the answer is still owed at the next start.
      await pane.quit();
      databaseService.archiveSession(pane.sessionPaneId);
      const send = vi.spyOn(pane.chat, 'send');
      pane.relaunch();
      pane.queue().sweep();
      await expect.poll(() => pane.receipts(), POLL).toEqual([LOST]);
      expect(send).not.toHaveBeenCalled();
    });

    it('another agent and Auto-continue write to the tab while it closes: each is refused and told why', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      await pane.closable();
      const { commands, host, waker } = pane.agents();
      const db = new Database(':memory:');
      const store = new AgentMessageStore(db);
      const messages = new AgentMessageService(store, host);
      // The tab asked another agent something, and the reply comes back to it.
      const nobody = { panelId: null, paneId: null, sessionId: null, name: 'another agent', orchestrator: false };
      const asked = store.create({ kind: 'message', sender: { ...nobody, name: 'worker', panelId: pane.panelId, paneId: pane.sessionPaneId }, receiver: nobody, body: 'Ready?', state: 'sending', now: Date.now() });
      const CLOSING = expect.objectContaining({ code: 'CHAT_TAB_CLOSING', next: expect.any(String) });
      const refusals: unknown[] = [];
      let replied: Awaited<ReturnType<AgentMessageService['reply']>> | undefined;
      let typed: string | undefined;
      const removing = panelManager.deletePanel.bind(panelManager);
      vi.spyOn(panelManager, 'deletePanel').mockImplementationOnce(async id => {
        for (const act of [
          () => commands.invoke('runpane:panels:submit', [{ panelId: id, input: 'hello', source: 'agent', expectReport: false }]),
          () => commands.invoke('runpane:panels:resume', [{ panelId: id }]),
          () => waker.resumePanel(id),
        ]) refusals.push(await act().then(() => 'accepted', error => error));
        typed = await waker.typeIntoTab(id, 'Workers have news', () => true);
        replied = await messages.reply({ to: asked.number, body: 'Yes', callerPanelId: undefined });
        await removing(id);
      });
      expect(await pane.closeTab()).toEqual({ success: true });
      expect(refusals).toEqual([CLOSING, CLOSING, CLOSING]);
      expect(typed).toBe('busy');
      expect(replied?.delivery).toBe('queued');
      await messages.flush();
      expect(messages.show(asked.number).replies).toEqual([expect.objectContaining({ state: 'undelivered', undeliveredReason: 'its tab closed' })]);
      db.close();
    });

    it('another agent writes to a chat tab whose Pane is archived, before and after its agent ends: refused and told why', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      const { commands } = pane.agents();
      // Archiving saves the Pane as archived first, and ends its tabs a moment later.
      databaseService.archiveSession(pane.sessionPaneId);
      const write = () => Promise.all([
        commands.invoke('runpane:panels:submit', [{ panelId: pane.panelId, input: 'hello', source: 'agent', expectReport: false }]),
        commands.invoke('runpane:panels:resume', [{ panelId: pane.panelId }]),
      ].map(attempt => attempt.then(() => 'accepted', error => error)));
      const ARCHIVED = expect.objectContaining({ code: 'ERR_RUNPANE_PANE_ARCHIVED', next: expect.any(String) });
      const send = vi.spyOn(pane.chat, 'send');
      // Its agent still runs, so `resume` starts nothing and only says so.
      expect(await write()).toEqual([ARCHIVED, 'accepted']);
      await pane.chat.stopSession(pane.sessionPaneId, async () => undefined);
      expect(await write()).toEqual([ARCHIVED, ARCHIVED]);
      expect(send.mock.results.map(result => result.type)).toEqual(['throw', 'throw']);
      expect(pane.chat.isRunning(pane.panelId)).toBe(false);
    });

    it('closing the tab fails: the answers are typed into it after all', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      await pane.answer('Q-1', 'Q-2');
      await pane.closable();
      vi.spyOn(panelManager, 'deletePanel').mockImplementationOnce(async () => { pane.queue().sweep(); throw new Error('disk full'); });
      expect(await pane.closeTab()).toEqual({ success: false, error: 'disk full' });
      // No sweep is asked for: the tab says it is idle again.
      await expect.poll(() => `${pane.answered().join()} ${pane.chat.view(pane.panelId).status}`, POLL).toBe('Q-1,Q-2 idle');
    });

    it('the tab\'s close starts inside the idle event: nothing is sent, and each answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 5');
      await pane.closable();
      const send = vi.spyOn(pane.chat, 'send');
      await pane.answer('Q-1', 'Q-2');
      let closing: Promise<unknown> | undefined;
      pane.betweenIdleAndSend(() => { closing = pane.closeTab(); });
      await expect.poll(() => closing !== undefined, POLL).toBe(true);
      expect(await closing).toEqual({ success: true });
      await expect.poll(() => { pane.queue().sweep(); return pane.receipts(); }, POLL).toEqual([LOST, LOST]);
      expect(send).not.toHaveBeenCalled();
    });

    it('the tab is already gone when Notify hears its idle: nothing is sent, and each answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 5');
      const send = vi.spyOn(pane.chat, 'send');
      await pane.answer('Q-1', 'Q-2');
      let gone = false;
      const getPanel = panelManager.getPanel.bind(panelManager);
      vi.spyOn(panelManager, 'getPanel').mockImplementation(id => gone && id === pane.panelId ? undefined : getPanel(id));
      pane.betweenIdleAndSend(() => { gone = true; });
      // The last listener: the chat manager ends the turn in this same tick, after its listeners, and still reads the tab there.
      terminalPanelManager.on('agent-status', () => { if (gone) { gone = false; queueMicrotask(() => { gone = true; }); } });
      await expect.poll(() => pane.queue().snapshot().items.map(item => item.undelivered?.reason), POLL).toEqual(['its tab closed', 'its tab closed']);
      expect(send).not.toHaveBeenCalled();
      gone = false;
      expect((await pane.states()).at(-1)).toBe('idle');
    });

    it('the person starts a turn: the answers follow it', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      const before = (await pane.states()).length;
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 5');
      await pane.answer('Q-1', 'Q-2');
      pane.betweenIdleAndSend(() => { pane.say('hello'); });
      await pane.quiet(4);
      expect(pane.typed()).toEqual(['hold 5', 'hello', 'Q-1', 'Q-2']);
      expect((await pane.states()).slice(before)).toEqual(turnsOf(4));
    });

    it('the agent goes on with a turn of its own: the answer waits for it, or goes before it, and is typed once', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('background');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      await pane.answer('Q-1', 'Q-2');
      await expect.poll(() => `${pane.answered().join()} ${pane.chat.view(pane.panelId).status}`, POLL).toBe('Q-1,Q-2 idle');
      pane.queue().sweep();
      await new Promise(resolve => setTimeout(resolve, 600));
      expect(pane.answered()).toEqual(['Q-1', 'Q-2']);
      const states = await pane.states();
      // No state is recorded twice in a row, and the record ends as the tab does.
      expect(states.filter((state, index) => state === states[index - 1])).toEqual([]);
      expect(states.at(-1)).toBe('idle');
    });

    it.each([
      { change: 'closed', typed: ['hold 5', 'Q-2'] },
      // The reply was on its way before the new version, so its agent still reads it.
      { change: 'reworded', typed: ['hold 5', 'Q-1', 'Q-2'] },
    ])('a card is $change: what it still owes is typed once', { timeout: 60_000 }, async ({ change, typed }) => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 5');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      pane.queue().run({ type: 'answer', id: 'Q-1', answer: { picks: [], text: 'Why now?' } });
      await pane.answer('Q-2');
      const caller = { panelId: pane.panelId, paneId: pane.sessionPaneId };
      pane.betweenIdleAndSend(() => {
        if (change === 'closed') pane.queue().withdrawByAsker(caller, 'Q-1');
        else void pane.queue().update(caller, 'Q-1', { asked: 'Why now?', whatChanged: 'Said why', title: 'Q-1: go on today?' }).catch(() => undefined);
      });
      await pane.quiet(typed.length);
      expect(pane.typed()).toEqual(typed);
    });

    it('Pane restarts: each answer is typed after it', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      await pane.answer('Q-1', 'Q-2');
      await pane.restart();
      await expect.poll(() => `${pane.answered().join()} ${pane.chat.view(pane.panelId).status}`, POLL).toBe('Q-1,Q-2 idle');
      pane.queue().sweep();
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(pane.answered()).toEqual(['Q-1', 'Q-2']);
      expect((await pane.states()).slice(-4)).toEqual(turnsOf(2));
    });
  });
});

describe('a trigger sent to a Session whose agent is a chat', () => {
  beforeEach(() => {
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    vi.stubEnv('PANE_CHAT_TEST_AGENT', AGENT);
  });
  afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) await step();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPaneRuntimeForTests();
  });

  async function startWithTriggers() {
    const pane = await startPane();
    const { commands, host } = pane.agents();
    const { id } = await pane.record();
    const triggers = createTriggerHost(pane.sessions, host, commands, () => 0, 'mini', () => undefined);
    return { pane, send: (text: string, run: string) => triggers.send(id, text, run) };
  }

  it('reads failed, with the reason, when the agent refuses it', { timeout: 60_000 }, async () => {
    const { send } = await startWithTriggers();
    expect(await send('signout', 'run-1')).toEqual({ state: 'failed', reason: expect.stringMatching(/sign/iu) });
  });

  it('is in the chat once when Pane sends the same run again', { timeout: 60_000 }, async () => {
    const { pane, send } = await startWithTriggers();
    expect(await send('Write the brief.', 'run-1')).toEqual({ state: 'sent' });
    await pane.quiet(1);
    expect(await send('Write the brief.', 'run-1')).toEqual({ state: 'sent' });
    await pane.quiet(1);
    expect(pane.typed()).toEqual(['Write the brief.']);
  });
});

describe('a card Autopilot asked before it was removed (D-770)', () => {
  beforeEach(() => { vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1'); vi.stubEnv('PANE_CHAT_TEST_AGENT', AGENT); });
  afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); vi.restoreAllMocks(); vi.unstubAllEnvs(); resetPaneRuntimeForTests(); });

  /**
   * Pane asks from the tab, quits, and starts again as the next version; `autopilot` makes the tab an old Autopilot
   * chat tab. With `reply`, the person typed it while the tab's agent was busy, so it is still owed at the upgrade.
   */
  async function upgraded({ autopilot, reply }: { autopilot: boolean; reply?: string }) {
    const pane = await startPane();
    const source: NotifySource = { name: 'Autopilot', agent: 'Claude', paneId: pane.sessionPaneId, panelId: pane.panelId, ...(autopilot && { autopilot: true }) };
    // The agent's call has returned "waiting", so a reply is typed into its tab.
    await pane.queue().ask({ question: { ui: 'ask', title: 'Q-1: which region?' }, source, id: 'Q-1', returnAfterMs: 1 });
    if (reply) {
      await pane.say('hold 20');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).not.toBe('idle');
      void pane.reply('Q-1', reply);
      await expect.poll(() => pane.queue().find('Q-1')?.reply?.text, POLL).toBe(reply);
    }
    await pane.quit();
    const saved = decodeChatPanelState(panelManager.getPanel(pane.panelId)!.state.customState)!;
    if (autopilot) panelManager.commitChatTab(pane.panelId, { ...saved, autopilotRunId: 'run-1' });
    pane.relaunch();
    pane.queue().sweep();
    return pane;
  }

  it('closes a card still waiting, and it stays readable', { timeout: 60_000 }, async () => {
    const pane = await upgraded({ autopilot: true });
    await expect.poll(() => pane.queue().find('Q-1')?.closed, POLL).toMatchObject({ by: 'pane', reason: 'Autopilot was removed' });
    expect(pane.queue().find('Q-1')?.title).toBe('Q-1: which region?');
  });

  it('ends a reply still owed to it as an answer not delivered, not "reading" for good', { timeout: 60_000 }, async () => {
    const pane = await upgraded({ autopilot: true, reply: 'eu-west' });
    const item = pane.queue().find('Q-1')!;
    expect(item.reply?.state).not.toBe('reading');
    expect(item.undelivered?.reason).toBe('Autopilot was removed');
    expect(canCopyAnswer(item)).toBe(true);
  });

  it('leaves a card from any other chat tab waiting', { timeout: 60_000 }, async () => {
    const pane = await upgraded({ autopilot: false });
    pane.queue().sweep();
    expect(pane.queue().find('Q-1')).toMatchObject({ state: 'waiting' });
    expect(pane.queue().find('Q-1')?.closed).toBeUndefined();
  });
});
