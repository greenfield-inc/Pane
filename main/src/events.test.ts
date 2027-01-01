import { EventEmitter } from 'events';
import { afterEach, expect, it, vi } from 'vitest';
import { resetPaneRuntimeForTests, setPaneRuntime } from './core/runtime';
import { setupEventListeners } from './events';
import type { AppServices } from './ipc/types';
import { terminalPanelManager } from './services/terminalPanelManager';
import type { PanelAgentStatusEvent } from '../../shared/types/agentStatus';

afterEach(() => {
  terminalPanelManager.removeAllListeners();
  resetPaneRuntimeForTests();
});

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

it('sends this window a git status batch once, and connected computers one event per Pane', () => {
  const everyone = vi.fn();
  const computers = vi.fn();
  setPaneRuntime({
    eventSink: { send: everyone }, daemonEventSink: { send: computers },
    getConfigManager: () => { throw new Error('not used'); }, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map(),
  });
  const gitStatusManager = new EventEmitter();
  // SAFETY: setupEventListeners only subscribes to the other services, and none of them emits here.
  setupEventListeners({
    gitStatusManager, sessionManager: new EventEmitter(), claudeCodeManager: new EventEmitter(), runCommandManager: new EventEmitter(),
  } as AppServices);
  const clean = { state: 'clean' };

  gitStatusManager.emit('git-status-loading-batch', ['a', 'b']);
  gitStatusManager.emit('git-status-loading', 'a', true);
  gitStatusManager.emit('git-status-loading', 'b', true);
  gitStatusManager.emit('git-status-updated-batch', [{ sessionId: 'a', status: clean }]);
  gitStatusManager.emit('git-status-updated', 'a', clean, true);
  expect(everyone.mock.calls).toEqual([
    ['git-status-loading-batch', ['a', 'b']],
    ['git-status-updated-batch', [{ sessionId: 'a', status: clean }]],
  ]);
  expect(computers.mock.calls).toEqual([
    ['git-status-loading', { sessionId: 'a' }],
    ['git-status-loading', { sessionId: 'b' }],
    ['git-status-updated', { sessionId: 'a', gitStatus: clean }],
  ]);

  // One outside a batch goes to both, through the shared sink.
  everyone.mockClear();
  gitStatusManager.emit('git-status-loading', 'c');
  gitStatusManager.emit('git-status-updated', 'c', clean);
  expect(everyone.mock.calls).toEqual([
    ['git-status-loading', { sessionId: 'c' }],
    ['git-status-updated', { sessionId: 'c', gitStatus: clean }],
  ]);
  expect(computers).toHaveBeenCalledTimes(3);
});
