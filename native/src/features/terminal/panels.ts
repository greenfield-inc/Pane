import { menuChatAgents } from '@shared/chatAgentMenu';
import { AGENT_LAUNCH_PRESETS } from '@shared/constants/agentLaunchPresets';
import type { ChatAgentEntry } from '@shared/types/chatTab';
import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';
import type { EditorPanelState, ToolPanel, ToolPanelType } from '@shared/types/panels';
import type { RemotePwaCustomCommand } from '@shared/types/remoteDaemon';

import type { Column } from './sessionSplit';

/** How the phone draws a tab. A placeholder names the computer, where the tab opens. */
export type TabView = 'terminal' | 'chat' | 'browser' | 'explorer' | 'diff' | 'editor' | 'file-diff' | 'logs' | 'device' | 'overview' | 'approvals' | 'files' | 'placeholder';

/** Where a tab of one type opens on this app. */
interface TabPlace {
  /** The column it opens in where Home is docked, as on the desktop: agents and terminals left, everything else beside them. */
  column: Column;
}

/** A type the phone draws, or one it doesn't, with what its placeholder says about why. */
export type PhoneTab = TabPlace & (
  | { view: Exclude<TabView, 'placeholder'> }
  | { view: 'placeholder'; title: string; reason: string }
);

/**
 * Every tab type and what the phone does with it. A type added to `ToolPanelType` fails the type
 * check here until someone picks its view and column, or writes why the phone only names it.
 */
const PHONE_TABS = {
  terminal: { view: 'terminal', column: 'left' },
  chat: { view: 'chat', column: 'left' },
  browser: { view: 'browser', column: 'right' },
  explorer: { view: 'explorer', column: 'right' },
  diff: { view: 'diff', column: 'right' },
  editor: { view: 'editor', column: 'right' },
  logs: { view: 'logs', column: 'right' },
  device: { view: 'device', column: 'right' },
  computer: { view: 'placeholder', column: 'right', title: 'Computer', reason: 'This computer’s screen shows in Pane on your Mac.' },
  notes: { view: 'placeholder', column: 'right', title: 'Notes', reason: 'Notes are written and drawn on the computer.' },
  dashboard: { view: 'placeholder', column: 'right', title: 'Dashboard', reason: 'The dashboard’s charts and lists show on the computer.' },
  'setup-tasks': { view: 'placeholder', column: 'right', title: 'Setup tasks', reason: 'Setup tasks run once, on the computer.' },
} satisfies Record<ToolPanelType, PhoneTab>;

/** What the phone does with this tab's type. A computer on a newer Pane can send a type this app has never heard of. */
export function phoneTab(panel: Pick<ToolPanel, 'type' | 'title'>): PhoneTab {
  const known: Partial<Record<ToolPanelType, PhoneTab>> = PHONE_TABS;
  return known[panel.type] ?? { view: 'placeholder', column: 'right', title: panel.title, reason: 'This tab shows on the computer.' };
}

export function tabView(panel: ToolPanel): TabView {
  if (overviewSessionId(panel) !== undefined) return 'overview';
  if (panel.id.startsWith(APPROVALS_TAB)) return 'approvals';
  if (panel.id.startsWith(FILES_TAB)) return 'files';
  const { view } = phoneTab(panel);
  return view === 'editor' && (panel.state.customState as EditorPanelState | undefined)?.diff ? 'file-diff' : view;
}

const OVERVIEW_TAB = 'session-overview:';

/**
 * A Session's Overview tab. The host keeps no panel for it: the desktop draws it under this same id
 * (`sessionOverviewTabId`), so a wide phone mirrors the desktop's split with it, and it never closes.
 */
function overviewPanel(session: Pick<OrchestrationSessionRecord, 'id'>, chat: ToolPanel): ToolPanel {
  return { id: `${OVERVIEW_TAB}${session.id}`, sessionId: chat.sessionId, type: 'dashboard', title: 'Overview', state: { isActive: false }, metadata: chat.metadata };
}

/** The Session an Overview tab shows, or undefined for any other tab. */
export function overviewSessionId(panel: Pick<ToolPanel, 'id'>): string | undefined {
  return panel.id.startsWith(OVERVIEW_TAB) ? panel.id.slice(OVERVIEW_TAB.length) : undefined;
}

const APPROVALS_TAB = 'session-approvals:';

/** Known before the Session is read, so its route can name this tab from the first press. */
export const sessionApprovalsTabId = (sessionId: string): string => `${APPROVALS_TAB}${sessionId}`;

/** A Session's Approvals on a phone: a tab only this screen draws, like the Overview. The host has no panel for it. */
export function sessionApprovalsPanel(view: { session: Pick<OrchestrationSessionRecord, 'id'>; panel: ToolPanel }): ToolPanel {
  return { id: sessionApprovalsTabId(view.session.id), sessionId: view.panel.sessionId, type: 'dashboard', title: 'Approvals', state: { isActive: false }, metadata: view.panel.metadata };
}

const FILES_TAB = 'session-files:';

export const sessionFilesTabId = (sessionId: string): string => `${FILES_TAB}${sessionId}`;

