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
