import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { ToolPanel, CreatePanelRequest, PanelEventType, PanelActivationRequest, PanelOpenPlacement, ToolPanelState, ToolPanelMetadata, ToolPanelType, LogsPanelState, TerminalPanelState, TerminalCommand, TerminalPausedMark, BrowserPanelState, commandOf } from '../../../shared/types/panels';
import { getPaneEventSink, getPaneWebviewContextMap } from '../core/runtime';
import { databaseService } from './database';
import { splitPanelBufferState } from '../database/panelBuffers';
import { panelEventBus } from './panelEventBus';
import { withLock } from '../utils/mutex';
import type { AnalyticsManager } from './analyticsManager';
import type { PaneEventArgument } from '../core/eventSink';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { assertHostBrowserFileNavigation } from './browserPanelFiles';
import { savedSessions } from './orchestrationSessionStore';
import { sessionWorkspacePath } from './sessionWorkspace';
import { getAppDirectory } from '../utils/appDirectory';
import { clearPanelSessionIdLog } from './agents/chosenSessionLaunch';
import { withSessionFolderAccess } from './agents/sessionFolderAccess';
import { sessionSnapshotForTab } from './agentFarm/sessionSnapshot';
import { profilesOn } from './agentFarm/profilesFeature';
import { PaneError, reasonOf } from '../../../shared/paneError';
import type { ChatPanelState } from '../../../shared/types/chatTab';
import { teammatePaneCaller } from '../daemon/commandRegistry';
import { followsClaudeTitle } from './claudeTabTitle';

function logsPanelState(panel: ToolPanel): LogsPanelState {
  // SAFETY: Callers first discriminate `panel.type === 'logs'`; this state is
  // created and persisted by the logs manager as LogsPanelState.
  return panel.state.customState as LogsPanelState;
}

class PanelManager {
  initialSnapshot: (sessionId: string) => Promise<string> = async () => {
    throw new PaneError('ERR_SESSION_UNAVAILABLE', 'Pane is still starting.', 'Try again in a moment.');
  };

  private readonly deletedListeners = new Set<(panelId: string, panel?: ToolPanel) => void>();

  /** Hears a tab closing for good (not a move to another Pane), with the tab as it was when its Pane is still there. */
  onPanelDeleted(listener: (panelId: string, panel?: ToolPanel) => void): () => void {
    this.deletedListeners.add(listener);
    return () => { this.deletedListeners.delete(listener); };
  }

  /**
   * Tells `onPanelDeleted` listeners that these tabs are gone for good. A tab closed on its own
   * calls it; so do paths that delete a Pane's rows wholesale (permanent deletion, a Pane moved
   * to another machine), since the per-tab close never runs for them.
   */
  announcePanelsDeleted(panelIds: Iterable<string>, panel?: ToolPanel): void {
    for (const panelId of panelIds) {
      for (const listener of this.deletedListeners) {
        try {
          listener(panelId, panel);
        } catch (err) {
          console.error(`[PanelManager] deletion listener failed for ${panelId}`, err);
        }
      }
    }
  }

  private panels = new Map<string, ToolPanel>();
  // Sessions that have been archived during this process lifetime.
  // Used by getPanel / getPanelsForSession to skip re-caching from DB
  // fallback after cleanupSessionPanelsInMemory has cleared the Map.
  // Without this, a post-archive event (e.g. a PTY exit handler) that
  // calls getPanel(archivedPanelId) would re-populate the cache and
  // silently undo the L3 cleanup.
  // Also the hidden owner Panes of archived Sessions, whose own rows can stay open (`setOwnersArchived`).
  private archivedSessionIds = new Set<string>();
  /**
   * Each open Pane's tabs in order, by id, so listing them again reads no rows. The tabs themselves stay in
   * `panels`. Every change to a Pane's tabs drops its entry (`forgetPanelList`), before the write.
   */
  private readonly panelLists = new Map<string, readonly string[]>();
  /** The database's `externalWriteMark` when `panelLists` was last good. */
  private externalWriteMark = -1;
  private analyticsManager: AnalyticsManager | null = null;

  setAnalyticsManager(analyticsManager: AnalyticsManager | null): void {
    this.analyticsManager = analyticsManager;
  }

  /** Lists this Pane's tabs from the database next time. Whoever writes a tab's row without this manager calls it. */
  forgetPanelList(sessionId: string): void {
    this.panelLists.delete(sessionId);
  }

