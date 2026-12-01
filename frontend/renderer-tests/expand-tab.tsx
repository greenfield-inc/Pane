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
import { BrowserLayer, BrowserSlot } from '../src/components/panels/browser/BrowserLayer';
import { useExpandHotkeys } from '../src/components/expand/useExpandHotkeys';
import { useConfigStore } from '../src/stores/configStore';
import { useNotifyStore } from '../src/stores/notifyStore';
import { useApprovalColumnStore } from '../src/stores/approvalColumnStore';
import { useExpandedTabStore } from '../src/stores/expandedTabStore';
import type { AppConfig } from '../src/types/config';
import '../src/index.css';

// Expand a tab to fill the window (T-161): a browser tab in a split, drawn by the real BrowserLayer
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
  // The toolbar's Ports count: nothing listening.
  invoke: (channel: string) => (channel === 'ports:list' ? Promise.resolve({ host: 'this machine', ports: [] }) : empty()),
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

// SAFETY: tests/renderer/expand-tab.renderer.ts declares this hook's shape.
Object.assign(window, { expandTabTest: {
  expanded: () => useExpandedTabStore.getState().expandedId,
  showTab: (tab: string) => useApprovalColumnStore.getState().setTab('approvals', item.id, tab),
} });

function Hotkeys() {
  useExpandHotkeys();
  return null;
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
    <div className="flex h-screen flex-col bg-bg-primary">
      <div className="h-[38px] shrink-0 bg-bg-chrome" data-testid="window-title-bar" />
      <div className="flex min-h-0 flex-1">
        <aside className="w-[240px] shrink-0 border-r border-border-primary p-3 text-text-primary" data-testid="sidebar">Sidebar</aside>
        <div className="w-[420px] shrink-0 border-r border-border-primary" data-testid="split-left"><Chat /></div>
        <div className="relative flex min-w-0 flex-1" data-testid="split-right">
          {surface === 'approval'
            ? <ApprovalColumn surface="approvals" itemId={item.id} order={[item.id]} onSelect={() => undefined} groupLabel="To-dos approvals" items={[item]} />
            : surface === 'autopilot'
              ? <div className="flex min-w-0 flex-1 flex-col"><AutopilotStack /></div>
              : <BrowserSlot panel={browserPanel} isActive />}
        </div>
      </div>
    </div>
    <BrowserLayer />
  </ThemeProvider>,
);