/** A Session's Files: a tab only this app draws, on a phone and beside the docked Home. The host has no panel for it. */
export function sessionFilesPanel(view: { session: Pick<OrchestrationSessionRecord, 'id'>; panel: ToolPanel }): ToolPanel {
  return { id: sessionFilesTabId(view.session.id), sessionId: view.panel.sessionId, type: 'dashboard', title: 'Files', state: { isActive: false }, metadata: view.panel.metadata };
}

/** The tabs this app draws by itself: the host has none to bring forward or close. */
export function isOwnTab(panel: ToolPanel): boolean {
  const view = tabView(panel);
  return view === 'overview' || view === 'approvals' || view === 'files';
}

/** Strip groups, as the web phone app sorts them: agents and terminals, pages, Explorer and Diff, other tabs, desktop-only tabs. */
const STRIP_GROUP: Record<ToolPanelType, number> = {
  terminal: 0,
  chat: 0,
  browser: 1,
  explorer: 2,
  diff: 2,
  editor: 3,
  logs: 3,
  notes: 4,
  dashboard: 4,
  'setup-tasks': 4,
  device: 1,
  computer: 1,
};

/**
 * Every tab of a pane, in strip order; each group keeps the pane's tab order. A phone paired Read
 * only gets terminals and chats, also from a list saved before.
 */
export function stripPanels(panels: readonly ToolPanel[], readOnly = false): ToolPanel[] {
  return panels.filter(panel => !readOnly || panel.type === 'terminal' || panel.type === 'chat').sort((a, b) => STRIP_GROUP[a.type] - STRIP_GROUP[b.type] || a.metadata.position - b.metadata.position);
}

/**
 * Whether the phone moves to this tab when the computer brings it forward: only tabs on the
 * desktop's stage that the phone draws. Explorer and Diff live in the desktop's side panel and
 * are often reported as active, so the phone never jumps to them.
 */
export function followsHost(panel: ToolPanel): boolean {
  return panel.type !== 'explorer' && panel.type !== 'diff' && tabView(panel) !== 'placeholder';
}

/**
 * The tab to show: the one picked on this phone while it still exists, else
 * the host's active tab when the phone follows it there, else the first tab.
 */
export function pickPanel(
  panels: readonly ToolPanel[],
  selectedId: string | null,
  hostActiveId: string | null | undefined,
): ToolPanel | null {
  return panels.find(panel => panel.id === selectedId)
    ?? panels.find(panel => panel.id === hostActiveId && followsHost(panel))
    ?? panels[0]
    ?? null;
}

/**
 * A Session's tabs, as on desktop: its current agent's chat first, its Overview beside it, then the
 * workspace's own tabs. Chats of agents the Session no longer uses stay hidden.
 */
export function sessionWorkspacePanels(
  view: { session: Pick<OrchestrationSessionRecord, 'id' | 'panelIds'>; panel: ToolPanel },
  panels: readonly ToolPanel[],
): ToolPanel[] {
  const chatIds = new Set(Object.values(view.session.panelIds));
  const chat = panels.find(panel => panel.id === view.panel.id) ?? view.panel;
  return [chat, overviewPanel(view.session, chat), ...panels.filter(panel => !chatIds.has(panel.id))];
}

export interface NewPanelOption {
  id: string;
  title: string;
  /** The line under the title in the Add tool list. */
  description: string;
  /** Command the host runs when the panel starts; none opens a shell. */
  initialCommand?: string;
  /** The agent's brand icon key (the agents config's `icon`, or the catalog entry's). */
  iconKey?: string;
  /** A chat tab for this agent id instead of a terminal. */
  chat?: string;
  /** A chat tab running an Agent Farm profile, asked for before it opens. */
  chatProfile?: true;
}

/** The web app's Add tool menu: the chat agents, a shell, the agent presets, then the host's custom commands. */
export function newPanelOptions(customCommands: readonly RemotePwaCustomCommand[], chatTabs = false, catalog?: readonly ChatAgentEntry[]): NewPanelOption[] {
  // With chat tabs on (D-15), agents open as chats first; their terminal versions follow.
  const chats: NewPanelOption[] = chatTabs ? [
    ...menuChatAgents(catalog).map(agent => ({ id: `chat-${agent.id}`, title: agent.label, description: `Chat with ${agent.label} on the computer`, iconKey: agent.icon, chat: agent.id })),
    { id: 'chat-profile', title: 'Agent Farm profile…', description: 'Chat with an Agent Farm profile on the computer', chatProfile: true },
  ] : [];
  return [
    ...chats,
    { id: 'terminal', title: 'Terminal', description: 'Start a shell on the remote host' },
    ...AGENT_LAUNCH_PRESETS.map(preset => ({
      id: preset.id,
      title: chatTabs ? `${preset.title} in Terminal` : preset.title,
      description: `Run ${preset.command}`,
      iconKey: preset.iconKey,
      initialCommand: preset.command,
    })),
    ...customCommands.map((command, index) => ({
      id: `custom-${index}`,
      title: command.name,
      description: command.command,
      initialCommand: command.command,
    })),
  ];
}

/** `panels:create` arguments for a new terminal tab. */
export function createPanelRequest(sessionId: string, option: NewPanelOption) {
  return {
    sessionId,
    type: 'terminal' as const,
    title: option.title,
    ...(option.id.startsWith('custom-') && { metadata: { autoTitle: false } }),
    initialState: option.initialCommand ? { customState: { initialCommand: option.initialCommand } } : undefined,
  };
}