  /** Archived Sessions' hidden owner Panes: their tabs leave memory and stay out until the Session is restored. */
  setOwnersArchived(paneIds: readonly string[], archived: boolean): void {
    for (const paneId of paneIds) {
      if (archived) this.archivedSessionIds.add(paneId);
      else this.archivedSessionIds.delete(paneId);
      this.forgetPanelList(paneId);
    }
    for (const panel of this.panels.values()) {
      if (this.archivedSessionIds.has(panel.sessionId)) this.panels.delete(panel.id);
    }
  }

  private sendRendererEvent(channel: string, ...args: PaneEventArgument[]): void {
    getPaneEventSink().send(channel, ...args);
  }

  private announceActivation(request: PanelActivationRequest): void {
    this.sendRendererEvent('panel:activeChanged', request);
  }

  constructor() {
    // Clean up restart-only state; other panels are loaded on demand
    this.loadPanelsFromDatabase();
  }
  
  private loadPanelsFromDatabase(): void {
    // This will be called on app startup to restore panel state
    // But we don't start any processes - that happens lazily
    console.log('[PanelManager] Loading panels requiring restart cleanup...');
    
    // Load only panels requiring restart cleanup; terminal state is loaded on demand.
    const startupPanels = databaseService.getPanelsForStartup();
    
    // Clean up any stale running states in logs panels
    startupPanels.forEach(panel => {
      if (panel.type === 'logs' && panel.state?.customState) {
        const logsState = logsPanelState(panel);
        if (logsState.isRunning) {
          // Reset the running state since processes don't survive app restarts
          logsState.isRunning = false;
          // Also clear process-related fields
          logsState.processId = undefined;
          logsState.endTime = new Date().toISOString();
          // Update in database
          databaseService.updatePanel(panel.id, {
            state: panel.state
          });
        }
      }
      // Browser panels used to be created as permanent default tabs. Those
      // legacy defaults (marked permanent, never opened by the user) are
      // dropped; Browser is now an ordinary tool opened from the "+" menu.
      if (panel.type === 'browser' && panel.metadata?.permanent) {
        databaseService.deletePanel(panel.id);
        return;
      }
      // The page a popup's tab held ended with the last run, however that ended: it is an ordinary tab now.
      if (panel.type === 'browser' && panel.state?.customState && 'signInPopup' in panel.state.customState) {
        panel.state.customState = { ...panel.state.customState, signInPopup: undefined };
        databaseService.updatePanel(panel.id, { state: panel.state });
      }
      // Cache the panel
      this.panels.set(panel.id, panel);
    });
  }
  
