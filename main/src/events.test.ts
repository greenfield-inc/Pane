import { EventEmitter } from 'events';
import { afterEach, expect, it, vi } from 'vitest';
import { setupEventListeners } from './events';
import type { AppServices } from './ipc/types';
import { terminalPanelManager } from './services/terminalPanelManager';
import type { PanelAgentStatusEvent } from '../../shared/types/agentStatus';

afterEach(() => { terminalPanelManager.removeAllListeners(); });

it('reads the git status of a Pane whose agent ended a turn, when that status is shown', () => {
  const refreshSessionGitStatus = vi.fn(async () => null);
  const gitStatusManager = Object.assign(new EventEmitter(), {
    getCachedStatus: (id: string) => (id === 'never-read' ? null : { status: { state: 'clean' }, lastChecked: 0 }),
    refreshSessionGitStatus,
  });
  // SAFETY: setupEventListeners only subscribes to the other services, and none of them emits here.
  setupEventListeners({
    gitStatusManager, sessionManager: new EventEmitter(), claudeCodeManager: new EventEmitter(), runCommandManager: new EventEmitter(),
  } as AppServices);
  const status = (event: Omit<PanelAgentStatusEvent, 'panelId' | 'reason'>) => terminalPanelManager.emit('agent-status', { panelId: 'tab', reason: null, ...event });

  status({ sessionId: 'pane', state: 'working' });
  status({ sessionId: 'pane', state: 'blocked' });
  // An agent that only started up has changed nothing.
  status({ sessionId: 'pane', state: 'idle', workedVisibly: false });
  status({ sessionId: 'never-read', state: 'idle', workedVisibly: true });
  expect(refreshSessionGitStatus).not.toHaveBeenCalled();

  status({ sessionId: 'pane', state: 'idle', workedVisibly: true });
  expect(refreshSessionGitStatus.mock.calls).toEqual([['pane']]);
});
