import { useEffect, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem, type NotifySnapshot } from '../../shared/types/notify';
import { DEFAULT_APPEARANCE } from '../../shared/types/appearance';
import { createDefaultRemoteDaemonConfig } from '../../shared/types/remoteDaemon';
import type { ToolPanel } from '../../shared/types/panels';
import { ThemeProvider } from '../src/contexts/ThemeProvider';
import { ApprovalColumn } from '../src/components/approvals/ApprovalColumn';
import { AutopilotStack } from '../src/components/autopilot/AutopilotStack';
import { useAutopilotStore } from '../src/stores/autopilotStore';
import type { AutopilotSnapshot } from '../../shared/types/autopilot';
import type { TodoAttachment, TodoDetail, TodoRecord } from '../../shared/types/todos';
import { TodoSplit } from '../src/components/todos/page/TodoSplit';
import type { TodoSplitItem } from '../src/components/todos/page/splitTabs';
import { expandMenuItem } from '../src/components/expand/expandMenu';
import { browserExpandId } from '../src/stores/expandedTabStore';
import { BrowserLayer, BrowserSlot } from '../src/components/panels/browser/BrowserLayer';
import { useCollapseWhenMaximized, useExpandHotkeys } from '../src/components/expand/useExpandHotkeys';
import { useConfigStore } from '../src/stores/configStore';
import { useNotifyStore } from '../src/stores/notifyStore';
import { useApprovalColumnStore } from '../src/stores/approvalColumnStore';
import { useNavigationStore } from '../src/stores/navigationStore';
import { useExpandedTabStore } from '../src/stores/expandedTabStore';
import type { AppConfig } from '../../shared/types/config';
import '../src/index.css';

// Expand a tab to fill the main content (T-161): a browser tab in a split, drawn by the real BrowserLayer
// and BrowserPanel, and a page in the real approval column, beside a sidebar and a scrolled chat.
// Only Electron's transport is faked: an `on…` method subscribes and never fires, any other method
// resolves an empty reply.
const unsubscribe = () => undefined;
const empty = () => Promise.resolve({ success: true, data: null });
const method = (name: string) => (name.startsWith('on') ? () => unsubscribe : empty);
// A namespace (`events`, `remoteDaemon`) is also callable, as `invoke` is.
const namespace = (name: string) => new Proxy(method(name), { get: (_target, key) => method(String(key)) });
const api = {
  // No snapshot: the theme follows the system (the test's colour scheme).
  appearanceSnapshot: undefined,
  // No walled-off pages (D-680): plain Chromium has no <webview>, so the Explainer shows in its
  // same-origin frame, as in the web app. The desktop's walled-off page gets Esc and the Expand key
  // the way every webview page does (useGuestEscape, main's key forwarding).
  approvalPages: undefined,
  // The toolbar's Ports count: nothing listening.
  invoke: (channel: string) => (channel === 'ports:list' ? Promise.resolve({ host: 'this machine', ports: [] }) : empty()),
  // An approval's Explainer: a long page Pane writes, in its sandboxed frame.
  machines: { read: () => Promise.resolve({ data: { kind: 'template', html: `<!doctype html><html><body style="margin:0;padding:16px;font:14px system-ui"><label>Note <input aria-label="Explainer note"></label>${Array.from({ length: 120 }, (_, line) => `<p>Explainer line ${line + 1}: what is being decided and why.</p>`).join('')}</body></html>` } }) },
  // A document on the Autopilot stack (&doc=text): its text, which plain Chromium shows (it has no <webview>).
  autopilot: { readDoc: (file: string) => Promise.resolve({ kind: 'text', path: file, text: Array.from({ length: 60 }, (_, line) => `Round 13 notes, line ${line + 1}: the to-dos and Forms direction.`).join('\n') }) },
};
// SAFETY: `key in target` checked it is one of the fixture's own fields.
Object.defineProperty(window, 'electronAPI', { configurable: true, value: new Proxy(api, { get: (target, key) => (key in target ? target[key as keyof typeof target] : namespace(String(key))) }) });

// SAFETY: a fixture config with the fields these surfaces read.
useConfigStore.setState({ config: {
  appearance: DEFAULT_APPEARANCE, theme: DEFAULT_APPEARANCE.theme, remoteDaemon: createDefaultRemoteDaemonConfig(),
  analytics: { enabled: false }, customCommands: [], defaultOrchestratorAgent: 'claude', keyboardShortcutOverrides: {},
} as AppConfig });

const PAGE_URL = `${location.origin}/renderer-tests/expand-tab.html#page`;
const surface = new URLSearchParams(location.search).get('surface') ?? 'split';

const browserPanel: ToolPanel = {
  id: 'b1', sessionId: 'pane-1', type: 'browser', title: 'prototype.html',
  state: { isActive: true, customState: { currentUrl: PAGE_URL } },
  metadata: { createdAt: new Date(0).toISOString(), lastActiveAt: new Date(0).toISOString(), position: 0 },
};