  /**
   * `hostFileGrant` is set only by host code that has already checked a file
   * entry URL itself (`panels:open-html-file`); requests never carry it.
   */
  async createPanel(request: CreatePanelRequest, options: { hostFileGrant?: boolean } = {}): Promise<ToolPanel> {
    return await withLock(`panel-creation-${request.sessionId}`, async () => {
      // When user manually creates a panel, remove it from the closed panel types list
      // This allows auto-creation to work again in the future if they close it again and create a new session
      databaseService.removeClosedPanelType(request.sessionId, request.type);

      const panelId = request.id ?? randomUUID();
      const existingPanel = this.getPanel(panelId);
      if (existingPanel) {
        return existingPanel;
      }
      
      // No await between this read and the insert. The same rows back the cached active flags.
      const existing = this.getPanelsForSession(request.sessionId);
      const typeCount = existing.filter(panel => panel.type === request.type).length + 1;
      const title = request.title || `${request.type.charAt(0).toUpperCase()}${request.type.slice(1)} ${typeCount}`;
      
      // Create initial state
      // Handle both formats: { customState: {...} } and direct panel state {...}
      const providedState = request.initialState;
      const customState = (providedState && 'customState' in providedState)
        ? decodeBoundary(providedState.customState, boundary.jsonObject)
        : providedState ?? {};

      const state: ToolPanelState = {
        isActive: false,
        hasBeenViewed: false,
        customState
      };
      if (request.type === 'terminal') {
        // Snapshot the association at creation, so later association does not
        // silently change the access of an existing tab (including lazy shells).
        // CLI launches may already carry it for prompt/staged-command preparation.
        // SAFETY: This branch creates terminal panels; their custom state uses TerminalPanelState.
        const terminalState = customState as TerminalPanelState;
        if (!terminalState.orchestrationSessionId && !terminalState.sessionFolder) {
          try {
            const sessions = savedSessions();
            const session = sessions.find(item => item.associations.some(association => association.paneId === request.sessionId));
            const folder = session && sessionWorkspacePath(session.id);
            if (folder && fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
              terminalState.sessionFolder = folder;
              if (terminalState.initialCommand) {
                const tool = withSessionFolderAccess({ title, command: terminalState.initialCommand, agent: 'claude', launchMode: terminalState.launchMode }, folder);
                if (terminalState.launchCommand === terminalState.initialCommand) terminalState.launchCommand = tool.command;
                terminalState.initialCommand = tool.command;
              }
            }
          } catch (error) {
            console.warn(`[PanelManager] Could not configure Session access for terminal ${panelId}: ${reasonOf(error)}. The terminal will open without Session access; Session storage was left unchanged. Next: Check ${path.join(getAppDirectory(), 'orchestration-sessions.json')} and the associated Session folder for invalid data or unreadable paths, repair the data or permissions, then open a new terminal tab.`);
          }
        }
      }
      // T-110 (D-2, D-4): a tab in a Session's Panes takes the Session's Agent Farm snapshot as it opens, and keeps it.
      // SAFETY: terminal and chat custom state both carry these optional fields (TerminalPanelState, ChatPanelState).
      const tabState = customState as Pick<TerminalPanelState, 'orchestrationSessionId' | 'agentFarmSnapshot' | 'pendingSnapshotSessionId'>;
      if ((request.type === 'terminal' || request.type === 'chat') && profilesOn() && tabState.agentFarmSnapshot === undefined) {
        try {
          const sessions = savedSessions();
          Object.assign(tabState, sessionSnapshotForTab(sessions, { paneId: request.sessionId, orchestrationSessionId: tabState.orchestrationSessionId }, sessionWorkspacePath));
        } catch (error) {
          console.warn(`[PanelManager] Tab ${panelId} opens without its Session's Agent Farm snapshot, so agent-farm in it reads the installed plugins: ${reasonOf(error)}`);
        }
      }
      if (!options.hostFileGrant) assertHostBrowserFileNavigation(request.type, state);
      
      // Create metadata (merge with any provided overrides)
      const metadata: ToolPanelMetadata = {
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        position: existing.length ? Math.max(...existing.map(panel => panel.metadata.position)) + 1 : 0,
        ...request.metadata, // Apply any metadata overrides (like permanent flag)
        // A caller may add the teammate tag (Switch to chat keeps the terminal's), never clear one.
        teammate: teammatePaneCaller() ?? request.metadata?.teammate,
      };
      
      const shouldActivate = request.activate !== false;
      if (shouldActivate && request.announceActivation && metadata.openPlacement === 'split') metadata.shownAt = new Date().toISOString();

      // Create panel object
      const panel: ToolPanel = {
        id: panelId,
        sessionId: request.sessionId,
        type: request.type,
        title,
        state,
        metadata
      };
      
      this.forgetPanelList(request.sessionId);
      if (shouldActivate) {
        databaseService.createPanelAndSetActive(panel);
        for (const previous of existing) previous.state.isActive = false;
        panel.state.isActive = true;
      } else {
        databaseService.createPanel(panel);
      }
      // As on a database read, terminal bytes stay in panel_buffers.
      panel.state = splitPanelBufferState(panel.state).state;
      this.panels.set(panelId, panel);
      
      // Emit IPC event to notify frontend
      this.sendRendererEvent('panel:created', panel);
      if (shouldActivate && request.announceActivation) {
        this.announceActivation({ sessionId: request.sessionId, panelId, placement: panel.metadata.openPlacement });
      }

      // Track terminal panel creation analytics (only for new panels, not restoration)
      if (request.type === 'terminal' && this.analyticsManager) {
        this.analyticsManager.track('terminal_panel_created', {
          session_id_hash: this.analyticsManager.hashSessionId(request.sessionId),
          terminal_count: typeCount
        });
      }

      console.log(`[PanelManager] Created panel ${panelId} of type ${request.type} for session ${request.sessionId}`);

      return panel;
    });
  }
  
  async ensureDiffPanel(sessionId: string): Promise<void> {
    const panels = this.getPanelsForSession(sessionId);
    const hasDiff = panels.some(p => p.type === 'diff');

    if (!hasDiff) {
      console.log(`[PanelManager] Creating diff panel for session ${sessionId}`);
      await this.createPanel({
        sessionId,
        type: 'diff',
        title: 'Diff',
        metadata: { permanent: true }
      });
    }
  }

