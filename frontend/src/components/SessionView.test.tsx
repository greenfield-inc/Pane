// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionPanelLayout, ToolPanel } from '../../../shared/types/panels';
import { ThemeProvider } from '../contexts/ThemeContext';
import { useConfigStore } from '../stores/configStore';
import { useSessionStore } from '../stores/sessionStore';
import { usePanelStore } from '../stores/panelStore';
import { allGroups } from '../utils/panelLayout';
import { API } from '../utils/api';
import { panelApi } from '../services/panelApi';
import { ProjectView } from './ProjectView';
import { SessionWorkspacePanels } from './SessionWorkspacePanels';
import { SessionView } from './SessionView';
import BrowserPanel from './panels/browser/BrowserPanel';
import { requestBrowserNavigation } from './panels/browser/browserNavigation';

afterAll(() => { Reflect.deleteProperty(globalThis, 'fastdom'); });

function tab(id: string): ToolPanel {
  return { id, title: id, sessionId: 's', type: 'browser', state: { isActive: false },
    metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
}
const layout: SessionPanelLayout = {
  version: 1, focusedGroupId: 'left',
  root: { type: 'split', id: 'split', direction: 'row', sizes: [50, 50], children: [
    { type: 'group', id: 'left', panelIds: ['first', 'chosen'], activePanelId: 'first' },
    { type: 'group', id: 'right', panelIds: ['source'], activePanelId: 'source' },
  ] },
};
const groups = () => allGroups(usePanelStore.getState().layouts.s.root);
const initial = ['first', 'chosen', 'source'].map(tab);
let created: (panel: ToolPanel) => void;
let updated: (panel: ToolPanel) => void;
let deleted: (event: { sessionId: string; panelId: string }) => void;
const getSessionPanels = vi.fn();
const createPanel = vi.fn();
const deletePanel = vi.fn(async () => ({ success: true }));
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', {
    remoteDaemon: {
      getConnectionState: async () => ({ success: true, data: { mode: 'local' } }),
      getHostState: async () => ({ success: false }),
      onConnectionStateChanged: () => () => {},
      onHostStateChanged: () => () => {},
    },
    setBackgroundColor: async () => {},
    setTitleBarOverlay: async () => {},
    projects: {
      resolveRunScript: async () => ({ success: true, data: null }),
      detectBranch: async () => ({ success: true, data: 'main' }),
    },
    sessions: {
      getConversationMessageCount: async () => ({ success: true, data: 0 }),
      getGitCommands: async () => ({ success: false }),
      hasChangesToRebase: async () => ({ success: false }),
      hasStash: async () => ({ success: false }),
    },
    events: {
      onNativeAppearanceUpdated: () => () => {},
      onListeningPortsChanged: () => () => {},
      onPanelActivationRequested: () => () => {},
      onPanelCreated: (callback: typeof created) => { created = callback; return () => {}; },
      onPanelUpdated: (callback: typeof updated) => { updated = callback; return () => {}; },
      onPanelDeleted: (callback: typeof deleted) => { deleted = callback; return () => {}; },
    },
    panels: { getSessionPanels, createPanel, deletePanel, setActivePanel: async () => ({ success: true }) },
    uiState: { getPaneLayout: async () => ({ success: true, data: layout }), savePaneLayout: vi.fn() },
    invoke: async (channel: string) => channel === 'ports:list' ? { ports: [] } : channel === 'panels:set-layout' ? { success: true } : false,
  });
  vi.spyOn(API.sessions, 'getUpstream').mockResolvedValue({ success: true, data: null });
  vi.spyOn(API.sessions, 'getRemoteBranches').mockResolvedValue({ success: true, data: ['origin/main'] });
  getSessionPanels.mockResolvedValue({ success: true, data: initial });
  useConfigStore.setState({ config: {} });
  useSessionStore.setState({ activeSessionId: 's', sessions: [{
    id: 's', name: 'Test', status: 'stopped', worktreePath: '/repo', prompt: '', createdAt: '', output: [], jsonMessages: [],
  }] });
  usePanelStore.setState({ panels: {}, activePanels: {}, layouts: {}, focusedGroupIds: {}, activationRequests: {} });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = () => act(async () => root.render(<ThemeProvider><SessionView /></ThemeProvider>));
const click = (label: string) => act(async () => {
  const button = Array.from(document.querySelectorAll<HTMLElement>('button, [role="tab"], [role="menuitem"]'))
    .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label);
  if (!button) throw new Error(`Missing ${label}: ${document.body.textContent?.slice(0, 650)}`);
  button.click();
});

it('reconciles the split with live changes that arrived before the first panel list', async () => {
  let finishLoad!: (panels: ToolPanel[]) => void;
  getSessionPanels.mockImplementationOnce(() => new Promise(resolve => {
    finishLoad = data => resolve({ success: true, data });
  }));
  await render();
  await act(async () => {
    deleted({ sessionId: 's', panelId: 'first' });
    updated(tab('first'));
    updated({ ...tab('chosen'), title: 'New title' });
    created(tab('extra'));
    finishLoad(initial);
  });
  expect(usePanelStore.getState().panels.s.map(panel => panel.title)).toEqual(['New title', 'source', 'extra']);
  expect(groups()[0].panelIds).toEqual(['chosen', 'extra']);
});

