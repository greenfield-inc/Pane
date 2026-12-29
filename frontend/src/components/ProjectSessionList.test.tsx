// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setHostAccess } from '../stores/readOnlyHostStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { usePanelStore } from '../stores/panelStore';
import { ProjectSessionList } from './ProjectSessionList';
import type { Session } from '../types/session';

const project = { id: 7, name: 'Garden', active: true, path: '/garden', created_at: '', updated_at: '' };
const main: Session = {
  id: 'main', projectId: 7, name: 'Garden (Main)', isMainRepo: true, status: 'stopped',
  worktreePath: '/garden', prompt: '', createdAt: '', output: [], jsonMessages: [],
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { uiState: { saveExpandedProjects: async () => {} } });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

// The diagram renderer installs fastdom when the sidebar loads.
afterAll(() => {
  Reflect.deleteProperty(globalThis, 'fastdom');
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setHostAccess(undefined);
  useNavigationStore.setState(useNavigationStore.getInitialState());
  useSessionStore.setState(useSessionStore.getInitialState());
  usePanelStore.setState(usePanelStore.getInitialState());
  vi.unstubAllGlobals();
});

async function sidebar(sessions: Session[], mainSessionId?: string) {
  useNavigationStore.setState({ expandedProjects: new Set() });
  useSessionStore.setState({ sessions });
  usePanelStore.setState({ agentStatus: { tab: 'blocked' }, agentStatusSession: { tab: 'main' } });
  await act(async () => root.render(
    <ProjectSessionList projects={[{ ...project, mainSessionId }]}
      onProjectsChange={() => {}} onProjectsRefresh={() => {}}
      pinnedSectionExpanded repositoriesSectionExpanded sshHostsSectionExpanded={false} sessionsSectionExpanded={false}
      onPinnedSectionExpandedChange={() => {}} onRepositoriesSectionExpandedChange={() => {}}
      onSshHostsSectionExpandedChange={() => {}} onSessionsSectionExpandedChange={() => {}}
      inGroupsSectionExpanded={false} onInGroupsSectionExpandedChange={() => {}} />
  ));
  expect(container.textContent).not.toContain('Garden (Main)');
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Expand project Garden"]')?.click());
}

it('shows main, bold for its agent\'s question, on load with no worktrees', async () => {
  await sidebar([], 'main');
  const link = container.querySelector<HTMLButtonElement>('[aria-label="Garden (Main). Its agent has stopped at a question"]');
  expect(link?.className).toContain('font-semibold');
  act(() => link?.click());
  expect(useNavigationStore.getState()).toMatchObject({ activeView: 'project', activeProjectId: 7 });
});

it('shows one main link alongside the worktree even when both lists know about main', async () => {
  await sidebar([main, { ...main, id: 'feature', isMainRepo: false, name: 'Feature' }], 'main');
  expect(container.querySelectorAll('[aria-label^="Garden (Main)"]')).toHaveLength(1);
  expect(container.querySelector('[aria-label="Feature"]')).toBeTruthy();
  expect(container.querySelector('[aria-label="Archive Garden (Main)"]')).toBeNull();
});

const featurePane = () => container.querySelector('[data-pane-part="sidebar-pane"]');
const showFeature = async (feature: Partial<Session> = {}) => {
  await sidebar([{ ...main, id: 'feature', isMainRepo: false, name: 'Feature', ...feature }], 'main');
};

it('makes a Pane bold for a question, with no words or dot, until it is answered', async () => {
  await showFeature();
  act(() => usePanelStore.setState({ agentStatus: { tab: 'blocked' }, agentStatusSession: { tab: 'feature' }, couldNotStart: {} }));
  expect(featurePane()?.querySelector('.font-semibold')?.textContent).toBe('Feature');
  expect(featurePane()?.textContent).toBe('Feature');
  expect(container.querySelector('[aria-label="Feature. Its agent has stopped at a question"]')).toBeTruthy();
  act(() => usePanelStore.setState({ agentStatus: { tab: 'idle' } }));
  expect(featurePane()?.querySelector('.font-semibold')).toBeNull();
});

it('marks a tab that couldn\'t start in gray, and never in bold', async () => {
  await showFeature();
  act(() => usePanelStore.setState({ agentStatus: { tab: 'blocked' }, agentStatusSession: { tab: 'feature' }, couldNotStart: { tab: 'Claude isn\'t signed in.' } }));
  expect(featurePane()?.querySelector('.font-semibold')).toBeNull();
  expect(featurePane()?.querySelector('[data-testid="row-icon-could-not-start"]')).toBeTruthy();
  expect(container.querySelector('[aria-label^="Feature. An agent in it isn’t running: Claude isn\'t signed in."]')).toBeTruthy();
});

it('leaves a paused Pane\'s row as it is, and says so in its name', async () => {
  await showFeature({ paused: { at: new Date(Date.now() - 86_400_000).toISOString(), by: 'manual' } });
  expect(featurePane()?.querySelector('.text-text-muted, .text-text-disabled')?.textContent ?? '').not.toContain('Feature');
  expect(featurePane()?.querySelector('[data-testid="pane-row-marks"]')?.children).toHaveLength(0);
  expect(container.querySelector('[aria-label^="Feature. Paused 1 day ago"]')).toBeTruthy();
});

it('omits the repository link when the host does not allow opening main', async () => {
  setHostAccess('read');
  await sidebar([], 'main');
  expect(container.textContent).not.toContain('Garden (Main)');
});

it('shows no main link for an unopened or archived repository', async () => {
  await sidebar([]);
  expect(container.textContent).not.toContain('Garden (Main)');
  act(() => useSessionStore.setState({ sessions: [main] }));
  expect(container.textContent).toContain('Garden (Main)');
  act(() => useSessionStore.setState({ sessions: [{ ...main, archived: true }] }));
  expect(container.textContent).not.toContain('Garden (Main)');
});