  async ensureExplorerPanel(sessionId: string): Promise<void> {
    const panels = this.getPanelsForSession(sessionId);
    const hasExplorer = panels.some(p => p.type === 'explorer');

    if (!hasExplorer) {
      console.log(`[PanelManager] Creating explorer panel for session ${sessionId}`);
      await this.createPanel({
        sessionId,
        type: 'explorer',
        title: 'Explorer',
        metadata: { permanent: true }
      });
    }
  }

  async deletePanel(panelId: string): Promise<void> {
    return await withLock(`panel-delete-${panelId}`, async () => {
      const panel = this.getPanel(panelId);
      if (!panel) {
        console.warn(`[PanelManager] Panel ${panelId} not found for deletion`);
        return;
      }

      // Check if panel is permanent
      if (panel.metadata.permanent) {
        console.warn(`[PanelManager] Cannot delete permanent panel ${panelId}`);
        return;
      }

      // Clean up event subscriptions
      panelEventBus.unsubscribePanel(panelId);

      // If this was the active panel, activate another one
      const activePanelId = databaseService.getActivePanelId(panel.sessionId);
      if (activePanelId === panelId) {
        // Prefer a working tab: Explorer and Review live in the inspector rail,
        // so activating one of those would leave the stage empty.
        const otherPanels = this.getPanelsForSession(panel.sessionId).filter(p => p.id !== panelId);
        const nextPanel = otherPanels.find(p => p.type !== 'explorer' && p.type !== 'diff') ?? otherPanels[0];
        if (nextPanel) {
          await this.rememberActivePanel(panel.sessionId, nextPanel.id);
        } else {
          await this.rememberActivePanel(panel.sessionId, null);
        }
      }

      // Track that this panel type was explicitly closed by the user
      // This prevents auto-recreation when the session is reopened
      // Editor tabs are opened per file, so closing one says nothing about
      // wanting the type back.
      if (panel.type !== 'editor') {
        databaseService.addClosedPanelType(panel.sessionId, panel.type);
      }

      // Remove from database
      this.forgetPanelList(panel.sessionId);
      databaseService.deletePanel(panelId);
      if (panel.type === 'terminal') clearPanelSessionIdLog(panelId);

      // Remove from cache
      this.panels.delete(panelId);

      // Emit IPC event to notify frontend
      this.sendRendererEvent('panel:deleted', { panelId, sessionId: panel.sessionId });
      this.announcePanelsDeleted([panelId], panel);

      console.log(`[PanelManager] Deleted panel ${panelId} and marked ${panel.type} as closed for session`);
    });
  }
  
  async movePanel(panelId: string, sourceId: string, targetId: string): Promise<void> {
    await withLock(`panel-update-${panelId}`, async () => {
      const panel = this.getPanel(panelId);
      if (!panel || panel.sessionId !== sourceId) throw new Error('Chat ownership changed');
      const previousId = databaseService.getActivePanelId(targetId);
      this.forgetPanelList(sourceId);
      this.forgetPanelList(targetId);
      databaseService.movePanel(panelId, sourceId, targetId);
      panel.sessionId = targetId;
      const previous = previousId ? this.panels.get(previousId) : undefined;
      if (previous?.sessionId === targetId) previous.state.isActive = false;
      panel.state.isActive = true;
      if (this.isArchived(targetId)) this.panels.delete(panelId);
      this.sendRendererEvent('panel:deleted', { panelId, sessionId: sourceId });
      this.sendRendererEvent('panel:created', panel);
    });
  }