const item: NotifyItem = {
  id: 'q19', ui: 'options', title: 'Q-19: To-dos round 13, the prototypes',
  choices: [{ label: 'Ship it', recommended: true }, { label: 'Wait' }],
  links: [{ label: 'Web prototype', url: PAGE_URL }],
  source: { name: 'todos-feature', agent: 'Claude' }, state: 'waiting', createdAt: Date.now() - 60_000,
};
const snapshot: NotifySnapshot = {
  settings: DEFAULT_NOTIFY_SETTINGS, items: [item], queue: [item.id], hidden: [], strip: null, stripSurface: null, pausedUntil: null,
  shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
};
useNotifyStore.setState({ snapshot });
// The Autopilot stack (?surface=autopilot): one entry whose page is the mock-up.
// SAFETY: a fixture snapshot with the fields the stack reads (its state and stack).
useAutopilotStore.setState({ snapshot: {
  state: 'running',
  stack: { shownId: 'e1', entries: [{ id: 'e1', ref: { kind: 'url', url: PAGE_URL }, title: 'Web prototype for round 13', addedAt: Date.now() - 60_000, tabs: [
    new URLSearchParams(location.search).get('doc') === 'text' ? { kind: 'file', label: 'round-13-notes.md', path: '/tmp/round-13-notes.md' } : { kind: 'url', label: 'Web prototype', url: PAGE_URL },
  ] }] },
} as AutopilotSnapshot });
useApprovalColumnStore.setState((state) => ({ open: { ...state.open, approvals: { itemId: item.id, tab: 'link:0:Web prototype' } } }));

// The browser tab's slot: shown, switched away (another tab in its split), or closed.
type SlotState = 'active' | 'inactive' | 'closed';
let slotState: SlotState = new URLSearchParams(location.search).has('inactive') ? 'inactive' : 'active';
const slotListeners = new Set<() => void>();
const setSlot = (next: SlotState) => { slotState = next; for (const listener of slotListeners) listener(); };
const subscribeSlot = (listener: () => void) => { slotListeners.add(listener); return () => slotListeners.delete(listener); };

// The Session sidebar's own maximize (local state in Pane), whether the right sidebar is mounted, and
// a split with a second browser tab mounted later.
interface LayoutState { asideMaximized: boolean; rightShown: boolean; browserSplit: boolean }
let layoutState: LayoutState = { asideMaximized: false, rightShown: true, browserSplit: false };
const layoutListeners = new Set<() => void>();
const setLayout = (next: Partial<LayoutState>) => { layoutState = { ...layoutState, ...next }; for (const listener of layoutListeners) listener(); };
const useLayout = () => useSyncExternalStore((listener) => { layoutListeners.add(listener); return () => layoutListeners.delete(listener); }, () => layoutState);

const lateBrowserPanel: ToolPanel = { ...browserPanel, id: 'b2', title: 'late.html' };

// SAFETY: tests/renderer/expand-tab.renderer.ts declares this hook's shape.
Object.assign(window, { expandTabTest: {
  expanded: () => useExpandedTabStore.getState().expandedId,
  showTab: (tab: string) => useApprovalColumnStore.getState().setTab('approvals', item.id, tab),
  setSlot,
  collapse: () => useExpandedTabStore.getState().collapse(),
  // The tab menu's Expand, on the browser tab: `select` shows the tab first, as the strip's menu does.
  menuExpand: (select: boolean) => expandMenuItem(browserExpandId(browserPanel.id), select ? () => setSlot('active') : undefined).onClick?.(),
  maximize: (region: 'sidebar' | 'right-panel' | null) => useNavigationStore.getState().setMaximizedRegion(region),
  maximizeAside: (on: boolean) => setLayout({ asideMaximized: on }),
  menuExpandDisabled: () => expandMenuItem(browserExpandId(browserPanel.id)).disabled === true,
  showRightSidebar: (on: boolean) => setLayout({ rightShown: on }),
  mountBrowserSplit: () => setLayout({ browserSplit: true }),
  // A split mounted in the main content (the Session's approval split opening), or taken away.
  mountStageChild: () => {
    const child = document.createElement('div');
    child.dataset.testid = 'late-split';
    child.innerHTML = '<button type="button">Late split</button>';
    document.querySelector('[data-testid="main-content"] > [data-testid="right-sidebar"]')!.before(child);
  },
  // Drags a sidebar's edge (a width in pixels), or hides the right one (0).
  sidebarWidth: (side: 'left' | 'right', width: number) => {
    const element = document.querySelector<HTMLElement>(`[data-testid="${side === 'left' ? 'sidebar' : 'right-sidebar'}"]`)!;
    element.style.width = `${width}px`;
    element.style.display = width === 0 ? 'none' : '';
  },
} });

function Slot() {
  const state = useSyncExternalStore(subscribeSlot, () => slotState);
  return state === 'closed' ? <div className="p-4 text-text-secondary">Another tab</div> : <BrowserSlot panel={browserPanel} isActive={state === 'active'} />;
}

