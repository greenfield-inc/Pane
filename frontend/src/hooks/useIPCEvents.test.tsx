// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GitStatus } from '../../../shared/types/session';
import type { Session } from '../types/session';
import { useSessionStore } from '../stores/sessionStore';
import { useIPCEvents } from './useIPCEvents';

const pane = (id: string): Session => ({ id, name: id, worktreePath: `/w/${id}`, prompt: '', status: 'stopped', createdAt: '', output: [], jsonMessages: [] });
type Sent = string[] | Array<{ sessionId: string; status: GitStatus }> | { sessionId: string; gitStatus?: GitStatus };
let listeners: Record<string, (data: Sent) => void>;
let root: Root;
const heard: Array<[string, string, string?]> = [];
const hear = (event: Event) => {
  // SAFETY: useIPCEvents dispatches both events with this detail.
  const { sessionId, gitStatus } = (event as CustomEvent<{ sessionId: string; gitStatus?: GitStatus }>).detail;
  heard.push(gitStatus ? [event.type, sessionId, gitStatus.state] : [event.type, sessionId]);
};

function Events() {
  useIPCEvents();
  return null;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  listeners = {};
  const answer = async () => ({ success: false });
  vi.stubGlobal('electronAPI', {
    // Every subscription is kept by name, so a test can send what main sends.
    events: new Proxy({}, { get: (_, name: string) => (callback: (data: Sent) => void) => { listeners[name] = callback; return () => {}; } }),
    sessions: { getAll: async () => ({ success: true, data: [pane('a'), pane('b')] }) },
    invoke: answer,
  });
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Events />));
  heard.length = 0;
  window.addEventListener('git-status-loading', hear);
  window.addEventListener('git-status-updated', hear);
});

afterEach(() => {
  act(() => root.unmount());
  window.removeEventListener('git-status-loading', hear);
  window.removeEventListener('git-status-updated', hear);
  useSessionStore.getState().invalidateHost();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const shown = () => useSessionStore.getState().sessions.map(session => [session.id, session.gitStatus?.state]);

it('shows a git status batch at once with one store change, and tells the views that follow each Pane', () => {
  const changes = vi.fn();
  const unsubscribe = useSessionStore.subscribe(changes);
  listeners.onGitStatusLoadingBatch(['a', 'b']);
  expect(changes).toHaveBeenCalledTimes(1);
  expect([...useSessionStore.getState().gitStatusLoading]).toEqual(['a', 'b']);
  listeners.onGitStatusUpdatedBatch([{ sessionId: 'a', status: { state: 'clean' } }, { sessionId: 'b', status: { state: 'modified' } }]);
  unsubscribe();
  expect(changes).toHaveBeenCalledTimes(2);
  expect(shown()).toEqual([['a', 'clean'], ['b', 'modified']]);
  expect(useSessionStore.getState().gitStatusLoading.size).toBe(0);
  expect(heard).toEqual([
    ['git-status-loading', 'a'], ['git-status-loading', 'b'],
    ['git-status-updated', 'a', 'clean'], ['git-status-updated', 'b', 'modified'],
  ]);
});

it('tells the views about a Pane the list does not have, such as a Session\'s own', () => {
  listeners.onGitStatusUpdatedBatch([{ sessionId: 'own', status: { state: 'ahead' } }]);
  expect(heard).toEqual([['git-status-updated', 'own', 'ahead']]);
  expect(shown()).toEqual([['a', undefined], ['b', undefined]]);
});

it('never lets a single event held back replace the batch that came after it', () => {
  listeners.onGitStatusUpdated({ sessionId: 'a', gitStatus: { state: 'conflict' } });
  listeners.onGitStatusLoading({ sessionId: 'a' });
  listeners.onGitStatusUpdatedBatch([{ sessionId: 'a', status: { state: 'clean' } }]);
  vi.advanceTimersByTime(1000);
  expect(shown()[0]).toEqual(['a', 'clean']);
  expect(useSessionStore.getState().gitStatusLoading.size).toBe(0);
  expect(heard).toEqual([['git-status-updated', 'a', 'clean']]);
});

it('still follows single events, which a connected computer sends', () => {
  listeners.onGitStatusUpdated({ sessionId: 'b', gitStatus: { state: 'behind' } });
  vi.advanceTimersByTime(1000);
  expect(shown()[1]).toEqual(['b', 'behind']);
  expect(heard).toEqual([['git-status-updated', 'b', 'behind']]);
});
