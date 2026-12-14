import { movedPositions, type TabMove } from '@shared/panelOrder';
import type { AgentState } from '@shared/types/agentStatus';
import type { NotifyAnswer, NotifyItem, NotifyRemoteCommand, NotifyReply, NotifySharedState } from '@shared/types/notify';
import type { OrchestrationPaneOverview, OrchestrationSessionOverview, OrchestrationSessionRecord, OrchestrationSessionView } from '@shared/types/orchestrationSession';
import type { PaneChatAgent } from '@shared/types/paneChat';
import type { SessionPanelLayout, TerminalPausedMark, ToolPanel } from '@shared/types/panels';
import type { RemotePwaAffordances, RemotePwaTerminalShortcut } from '@shared/types/remoteDaemon';
import type { RunpanePaneCreateRequest, RunpanePaneCreateResult, RunpanePauseResult, RunpanePauseScope, RunpaneWorkspaceStateResult } from '@shared/types/runpaneOrchestration';
import type { JsonValue } from '@shared/validation/boundaryDecoder';

import { DemoAutopilot, demoAutopilotItems } from './demoAutopilot';
import { demoChanges, demoFileDiff, demoFileText, demoFolder, demoLogs, demoSearch } from './demoFiles';
import { demoPageHtml } from './demoPages';
import { DEMO_PANES, DEMO_PROJECTS, DEMO_SESSION, DEMO_SESSION_BOARD, DEMO_SESSION_PAGES, demoMachines, demoNotifyItems, demoReply, shellScreen, type DemoPaneSeed, type DemoTool } from './demoData';

type Listener = (channel: string, args: JsonValue[]) => void;

interface DemoPane {
  id: string;
  name: string;
  projectId: number;
  baseBranch: string;
  isFavorite: boolean;
  favoritePinnedAt?: string;
  archived: boolean;
  isHidden?: boolean;
  createdAt: string;
  /** When it was last opened, as the host stores it: SQLite's UTC `YYYY-MM-DD HH:MM:SS`. */
  lastViewedAt?: string;
  panels: DemoPanel[];
}

interface DemoPanel {
  id: string;
  title: string;
  /** Set on a tab that is not a terminal. */
  tool?: DemoTool;
  agentType?: string;
  state: AgentState;
  buffer: string;
  /** Lines the agent prints once someone opens the tab. */
  pending: string[];
  /** What has been typed since the last Enter. */
  typed: string;
  /** Set while Pause has stopped this terminal tab. */
  paused?: TerminalPausedMark;
}

/** How long an answer waits for Undo before the agent gets it, as on the host. */
const UNDO_HOLD_MS = 3_000;
const LINE_EVERY_MS = 650;
const FINISH_AFTER_MS = 4_000;
export const NEEDS_COMPUTER = 'needs Pane on your own computer. The demo runs on this phone and connects to nothing.';
const MINUTE = 60_000;
const DEMO_PROFILE_LABEL = 'studio-mac';

const SHORTCUTS: RemotePwaTerminalShortcut[] = [
  { id: 'demo-s1', key: 't', label: 'Run the tests', text: 'pnpm test', enabled: true },
  { id: 'demo-s2', key: 'l', label: 'Lint and typecheck', text: 'pnpm lint && pnpm typecheck', enabled: true },
  { id: 'demo-s3', key: 'g', label: 'What changed?', text: 'git status --short', enabled: true },
];

const sqliteTime = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const openedAt = (pane: DemoPane) => (pane.lastViewedAt ? new Date(`${pane.lastViewedAt.replace(' ', 'T')}Z`).toISOString() : undefined);

/** The demo host's state: sample computers, Panes, a Session and questions, changed by what you do. */
export class DemoWorkspace {
  private readonly listeners = new Set<Listener>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private panes: DemoPane[];
  private notify: NotifyItem[];
  private revision = 1;
  /** Bumped by every answer and Undo, so a hold timer delivers only the answer it was set for. */
  private readonly answerGeneration = new Map<string, number>();
  private shortcuts = SHORTCUTS;
  private sessions: OrchestrationSessionRecord[];
  private readonly epoch: string;
  private readonly autopilot: DemoAutopilot;