  async updatePanel(panelId: string, updates: Partial<ToolPanel>, titleSource: 'manual' | 'automatic' = 'manual'): Promise<void> {
    return await withLock(`panel-update-${panelId}`, async () => {
      const panel = this.getPanel(panelId);
      if (!panel) {
        console.warn(`[PanelManager] Panel ${panelId} not found for update`);
        return;
      }
      // Check ownership under the same lock as a rename, including a rename to the default title.
      const automatic = titleSource === 'automatic';
      if (automatic && (!followsClaudeTitle(panel) || panel.title === updates.title)) return;
      let metadata: ToolPanelMetadata | undefined = updates.metadata && {
        ...updates.metadata, teammate: panel.metadata.teammate, autoTitle: panel.metadata.autoTitle,
      };
      if (panel.type === 'terminal' && updates.title !== undefined) {
        metadata = { ...(metadata ?? panel.metadata), autoTitle: automatic };
      }
      if (panel.type === 'terminal' && updates.state?.customState) {
        // Only Pause and Resume write the pause mark, only commitProgramResume writes the resume
        // record, and only updateCommand writes the command; a stale renderer or remote snapshot
        // keeps all three.
        // SAFETY: This database row belongs to the terminal panel above.
        const current = databaseService.getPanel(panelId)?.state.customState as TerminalPanelState | undefined;
        // SAFETY: An update to a terminal panel carries terminal state.
        const customState: TerminalPanelState = { ...(updates.state.customState as TerminalPanelState), paused: current?.paused, programResume: current?.programResume, command: current?.command };
        updates = { ...updates, state: { ...updates.state, customState } };
      } else if (panel.type === 'browser' && updates.state?.customState) {
        // Only main writes who drives a tab, its page size and what agents did on it (ipc/browser.ts); the tab's own URL saves keep them.
        // SAFETY: This database row belongs to the browser panel above.
        const current = databaseService.getPanel(panelId)?.state.customState as BrowserPanelState | undefined;
        const update = updates.state.customState;
        let customState = update;
        if (current?.driver && !('driver' in update)) customState = { ...customState, driver: current.driver };
        if (current?.pageSize && !('pageSize' in update)) customState = { ...customState, pageSize: current.pageSize };
        if (current?.agentUse && !('agentUse' in update)) customState = { ...customState, agentUse: current.agentUse };
        // The page that opened the tab is only for its first load: a save without it follows that load.
        if (current?.openedFrom && !('openedFrom' in update)) customState = { ...customState, openedFrom: undefined };
        updates = { ...updates, state: { ...updates.state, customState } };
      } else if (panel.type === 'chat' && updates.state?.customState) {
        // A chat tab's state belongs to the host's chat runtime (commitChatTab);
        // a viewer's panel update must never replace it.
        updates = { ...updates, state: { ...updates.state, customState: databaseService.getPanel(panelId)?.state.customState } };
      }
      
      // Update in database. A refused write (state over the ceiling) is
      // already logged there with the panel, size and largest key; the cache
      // and renderer keep the last accepted state.
      assertHostBrowserFileNavigation(panel.type, updates.state ?? panel.state, panel.state);
      this.forgetPanelList(panel.sessionId);
      const written = databaseService.updatePanel(panelId, {
        title: updates.title,
        state: updates.state,
        metadata
      });
      if (!written) return;
      
      // Update in cache. Terminal bytes are stored in panel_buffers, so the
      // cached state (and the panel:updated payload) never carries them.
      if (updates.title !== undefined) panel.title = updates.title;
      if (updates.state !== undefined) {
        const { state } = splitPanelBufferState(updates.state);
        // SQLite removes cleared keys. A later tab switch no longer reloads the cache.
        panel.state = { ...state, isActive: databaseService.getActivePanelId(panel.sessionId) === panelId };
        if (state.customState) {
          panel.state.customState = Object.fromEntries(Object.entries(state.customState).filter(([, value]) => value !== undefined));
        }
      }
      if (metadata) panel.metadata = metadata;
      
      // Emit IPC event to notify frontend
      this.sendRendererEvent('panel:updated', panel);
      
      console.log(`[PanelManager] Updated panel ${panelId}`);
    });
  }

  setProgress(panelId: string, progress?: string): void {
    const panel = this.getPanel(panelId);
    if (!panel || panel.progress === progress) return;
    panel.progress = progress;
    this.sendRendererEvent('panel:updated', panel);
  }

  /** Synchronous: the chat runtime's state is durable before this returns. Only the chat tab manager calls it. */
  commitChatTab(panelId: string, chat: ChatPanelState): void {
    const panel = this.getPanel(panelId);
    if (!panel || panel.type !== 'chat') throw new PaneError('CHAT_PANEL_MISSING', 'This chat tab no longer exists. Its state was not saved.', 'Open another chat tab.');
    if (chat.status === 'stopped' || chat.paused) delete panel.progress;
    const state = { ...panel.state, customState: structuredClone(chat) };
    this.forgetPanelList(panel.sessionId);
    if (!databaseService.updatePanel(panelId, { state })) throw new PaneError('CHAT_STATE_NOT_SAVED', 'The chat tab\'s state could not be saved.', 'Check free disk space, then press Restart in the tab.');
    panel.state = state;
    this.sendRendererEvent('panel:updated', panel);
  }

