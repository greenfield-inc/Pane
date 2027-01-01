import { EventEmitter } from 'events';
import { ipcMain } from 'electron';
import path from 'path';
import fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { setupEventListeners } from '../events';
import { getChatTabManager } from '../services/chatTabs';
import { ConfigManager } from '../services/configManager';
import { agentTranscripts } from '../services/agentTranscript';
import { databaseService } from '../services/database';
import { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { moveLoopsToTriggers, type LoopMoveHost } from '../services/loops/loopMove';
import { sessionWorkspacePath } from '../services/sessionWorkspace';
import type { SessionManager } from '../services/sessionManager';
import type { SkillCacheManager } from '../services/skillCacheManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import type { Session } from '../types/session';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { isProcessAlive } from '../utils/processTree';
import { registerChatTabHandlers } from './chatTabs';
import { registerRunpaneHandlers } from './runpane';
import type { AppServices } from './types';

const AGENT = path.join(__dirname, '..', 'services', 'chatTabs', 'testing', 'scriptedAgent.mjs');
const POLL = { timeout: 20_000, interval: 20 };
const createdSchema = boundary.object({ panelId: boundary.string, session: boundary.object({ id: boundary.string }) });
let sessionCount = 0;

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

/** The real command, Session store, chat tab manager and status recorder; the chat's agent is scripted. */
async function startPane(chatTabsEnabled: boolean) {
  const panes = new Map<string, Session>();
  const sessionManager = stub<SessionManager>(Object.assign(new EventEmitter(), {
    getAllSessions: () => [],
    getSession: (id: string) => panes.get(id),
    paneStates: (ids: readonly string[]) => new Map(ids.flatMap(id => {
      const pane = panes.get(id);
      return pane ? [[id, {
        archived: pane.archived === true, lastViewedAt: pane.lastViewedAt, worktreePath: pane.worktreePath, paused: pane.paused,
        hasTerminals: databaseService.getPanelTypesForSessions([id]).some(panel => panel.type === 'terminal'),
      }] as const] : [];
    })),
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
  }));
  const configManager = new ConfigManager();
  await configManager.initialize();
  await configManager.updateConfig({ chatTabsEnabled });
  setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => configManager, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
  const orchestrationSessionManager = new OrchestrationSessionManager(configManager, sessionManager, stub<SkillCacheManager>({ ensurePaneChatGuide: async () => '/tmp/guide.md', launchCommand: () => 'claude' }));
  orchestrationSessionManager.attachChatTabs(getChatTabManager());
  const services = stub<AppServices>({
    sessionManager, orchestrationSessionManager, databaseService, configManager,
    claudeCodeManager: silent(), runCommandManager: silent(), gitStatusManager: stub<AppServices['gitStatusManager']>(Object.assign(new EventEmitter(), { getCachedStatus: () => null })),
  });
  const registry = new PaneCommandRegistry();
  registerRunpaneHandlers(ipcMain, services, registry);
  setupEventListeners(services);
  return {
    registry, services,
    manager: orchestrationSessionManager,
    create: async () => decodeBoundary(await registry.invoke('runpane:sessions:create', [{ name: `Sales ${++sessionCount}`, agent: 'claude' }]), createdSchema),
    submit: (panelId: string, input: string) => registry.invoke('runpane:panels:submit', [{ panelId, input, expectReport: false }]),
    sessions: async () => (await orchestrationSessionManager.list()).sessions,
    record: async (id: string) => (await orchestrationSessionManager.list()).sessions.find(session => session.id === id)!,
  };
}

describe('runpane sessions create, then a first message straight away', () => {
  /** Stands in for the shell: like a real one, it turns idle on its own while the chat still works. */
  let startTerminal: ReturnType<typeof vi.spyOn<typeof terminalPanelManager, 'initializeTerminal'>>;

  beforeEach(() => {
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    vi.stubEnv('PANE_CHAT_TEST_AGENT', AGENT);
    startTerminal = vi.spyOn(terminalPanelManager, 'initializeTerminal').mockImplementation(async panel => {
      setTimeout(() => terminalPanelManager.emit('agent-status', { panelId: panel.id, sessionId: panel.sessionId, state: 'idle', reason: null }), 1000);
    });
  });
  afterEach(async () => {
    await getChatTabManager().stopAll();
    terminalPanelManager.removeAllListeners();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPaneRuntimeForTests();
  });

  it('starts a chat tab\'s own agent and no terminal, and records the turn to its real end', { timeout: 60_000 }, async () => {
    const pane = await startPane(true);
    const { panelId, session } = await pane.create();
    const chat = getChatTabManager();
    // Creating the Session started the chat; sending a message would start it too, so check first.
    await expect.poll(() => chat.isRunning(panelId), POLL).toBe(true);
    // The agent may still be starting: a message sent now waits for it.
    await expect(pane.submit(panelId, 'hold 2')).resolves.toMatchObject({ ok: true });
    await expect.poll(() => chat.view(panelId).transcript?.messages.flatMap(message => message.parts), POLL).toContainEqual(expect.objectContaining({ type: 'text', text: 'Held.' }));
    await expect.poll(() => chat.view(panelId, 0).status, POLL).toBe('idle');
    const ended = Date.now();

    await expect.poll(async () => (await pane.record(session.id)).agentRepliedAt, POLL).toBeDefined();
    const record = await pane.record(session.id);
    expect(Math.abs(Date.parse(record.agentRepliedAt!) - ended)).toBeLessThan(500);
    const turn = record.activity.filter(entry => entry.panelId === panelId && ['working', 'idle'].includes(entry.kind)).slice(-2);
    expect(turn.map(entry => entry.kind)).toEqual(['working', 'idle']);
    expect(Date.parse(turn[1].at) - Date.parse(turn[0].at)).toBeGreaterThan(1800);
    expect(startTerminal).not.toHaveBeenCalled();
  });

  it('can resume before the first prompt when the worker exited before session/new replied', { timeout: 60_000 }, async () => {
    vi.stubEnv('SCRIPTED_AGENT_WORKER', 'exit-on-create');
    const pane = await startPane(true);
    const { panelId } = await pane.create();
    const chat = getChatTabManager();
    await expect.poll(() => chat.view(panelId).status, POLL).toBe('stopped');
    vi.stubEnv('SCRIPTED_AGENT_WORKER', '1');
    await expect(pane.registry.invoke('runpane:panels:resume', [{ panelId, waitReady: true }])).resolves.toMatchObject({ ok: true, action: 'resumed' });
    expect(chat.view(panelId).status).toBe('idle');
  });

  it('resumes the conversation when the worker exits between prompts and leaves a healthy chat alone', { timeout: 60_000 }, async () => {
    vi.stubEnv('SCRIPTED_AGENT_WORKER', '1');
    const pane = await startPane(true);
    const { panelId } = await pane.create();
    const chat = getChatTabManager();
    const resume = () => pane.registry.invoke('runpane:panels:resume', [{ panelId, waitReady: true }]);
    await expect.poll(() => chat.view(panelId).status, POLL).toBe('idle');
    const adapter = chat.processId(panelId)!;
    chat.send(panelId, { operationId: 'file', text: 'missing-file' });
    await expect.poll(() => chat.receipt(panelId, 'file')?.state, POLL).toBe('failed');
    await expect(resume()).resolves.toMatchObject({ ok: true, action: 'already-running' });
    expect(chat.processId(panelId)).toBe(adapter);

    await pane.submit(panelId, 'lose-worker');
    await expect.poll(() => chat.view(panelId).status, POLL).toBe('stopped');
    expect(chat.isRunning(panelId)).toBe(false);
    await expect(resume()).resolves.toMatchObject({ ok: true, action: 'resumed', readiness: { ok: true } });
    expect(isProcessAlive(adapter)).toBe(false);
    const parts = () => chat.view(panelId).transcript?.messages.flatMap(message => message.parts);
    expect(parts()).toContainEqual(expect.objectContaining({ text: 'Worker started.' }));
    await pane.submit(panelId, 'continue');
    await expect.poll(parts, POLL).toContainEqual(expect.objectContaining({ text: 'You said: continue' }));
  });

  it('offers Restart when the adapter has lost the session and delivers queued work after replay', { timeout: 60_000 }, async () => {
    const pane = await startPane(true);
    registerChatTabHandlers(ipcMain, pane.services, pane.registry);
    const { panelId } = await pane.create();
    const chat = getChatTabManager();
    const send = (operationId: string, text: string) => pane.registry.invoke('chat-tab:send', [panelId, { operationId, text }]);
    await send('first', 'hello');
    await expect.poll(() => chat.receipt(panelId, 'first')?.state, POLL).toBe('completed');
    await send('lost', 'missing-session');
    await send('queued', 'next');
    await expect.poll(() => chat.view(panelId).status, POLL).toBe('stopped');
    expect(chat.view(panelId).problem).toMatchObject({ code: 'exited', action: 'restart', message: 'The agent process exited.' });
    expect(chat.receipt(panelId, 'lost')?.state).toBe('failed');
    expect(chat.receipt(panelId, 'queued')?.state).toBe('accepted');
    await pane.registry.invoke('chat-tab:restart', [panelId]);
    await expect.poll(() => chat.receipt(panelId, 'queued')?.state, POLL).toBe('completed');
    expect(chat.view(panelId).problem).toBeUndefined();
    expect(chat.view(panelId).transcript?.messages.flatMap(message => message.parts)).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'You said: hello' }), expect.objectContaining({ text: 'You said: next' }),
    ]));
  });

  it('keeps a Session whose chat can\'t start, says why, and keeps its first message', { timeout: 60_000 }, async () => {
    vi.stubEnv('SCRIPTED_AGENT_SIGNED_OUT', '1');
    const pane = await startPane(true);
    const { panelId, session } = await pane.create();
    await expect(pane.submit(panelId, 'Plan the launch')).resolves.toMatchObject({ ok: true, delivery: { state: 'queued' } });

    await expect(pane.registry.invoke('runpane:panels:wait', [{ panelId, condition: 'ready', timeoutMs: 20_000 }])).resolves.toMatchObject({
      ok: false, stopped: true, blocked: { message: expect.stringMatching(/not signed in/i) },
    });
    expect(await pane.record(session.id)).toBeDefined();
    const chat = getChatTabManager();
    expect(chat.view(panelId).queue.map(item => item.text)).toEqual(['Plan the launch']);

    // Signed in again, the message that waited is the first thing the agent gets.
    vi.stubEnv('SCRIPTED_AGENT_SIGNED_OUT', '');
    await pane.registry.invoke('runpane:panels:resume', [{ panelId }]);
    await expect.poll(() => chat.view(panelId).transcript?.messages.flatMap(message => message.parts), POLL).toContainEqual(expect.objectContaining({ type: 'text', text: 'You said: Plan the launch' }));
    expect(startTerminal).not.toHaveBeenCalled();
  });

  it('moves a project loop to a new Session with a repeating trigger, in the real Session store, and leaves the selected Session as it was', { timeout: 60_000 }, async () => {
    const { manager, sessions } = await startPane(true);
    const db = databaseService.getDb();
    const projectId = Number(db.prepare("INSERT INTO projects (name, path) VALUES ('Moved', '/repos/moved')").run().lastInsertRowid);
    const name = `Nightly ${++sessionCount}`;
    db.prepare(`INSERT INTO loops (id, name, project_id, cron, agent, initial_input, enabled, schedule_from_ms, created_at_ms)
      VALUES (?, ?, ?, '0 3 * * *', 'claude', 'Sweep the bugs', 0, 0, 0)`).run(name, name, projectId);
    const selected = (await manager.list()).selectedSessionId;
    const host: LoopMoveHost = {
      db,
      sessions: async () => (await manager.list()).sessions,
      createSession: async input => (await manager.create(input, undefined, { select: false })).session,
      saveTrigger: async (sessionId, input) => (await manager.saveTrigger({ sessionId }, input, 'system')).trigger,
      writeSessionFile: async (sessionId, relativePath, content) => {
        const file = path.join(sessionWorkspacePath(sessionId), relativePath);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(file, content);
      },
      project: id => databaseService.getProject(id),
      tell: async () => false,
    };

    await moveLoopsToTriggers(host);
    await moveLoopsToTriggers(host);

    const made = (await sessions()).filter(session => session.name.startsWith(name));
    expect(made).toHaveLength(1);
    expect(made[0].triggers).toEqual([expect.objectContaining({ name, cron: '0 3 * * *', enabled: false, prompt: expect.stringContaining('--prompt-file') })]);
    expect(fs.readFileSync(path.join(sessionWorkspacePath(made[0].id), 'loop-files', `${name}.prompt`), 'utf8')).toBe('Sweep the bugs');
    expect((await manager.list()).selectedSessionId).toBe(selected);
  });

  it('starts a terminal agent\'s terminal before it returns, so the first message is typed into it', { timeout: 60_000 }, async () => {
    // Claude's input box: it holds what is typed until Enter sends it.
    let composer = '';
    let drawn = 0;
    const sent: string[] = [];
    const started = new Set<string>();
    startTerminal.mockImplementation(async panel => {
      await new Promise(resolve => setTimeout(resolve, 50));
      started.add(panel.id);
    });
    vi.spyOn(terminalPanelManager, 'isTerminalInitialized').mockImplementation(id => started.has(id));
    vi.spyOn(terminalPanelManager, 'waitForTerminalState').mockResolvedValue(undefined);
    vi.spyOn(terminalPanelManager, 'getTerminalSnapshot').mockImplementation(id => started.has(id) ? {
      initialized: true, scrollbackBuffer: '', alternateScreenBuffer: '', isAlternateScreen: false, lastActivityTime: new Date().toISOString(),
      screenText: `${'─'.repeat(40)}\n❯ ${composer}\n${'─'.repeat(40)}\n  ⏵⏵ bypass permissions on\n`,
      activityStatus: 'idle', isCliPanel: true, isCliReady: true, agentType: 'claude',
    } : null);
    vi.spyOn(terminalPanelManager, 'writeToTerminal').mockImplementation((_id, data) => {
      if (data === '\r') sent.push(composer.trim());
      composer = data === '\r' ? '' : composer + data;
      drawn += 1;
    });
    vi.spyOn(terminalPanelManager, 'getOutputGeneration').mockImplementation(() => drawn);
    vi.spyOn(agentTranscripts, 'findUserTurnSince').mockResolvedValue({ state: 'taken', file: '/transcript.jsonl' });
    const pane = await startPane(false);

    const { panelId } = await pane.create();
    await pane.submit(panelId, 'Plan the launch');

    expect(startTerminal).toHaveBeenCalledTimes(1);
    expect(startTerminal.mock.calls[0][0]).toMatchObject({ id: panelId, type: 'terminal' });
    expect(sent[0]).toContain('Plan the launch');
    expect(getChatTabManager().isRunning(panelId)).toBe(false);
  });
});
