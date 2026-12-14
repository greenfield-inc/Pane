import { EventEmitter } from 'events';
import Database from 'better-sqlite3-multiple-ciphers';
import { ipcMain } from 'electron';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { setupEventListeners } from '../events';
import { ApprovalStore } from '../services/approvals/approvalStore';
import { getChatTabManager } from '../services/chatTabs';
import { ConfigManager } from '../services/configManager';
import { databaseService } from '../services/database';
import { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { panelManager } from '../services/panelManager';
import type { SessionManager } from '../services/sessionManager';
import type { SkillCacheManager } from '../services/skillCacheManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import type { AppServices } from './types';
import type { Session } from '../types/session';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import type { NotifySource } from '../../../shared/types/notify';
import { sessionIsUnread } from '../../../shared/sessionUnread';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { registerNotifyHandlers } from './notify';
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
async function startPane() {
  const panes = new Map<string, Session>();
  const sessionManager = stub<SessionManager>(Object.assign(new EventEmitter(), {
    getSession: (id: string) => panes.get(id),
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
    getProjectContext: () => null,
    markSessionAsViewed: () => undefined,
  }));
  const configManager = new ConfigManager();
  await configManager.initialize();
  await configManager.updateConfig({ notify: { showOutsidePane: false, enabled: true }, chatTabsEnabled: true });
  setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => configManager, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
  const skillCacheManager = stub<SkillCacheManager>({ ensurePaneChatGuide: async () => '/tmp/guide.md', launchCommand: () => 'claude' });
  const orchestrationSessionManager = new OrchestrationSessionManager(configManager, sessionManager, skillCacheManager);
  orchestrationSessionManager.attachChatTabs(getChatTabManager());

  const db = new Database(':memory:');
  const approvalStore = new ApprovalStore(db, 'mini');
  /** Notify and then the recorder, as each launch of Pane starts them. */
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
    const started = registerNotifyHandlers(ipcMain, { configManager, sessionManager, getMainWindow: () => null, databaseService, approvalStore, orchestrationSessionManager }, registry);
    setupEventListeners(stub<AppServices>({
      sessionManager, orchestrationSessionManager, claudeCodeManager: silent(), runCommandManager: silent(), gitStatusManager: silent(),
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
    chat, panelId, queue: () => notify.queue, record, texts, sessions: orchestrationSessionManager, sessionPaneId: created.internalSession.id,
    say: (text: string) => chat.send(panelId, { operationId: `say-${text}`, text }),
    /** Cards the tab asked and nobody waits on any more, so their answers are typed into it. */
    ask: (...ids: string[]) => { for (const id of ids) notify.queue.addWorkerQuestion({ id, question: `${id}: go on?`, source, at: Date.now() }); },
    answer: (...ids: string[]) => { for (const id of ids) notify.queue.agentAct({ type: 'agent-answer', id, answer: { text: 'Yes' }, because: 'D-1' }); },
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
      { name: 'two answers inside one turn', first: 'hold 1', ids: ['Q-1', 'Q-2'], turns: 3 },
      { name: 'one answer while the agent works', first: 'hold 1', ids: ['Q-1'], turns: 2 },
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
      pane.answer(...ids);
      await pane.quiet(turns);
      expect(pane.answered()).toEqual(ids);
      expect((await pane.states()).slice(before)).toEqual(turnsOf(turns));
      expect(Date.parse((await pane.record()).agentRepliedAt!)).toBeGreaterThanOrEqual(lastEnded);
    });
  });

  it('a last reply that ends after the person opened the Session makes it unread', { timeout: 60_000 }, async () => {
    vi.stubEnv('SCRIPTED_AGENT_REPLY_MS', '700');
    const pane = await startPane();
    pane.ask('Q-1', 'Q-2');
    pane.answer('Q-1', 'Q-2');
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
    pane.answer('Q-1');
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
      pane.answer('Q-1', 'Q-2');
      await pane.chat.close(pane.panelId);
      // Only a worker's chat can be closed; a Session's own tab is permanent.
      await panelManager.updatePanel(pane.panelId, { metadata: { ...panelManager.getPanel(pane.panelId)!.metadata, permanent: false } });
      await panelManager.deletePanel(pane.panelId);
      terminalPanelManager.emit('agent-status', { panelId: pane.panelId, sessionId: pane.sessionPaneId, state: 'idle', reason: null });
      await expect.poll(() => pane.queue().snapshot().items.map(item => item.undelivered?.reason), POLL).toEqual(['its tab closed', 'its tab closed']);
      pane.queue().sweep();
      expect(send).not.toHaveBeenCalled();
    });

    it('the tab\'s close starts inside the idle event: no answer is sent twice, and none is left owed', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 1');
      await panelManager.updatePanel(pane.panelId, { metadata: { ...panelManager.getPanel(pane.panelId)!.metadata, permanent: false } });
      const send = vi.spyOn(pane.chat, 'send');
      pane.answer('Q-1', 'Q-2');
      let closing: Promise<void> | undefined;
      pane.betweenIdleAndSend(() => { closing = pane.chat.close(pane.panelId).then(() => panelManager.deletePanel(pane.panelId)); });
      await expect.poll(() => closing !== undefined, POLL).toBe(true);
      await closing;
      const owed = () => pane.queue().snapshot().items.filter(item => !item.delivered && !item.undelivered).map(item => item.id);
      await expect.poll(() => { pane.queue().sweep(); return owed(); }, POLL).toEqual([]);
      await new Promise(resolve => setTimeout(resolve, 300));
      const sent = send.mock.calls.map(([, message]) => /Q-\d/u.exec(message.text)?.[0]);
      expect(sent).toEqual([...new Set(sent)]);
    });

    it('the tab is already gone when Notify hears its idle: nothing is sent, and each answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 1');
      const send = vi.spyOn(pane.chat, 'send');
      pane.answer('Q-1', 'Q-2');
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
      pane.say('hold 1');
      pane.answer('Q-1', 'Q-2');
      pane.betweenIdleAndSend(() => { pane.say('hello'); });
      await pane.quiet(4);
      expect(pane.typed()).toEqual(['hold 1', 'hello', 'Q-1', 'Q-2']);
      expect((await pane.states()).slice(before)).toEqual(turnsOf(4));
    });

    it('the agent goes on with a turn of its own: the answer waits for it, or goes before it, and is typed once', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('background');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      pane.answer('Q-1', 'Q-2');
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
      { change: 'closed', typed: ['hold 1', 'Q-2'] },
      // The reply was on its way before the new version, so its agent still reads it.
      { change: 'reworded', typed: ['hold 1', 'Q-1', 'Q-2'] },
    ])('a card is $change: what it still owes is typed once', { timeout: 60_000 }, async ({ change, typed }) => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 1');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      pane.queue().run({ type: 'answer', id: 'Q-1', answer: { picks: [], text: 'Why now?' } });
      pane.answer('Q-2');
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
      pane.answer('Q-1', 'Q-2');
      await pane.restart();
      await expect.poll(() => `${pane.answered().join()} ${pane.chat.view(pane.panelId).status}`, POLL).toBe('Q-1,Q-2 idle');
      pane.queue().sweep();
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(pane.answered()).toEqual(['Q-1', 'Q-2']);
      expect((await pane.states()).slice(-4)).toEqual(turnsOf(2));
    });
  });
});