  /**
   * Sets or clears a tab's pause mark. Normal panel updates keep the saved mark, so a
   * stale renderer or remote snapshot can never pause or resume a tab by accident.
   * Pausing also clears `wasInterrupted`: the launch Resume dialog never lists a paused tab.
   */
  async commitPaused(panelId: string, mark: TerminalPausedMark | undefined): Promise<void> {
    await withLock(`panel-update-${panelId}`, async () => {
      const panel = this.getPanel(panelId);
      if (!panel || panel.type !== 'terminal') throw new PaneError('ERR_PANEL_NOT_FOUND', `Tab ${panelId} is not a terminal tab, so it cannot be paused or resumed.`, 'List the tabs with `runpane panels list --pane <pane> --json` and pick a terminal tab.');
      // SAFETY: The terminal panel type was checked above; customState is its persisted terminal state.
      const previous = (panel.state.customState ?? {}) as TerminalPanelState;
      const customState: TerminalPanelState = { ...previous, paused: mark };
      if (mark) customState.wasInterrupted = false;
      const state = { ...panel.state, customState };
      this.forgetPanelList(panel.sessionId);
      if (!databaseService.updatePanel(panelId, { state })) throw new PaneError('ERR_PANEL_PAUSE_NOT_SAVED', `Tab ${panel.title} could not be ${mark ? 'paused' : 'resumed'}: its saved state was not written.`, 'Check the Pane log for a storage error, then try again.');
      panel.state = splitPanelBufferState(state).state;
      this.sendRendererEvent('panel:updated', panel);
    });
  }

  /**
   * Saves or removes the command a program in the tab reported for resuming it (OSC 7577).
   * Normal panel updates keep the saved record, so a snapshot taken before a program cleared
   * its record, or before Pane used it, can never bring it back.
   */
  async commitProgramResume(panelId: string, record: TerminalPanelState['programResume']): Promise<void> {
    await withLock(`panel-update-${panelId}`, async () => {
      const panel = this.getPanel(panelId);
      if (!panel || panel.type !== 'terminal') return;
      // SAFETY: The terminal panel type was checked above; customState is its persisted terminal state.
      // The database removes a key only when it is present and undefined.
      const customState: TerminalPanelState = { ...((panel.state.customState ?? {}) as TerminalPanelState), programResume: record };
      const state = { ...panel.state, customState };
      this.forgetPanelList(panel.sessionId);
      if (!databaseService.updatePanel(panelId, { state })) return;
      panel.state = splitPanelBufferState(state).state;
    });
  }

  /**
   * Saves how a `runpane run` tab's command stands: `change` gets the saved record and returns the
   * new one, or nothing to leave it. Normal panel updates keep the saved record, so a stale copy of
   * the tab can never make a finished command look unstarted. A new run clears the last run's
   * output, so neither can be read as the other's. Throws when the record was not written: a
   * start that isn't saved must not happen.
   */
  async updateCommand(panelId: string, change: (current: TerminalCommand) => TerminalCommand | undefined): Promise<void> {
    await withLock(`panel-update-${panelId}`, async () => {
      const panel = this.getPanel(panelId);
      const current = panel && commandOf(panel);
      if (!panel || !current) throw new PaneError('ERR_PANEL_NO_COMMAND', `Tab ${panelId} has no command. Nothing was saved.`, 'List the tabs with `runpane panels list --pane <pane> --json`.');
      const command = change(current);
      if (!command) return;
      // SAFETY: commandOf found a command, so this is a terminal panel and customState its persisted terminal state.
      const customState: TerminalPanelState = { ...(panel.state.customState as TerminalPanelState), command };
      if (command.startedAt !== current.startedAt) {
        Object.assign(customState, { scrollbackBuffer: undefined, serializedBuffer: undefined, alternateScreenBuffer: undefined, screenText: undefined } satisfies TerminalPanelState);
      }
      const state = { ...panel.state, customState };
      this.forgetPanelList(panel.sessionId);
      if (!databaseService.updatePanel(panelId, { state })) throw new PaneError('ERR_COMMAND_NOT_SAVED', `The state of the command in tab ${panel.title} could not be saved.`, 'Check the Pane log for a storage error, then try again.');
      panel.state = splitPanelBufferState(state).state;
      this.sendRendererEvent('panel:updated', panel);
    });
  }

  /**
   * Host- or agent-initiated activation: records the tab as last used and asks
   * clients already showing this Pane to bring it forward.
   */
  async setActivePanel(sessionId: string, panelId: string, placement?: PanelOpenPlacement): Promise<void> {
    await this.rememberActivePanel(sessionId, panelId);
    // Before the request, so a client that follows it knows it has.
    const panel = placement && this.getPanel(panelId);
    if (panel) await this.updatePanel(panelId, { metadata: { ...panel.metadata, shownAt: placement === 'split' ? new Date().toISOString() : undefined } });
    this.announceActivation({ sessionId, panelId, placement });
  }

