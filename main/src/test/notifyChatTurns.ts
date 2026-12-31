import { EventEmitter } from 'events';
import Database from 'better-sqlite3-multiple-ciphers';
import { ipcMain } from 'electron';
import path from 'path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { setupEventListeners } from '../events';
import { createAgentMessageHost } from '../services/agentMessages/agentMessageHost';
import type { AgentMessageHost } from '../services/agentMessages/agentMessageService';
import { ArchiveCleanupManager } from '../services/archiveCleanupManager';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { ApprovalStore } from '../services/approvals/approvalStore';
import type { SessionWakerHost } from '../services/autoContinue/sessionWaker';
import { createSessionWakerHost } from '../services/autoContinue/sessionWakerHost';
import { getChatTabManager } from '../services/chatTabs';
import { ConfigManager } from '../services/configManager';
import { databaseService } from '../services/database';
import { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { panelManager } from '../services/panelManager';
import type { SessionManager } from '../services/sessionManager';
import type { SkillCacheManager } from '../services/skillCacheManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import type { AppServices } from '../ipc/types';
import type { Session } from '../types/session';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import type { NotifySource } from '../../../shared/types/notify';
import { canCopyAnswer, receiptLine } from '../../../shared/approvalReceipts';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { registerNotifyHandlers } from '../ipc/notify';
import { registerPanelHandlers } from '../ipc/panels';
import { registerRunpaneHandlers } from '../ipc/runpane';
import { registerSessionHandlers } from '../ipc/session';
import { submitChatTab } from '../ipc/runpaneChatTabs';

const AGENT = path.join(__dirname, '..', 'services', 'chatTabs', 'testing', 'scriptedAgent.mjs');
export const POLL = { timeout: 20_000, interval: 20 };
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
export async function startPane({ archiveCleanup = false } = {}) {
  const panes = new Map<string, Session>();
  const sessionManager = stub<SessionManager>(Object.assign(new EventEmitter(), {
    getSession: (id: string) => panes.get(id),
    paneStates: (ids: readonly string[]) => new Map(ids.flatMap(id => {
      const pane = panes.get(id);
      return pane ? [[id, { archived: pane.archived === true, worktreePath: pane.worktreePath, hasTerminals: false }] as const] : [];
    })),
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
export const turnsOf = (turns: number) => Array.from({ length: turns }, () => ['working', 'idle']).flat();

/** Every test's chats run the scripted agent, and end with the test. */
export function withScriptedAgent(): void {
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
}