// A to-do with the mock-up attached (?surface=todo), its split showing the attachment.
const attachment: TodoAttachment = { id: 1, todoNumber: 7, kind: 'mockup', target: PAGE_URL, label: 'Web prototype', addedBy: 'you', source: 'attached', addedAt: Date.now() - 60_000 };
/** The fields of a to-do the split reads. */
type FixtureTodo = Pick<TodoDetail, 'machine' | 'attachments'> & { todo: Pick<TodoRecord, 'number' | 'ref' | 'title'> };
const fixtureTodo: FixtureTodo = { todo: { number: 7, ref: 'T-7', title: 'Review the web prototype' }, machine: 'This Mac', attachments: [{ attachments: [attachment] }] };
// SAFETY: the split reads only FixtureTodo's fields of a to-do.
const todoDetail = fixtureTodo as TodoDetail;
const todoItem: TodoSplitItem = { kind: 'attachment', attachment };


/** The details sidebar, kept beside an expanded tab; maximized (⌘K ⌘M), it spreads over the stage as Pane's does. */
function RightSidebar() {
  const { asideMaximized, rightShown } = useLayout();
  const maximized = useNavigationStore((state) => state.maximizedRegion === 'right-panel') || asideMaximized;
  useCollapseWhenMaximized(asideMaximized);
  if (!rightShown) return null;
  return (
    // Inline width: Tailwind builds only classes it finds under src/.
    <aside className={maximized ? 'absolute inset-0 z-20 bg-bg-primary p-3 text-text-primary' : 'relative shrink-0 border-l border-border-primary p-3 text-text-primary'}
      style={maximized ? undefined : { width: 260 }} data-expand-keep data-testid="right-sidebar">
      Details <button type="button">Refresh</button>
    </aside>
  );
}

function Hotkeys() {
  useExpandHotkeys();
  return null;
}

/** A maximized region makes the splits it covers inert, as Pane's center column is (SessionView, SessionWorkspacePanels). */
function InertWhenMaximized() {
  const navigation = useNavigationStore((state) => state.maximizedRegion !== null);
  const { asideMaximized } = useLayout();
  const covered = navigation || asideMaximized;
  useEffect(() => {
    const splits = document.querySelectorAll('[data-testid="split-left"], [data-testid="split-right"]');
    for (const split of splits) split.toggleAttribute('inert', covered);
  }, [covered]);
  return null;
}

/** A split with a second browser tab, mounted on demand. */
function LateBrowserSplit() {
  const { browserSplit } = useLayout();
  return browserSplit ? <div className="relative w-[200px] shrink-0" data-testid="late-browser-split"><BrowserSlot panel={lateBrowserPanel} isActive /></div> : null;
}

function Chat() {
  return (
    <div className="h-full overflow-y-auto p-4 text-[13px] text-text-secondary" data-testid="chat-scroll">
      {Array.from({ length: 80 }, (_, index) => <p key={index} className="py-1">Chat line {index + 1}</p>)}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <Hotkeys />
    <InertWhenMaximized />
    <div className="flex h-screen flex-col bg-bg-primary">
      <div className="h-[38px] shrink-0 bg-bg-chrome" data-testid="window-title-bar" />
      <div className="flex min-h-0 flex-1">
        <aside className="w-[240px] shrink-0 border-r border-border-primary p-3 text-text-primary" data-testid="sidebar">Sidebar</aside>
        {/* The main content: both splits, and the details sidebar kept on its right. */}
        <div className="relative flex min-w-0 flex-1" data-expand-stage data-testid="main-content">
        <div className="flex w-[420px] shrink-0 flex-col border-r border-border-primary" data-testid="split-left">
          {/* Always on screen, like the Diff tab's file list: never a popup that keeps Esc (F-1). */}
          <div role="listbox" aria-label="Changed files" className="shrink-0 border-b border-border-primary p-2 text-[12px] text-text-secondary" data-testid="persistent-listbox">
            <div role="option" aria-selected="true">README.md</div>
          </div>
          {/* &slot: a browser tab shown in this split too, beside the approval (G-1). */}
          {surface === 'approval' && new URLSearchParams(location.search).has('slot') && <div className="relative h-48 shrink-0"><Slot /></div>}
          <div className="min-h-0 flex-1"><Chat /></div>
        </div>
        <div className="relative flex min-w-0 flex-1" data-testid="split-right">
          {surface === 'approval'
            ? <ApprovalColumn surface="approvals" itemId={item.id} order={[item.id]} onSelect={() => undefined} groupLabel="To-dos approvals" items={[item]} />
            : surface === 'autopilot'
              ? <div className="flex min-w-0 flex-1 flex-col"><AutopilotStack /></div>
              : surface === 'todo'
                ? <TodoSplit detail={todoDetail} split={{ all: [todoItem], extras: [], closed: [], items: [todoItem], active: 0, hidden: false, reveal: null, todoShown: false }} dispatch={() => undefined} approval={null} onOpenApproval={() => undefined} onCloseApproval={() => undefined} onAttached={() => undefined} idBase="fixture" />
                : <Slot />}
        </div>
        <LateBrowserSplit />
        <RightSidebar />
        </div>
      </div>
    </div>
    <BrowserLayer />
  </ThemeProvider>,
);
