import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../shared/types/panels';
import { PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { getChatTabManager } from './chatTabs';
import { typeIntoLocalTab } from '../ipc/notify';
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

describe('in a terminal where Pane cannot see what is running (Windows, WSL, the PTY host)', () => {
  const setup = ({ ready = true, atPrompt = true, taken = true } = {}) => {
    vi.spyOn(panelManager, 'getPanel').mockReturnValue(partial<ToolPanel>({ id: 'tab-1', sessionId: 'pane-1', type: 'terminal', title: 'Terminal', state: { isActive: true, customState: {} } }));
    vi.spyOn(terminalPanelManager, 'getAgentStatus').mockReturnValue('idle');
    vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(undefined);
    vi.spyOn(terminalPanelManager, 'seemsAtAgentPrompt').mockResolvedValue(atPrompt);
    const typed: PaneCommandValue[] = [];
    const registry = new PaneCommandRegistry();
    registry.register('runpane:panels:resume', () => ({ readiness: { ok: ready } }));
    registry.register('runpane:panels:submit', (request) => { typed.push(request); return { ok: taken }; });
    const sessions = partial<OrchestrationSessionManager>({ todoSessionInfo: () => partial<TodoSessionRecord>({ orchestratorPanelId: 'tab-1' }), isMoving: () => false });
    return { typed, registry, host: createTriggerHost(sessions, { isPanelDown: async () => false, resumePanel: async () => true }, registry, () => 0, 'Studio PC', () => undefined) };
  };

  it('sends a run to an agent that is ready at its prompt, while an approval answer or a reply is still refused', async () => {
    const { host, registry, typed } = setup();
    expect(await host.send('s1', 'Go.', 'run-1')).toEqual({ state: 'sent' });
    expect(typed).toMatchObject([{ panelId: 'tab-1', input: 'Go.' }]);
    expect(await typeIntoLocalTab(registry, 'tab-1', 'answer: Q-5 → Yes (by you)')).toBe('unsupported');
    expect(typed).toHaveLength(1);
  });

  it.each([
    ['the agent never became ready', { ready: false }],
    ['the agent quit back to its shell', { atPrompt: false }],
  ])('types nothing and says so when %s', async (_why, left) => {
    const { host, typed } = setup(left);
    expect(await host.send('s1', 'Go.', 'run-1')).toEqual({ state: 'failed', reason: expect.stringContaining('typed nothing') });
    expect(typed).toEqual([]);
  });

  it('keeps the run waiting when the prompt holds the person\'s unsent text', async () => {
    const { host } = setup({ taken: false });
    expect(await host.send('s1', 'Go.', 'run-1')).toEqual({ state: 'busy' });
  });
});
