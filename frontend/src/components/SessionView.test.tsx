// @vitest-environment happy-dom
import { act, memo, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionPanelLayout, ToolPanel } from '../../../shared/types/panels';
import { ThemeProvider } from '../contexts/ThemeContext';
import { useConfigStore } from '../stores/configStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { useSessionView } from '../hooks/useSessionView';
import { SessionProvider } from '../contexts/SessionProvider';
import { useSession } from '../contexts/SessionContext';
import { clearProjects, useProjects } from '../hooks/useProjects';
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
      getAll: async () => ({ success: true, data: [] }),
      resolveRunScript: async () => ({ success: true, data: null }),
      detectBranch: async () => ({ success: true, data: 'main' }),
    },
    sessions: {
      getOutput: async () => ({ success: true, data: [] }),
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

function ProjectName() {
  return <output>{useProjects()?.[0]?.name}</output>;
}

it('shares one project read across views and ignores older settings and hosts', async () => {
  const answer: Array<(name: string) => void> = [];
  vi.spyOn(API.projects, 'getAll').mockImplementation(() => new Promise(resolve => {
    answer.push(name => resolve({ success: true, data: [{ id: 1, name }] }));
  }));
  await act(async () => root.render(<><ProjectName /><ProjectName /></>));
  expect(answer).toHaveLength(1);
  await act(async () => { window.dispatchEvent(new Event('project-changed')); });
  expect(answer).toHaveLength(2);
  await act(async () => answer[1]('Renamed'));
  await act(async () => answer[0]('Original'));
  expect(container.textContent).toBe('RenamedRenamed');

  await act(async () => { window.dispatchEvent(new Event('project-changed')); });
  await act(async () => clearProjects());
  await act(async () => answer[2]('Previous host'));
  expect(container.textContent).toBe('');
  await act(async () => {
    window.dispatchEvent(new Event('project-changed'));
    window.dispatchEvent(new Event('project-sessions-refresh'));
  });
  expect(answer).toHaveLength(4);
  await act(async () => answer[3]('Incoming'));
  expect(container.textContent).toBe('IncomingIncoming');
});

it.each([
  { reason: 'the host disconnected', reply: { success: false, error: 'Host disconnected' }, message: 'Host disconnected' },
  { reason: 'the list omitted the project', reply: { success: true, data: [] }, message: 'could not find project 1' },
])('lets a project retry the first shared read when $reason', async ({ reply, message }) => {
  const getAll = vi.spyOn(API.projects, 'getAll')
    .mockResolvedValueOnce(reply)
    .mockResolvedValueOnce({ success: true, data: [{ id: 1, name: 'Shop' }] });
  useNavigationStore.getState().navigateToProject(1);
  try {
    await act(async () => root.render(<ThemeProvider><SessionView /><ProjectName /></ThemeProvider>));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(message);
    await click('Retry');
    expect(getAll).toHaveBeenCalledTimes(2);
    expect(container.querySelector('output')?.textContent).toBe('Shop');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    act(() => useNavigationStore.getState().navigateToSessions());
  }
});

function OutputStatus() {
  const session = useSessionStore(state => state.getActiveSession());
  const { outputLoadState, loadError } = useSessionView(session);
  return <output>{loadError ?? outputLoadState}</output>;
}

function deferredOutput() {
  let resolve!: (result: { success: boolean; data?: { type: string; data: string }[]; error?: string }) => void;
  const promise = new Promise<Parameters<typeof resolve>[0]>(done => { resolve = done; });
  return { promise, resolve };
}

it('requests output on selection and keeps B loading when A fails late', async () => {
  const a = deferredOutput();
  const b = deferredOutput();
  const read = vi.spyOn(API.sessions, 'getOutput').mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const first = useSessionStore.getState().sessions[0];
  useSessionStore.setState({ sessions: [first, { ...first, id: 'b', status: 'initializing' }] });
  await act(async () => root.render(<ThemeProvider><OutputStatus /></ThemeProvider>));
  await act(async () => {
    const selected = useSessionStore.getState().setActiveSession('b');
    expect(read.mock.calls).toEqual([['s'], ['b']]);
    await selected;
  });
  await act(async () => a.resolve({ success: false, error: 'stale failure' }));
  expect(container.textContent).toBe('loading');
  await act(async () => b.resolve({ success: true, data: [{ type: 'stdout', data: 'new' }] }));
  expect(container.textContent).toBe('loaded');
  expect(useSessionStore.getState().getActiveSession()?.output).toEqual(['new']);
});

it('keeps the second visit to A when the first read returns last', async () => {
  const old = deferredOutput();
  const latest = deferredOutput();
  vi.spyOn(API.sessions, 'getOutput').mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ success: true, data: [] }).mockReturnValueOnce(latest.promise);
  const first = useSessionStore.getState().sessions[0];
  useSessionStore.setState({ sessions: [first, { ...first, id: 'b' }] });
  await act(async () => root.render(<ThemeProvider><OutputStatus /></ThemeProvider>));
  await act(async () => {
    const { setActiveSession } = useSessionStore.getState();
    await Promise.all([setActiveSession('b'), setActiveSession('s')]);
  });
  await act(async () => latest.resolve({ success: true, data: [{ type: 'stdout', data: 'current' }] }));
  await act(async () => old.resolve({ success: true, data: [{ type: 'stdout', data: 'stale' }] }));
  expect(useSessionStore.getState().getActiveSession()?.output).toEqual(['current']);
});