  /** A client's own tab choice: updates the host's last-used tab and moves no client. */
  async rememberActivePanel(sessionId: string, panelId: string | null): Promise<void> {
    return await withLock(`panel-active-${sessionId}`, async () => {
      // Both database read paths derive isActive from the session pointer.
      const previousId = databaseService.getActivePanelId(sessionId);
      if (previousId === panelId) return;
      this.forgetPanelList(sessionId);
      databaseService.setActivePanel(sessionId, panelId);

      const previous = previousId ? this.panels.get(previousId) : undefined;
      const next = panelId ? this.panels.get(panelId) : undefined;
      if (previous?.sessionId === sessionId) previous.state.isActive = false;
      if (next?.sessionId === sessionId) next.state.isActive = true;

      if (!this.analyticsManager || !previousId || !panelId) return;
      const fromPanelType = this.getPanel(previousId)?.type;
      const toPanelType = this.getPanel(panelId)?.type;
      // Track panel switching (only if both from and to panels exist)
      if (fromPanelType && toPanelType && fromPanelType !== toPanelType) {
        this.analyticsManager.track('panel_switched', {
          from_panel_type: fromPanelType,
          to_panel_type: toPanelType
        });
      }
    });
  }
  
  getPanel(panelId: string): ToolPanel | undefined {
    // Check cache first
    if (this.panels.has(panelId)) {
      return this.panels.get(panelId);
    }

    // Load from database if not cached
    const panel = databaseService.getPanel(panelId);
    if (panel) {
      // Skip caching if this panel belongs to a session we've already
      // archived in this process. Prevents a post-archive event from
      // resurrecting the cache entry and undoing L3 cleanup.
      if (!this.isArchived(panel.sessionId)) {
        this.panels.set(panelId, panel);
      }
      return panel;
    }

    return undefined;
  }

  /** Archived in this process, or by an earlier one: its tabs never stay in memory. */
  private isArchived(sessionId: string): boolean {
    return this.archivedSessionIds.has(sessionId) || databaseService.isSessionArchived(sessionId) === true;
  }

  /**
   * `getPanel` for many tabs, reading the ones not in memory with one query. It keeps none of them: a list
   * of Sessions reads archived ones too. Pass `keep` for tabs that are about to be used.
   */
  getPanels(panelIds: readonly string[], keep = false): Map<string, ToolPanel> {
    const found = new Map<string, ToolPanel>();
    const missing: string[] = [];
    for (const panelId of panelIds) {
      const panel = this.panels.get(panelId);
      if (panel) found.set(panelId, panel);
      else missing.push(panelId);
    }
    if (missing.length === 0) return found;
    const read = databaseService.getPanelsById(missing);
    for (const panel of read) found.set(panel.id, panel);
    if (keep && read.length > 0) {
      const archived = new Set(databaseService.getPaneStates(read.map(panel => panel.sessionId)).filter(pane => pane.archived).map(pane => pane.id));
      for (const panel of read) {
        if (!archived.has(panel.sessionId) && !this.archivedSessionIds.has(panel.sessionId)) this.panels.set(panel.id, panel);
      }
    }
    return found;
  }

  /** A Pane's tabs from memory, or undefined when they must be read. */
  private listedPanels(sessionId: string): ToolPanel[] | undefined {
    // Another Pane process on this data directory may have changed any tab.
    const mark = databaseService.externalWriteMark();
    if (mark !== this.externalWriteMark) {
      this.externalWriteMark = mark;
      this.panelLists.clear();
    }
    const panels = this.panelLists.get(sessionId)?.map(panelId => this.panels.get(panelId));
    return panels?.every(panel => panel !== undefined) ? panels : undefined;
  }

  getPanelsForSession(sessionId: string): ToolPanel[] {
    // If this session has been archived, we still
    // return the panels (callers like the sessions:delete PTY-destroy
    // loop need them) but we do NOT re-populate this.panels — doing so
    // would undo the L3 cleanup that cleared them moments earlier.
    const archived = this.archivedSessionIds.has(sessionId) || databaseService.isSessionArchived(sessionId);
    const shouldCache = archived !== true;
    // `undefined` is a Pane that is gone, whose list may not have been dropped.
    const listed = archived === false ? this.listedPanels(sessionId) : undefined;
    if (listed) return listed;

    const panels = databaseService.getPanelsForSession(sessionId);
    if (shouldCache) {
      // An empty list is never kept: a deleted Pane reads the same, and its id can come back.
      if (panels.length > 0) this.panelLists.set(sessionId, panels.map(panel => panel.id));
      for (const panel of panels) {
        // Refresh saved fields without dropping the running worker's progress.
        const progress = this.panels.get(panel.id)?.progress;
        if (progress) panel.progress = progress;
        this.panels.set(panel.id, panel);
      }
    }

    return panels;
  }
  
