// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setHostAccess } from '../stores/readOnlyHostStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { usePanelStore } from '../stores/panelStore';
import { usePaneSortStore } from '../stores/paneSortStore';
import { ProjectSessionList } from './ProjectSessionList';
import type { ListSort } from '../../../shared/utils/listSort';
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
  usePaneSortStore.setState(usePaneSortStore.getInitialState());
  usePanelStore.setState(usePanelStore.getInitialState());
  vi.unstubAllGlobals();
});

async function sidebar(sessions: Session[], mainSessionId?: string, onSortPanes?: (sort: ListSort) => Promise<void>) {
  useNavigationStore.setState({ expandedProjects: new Set() });
  useSessionStore.setState({ sessions });
  usePanelStore.setState({ agentStatus: { tab: 'blocked' }, agentStatusSession: { tab: 'main' } });
  await act(async () => root.render(
    <ProjectSessionList projects={[{ ...project, mainSessionId }]}
      onProjectsChange={() => {}} onProjectsRefresh={() => {}}
      pinnedSectionExpanded repositoriesSectionExpanded sshHostsSectionExpanded={false} sessionsSectionExpanded={false}
      onPinnedSectionExpandedChange={() => {}} onRepositoriesSectionExpandedChange={() => {}}
      onSshHostsSectionExpandedChange={() => {}} onSessionsSectionExpandedChange={() => {}} onSortPanes={onSortPanes} />
  ));
  expect(container.textContent).not.toContain('Garden (Main)');
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Expand project Garden"]')?.click());
}

it('shows main and its agent status on load with no worktrees', async () => {
  await sidebar([], 'main');
  const link = container.querySelector<HTMLButtonElement>('[aria-label="Garden (Main)"]');
  expect(link?.querySelector('[aria-label="Agent blocked"]')).toBeTruthy();
  act(() => link?.click());
  expect(useNavigationStore.getState()).toMatchObject({ activeView: 'project', activeProjectId: 7 });
});

it('shows one main link alongside the worktree even when both lists know about main', async () => {
  await sidebar([main, { ...main, id: 'feature', isMainRepo: false, name: 'Feature' }], 'main');
  expect(container.querySelectorAll('[aria-label="Garden (Main)"]')).toHaveLength(1);
  expect(container.querySelector('[aria-label="Feature"]')).toBeTruthy();
  expect(container.querySelector('[aria-label="Archive Garden (Main)"]')).toBeNull();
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

it('sorts the Panes from the Projects header by Age or Name and Ascending or Descending, keeping the other half', async () => {
  const onSortPanes = vi.fn(async () => {});
  usePaneSortStore.setState({ sort: 'oldest' });
  await sidebar([], undefined, onSortPanes);
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  const open = () => act(() => container.querySelector<HTMLButtonElement>('[aria-label="Sort Panes"]')?.click());
  const pick = (label: string) => act(() => options().find(option => option.textContent?.startsWith(label))?.click());
  const shown = () => options().map(option => [option.textContent, option.getAttribute('aria-checked')]);

  open();
  expect(shown()).toEqual([
    ['Age', 'true'], ['Name', 'false'], ['AscendingOldest first', 'true'], ['DescendingNewest first', 'false'],
  ]);
  const line = document.querySelector('[role="menu"] hr');
  expect(document.querySelectorAll('[role="menu"] hr')).toHaveLength(1);
  // Inside glass a divider is only space; this one is a line, so the two choices read as groups.
  expect(line?.classList.contains('pane-glass-divider')).toBe(false);
  expect(options().filter(option => option.className.includes('bg-surface-selected'))).toHaveLength(0);
  pick('Name');
  expect(onSortPanes).toHaveBeenLastCalledWith('name-asc');

  act(() => usePaneSortStore.setState({ sort: 'name-asc' }));
  open();
  expect(shown()).toEqual([
    ['Age', 'false'], ['Name', 'true'], ['AscendingA to Z', 'true'], ['DescendingZ to A', 'false'],
  ]);
  pick('Descending');
  expect(onSortPanes).toHaveBeenLastCalledWith('name-desc');

  act(() => usePaneSortStore.setState({ sort: undefined }));
  open();
  expect(shown().map(([, checked]) => checked)).toEqual(['false', 'false', 'false', 'false']);
  pick('Name');
  expect(onSortPanes).toHaveBeenLastCalledWith('name-asc');
  open();
  pick('Age');
  expect(onSortPanes).toHaveBeenLastCalledWith('newest');
  open();
  pick('Ascending');
  expect(onSortPanes).toHaveBeenLastCalledWith('oldest');
});

it('has no Pane sort menu on a host this computer may only read', async () => {
  setHostAccess('read');
  await sidebar([], undefined, vi.fn(async () => {}));
  expect(container.querySelector('[aria-label="Sort Panes"]')).toBeNull();
});