it('shows a slow output read and coalesces notifications received while it was pending', async () => {
  vi.useFakeTimers();
  try {
    const initial = deferredOutput();
    const trailing = deferredOutput();
    const read = vi.spyOn(API.sessions, 'getOutput').mockReturnValueOnce(initial.promise).mockReturnValueOnce(trailing.promise);
    await act(async () => root.render(<ThemeProvider><OutputStatus /></ThemeProvider>));
    await act(async () => {
      for (let i = 0; i < 3; i++) {
        window.dispatchEvent(new CustomEvent('session-output-available', { detail: { sessionId: 's' } }));
        await vi.advanceTimersByTimeAsync(1100);
      }
      initial.resolve({ success: true, data: [{ type: 'stdout', data: 'first' }] });
    });
    expect(useSessionStore.getState().getActiveSession()?.output).toEqual(['first']);
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => trailing.resolve({ success: true, data: [{ type: 'stdout', data: 'complete' }] }));
    expect(useSessionStore.getState().getActiveSession()?.output).toEqual(['complete']);
  } finally {
    vi.useRealTimers();
  }
});

it('drops a pending read and its queued follow-up when the active Pane closes', async () => {
  vi.useFakeTimers();
  try {
    const initial = deferredOutput();
    const read = vi.spyOn(API.sessions, 'getOutput').mockReturnValueOnce(initial.promise);
    await act(async () => root.render(<ThemeProvider><OutputStatus /></ThemeProvider>));
    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-output-available', { detail: { sessionId: 's' } }));
      useSessionStore.getState().deleteSession(useSessionStore.getState().sessions[0]);
      initial.resolve({ success: false, error: 'closed' });
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(container.textContent).toBe('idle');
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('cancels an initializing retry when the running Pane supplies fresh output', async () => {
  vi.useFakeTimers();
  try {
    const read = vi.spyOn(API.sessions, 'getOutput')
      .mockResolvedValueOnce({ success: false, error: 'starting' })
      .mockResolvedValueOnce({ success: true, data: [{ type: 'stdout', data: 'ready' }] });
    const first = useSessionStore.getState().sessions[0];
    useSessionStore.setState({ sessions: [{ ...first, status: 'initializing' }] });
    await act(async () => root.render(<ThemeProvider><OutputStatus /></ThemeProvider>));
    expect(container.textContent).toBe('error');
    await act(async () => { useSessionStore.setState({ sessions: [{ ...first, status: 'running' }] }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(useSessionStore.getState().getActiveSession()?.output).toEqual(['ready']);
  } finally {
    vi.useRealTimers();
  }
});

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

it('draws nothing again for another Pane\'s tabs, and still follows its own', async () => {
  const drawn = vi.fn();
  await act(async () => root.render(<ThemeProvider><Profiler id="view" onRender={drawn}><SessionView /></Profiler></ThemeProvider>));
  drawn.mockClear();
  const other = { ...tab('elsewhere'), sessionId: 'other' };
  await act(async () => {
    const store = usePanelStore.getState();
    store.setPanels('other', [other]);
    store.setActivePanel('other', 'elsewhere');
    store.setLayout('other', { version: 1, focusedGroupId: 'only', root: { type: 'group', id: 'only', panelIds: ['elsewhere'], activePanelId: 'elsewhere' } });
    store.setFocusedGroup('other', 'only');
    store.updatePanelState({ ...other, title: 'Renamed elsewhere' });
  });
  expect(drawn).not.toHaveBeenCalled();

  await act(async () => updated({ ...tab('first'), title: 'Renamed here' }));
  expect(drawn).toHaveBeenCalled();
  expect(container.textContent).toContain('Renamed here');
});

it('does not draw again as time passes', async () => {
  vi.useFakeTimers();
  try {
    const drawn = vi.fn();
    const running = { ...useSessionStore.getState().sessions[0], status: 'running' as const };
    useSessionStore.setState({ sessions: [running] });
    function View() {
      useSessionView(running);
      return null;
    }
    await act(async () => root.render(<ThemeProvider><Profiler id="view" onRender={drawn}><View /></Profiler></ThemeProvider>));
    drawn.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(drawn).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('opens no terminal in a Pane whose tabs were not read because a repository shows', async () => {
  vi.spyOn(API.projects, 'getAll').mockResolvedValue({ success: true, data: [{ id: 1, name: 'Shop' }] });
  usePanelStore.setState({ panels: { s: [{ ...tab('shell'), type: 'terminal' }] } });
  useNavigationStore.getState().navigateToProject(1);
  try {
    await render();
    expect(createPanel).not.toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's', type: 'terminal' }));
  } finally {
    act(() => useNavigationStore.getState().navigateToSessions());
  }
});

it('gives views of the Pane the same value until something in it changes', () => {
  const drawn = vi.fn();
  const Reader = memo(() => { drawn(useSession()?.trackingBranch); return null; });
  const session = useSessionStore.getState().sessions[0];
  const reader = <Reader />;
  const show = (branch: string) => act(() => root.render(<SessionProvider session={session} trackingBranch={branch}>{reader}</SessionProvider>));
  show('origin/main');
  show('origin/main');
  expect(drawn.mock.calls).toEqual([['origin/main']]);
  show('origin/next');
  expect(drawn.mock.calls).toEqual([['origin/main'], ['origin/next']]);
});
