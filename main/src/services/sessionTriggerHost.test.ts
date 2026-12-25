import { afterEach, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../shared/types/panels';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { getChatTabManager } from './chatTabs';
import type { OrchestrationSessionManager, TodoSessionRecord } from './orchestrationSessionManager';
import { panelManager } from './panelManager';
import { createTriggerHost } from './sessionTriggerHost';
import { terminalPanelManager } from './terminalPanelManager';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: the test supplies every member the trigger host reads.
  return value as Contract;
}

afterEach(() => { vi.restoreAllMocks(); });

function chatPanel(): ToolPanel {
  return partial<ToolPanel>({
    id: 'chat-1', sessionId: 'pane-1', type: 'chat', title: 'Claude',
    state: { isActive: true, customState: { agent: 'claude', launch: { kind: 'agent' }, cwd: '/tmp', status: 'idle' } },
  });
}

function chatSessions(): OrchestrationSessionManager {
  return partial<OrchestrationSessionManager>({
    todoSessionInfo: () => partial<TodoSessionRecord>({ orchestratorPanelId: 'chat-1' }),
    isMoving: () => false,
  });
}

interface ChatSubmit {
  panelId: string;
  input: string;
  expectReport?: boolean;
  fromPane?: boolean;
  operationId?: string;
}

/** A chat run goes through the same no-expect-report submit as a terminal trigger, so an owed report cannot block it. */
function chatSubmitRegistry(submitted: ChatSubmit[]): PaneCommandRegistry {
  const registry = new PaneCommandRegistry();
  registry.register('runpane:panels:submit', (request) => {
    // SAFETY: the trigger host sends a panel submit request with these fields.
    const submit = request as ChatSubmit;
    if (submit.expectReport !== false) throw new Error('ERR_RUNPANE_REPORT_OUTSTANDING: the tab owes a report');
    submitted.push(submit);
    return { ok: true, operationId: submit.operationId };
  });
  return registry;
}

function readyChat() {
  const manager = getChatTabManager();
  vi.spyOn(manager, 'agentState').mockReturnValue('idle');
  vi.spyOn(manager, 'send').mockReturnValue({ operationId: 'run-1', generation: 1, fingerprint: 'fingerprint', state: 'accepted' });
  vi.spyOn(manager, 'receipt').mockReturnValue({ operationId: 'run-1', generation: 1, fingerprint: 'fingerprint', state: 'completed' });
}

it('delivers an idle chat run with --no-expect-report semantics, even when the tab owes a report', async () => {
  vi.spyOn(panelManager, 'getPanel').mockReturnValue(chatPanel());
  readyChat();
  const submitted: ChatSubmit[] = [];
  const host = createTriggerHost(chatSessions(), { isPanelDown: async () => false, resumePanel: async () => true }, chatSubmitRegistry(submitted), () => 0, 'Studio Mac', () => undefined);

  expect(await host.send('s1', 'Go.', 'run-1')).toEqual({ state: 'sent' });
  expect(submitted).toEqual([expect.objectContaining({ panelId: 'chat-1', input: 'Go.', expectReport: false, fromPane: true, operationId: 'run-1' })]);
});

it('starts a stopped chat tab, then delivers its run once the agent is ready', async () => {
  vi.spyOn(panelManager, 'getPanel').mockReturnValue(chatPanel());
  readyChat();
  const submitted: ChatSubmit[] = [];
  let down = true;
  const host = createTriggerHost(chatSessions(), {
    isPanelDown: async () => down,
    resumePanel: async () => { down = false; return true; },
  }, chatSubmitRegistry(submitted), () => 0, 'Studio Mac', () => undefined);

  expect(await host.send('s1', 'Go.', 'run-1')).toEqual({ state: 'starting' });
  expect(await host.send('s1', 'Go.', 'run-1')).toEqual({ state: 'sent' });
  expect(submitted).toEqual([expect.objectContaining({ panelId: 'chat-1', input: 'Go.', expectReport: false, fromPane: true, operationId: 'run-1' })]);
});

it('keeps delivering a terminal run through the no-expect-report submit', async () => {
  vi.spyOn(panelManager, 'getPanel').mockReturnValue(partial<ToolPanel>({
    id: 'tab-1', sessionId: 'pane-1', type: 'terminal', title: 'Terminal', state: { isActive: true, customState: {} },
  }));
  vi.spyOn(terminalPanelManager, 'getAgentStatus').mockReturnValue('idle');
  vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(true);
  const submitted: ChatSubmit[] = [];
  const registry = new PaneCommandRegistry();
  registry.register('runpane:panels:submit', (request) => {
    // SAFETY: a terminal trigger sends a panel submit request with these fields.
    const submit = request as ChatSubmit;
    submitted.push(submit);
    return { ok: true };
  });
  const sessions = partial<OrchestrationSessionManager>({
    todoSessionInfo: () => partial<TodoSessionRecord>({ orchestratorPanelId: 'tab-1' }),
    isMoving: () => false,
  });
  const host = createTriggerHost(sessions, { isPanelDown: async () => false, resumePanel: async () => true }, registry, () => 0, 'Studio Mac', () => undefined);

  expect(await host.send('s1', 'Go.', 'run-1')).toEqual({ state: 'sent' });
  expect(submitted).toEqual([expect.objectContaining({ panelId: 'tab-1', input: 'Go.', expectReport: false })]);
});

it('starts the agent of a chat whose saved status still says starting', async () => {
  vi.spyOn(panelManager, 'getPanel').mockReturnValue(partial<ToolPanel>({
    id: 'chat-1', sessionId: 'pane-1', type: 'chat', title: 'Claude',
    state: { isActive: true, customState: { agent: 'claude', launch: { kind: 'agent' }, cwd: '/tmp', status: 'starting' } },
  }));
  const resumePanel = vi.fn(async () => true);
  const sessions = partial<OrchestrationSessionManager>({ todoSessionInfo: () => partial<TodoSessionRecord>({ orchestratorPanelId: 'chat-1' }), isMoving: () => false });
  const host = createTriggerHost(sessions, { isPanelDown: async id => !getChatTabManager().isRunning(id), resumePanel }, new PaneCommandRegistry(), () => 0, 'Studio Mac', () => undefined);
  expect(getChatTabManager().view('chat-1', 0, false).status).toBe('starting');
  expect(await host.send('s1', 'Go.', 'run-1')).toEqual({ state: 'starting' });
  expect(resumePanel).toHaveBeenCalledWith('chat-1');
});

it('fails a run, with the reason, in a terminal where Pane cannot see what is running', async () => {
  vi.spyOn(panelManager, 'getPanel').mockReturnValue(partial<ToolPanel>({ id: 'tab-1', sessionId: 'pane-1', type: 'terminal', title: 'Terminal', state: { isActive: true, customState: {} } }));
  vi.spyOn(terminalPanelManager, 'getAgentStatus').mockReturnValue('idle');
  vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(undefined);
  const sessions = partial<OrchestrationSessionManager>({ todoSessionInfo: () => partial<TodoSessionRecord>({ orchestratorPanelId: 'tab-1' }), isMoving: () => false });
  const host = createTriggerHost(sessions, { isPanelDown: async () => false, resumePanel: async () => true }, new PaneCommandRegistry(), () => 0, 'Studio Mac', () => undefined);
  expect(await host.send('s1', 'Go.', 'run-1')).toEqual({ state: 'failed', reason: expect.stringContaining('typed nothing') });
});