  constructor(readonly startedAt: number = Date.now()) {
    this.epoch = `demo-${startedAt}`;
    this.panes = DEMO_PANES.map(seed => this.paneFromSeed(seed));
    this.notify = demoNotifyItems(startedAt);
    this.sessions = [this.sessionRecord(DEMO_SESSION.id, DEMO_SESSION.name, DEMO_SESSION.agent, { goal: DEMO_SESSION.goal })];
    this.panes.push(this.sessionPane(this.sessions[0], DEMO_SESSION.screen));
    // What you opened before: Home's Recent lists them.
    for (const [paneId, minutesAgo] of [[this.sessions[0].internalSessionId, 3], ['demo-fix-checkout-race', 8], ['demo-rate-limit', 20], ['demo-dark-mode', 35], ['demo-copy-review', 60]] as const) {
      this.pane(paneId).lastViewedAt = sqliteTime(startedAt - minutesAgo * MINUTE);
    }
    // Autopilot walks the sample Session: its planner's two approvals and one of its own.
    const session = { id: DEMO_SESSION.id, name: DEMO_SESSION.name, paneId: this.sessions[0].internalSessionId };
    this.notify.push(...demoAutopilotItems(startedAt, session));
    this.autopilot = new DemoAutopilot(session, () => this.notify, (channel, ...args) => this.emit(channel, ...args), startedAt);
    // One agent finishes soon after you arrive, so its Pane shows Ready.
    this.later(FINISH_AFTER_MS, () => this.setState('demo-react-19', 'demo-react-19-agent', 'idle'));
  }