async function startCreate() {
  let finishCreate!: (panel: ToolPanel) => void;
  createPanel.mockImplementationOnce(() => new Promise(resolve => {
    finishCreate = data => resolve({ success: true, data });
  }));
  await render();
  await click('Add tool');
  await click('Browser');
  return () => act(async () => finishCreate(tab('late')));
}

it('discards a create reply when the tab has already closed', async () => {
  const finish = await startCreate();
  act(() => created(tab('late')));
  act(() => deleted({ sessionId: 's', panelId: 'late' }));
  await finish();
  expect(usePanelStore.getState().panels.s.map(panel => panel.id)).toEqual(['first', 'chosen', 'source']);
  expect(groups()[0]).toMatchObject({ activePanelId: 'first', panelIds: ['first', 'chosen'] });
});

it.each(['event', 'response'])('keeps a new tab in the original split after focus moves with the %s first', async first => {
  const finish = await startCreate();
  act(() => {
    window.dispatchEvent(new CustomEvent('browser-panel:page-focused', { detail: { panelId: 'source' } }));
  });
  expect(usePanelStore.getState().focusedGroupIds.s).toBe('right');
  if (first === 'event') act(() => created(tab('late')));
  await finish();
  if (first === 'response') act(() => created(tab('late')));
  expect(groups()[0]).toMatchObject({ activePanelId: 'first', panelIds: ['first', 'chosen', 'late'] });
  expect(groups()[1]).toMatchObject({ activePanelId: 'source', panelIds: ['source'] });
  expect(usePanelStore.getState().activePanels.s).toBe('source');
});

it('places a delayed create in the background after a newer tab selection', async () => {
  const finish = await startCreate();
  await click('chosen');
  await finish();
  expect(groups()[0]).toMatchObject({ activePanelId: 'chosen', panelIds: ['first', 'chosen', 'late'] });
  expect(usePanelStore.getState().activePanels.s).toBe('chosen');
});

it.each([
  ['worktree', 'event'], ['worktree', 'response'], ['named Session', 'event'], ['named Session', 'response'],
])('%s opens a popup beside its source with the %s first', async (view, first) => {
  const popup = tab('popup');
  createPanel.mockImplementationOnce(async () => {
    if (first === 'event') created(popup);
    return { success: true, data: popup };
  });
  const workspace = view === 'worktree' ? <SessionView /> : (
    <SessionWorkspacePanels session={{ id: 'session', name: 'Session' }} agentPanel={tab('first')} agentPanelIds={['first']}
      overviewContent={() => null} changesContent={null} todosContent={null} />
  );
  await act(async () => root.render(<ThemeProvider>{workspace}<BrowserPanel panel={tab('source')} isActive={false} /></ThemeProvider>));
  await act(async () => {
    window.dispatchEvent(new CustomEvent('browser-panel:popup-requested', {
      detail: { sourceSessionId: 's', sourcePanelId: 'source', url: 'https://example.com' },
    }));
  });
  if (first === 'response') act(() => created(popup));
  // A Session keeps its chat alone on the left.
  expect(groups().map(group => group.panelIds)).toEqual(view === 'worktree' ? [['first', 'chosen'], ['source', 'popup']] : [['first'], ['source', 'chosen', 'popup']]);
  expect(groups()[1].activePanelId).toBe('popup');
  expect(usePanelStore.getState().activePanels.s).toBe('popup');
  await act(async () => requestBrowserNavigation({ sessionId: 's', panelId: 'source', url: 'https://example.org' }));
  expect(groups()[1].activePanelId).toBe('source');
  expect(usePanelStore.getState().activePanels.s).toBe('source');
});

it('persists the repository browser tab selected by a popup and then by navigation', async () => {
  const session = { ...useSessionStore.getState().sessions[0], projectId: 1, isMainRepo: true };
  useSessionStore.setState({ sessions: [session] });
  vi.spyOn(API.sessions, 'getOrCreateMainRepoSession').mockResolvedValue({ success: true, data: session });
  const persist = vi.spyOn(panelApi, 'setActivePanel');
  createPanel.mockResolvedValueOnce({ success: true, data: tab('popup') });
  await act(async () => root.render(
    <ThemeProvider>
      <ProjectView projectId={1} projectName="Test" projectEnvironment={undefined} onConfigureIDE={() => {}} />
      <BrowserPanel panel={tab('source')} isActive={false} />
    </ThemeProvider>
  ));
  await act(async () => {
    window.dispatchEvent(new CustomEvent('browser-panel:popup-requested', {
      detail: { sourceSessionId: 's', sourcePanelId: 'source', url: 'https://example.com' },
    }));
  });
  expect(persist).toHaveBeenLastCalledWith('s', 'popup');
  await act(async () => requestBrowserNavigation({ sessionId: 's', panelId: 'source', url: 'https://example.org' }));
  expect(persist).toHaveBeenLastCalledWith('s', 'source');
});

it('keeps keyboard focus inside Set Tracking until Escape closes it', async () => {
  await render();
  await click('Set Tracking');
  const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
  expect(dialog?.contains(document.activeElement)).toBe(true);
  const closeTab = () => act(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true }));
  });
  closeTab();
  expect(deletePanel).not.toHaveBeenCalled();
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  closeTab();
  expect(deletePanel).toHaveBeenCalledWith('first');
});