  getPanelsBySessionAndType(sessionId: string, type: ToolPanelType): ToolPanel[] {
    const panels = this.getPanelsForSession(sessionId);
    return panels.filter(p => p.type === type);
  }
  
  async emitPanelEvent(panelId: string, eventType: PanelEventType, data: PaneEventArgument): Promise<void> {
    const panel = this.getPanel(panelId);
    if (!panel) {
      console.warn(`[PanelManager] Panel ${panelId} not found for event emission`);
      return;
    }
    
    const event = {
      type: eventType,
      source: {
        panelId: panel.id,
        panelType: panel.type,
        sessionId: panel.sessionId
      },
      data,
      timestamp: new Date().toISOString()
    };
    
    // Emit through event bus
    panelEventBus.emitPanelEvent(event);
    
    // Also emit to frontend via IPC
    this.sendRendererEvent('panel:event', event);
  }
  
  
  // Clean up all panels for a session (called when session is deleted)
  async cleanupSessionPanels(sessionId: string): Promise<void> {
    const panels = this.getPanelsForSession(sessionId);

    for (const panel of panels) {
      // Unsubscribe from events
      panelEventBus.unsubscribePanel(panel.id);

      // Remove from cache
      this.panels.delete(panel.id);
    }

    this.forgetPanelList(sessionId);
    // Delete all from database (cascade delete should handle this too)
    databaseService.deletePanelsForSession(sessionId);
    this.announcePanelsDeleted(panels.map(panel => panel.id));

    console.log(`[PanelManager] Cleaned up ${panels.length} panels for session ${sessionId}`);
  }

  /**
   * Archive-safe cleanup. Clears in-memory state and unsubscribes
   * panelEventBus. Does NOT hard-delete DB rows (archive keeps DB rows alive).
   * Also sweeps webviewContextMap for any entries owned by this session.
   */
  async cleanupSessionPanelsInMemory(sessionId: string): Promise<void> {
    // 1. Mark this session as archived FIRST, so that any subsequent
    //    getPanel / getPanelsForSession call (including our own
    //    resolution on the next line, and any late-arriving PTY exit
    //    or output handler after archive) will NOT re-populate
    //    this.panels from the DB fallback path.
    this.archivedSessionIds.add(sessionId);
    this.forgetPanelList(sessionId);

    // 2. Resolve panels for this session. With the marker set above,
    //    getPanelsForSession will return fresh rows from the DB but
    //    will not cache them.
    const panelsForSession = this.getPanelsForSession(sessionId);

    // 3. Unsubscribe panelEventBus for each panel.
    for (const panel of panelsForSession) {
      try {
        panelEventBus.unsubscribePanel(panel.id);
      } catch (err) {
        console.error(`[PanelManager] unsubscribePanel failed for ${panel.id}`, err);
      }
    }

    // 4. Drop any in-memory panels Map entries that survived from
    //    before the archive (e.g. created while the session was
    //    active). Keyed by panel.id, not sessionId.
    for (const panel of panelsForSession) {
      this.panels.delete(panel.id);
    }

    // 5. Sweep webviewContextMap for entries owned by this session.
    const webviewContextMap = getPaneWebviewContextMap();
    for (const [wcId, ctx] of webviewContextMap.entries()) {
      if (ctx.sessionId === sessionId) {
        webviewContextMap.delete(wcId);
      }
    }

    console.log(`[PanelManager] In-memory cleanup for ${panelsForSession.length} panels of session ${sessionId}`);
  }

  /**
   * Check if a panel type should be auto-created for a session
   * Returns false if:
   * - A panel of that type already exists for the session
   * - The user has previously closed a panel of that type for this session
   */
  shouldAutoCreatePanel(sessionId: string, panelType: string): boolean {
    // Check if panel already exists
    const existingPanels = this.getPanelsForSession(sessionId);
    if (existingPanels.some(p => p.type === panelType)) {
      return false;
    }

    // Check if user has explicitly closed this panel type
    if (databaseService.isPanelTypeClosed(sessionId, panelType)) {
      console.log(`[PanelManager] Skipping auto-create of ${panelType} panel for session ${sessionId} - user previously closed it`);
      return false;
    }

    return true;
  }
}

// Export singleton instance
export const panelManager = new PanelManager();