  async invoke(channel: string, args: unknown[]): Promise<JsonValue> {
    const [first, second] = args;
    const autopilot = channel.startsWith('autopilot:') || channel.startsWith('chat-tab:') ? this.autopilot.invoke(channel, args) : undefined;
    if (autopilot !== undefined) return autopilot;
    switch (channel) {
      case 'sessions:get-all-with-projects': return this.projects(pane => !pane.archived);
      case 'sessions:get-archived-with-projects': return this.projects(pane => pane.archived).filter(project => project.sessions.length > 0);
      case 'sessions:mark-viewed':
        this.pane(first).lastViewedAt = sqliteTime(Date.now());
        this.emit('session:updated', { id: this.pane(first).id });
        return null;
      case 'sessions:get': return { id: this.pane(first).id, name: this.pane(first).name };
      case 'sessions:toggle-favorite': return this.toggleFavorite(this.pane(first));
      case 'sessions:delete': return this.setArchived(this.pane(first), true);
      case 'sessions:restore': return this.setArchived(this.pane(first), false);
      case 'sessions:permanent-delete': {
        const pane = this.pane(first);
        this.panes = this.panes.filter(candidate => candidate !== pane);
        this.emit('session:deleted', { id: pane.id });
        return null;
      }
      case 'projects:list-branches': return [
        { name: 'origin/main', isCurrent: false, hasWorktree: false, isRemote: true },
        { name: 'main', isCurrent: true, hasWorktree: false, isRemote: false },
        ...this.panes.filter(pane => pane.projectId === Number(first)).map(pane => ({ name: pane.name, isCurrent: false, hasWorktree: true, isRemote: false })),
      ];
      case 'runpane:panes:create': return this.createPane(first as RunpanePaneCreateRequest);
      case 'runpane:workspace:state': return this.workspaceState();
      case 'runpane:panes:pause':
      case 'runpane:panes:resume': {
        const pane = this.pane((first as { paneId?: string }).paneId);
        return this.setPaused({ kind: 'pane', paneId: pane.id, paneName: pane.name }, [pane], channel.endsWith('pause'));
      }
      case 'runpane:sessions:pause':
      case 'runpane:sessions:resume': {
        const session = this.session(first);
        return this.setPaused({ kind: 'session', sessionId: session.id, sessionName: session.name }, this.sessionPanes(session), channel.endsWith('pause'));
      }
      case 'runpane:panels:resume': {
        const panel = this.panel((first as { panelId?: string }).panelId);
        const pane = this.paneOfPanel(panel);
        if (pane) this.setPaused({ kind: 'panel', panelId: panel.id, paneId: pane.id }, [pane], false, [panel]);
        return { ok: true, panelId: panel.id, action: 'resumed', message: `Tab ${panel.title} resumed.` };
      }
      case 'runpane:panels:screen': {
        const panel = this.panel((first as { panelId?: string }).panelId);
        return { ok: true, panelId: panel.id, text: stripAnsi(panel.buffer) };
      }
      case 'runpane:workspaces:machines': return { ok: true, tailnet: 'you@example.com', domain: 'demo.invalid', machines: toJson(demoMachines()) };
      case 'runpane:glasses:list': return { devices: [] };
      case 'permission:getPending': return [];
      case 'permission:respond': return null;
      case 'notify:remote-snapshot': return toJson(this.notifySnapshot());
      case 'notify:remote-command': return this.notifyCommand(first as NotifyRemoteCommand);
      case 'orchestration-sessions:list': return toJson({ sessions: this.sessions.map(session => ({ ...session, paused: this.sessionMark(session), openedAt: openedAt(this.pane(session.internalSessionId)) })) });
      case 'orchestration-sessions:get': return toJson(this.sessionView(this.session(first)));
      case 'orchestration-sessions:overview': return toJson(this.sessionOverview(this.session(first)));
      case 'orchestration-sessions:create': return toJson(this.createSession(first as { name?: string; agent?: PaneChatAgent; isPinned?: boolean }));
      case 'orchestration-sessions:update': {
        const session = this.session(first);
        Object.assign(session, second as Partial<Pick<OrchestrationSessionRecord, 'isPinned' | 'archived'>>, { updatedAt: new Date().toISOString(), revision: session.revision + 1 });
        this.emit('orchestration-sessions:changed', { sessionId: session.id });
        return toJson(session);
      }
      case 'remote:pwa-affordances': return toJson(this.affordances());
      case 'remote:settings:update': return this.updateSettings(first as { terminalShortcuts?: RemotePwaTerminalShortcut[] });
      case 'mobile:push-status':
      case 'mobile:push-register':
      case 'mobile:push-controls': return {
        platform: (first as { platform?: string } | undefined)?.platform ?? 'ios',
        registration: 'not-registered', provider: 'missing-config', code: 'ERR_DEMO',
        message: `Notifications ${NEEDS_COMPUTER}`,
      };
      case 'mobile:push-revoke': return { ok: true };
      case 'credentials:shared:get': return {};
      case 'credentials:shared:apply': return null;
      case 'panels:list': return toJson(this.panelsOf(this.pane(first)));
      case 'panels:getActive': return toJson(this.panelsOf(this.pane(first))[0] ?? null);
      case 'panels:get-layout': return toJson(this.layoutOf(this.pane(first)));
      case 'panels:set-active': return null;
      case 'panels:update': return this.updatePanel(first, second as Partial<ToolPanel>);
      case 'panels:move': return this.movePanel(first as TabMove);
      case 'panels:read-browser-file': return { data: btoa(demoPageHtml(String(second))), contentType: 'text/html' };
      // Pages in the demo are sample files the phone reads, so this computer serves none to phones.
      case 'ports:list': return {
        host: DEMO_PROFILE_LABEL,
        ports: [{ port: 5173, pid: null, process: 'node', group: 'pane-terminal', kind: 'web' }],
        phone: { state: 'off', reason: 'the demo runs on this phone' },
      };
      case 'ports:phone-address': return null;
      case 'file:list': return toJson(demoFolder(String((first as { path?: string }).path ?? '')));
      case 'file:read': return toJson(demoFileText(String((first as { filePath: string }).filePath)));
      case 'file:search': return toJson(demoSearch(String((first as { pattern: string }).pattern)));
      case 'sessions:get-diff-manifest': return toJson(demoChanges());
      case 'sessions:get-file-diff': return toJson(demoFileDiff(String((args[2] as { path: string }).path)));
      case 'sessions:get-logs': return toJson(demoLogs(this.startedAt));
      case 'panels:create': return toJson(this.createPanel(first as { sessionId: string; title: string }));
      case 'panels:delete': return this.deletePanel(first);
      case 'panels:checkInitialized': return true;
      case 'panels:initialize': return true;
      case 'terminal:getState': return { scrollbackBuffer: this.panel(first).buffer, isAlternateScreen: false };
      case 'terminal:setVisibility':
        if (second === true) this.startStreaming(this.panel(first));
        return null;
      case 'terminal:input': return this.input(this.panel(first), String(second));
      case 'terminal:resize':
      case 'terminal:ack': return null;
      case 'terminal:clearScrollback':
        this.panel(first).buffer = '';
        return null;
      case 'terminal:getScrollbackClean': {
        const content = stripAnsi(this.panel(first).buffer);
        return { content, lineCount: content.split('\n').length, panelTitle: this.panel(first).title };
      }
      case 'terminal:upload-start':
      case 'terminal:paste-image':
      case 'terminal:paste-file': throw new Error(`Sending files ${NEEDS_COMPUTER}`);
      case 'voice:transcribe':
      case 'voice:finalize-streaming': throw new Error(`Voice ${NEEDS_COMPUTER}`);
      case 'runpane:glasses:create-pairing-secret': throw new Error(`Glasses ${NEEDS_COMPUTER}`);
      default: throw new Error(`That ${NEEDS_COMPUTER}`);
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.listeners.clear();
  }

  private emit(channel: string, ...args: JsonValue[]): void {
    for (const listener of this.listeners) listener(channel, args);
  }

  private later(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
  }

  // Panes

  private paneFromSeed(seed: DemoPaneSeed): DemoPane {
    const createdAt = new Date(this.startedAt - seed.minutesAgo * MINUTE).toISOString();
    const shell: DemoPanel = { id: `${seed.id}-shell`, title: 'Terminal', state: 'idle', buffer: shellScreen(seed), pending: [], typed: '' };
    const agent: DemoPanel | null = seed.agent
      ? { id: `${seed.id}-agent`, title: seed.agent.title, agentType: seed.agent.type, state: seed.state, buffer: seed.screen, pending: [...seed.stream ?? []], typed: '' }
      : null;
    if (!agent) shell.buffer = seed.screen;
    return {
      id: seed.id, name: seed.name, projectId: seed.projectId, baseBranch: seed.baseBranch,
      isFavorite: seed.favorite ?? false, favoritePinnedAt: seed.favorite ? createdAt : undefined,
      archived: false, createdAt, panels: [...agent ? [agent, shell] : [shell], ...toolPanels(seed.id, seed.tools)],
    };
  }

  private pane(id: unknown): DemoPane {
    const pane = this.panes.find(candidate => candidate.id === id);
    if (!pane) throw new Error('This sample Pane is gone. Pull down to refresh.');
    return pane;
  }

  private projects(include: (pane: DemoPane) => boolean) {
    return DEMO_PROJECTS.map((project, index) => ({
      ...project,
      active: index === 0,
      sessions: this.panes.filter(pane => pane.projectId === project.id && include(pane)).map(pane => ({
        id: pane.id, name: pane.name, baseBranch: pane.baseBranch, isFavorite: pane.isFavorite,
        archived: pane.archived, createdAt: pane.createdAt,
        ...(pane.lastViewedAt ? { lastViewedAt: pane.lastViewedAt } : {}),
        ...(pane.favoritePinnedAt ? { favoritePinnedAt: pane.favoritePinnedAt } : {}),
        ...(paneMark(pane) ? { paused: toJson(paneMark(pane)) } : {}),
      })),
    }));
  }

  private toggleFavorite(pane: DemoPane): JsonValue {
    pane.isFavorite = !pane.isFavorite;
    pane.favoritePinnedAt = pane.isFavorite ? new Date().toISOString() : undefined;
    this.emit('session:updated', { id: pane.id });
    return { isFavorite: pane.isFavorite, favoritePinnedAt: pane.favoritePinnedAt ?? null };
  }

  private setArchived(pane: DemoPane, archived: boolean): JsonValue {
    pane.archived = archived;
    this.emit(archived ? 'session:deleted' : 'session:created', { id: pane.id });
    return null;
  }

  private createPane(request: RunpanePaneCreateRequest): JsonValue {
    const repo = request.repo;
    const projectId = typeof repo === 'object' && 'id' in repo ? repo.id : DEMO_PROJECTS[0].id;
    const project = DEMO_PROJECTS.find(candidate => candidate.id === projectId) ?? DEMO_PROJECTS[0];
    const items = request.panes.map((item, index) => {
      const id = `demo-new-${Date.now()}-${index}`;
      const agentType = 'agent' in item.tool ? item.tool.agent : undefined;
      const seed: DemoPaneSeed = {
        id, name: item.name, projectId: project.id, baseBranch: item.baseBranch ?? 'origin/main', favorite: item.pinned,
        agent: agentType ? { title: agentType === 'codex' ? 'Codex' : agentType === 'claude' ? 'Claude Code' : agentType, type: agentType } : null,
        state: agentType ? 'working' : 'idle', minutesAgo: 0,
        screen: `Starting ${agentType ?? 'a shell'} in a new worktree of ${project.name}…\r\n`,
        stream: agentType ? demoReply(agentType, 'Ready when you are.') : undefined,
      };
      const pane = this.paneFromSeed(seed);
      this.panes.push(pane);
      this.emit('session:created', { id });
      if (agentType) this.later(FINISH_AFTER_MS, () => this.setState(id, `${id}-agent`, 'idle'));
      return { ok: true, index, name: item.name, pinned: item.pinned ?? false, paneId: id, sessionId: id, panelId: pane.panels[0].id };
    });
    const result: RunpanePaneCreateResult = {
      ok: true,
      repo: { ...project, active: project.id === DEMO_PROJECTS[0].id, sessionCount: this.panes.filter(pane => pane.projectId === project.id).length },
      items,
    };
    return toJson(result);
  }

  // Pause

  /** Pauses or resumes the terminal tabs of `panes` (or just `only`), as the host's pause channels do. */
  private setPaused(scope: RunpanePauseScope, panes: DemoPane[], paused: boolean, only?: DemoPanel[]): JsonValue {
    const tabs = panes.flatMap(pane => pane.panels.filter(panel => !panel.tool && (!only || only.includes(panel))).map(panel => ({ pane, panel })));
    const changed = tabs.filter(({ panel }) => Boolean(panel.paused) !== paused);
    const mark: TerminalPausedMark = { at: new Date().toISOString(), by: 'manual' };
    for (const { pane, panel } of changed) {
      panel.paused = paused ? mark : undefined;
      this.emit('panel:updated', toJson(this.panelsOf(pane).find(candidate => candidate.id === panel.id) ?? null));
    }
    for (const pane of panes) this.emit('session:updated', { id: pane.id });
    for (const session of this.sessions) {
      if (panes.some(pane => this.sessionPanes(session).includes(pane))) this.emit('orchestration-sessions:changed', { sessionId: session.id });
    }
    const result: RunpanePauseResult = {
      ok: true, action: paused ? 'paused' : 'resumed', scope,
      panelIds: changed.map(({ panel }) => panel.id), unchanged: tabs.length - changed.length, failed: [],
      message: paused ? 'Paused.' : 'Resumed.', nextCommand: '',
    };
    return toJson(result);
  }

  /** A Session's own Pane and the Panes it works with that are not archived. */
  private sessionPanes(session: OrchestrationSessionRecord): DemoPane[] {
    const ids = [session.internalSessionId, ...session.associations.map(association => association.paneId)];
    return this.panes.filter(pane => ids.includes(pane.id) && !pane.archived);
  }

  private sessionMark(session: OrchestrationSessionRecord): TerminalPausedMark | undefined {
    const marks = this.sessionPanes(session).map(paneMark);
    return marks.every(Boolean) ? marks.at(-1) : undefined;
  }

  // Agent status

  private workspaceState(): JsonValue {
    const at = new Date().toISOString();
    let gen = 0;
    const result: RunpaneWorkspaceStateResult = {
      ok: true, epoch: this.epoch, generation: this.panes.length,
      entries: this.panes.filter(pane => !pane.archived).map(pane => ({
        gen: ++gen, at, kind: 'agent.idle', source: 'agent', paneId: pane.id, paneName: pane.name, baseline: true,
        panels: pane.panels.filter(panel => !panel.tool).map(panel => ({ panelId: panel.id, title: panel.title, agentType: panel.agentType, agentState: panel.state, running: true })),
      })),
    };
    return toJson(result);
  }

  private setState(paneId: string, panelId: string, state: AgentState): void {
    const panel = this.panes.find(pane => pane.id === paneId)?.panels.find(candidate => candidate.id === panelId);
    if (!panel || panel.state === state) return;
    panel.state = state;
    this.emit('panel:agentStatus', { panelId, sessionId: paneId, state, reason: 'demo', ...(panel.agentType ? { agentType: panel.agentType } : {}) });
  }

  // Terminals

  private panelsOf(pane: DemoPane): ToolPanel[] {
    return pane.panels.map((panel, position) => ({
      id: panel.id, sessionId: pane.id, type: panel.tool?.type ?? 'terminal', title: panel.title,
      state: {
        isActive: position === 0, hasBeenViewed: true,
        ...(panel.agentType || panel.paused
          ? { customState: { ...(panel.agentType ? { agentType: panel.agentType } : {}), ...(panel.paused ? { paused: panel.paused } : {}) } }
          : panel.tool?.customState ? { customState: panel.tool.customState } : {}),
      },
      metadata: { createdAt: pane.createdAt, lastActiveAt: pane.createdAt, position },
    }));
  }

  private panel(id: unknown): DemoPanel {
    for (const pane of this.panes) {
      const panel = pane.panels.find(candidate => candidate.id === id);
      if (panel) return panel;
    }
    throw new Error('This sample terminal is gone.');
  }

  private paneOfPanel(panel: DemoPanel): DemoPane | undefined {
    return this.panes.find(pane => pane.panels.includes(panel));
  }

  private createPanel(request: { sessionId: string; title: string }): ToolPanel {
    const pane = this.pane(request.sessionId);
    const panel: DemoPanel = { id: `${pane.id}-tab-${Date.now()}`, title: request.title || 'Terminal', state: 'idle', buffer: '\x1b[90m$\x1b[0m ', pending: [], typed: '' };
    pane.panels.push(panel);
    this.emit('panel:created', toJson(this.panelsOf(pane).at(-1) ?? null));
    return this.panelsOf(pane).at(-1) as ToolPanel;
  }

  private updatePanel(id: unknown, updates: Partial<ToolPanel>): JsonValue {
    const panel = this.panel(id);
    const pane = this.paneOfPanel(panel);
    const customState = updates.state?.customState as DemoTool['customState'] | undefined;
    if (panel.tool && customState) panel.tool = { ...panel.tool, customState };
    if (updates.title) panel.title = updates.title;
    const updated = pane ? this.panelsOf(pane).find(candidate => candidate.id === panel.id) ?? null : null;
    this.emit('panel:updated', toJson(updated));
    return toJson(updated);
  }

  /** A sample Pane's tab order is its list, so a move reorders the list. */
  private movePanel(move: TabMove): null {
    const pane = this.paneOfPanel(this.panel(move.panelId));
    const positions = pane && movedPositions(pane.panels.map((panel, position) => ({ id: panel.id, position })), move);
    if (!pane || !positions) throw new Error('This sample tab is gone.');
    const placed = (panel: DemoPanel) => positions.get(panel.id) ?? pane.panels.indexOf(panel);
    pane.panels = pane.panels.toSorted((a, b) => placed(a) - placed(b));
    for (const panel of this.panelsOf(pane)) if (positions.has(panel.id)) this.emit('panel:updated', toJson(panel));
    return null;
  }

  private deletePanel(id: unknown): null {
    const panel = this.panel(id);
    const pane = this.paneOfPanel(panel);
    if (pane) pane.panels = pane.panels.filter(candidate => candidate !== panel);
    this.emit('panel:deleted', { panelId: panel.id, sessionId: pane?.id ?? null });
    return null;
  }

  private write(panel: DemoPanel, output: string): void {
    panel.buffer += output;
    this.emit('terminal:output', { panelId: panel.id, output });
  }

  /** Prints the tab's pending lines one at a time, then the agent finishes. */
  private startStreaming(panel: DemoPanel): void {
    const next = panel.pending.shift();
    if (next === undefined) return;
    this.later(LINE_EVERY_MS, () => {
      this.write(panel, panel.pending.length > 0 ? `${next}\r\n` : next);
      if (panel.pending.length > 0) this.startStreaming(panel);
      else {
        const pane = this.paneOfPanel(panel);
        if (pane && panel.agentType) this.setState(pane.id, panel.id, 'idle');
      }
    });
  }

  private input(panel: DemoPanel, data: string): JsonValue {
    for (const char of data) {
      if (char === '\r') {
        const text = panel.typed.trim();
        panel.typed = '';
        this.write(panel, '\r\n');
        if (!text) continue;
        panel.pending.push(...demoReply(panel.agentType, text));
        const pane = this.paneOfPanel(panel);
        if (pane && panel.agentType) this.setState(pane.id, panel.id, 'working');
        this.startStreaming(panel);
      } else if (char === '\x7f') {
        if (panel.typed) {
          panel.typed = panel.typed.slice(0, -1);
          this.write(panel, '\b \b');
        }
      } else if (char >= ' ') {
        panel.typed += char;
        this.write(panel, char);
      }
    }
    return null;
  }

  // Notify

  private notifySnapshot(): NotifySharedState {
    return {
      machine: 'studio-mac', epoch: this.epoch, revision: this.revision, enabled: true,
      items: this.notify,
      queue: this.notify.filter(item => item.state === 'waiting').map(item => item.id),
      hidden: [],
    };
  }

  private notifyChanged(): void {
    this.revision += 1;
    this.emit('notify:shared-changed', toJson(this.notifySnapshot()));
  }

  private notifyCommand(command: NotifyRemoteCommand): JsonValue {
    const item = this.notify.find(candidate => candidate.id === command.id);
    if (!item) throw new Error('This question is no longer waiting.');
    if (command.type === 'answer' && item.state === 'waiting' && 'picks' in command.answer && command.answer.text?.trim()) {
      // A typed reply: once the sample agent gets it, it is the answer, as Pane records a delivered reply.
      const { picks, text } = command.answer;
      const generation = this.nextAnswerGeneration(item.id);
      const reply: NotifyReply = { id: `${item.id}-reply-${generation}`, text: text.trim(), at: Date.now(), state: 'reading', reader: { kind: 'asker', name: item.source.agent } };
      if (picks.some(Boolean)) reply.picks = picks;
      this.replaceNotify({ ...item, reply, readyAgain: undefined });
      this.later(UNDO_HOLD_MS, () => this.takeReply(item.id, generation));
    } else if (command.type === 'fix-reply' && item.reply) {
      // The person's fix: a question goes back to waiting on the agent; an answer is recorded as typed.
      const reply: NotifyReply = { ...item.reply, fixed: command.as, state: command.as };
      if (command.as === 'question') this.replaceNotify({ ...item, state: 'waiting', resolvedAt: undefined, answerSummary: undefined, reply });
      else this.replaceNotify({ ...item, state: 'answered', resolvedAt: Date.now(), answerSummary: summarize(item, { picks: reply.picks ?? [], text: reply.text }), reply });
    } else if (command.type === 'answer' && item.state === 'waiting') {
      const generation = this.nextAnswerGeneration(item.id);
      this.replaceNotify({ ...item, state: 'sent', answerSummary: summarize(item, command.answer) });
      // Like a host, a secret is saved and delivered at once, with no Undo hold.
      if (item.ui === 'secret') this.deliver(item.id, generation);
      else this.later(UNDO_HOLD_MS, () => this.deliver(item.id, generation));
    } else if (command.type === 'undo' && item.state === 'sent') {
      this.nextAnswerGeneration(item.id);
      this.replaceNotify({ ...item, state: 'waiting', answerSummary: undefined });
    } else if (command.type === 'close' && item.state === 'waiting') {
      this.replaceNotify({ ...item, state: 'expired', resolvedAt: Date.now(), closed: { by: 'you', reason: command.reason ?? '', at: Date.now() } });
    } else if (command.type === 'reopen' && item.state === 'expired') {
      this.replaceNotify({ ...item, state: 'waiting', resolvedAt: undefined, closed: undefined });
    } else if (command.type === 'override' && item.state === 'answered') {
      this.replaceNotify({ ...item, corrections: [...(item.corrections ?? []), { summary: summarize(item, command.answer), by: 'you', at: Date.now() }] });
    } else if (command.type === 'dismiss' || command.type === 'skip' || command.type === 'remind') {
      return null;
    }
    this.notifyChanged();
    return null;
  }

  /** The sample agent read the reply: it takes it as the answer. */
  private takeReply(id: string, generation: number): void {
    const item = this.notify.find(candidate => candidate.id === id);
    if (item?.state !== 'waiting' || item.reply?.state !== 'reading' || this.answerGeneration.get(id) !== generation) return;
    const reply = { ...item.reply, state: 'answer' as const, deliveredAt: Date.now() };
    this.replaceNotify({ ...item, state: 'answered', resolvedAt: Date.now(), answerSummary: summarize(item, { picks: reply.picks ?? [], text: reply.text }), reply });
    this.notifyChanged();
    this.autopilot.answered(id);
  }

  private nextAnswerGeneration(id: string): number {
    const generation = (this.answerGeneration.get(id) ?? 0) + 1;
    this.answerGeneration.set(id, generation);
    return generation;
  }

  /** The hold ran out: the agent has its answer and gets back to work. */
  private deliver(id: string, generation: number): void {
    const item = this.notify.find(candidate => candidate.id === id);
    if (item?.state !== 'sent' || this.answerGeneration.get(id) !== generation) return;
    this.replaceNotify({ ...item, state: 'answered', resolvedAt: Date.now() });
    this.notifyChanged();
    this.autopilot.answered(id);
    // The question outlives its Pane when you delete the Pane first; then there is no agent to show.
    const { paneId, panelId } = item.source;
    const panel = this.panes.find(pane => pane.id === paneId)?.panels.find(candidate => candidate.id === panelId);
    if (!paneId || !panelId || !panel) return;
    this.setState(paneId, panelId, 'working');
    panel.pending.push('', `\x1b[32m●\x1b[0m Got it: ${item.answerSummary ?? 'thanks'}.`, '');
    this.startStreaming(panel);
    this.later(FINISH_AFTER_MS, () => this.setState(paneId, panelId, 'idle'));
  }

  private replaceNotify(next: NotifyItem): void {
    this.notify = this.notify.map(item => (item.id === next.id ? next : item));
  }

  // Sessions

  private sessionRecord(id: string, name: string, agent: PaneChatAgent, extra: Partial<OrchestrationSessionRecord> = {}): OrchestrationSessionRecord {
    const at = new Date(this.startedAt - 30 * MINUTE).toISOString();
    return {
      id, name, agent, archived: false, isPinned: false,
      internalSessionId: `${id}terminal__`,
      panelIds: { claude: `${id}claude`, codex: `${id}codex`, cursor: `${id}cursor`, opencode: `${id}opencode`, pi: `${id}pi`, agy: `${id}agy` },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [
        { paneId: 'demo-fix-checkout-race', panelIds: [], attachedAt: at },
        { paneId: 'demo-dark-mode', panelIds: [], attachedAt: at },
      ],
      activity: [], revision: 1, createdAt: at, updatedAt: at,
      ...extra,
    };
  }

  /** A Session's own hidden Pane, holding its agent's tab. */
  private sessionPane(session: OrchestrationSessionRecord, screen: string): DemoPane {
    const title = session.agent === 'codex' ? 'Codex' : session.agent === 'cursor' ? 'Cursor' : 'Claude Code';
    return {
      id: session.internalSessionId, name: session.name, projectId: 0, baseBranch: 'main', isFavorite: false,
      archived: false, isHidden: true, createdAt: session.createdAt,
      panels: [
        { id: session.panelIds[session.agent], title, agentType: session.agent, state: 'idle', buffer: screen, pending: [], typed: '' },
        ...toolPanels(session.internalSessionId, session.id === DEMO_SESSION.id ? DEMO_SESSION_PAGES : undefined),
      ],
    };
  }

  /** The sample Session as a desktop leaves it: its agent's chat on the left, its status page beside it. Other Panes show one tab. */
  private layoutOf(pane: DemoPane): SessionPanelLayout | null {
    if (pane.id !== this.sessions[0]?.internalSessionId) return null;
    const [chat, page] = pane.panels;
    if (!chat || !page) return null;
    return {
      version: 1,
      focusedGroupId: 'demo-left',
      root: {
        type: 'split', id: 'demo-split', direction: 'row', sizes: [1, 1],
        children: [
          { type: 'group', id: 'demo-left', panelIds: [chat.id], activePanelId: chat.id },
          { type: 'group', id: 'demo-right', panelIds: [page.id], activePanelId: page.id },
        ],
      },
    };
  }

  private session(selector: unknown): OrchestrationSessionRecord {
    const id = (selector as { sessionId?: string } | undefined)?.sessionId;
    const session = this.sessions.find(candidate => candidate.id === id);
    if (!session) throw new Error('Session not found');
    return session;
  }

  private sessionView(session: OrchestrationSessionRecord): OrchestrationSessionView<{ id: string; name: string }> {
    const pane = this.pane(session.internalSessionId);
    const panel = this.panelsOf(pane)[0];
    return { session, internalSession: { id: pane.id, name: session.name }, panel, agent: session.agent, cwd: '/Users/you/.pane/sessions/demo', guidePath: '/Users/you/.pane/guide.md', started: true };
  }

  /** What a Session's Overview tab reads: its Panes as they are now, with the sample's pull requests. */
  private sessionOverview(session: OrchestrationSessionRecord): OrchestrationSessionOverview {
    const sample = session.id === DEMO_SESSION.id;
    const panes = session.associations.map(({ paneId }): OrchestrationPaneOverview => {
      const pane = this.pane(paneId);
      const pr = sample ? DEMO_SESSION_BOARD.pulls[paneId] : undefined;
      return {
        paneId, name: pane.name, branch: pane.name, archived: pane.archived, missing: false,
        panels: pane.panels.map(panel => ({ panelId: panel.id, title: panel.title, type: panel.tool?.type ?? 'terminal', state: panel.state, initialized: true })),
        ...(pr && { pr: { number: pr.number, url: `https://github.com/acme/web/pull/${pr.number}`, state: 'open', checks: pr.checks, openedAt: this.ago(pr.openedMinutesAgo) } }),
      };
    });
    return {
      session, status: 'working', panes, refreshedAt: new Date().toISOString(),
      activity: panes.map(pane => ({
        id: `${pane.paneId}-now`, kind: pane.panels[0].state, message: '', at: this.ago(12), source: 'agent', paneId: pane.paneId, panelId: pane.panels[0].panelId,
      })),
      ...(sample && { previousOpenedAt: this.ago(60), statusFile: DEMO_SESSION_BOARD.statusFile }),
    };
  }

  private ago(minutes: number): string {
    return new Date(this.startedAt - minutes * MINUTE).toISOString();
  }

  private createSession(input: { name?: string; agent?: PaneChatAgent; isPinned?: boolean }): OrchestrationSessionView<{ id: string; name: string }> {
    const id = `__orchestration_session_demo-${Date.now()}__`;
    const session = this.sessionRecord(id, input.name?.trim() || 'New Session', input.agent ?? 'claude', {
      isPinned: input.isPinned ?? false, associations: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    this.sessions.push(session);
    this.panes.push(this.sessionPane(session, '\x1b[1m>\x1b[0m '));
    this.emit('orchestration-sessions:changed', { sessionId: id });
    return this.sessionView(session);
  }

  // Settings

  private affordances(): RemotePwaAffordances {
    return {
      terminalShortcuts: this.shortcuts,
      customCommands: [{ name: 'review-bot', command: './bin/review-bot' }],
      sessionAgents: { agents: ['claude', 'codex', 'cursor'], defaultAgent: 'claude' },
      moveTabs: true,
      voiceTranscription: {
        availableModes: [], defaultMode: 'streaming',
        configured: { cleanup: false, recorded: false, streaming: false, fal: false, deepgram: false, openRouter: false },
        modes: {
          streaming: { label: 'Live', priceLabel: '', latencyLabel: '', recommended: true },
          recorded: { label: 'Recorded', priceLabel: '', latencyLabel: '', recommended: false },
        },
      },
    };
  }

  private updateSettings(patch: { terminalShortcuts?: RemotePwaTerminalShortcut[] }): JsonValue {
    const keys = Object.keys(patch ?? {});
    if (!patch?.terminalShortcuts || keys.length !== 1) throw new Error(`Voice ${NEEDS_COMPUTER}`);
    this.shortcuts = patch.terminalShortcuts;
    this.emit('remote:settings-changed', {});
    return toJson(this.affordances());
  }
}

function summarize(item: NotifyItem, answer: NotifyAnswer): string {
  // A secret's value never shows anywhere, as on a host.
  if (item.ui === 'secret') return 'approved' in answer ? 'Declined' : `Saved as ${item.secret?.project}/${item.secret?.name}`;
  if ('choice' in answer) return answer.choice;
  if ('approved' in answer) return answer.approved ? 'Approved' : 'Denied';
  if ('picks' in answer) {
    const picked = answer.picks.filter(Boolean).join(' · ');
    const text = answer.text?.trim();
    return text ? `“${text}”${picked ? ` (picked: ${picked})` : ''}` : picked;
  }
  if ('answers' in answer) return answer.answers.map(({ pick, words }) => [pick, words && `“${words}”`].filter(Boolean).join(' — ')).join(' · ');
  return answer.text;
}

/** A Pane is paused while every terminal tab is. */
function paneMark(pane: DemoPane): TerminalPausedMark | undefined {
  const terminals = pane.panels.filter(panel => !panel.tool);
  return terminals.length > 0 && terminals.every(panel => panel.paused) ? terminals[0].paused : undefined;
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n/g, '\n');
}

/** The demo's typed records travel as JSON, like a host's replies. */
function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function toolPanels(paneId: string, tools: DemoTool[] = []): DemoPanel[] {
  return tools.map((tool, index) => ({ id: `${paneId}-${tool.type}-${index}`, title: tool.title, tool, state: 'idle', buffer: '', pending: [], typed: '' }));
}
