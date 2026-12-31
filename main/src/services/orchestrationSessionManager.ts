import { validateCustomCommandResume, customResumeAgentType, isAgentFarmLaunchCommand, isStandardCustomResume, type CustomCommandResume } from '../../../shared/types/customCommandResume';
import { validateWSLAvailable } from '../utils/wslUtils';
import { sessionRuntimePath } from './sessionRuntime';
import { sessionLimit } from './usage/sessionLimit';
import type { SessionUsageLimit } from '../../../shared/types/orchestrationSession';
import { agentAccountVendor } from '../../../shared/types/agentAccounts';
import { findClaudeSessionTranscript } from './claudeSessionTranscript';
import { CLI_AGENT_TYPES, resolveAgentTypeFromCommand, tokenizeShellCommand } from './agents/agentIdentity';
import { shellCommandLine } from './agents/shellWord';
import { clearPanelSessionIdLog } from './agents/chosenSessionLaunch';
import { assertDirectOpenCodeLaunchCommand, openCodeSessionLaunchError } from './agents/opencodeLaunch';
import { usesWorkersGuide } from './sessionWorkersGuide';
import { prepareSessionWorkspace, sessionInstructionsNow, sessionWorkspacePath, discardSessionScaffold, isPristineSessionWorkspace, clearSessionProfile } from './sessionWorkspace';
import { DEFAULT_SESSION_PROFILE } from '../../../shared/types/sessionProfile';
import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import path from 'path';
import { withLock } from '../utils/mutex';
import { currentBranch, readBranchFromGitHead } from './gitPlumbingCommands';
import { mapWithConcurrency } from '../utils/concurrency';
import { getAppDirectory } from '../utils/appDirectory';
import { panelManager } from './panelManager';
import { decodeChatPanelState } from './chatTabs/state';
import { getChatTabManager } from './chatTabs';
import { computedTrigger, pausedTrigger, savedTrigger, stoppedTrigger, type SessionWithTriggers } from './sessionTriggers';
import { TRIGGER_SENT_KEPT, triggerNameFrom, type SessionTrigger, type SessionTriggerInput, type SessionTriggerSent, type SessionTriggerSetBy } from '../../../shared/types/sessionTrigger';
import { agentFarmRunProfile, panelProfileRef, sessionChatLaunch } from './chatTabs/launch';
import { agentFarmConfigRoot, createPaneSessionSnapshot, explainPaneAgentFarmLaunch, listPaneAgentFarmProfiles, paneAgentFarmHarness, panePluginProblem } from './agentFarm/bundledAgentFarm';
import { ReceiptHashes, snapshotLocation, snapshotPluginHashes, type SessionSnapshot } from './agentFarm/sessionSnapshot';
import { retiredProfileError } from './agentFarm/retiredProfiles';
import { installedPluginHash, profilePlugin } from './agentFarm/agentFarmProfiles';
import { dividerProfiles, launchProfileRef, plainProfileAgent, plainProfileRef, profileDisplayName, profileSwitchEffect } from '../../../shared/agentProfiles';
import { profilesEnabled } from './agentFarm/profilesFeature';
import type { AgentFarmProfileList, SessionAgentProfile } from '../../../shared/types/agentFarmProfiles';
import type { SessionAdoption } from './chatTabs/switchToChat';
import type { ChatConversationExport, ChatDivider, ChatPanelState, ChatTabLaunch, ChatTabRelaunch } from '../../../shared/types/chatTab';
import type { NotifySession } from '../../../shared/types/notify';

/** What a Session needs from the host's chat tabs. */
export interface SessionChatTabs {
  ensure(panelId: string): Promise<void>;
  isRunning(panelId: string): boolean;
  agentState(panelId: string): AgentState;
  /** What the tab's agent is doing (`runpane workers`), without starting it. */
  workerEvidence(panelId: string): Omit<ChatWorkerEvidence, 'report'> | undefined;
  /** Saves the Session's folder on its chat, which a chat that came from a terminal lacks. */
  setSessionFolder(panelId: string, folder: string): void;
  /** Reload or Switch profile: restart on a new launch once the agent's reply ends (T-63). */
  relaunch(panelId: string, request: ChatTabRelaunch): void;
  holdForHandoff(panelId: string): () => void;
  /**
   * Saves the whole conversation in the Session folder for a new conversation to read: `transcript` is
   * the file, absent when the conversation has nothing in it. Throws when it can't be saved whole.
   */
  exportConversation(panelId: string): ChatConversationExport;
  stop(panelId: string, reason: { message: string; next: string }): Promise<void>;
  /** The agent is in a reply. */
  replying(panelId: string): boolean;
}

/** What a Session needs from Pane's own Agent Farm (T-63). */
export interface SessionAgentFarm {
  /** An installed plugin's content hash, or undefined when it isn't installed. */
  pluginHash(plugin: string): Promise<string | undefined>;
  profiles(): Promise<AgentFarmProfileList>;
  /** The harness a profile variant (`plugin/profile:variant`) really runs, or undefined when it can't be read. */
  harness(ref: string): Promise<string | undefined>;
  /** Saves a snapshot of every installed plugin in a Session folder (T-110), with its path relative to that folder. */
  snapshot(sessionFolder: string): Promise<SessionSnapshot>;
  /** The receipt-listed files' hash of each plugin in a snapshot folder (absolute), by plugin name. */
  snapshotHashes(snapshotFolder: string): Promise<Record<string, string>>;
  /** The same hash of an installed plugin (its receipt-listed files as they are now), or undefined when it isn't installed. */
  receiptHash(plugin: string): Promise<string | undefined>;
  /**
   * `agent-farm run <ref> --snapshot <snapshot> --explain` in `cwd`, which resolves the profile and starts nothing
   * (T-171, D4-A): undefined when it would start, else what Agent Farm said.
   */
  explain(ref: string, snapshot: string | undefined, cwd: string): Promise<string | undefined>;
  /** Why `agent-farm plugin validate` refuses an installed plugin as its files are now, or undefined when it passes. */
  pluginProblem(plugin: string): Promise<string | undefined>;
}

/** What a Session needs from the host's terminals, for a terminal lead's Switch and Reload (T-171 PR B). */
export interface SessionTerminals {
  /**
   * Restarts the tab on `request.initialCommand` at the end of its agent's turn, resuming its conversation.
   * Saved on the tab first, so a quit before it applies applies it at the next start.
   */
  relaunch(panelId: string, request: TerminalRelaunchRequest): Promise<void>;
  /** The tab's agent is in a turn now. */
  midTurn(panelId: string): boolean;
  /** Calls `listener` when a restart's agent exits before Agent Farm printed its ID line; returns the unsubscribe. */
  onRelaunchFailed(listener: (event: TerminalRelaunchFailure) => void): () => void;
  /** The shell the tab's launch command is typed into (`zsh`, `cmd.exe`, `powershell.exe`), so its words are quoted for it. */
  shellType(panelId: string): string | undefined;
}
import { terminalPanelManager } from './terminalPanelManager';
import { databaseService } from './database';
import type { PanelTypeRow } from '../database/database';
import type { ConfigManager } from './configManager';
import type { PaneState, SessionManager } from './sessionManager';
import { parseSessionTimestampMs } from './paneInactivity';
import type { Session } from '../types/session';
import type { SkillCacheManager } from './skillCacheManager';
import type { PaneChatManager } from './paneChatManager';
import type { GitStatusManager } from './gitStatusManager';
import { chatPausedMarkOf, pausedMarkOf, type TerminalAgentReport, type ToolPanel, type TerminalPanelState, type TerminalPausedMark, type TerminalRelaunchFailure, type TerminalRelaunchRequest, type TerminalRelaunchRollback } from '../../../shared/types/panels';
import type { AgentState } from '../../../shared/types/agentStatus';
import {
  LEGACY_ORCHESTRATION_SESSION_ID,
  ORCHESTRATION_SESSION_DETAIL_FIELDS,
  ORCHESTRATION_SESSION_INTERNAL_ID_PREFIX,
  nextOrchestrationSessionName,
  resolveSessionRetention,
  type OrchestrationActivity,
  type OrchestrationAssociation,
  type OrchestrationAssociationInput,
  type OrchestrationLink,
  type OrchestrationMemberMachine,
  type OrchestrationPaneOverview,
  type OrchestrationPanePr,
  type OrchestrationPanelOverview,
  type OrchestrationPanelReport,
  type OrchestrationReport,
  type OrchestrationSessionCreateInput,
  type OrchestrationSessionListOptions,
  type OrchestrationSessionListResult,
  type OrchestrationSessionSummary,
  type OrchestrationSessionOverview,
  type OrchestrationSessionProfileSwitch,
  type OrchestrationSessionProfileSwitchRequest,
  type OrchestrationSessionProfileSwitchCommand,
  type OrchestrationSessionProfileReload,
  type OrchestrationSessionProfileReloadRequest,
  type OrchestrationSessionRecord,
  type SessionReadState,
  type OrchestrationSessionSelector,
  type RemoteDetachTarget,
  type OrchestrationSessionStatus,
  type OrchestrationSessionStoreData,
  type OrchestrationSessionUpdateInput,
  type OrchestrationSessionView,
  type SessionEffectiveProfile,
  type SessionWorker,
  type SessionWorkers,
  type WorkerStatus,
} from '../../../shared/types/orchestrationSession';
import {
  DEFAULT_PANE_CHAT_AGENT,
  getPaneChatPanelId,
  normalizePaneChatAgent,
  PANE_CHAT_AGENT_LABELS,
  PANE_CHAT_SESSION_ID,
  PANE_ONE_TIME_PROMPT_OPENING,
  type PaneChatAgent,
} from '../../../shared/types/paneChat';
import { isAgentSupportedOnPlatform } from '../../../shared/constants/agentLaunchPresets';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { openAppStore, type RemoteJournalCursor, type RemoteMemberRecord } from './orchestrationSessionStore';
import { SessionActivityService, type SessionActivityMembers } from './sessionActivity';
import type { WorkspaceSessionMembership } from './workspaceJournal';
import { chatWorkerStatus, freeName, isWorkerName, moveWorker, nameWorkers, terminalWorkerStatus, type ChatWorkerEvidence, type NamedWorker } from './sessionWorkers';
import type { RunpaneWorkspaceEntry } from '../../../shared/types/runpaneOrchestration';
import { agentReportData, readPanelAgentReport } from './agentReport';
import { paneChatFirstPrompt } from './paneChatMigrateOffer';
import { readOnlyPaneCaller } from '../daemon/commandRegistry';
import { PaneError, reasonOf } from '../../../shared/paneError';
import { claudeCheckBacks } from './claudePrompts/claudeCheckBacks';
import { transcriptPrompt } from './chatTabs/transcriptFile';
import { readSessionStatusFile } from './sessionStatusFile';
import type { SessionMoveMark } from '../../../shared/types/sessionMove';
import { releaseMoveHolds } from './sessionMove/restore';
import { moveWithinOwnPlaces } from '../../../shared/utils/sessionOrder';
import type { MobileAlertSubject } from '../daemon/mobilePushSender';
import { messagePreview } from './messagePreview';
import { createReplyProbe, hostReplyProbeSources, type ReplyProbe, type TurnReply } from './sessionReply';
import type { TranscriptCursor } from './agentTranscript';

function remoteMemberStaleMs(): number {
  const ms = Number(process.env.PANE_REMOTE_MEMBER_STALE_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : 24 * 60 * 60 * 1000;
}

/** The Session host's connections to saved machines. */
export interface RemoteMachineAccess {
  connection?(machineId: string): { status: string; offlineSince: string | null } | undefined;
  installId?(machineId: string): string | undefined;
  /** A remote member's row from its machine, or why it could not be read. */
  readPane(machineId: string, paneId: string): Promise<OrchestrationPaneOverview | 'no-route' | 'offline' | 'older-pane'>;
  /** Whether the machine's Pane sends its reports here; undefined until it has connected once. */
  forwardsReports(machineId: string): boolean | undefined;
}
import { CONFIGURED_AGENT_IDS, agentConfig, agentTerminalCommand, configuredAgent, isConfiguredAgent } from '../../../shared/agents';

const ORCHESTRATION_SESSION_PANEL_PREFIX = '__orchestration_panel_';
const LEGACY_AGENT_SESSION_ID_PREFIX = `${LEGACY_ORCHESTRATION_SESSION_ID}-`;
const PANE_CHAT_AGENTS: readonly PaneChatAgent[] = CONFIGURED_AGENT_IDS;

const ORCHESTRATION_SESSION_TITLE = 'Session';
const ORCHESTRATION_BOOTSTRAP_VERSION = 2;
/** How often listing Sessions hashes their profiles' plugins again, for the changed mark (T-63). */
const PLUGIN_HASH_INTERVAL_MS = 10_000;

function getOrchestrationPanelId(sessionId: string, agent: PaneChatAgent): string {
  return `${ORCHESTRATION_SESSION_PANEL_PREFIX}${sessionId}_${agent}`;
}

function isPaneChatAgent(agent: string | undefined): agent is PaneChatAgent {
  return isConfiguredAgent(agent);
}

export class OrchestrationSessionManager extends EventEmitter {
  private initialized = false;
  /** Each counted tab's type, from the last member read, so the 500 ms check reads no database. */
  private activityPanelTypes = new Map<string, 'chat' | 'terminal'>();
  /** Each Session's live working/idle activity; bootstrap starts it, events.ts relays it. */
  readonly liveActivity = new SessionActivityService({
    members: () => this.activityMembers(),
    isMidTurn: (panelId, now) => {
      const type = this.activityPanelTypes.get(panelId);
      if (type === 'chat') return getChatTabManager().isMidTurn(panelId, now);
      return type === 'terminal' && terminalPanelManager.isMidTurn(panelId, now);
    },
  });
  private remoteMachines: RemoteMachineAccess | undefined;
  private journalOf: ((paneId: string) => readonly RunpaneWorkspaceEntry[]) | undefined;
  private readonly outages = new Map<string, { since: number; timer?: NodeJS.Timeout }>();
  private pullRequestOf: ((paneId: string) => OrchestrationPanePr | undefined) | undefined;
  /** When each Session was open before the visit it is on now, by its chat Pane's id. */
  private readonly previousVisits = new Map<string, string>();
  private readonly movingNow = new Set<string>();
  private readonly pendingActivity = new Set<Promise<void>>();
  /** The last tab status being recorded; the next one starts after it (`notifyLiveActivity`). */
  private lastRecorded: Promise<void> = Promise.resolve();
  /** Whether a Session agent's finished turn ended with a message the person can read (sessionReply.ts). */
  private replyProbe: ReplyProbe = createReplyProbe(hostReplyProbeSources(
    paneId => this.sessionManager.getSession(paneId)?.worktreePath,
    { loadCursors: panelId => this.replyCursorsOf(panelId), saveCursors: (panelId, cursors) => this.saveReplyCursors(panelId, cursors) },
  ));

  constructor(
    private readonly configManager: ConfigManager,
    private readonly sessionManager: SessionManager,
    private readonly skillCacheManager: SkillCacheManager | undefined,
    private readonly paneChatManager: PaneChatManager | undefined,
    private readonly gitStatusManager: GitStatusManager | undefined,
    private readonly store = openAppStore(),
  ) {
    super();
    this.setMaxListeners(100);
    // Membership changes re-read the members at once; anything else waits for the 2 s refresh.
    this.on('changed', (change: { kind?: string }) => {
      if (change.kind !== undefined && ['created', 'updated', 'associated', 'detached'].includes(change.kind)) this.liveActivity.invalidateMembers();
    });
  }

  async flush(): Promise<void> {
    while (this.pendingActivity.size) await Promise.allSettled(this.pendingActivity);
    await this.store.flush();
  }

  async initialize(): Promise<void> {
    await withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
    });
  }

  /** Every Session in order; `{ summary: true }` leaves out what only a full record's readers need (T-127). */
  async list(): Promise<OrchestrationSessionListResult>;
  async list(options: OrchestrationSessionListOptions | undefined): Promise<OrchestrationSessionListResult<OrchestrationSessionSummary>>;
  async list(options?: OrchestrationSessionListOptions): Promise<OrchestrationSessionListResult<OrchestrationSessionSummary>> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      // A profile edited since shows its changed mark once the hashes are read (an event follows).
      void this.refreshPluginHashes().catch(error => console.warn(`[Sessions] Could not check Sessions' profiles for changes: ${reasonOf(error)}`));
      return this.listed(data, options);
    });
  }

  /** The list a read answers with, from the store data it just read or wrote. */
  private listed(data: OrchestrationSessionStoreData, options: OrchestrationSessionListOptions | undefined): OrchestrationSessionListResult<OrchestrationSessionSummary> {
    const records = orderedSessions(data);
    const reads = this.readsFor(records);
    const sessions = records.map(record => this.withComputed(options?.summary ? summaryOf(record) : clone(record), reads));
    if (!readOnlyPaneCaller()) {
      for (const session of sessions) {
        for (const { machine } of session.associations) {
          if (!machine) continue;
          const installId = this.remoteMachines?.installId?.(machine.id)
            ?? this.configManager.getConfig().remoteDaemon?.client.computers.find(computer => computer.id === machine.id)?.machineId;
          if (installId) machine.installId = installId;
          const connection = this.remoteMachines?.connection?.(machine.id);
          machine.state = connection?.status !== 'online' ? 'unreachable'
            : this.remoteMachines?.forwardsReports(machine.id) === false ? 'older-pane' : 'online';
          if (this.remoteStale(machine.id)) machine.stale = true;
        }
      }
    }
    return { sessions, selectedSessionId: data.selectedSessionId };
  }

  /**
   * Saves the order a person arranged Sessions in. The listed Sessions trade places among the
   * positions they already hold, so Sessions left out of the request (archived ones, ones in
   * another list, ones created during a drag) keep theirs. Unknown ids are ignored. The Sessions
   * themselves are untouched: no revision, timestamp or activity changes.
   */
  async reorder(sessionIds: string[]): Promise<OrchestrationSessionListResult>;
  async reorder(sessionIds: string[], options: OrchestrationSessionListOptions | undefined): Promise<OrchestrationSessionListResult<OrchestrationSessionSummary>>;
  async reorder(sessionIds: string[], options?: OrchestrationSessionListOptions): Promise<OrchestrationSessionListResult<OrchestrationSessionSummary>> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const order = moveWithinOwnPlaces(orderedSessions(data).map(session => session.id), sessionIds, id => id);
      const nextData: OrchestrationSessionStoreData = { ...data, order };
      await this.store.save(nextData);
      this.emit('changed', { sessionId: sessionIds.find(id => order.includes(id)) ?? '', kind: 'reordered' });
      return this.listed(nextData, options);
    });
  }

  async select(selector: OrchestrationSessionSelector): Promise<OrchestrationSessionListResult>;
  async select(selector: OrchestrationSessionSelector, options: OrchestrationSessionListOptions | undefined): Promise<OrchestrationSessionListResult<OrchestrationSessionSummary>>;
  async select(selector: OrchestrationSessionSelector, options?: OrchestrationSessionListOptions): Promise<OrchestrationSessionListResult<OrchestrationSessionSummary>> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      return this.listed(await this.selectUnlocked(selector), options);
    });
  }

  /** Opening reads the summary list after the view is ready. Avoid building a full list just to discard it. */
  private async selectUnlocked(selector: OrchestrationSessionSelector): Promise<OrchestrationSessionStoreData> {
    const session = this.findSession(this.store.look(), selector);
    if (session.archived === true) {
      throw new Error(`Session ${session.name} is archived; restore it before selecting it`);
    }
    // Opening a Session views its chat Pane, which is when the Session counts as last opened, and reads it.
    this.noteVisit(session.internalSessionId, this.sessionManager.getSession(session.internalSessionId)?.lastViewedAt, Date.now());
    this.sessionManager.markSessionAsViewed(session.internalSessionId);
    const data = this.store.look();
    const viewed = viewedReadState(session.readState);
    const opened = viewed ? replaceSession(data, { ...session, readState: viewed }) : data;
    const next: OrchestrationSessionStoreData = { ...opened, selectedSessionId: session.id };
    if (viewed || data.selectedSessionId !== session.id) await this.store.save(next);
    this.emit('changed', { sessionId: session.id, kind: 'selected' });
    return next;
  }

  /**
   * Moves (docs/SESSIONS.md, "Move a Session to another machine"): sets or clears a Session's move
   * mark. `moving` freezes the source; `moved` also archives it.
   */
  async setMoveMark(sessionId: string, mark: SessionMoveMark | undefined, message?: string): Promise<OrchestrationSessionRecord> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = this.findSession(data, { sessionId });
      const next: OrchestrationSessionRecord = { ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(), activity: [...current.activity] };
      if (mark) next.move = { ...mark };
      else delete next.move;
      if (mark?.state === 'moved') {
        next.archived = true;
        next.archivedAt = next.archivedAt ?? new Date().toISOString();
      }
      if (message) next.activity.push(this.activity('updated', message, 'system'));
      this.trimActivity(next);
      const replaced = replaceSession(data, next);
      const selectedSessionId = mark?.state === 'moved' && data.selectedSessionId === current.id
        ? orderedSessions(replaced).find(session => session.id !== current.id && session.archived !== true)?.id
        : data.selectedSessionId;
      await this.store.save({ ...replaced, selectedSessionId });
      if (next.archived === true) panelManager.setOwnersArchived([next.internalSessionId], true);
      this.emitChanged(next, 'updated', selectedSessionId !== data.selectedSessionId);
      return this.withComputed(clone(next));
    });
  }

  /**
   * Session Groups: moves Sessions into `groupId` (out of any other group) or, with null, out of every
   * group. Returns the Sessions that changed.
   */
  async assignGroup(sessionIds: readonly string[], groupId: string | null): Promise<string[]> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      let data = this.store.look();
      const changed: OrchestrationSessionRecord[] = [];
      for (const sessionId of sessionIds) {
        const current = this.findSession(data, { sessionId });
        if ((current.groupId ?? null) === groupId) continue;
        const { groupId: _old, ...rest } = current;
        const next: OrchestrationSessionRecord = { ...rest, ...(groupId && { groupId }), revision: current.revision + 1, updatedAt: new Date().toISOString() };
        data = replaceSession(data, next);
        changed.push(next);
      }
      if (changed.length === 0) return [];
      await this.store.save(data);
      for (const record of changed) this.emitChanged(record, 'updated');
      return changed.map(record => record.id);
    });
  }

  /** A deleted group's Sessions stay, in no group. */
  async clearGroup(groupId: string): Promise<string[]> {
    const members = this.store.look().sessions.filter(session => session.groupId === groupId).map(session => session.id);
    return this.assignGroup(members, null);
  }

  /** A Claude check-back was set or cleared in `panelId`: its Session's row shows or drops its clock. */
  notifyCheckBack(panelId: string): void {
    const record = this.store.look().sessions.find(session => Object.values(session.panelIds).includes(panelId));
    if (record) this.emit('changed', { sessionId: record.id, kind: 'updated' });
  }

  /**
   * Snooze (docs/SESSIONS.md, "Snooze a Session"): the Session waits under Snoozed until `until`, when
   * the host wakes it and sends `message`, if any. A new snooze replaces the old one.
   */
  async snooze(selector: OrchestrationSessionSelector, request: { until: number; message?: string; source: OrchestrationActivity['source'] }): Promise<OrchestrationSessionRecord> {
    const until = new Date(request.until).toISOString();
    const message = request.message?.trim() || undefined;
    return this.changeTimers(selector, current => {
      if (current.archived === true) throw new PaneError('ERR_SESSION_ARCHIVED', `Session ${current.name} is archived, so it can't be snoozed.`, 'Restore it first.');
      const next = { ...current, snooze: { until, at: new Date().toISOString(), ...(message && { message }) } };
      return { next, message: `Snoozed until ${until}${message ? ', with a message for when it wakes' : ''}.`, source: request.source };
    });
  }

  /**
   * Ends a snooze now. `person`: Wake now (its message goes now); `time`: its time came; `question` or
   * `report`: something from the Session needs the person, which ends the snooze for good (its message
   * still goes). Returns undefined when the Session wasn't snoozed.
   */
  async wake(selector: OrchestrationSessionSelector, reason: 'person' | 'agent' | 'time' | 'question' | 'report'): Promise<OrchestrationSessionRecord | undefined> {
    let woke = false;
    const record = await this.changeTimers(selector, current => {
      if (!current.snooze) return null;
      woke = true;
      const next = { ...current };
      wakeInPlace(next);
      const why = { person: 'Woken early.', agent: 'Woken early by an agent.', time: 'Woke on time.', question: 'Woke: it asked a question.', report: 'Woke: a worker reported.' }[reason];
      return { next, message: why, source: reason === 'person' ? 'user' : reason === 'agent' ? 'agent' : 'system' };
    });
    return woke ? record : undefined;
  }

  /**
   * A move holds a Session's timers from the moment it stops its tabs until it ends: its `move`
   * mark comes only at the freeze, and a message sent meanwhile would restart the agent here.
   */
  holdTimersForMove(sessionId: string, held: boolean): void {
    if (held) this.movingNow.add(sessionId);
    // A move that failed, was cancelled or rolled back: the host's timer re-arms for what is due.
    else if (this.movingNow.delete(sessionId)) this.emit('changed', { sessionId, kind: 'updated' });
  }

  /** True while a move has stopped, packed, frozen or received this Session. */
  isMoving(sessionId: string): boolean {
    return this.movingNow.has(sessionId) || !!this.store.look().sessions.find(session => session.id === sessionId)?.move;
  }

  /**
   * Adds a trigger, or with `id` saves one: its settings, and whether it is on (docs/SESSIONS.md, "Triggers").
   * One an agent adds (`source: 'agent'`) records the agent and why, and shows in blue until the person sees it.
   */
  async saveTrigger(selector: OrchestrationSessionSelector, input: SessionTriggerInput & { id?: string; why?: string }, source: OrchestrationActivity['source']): Promise<{ session: OrchestrationSessionRecord; trigger: SessionTrigger }> {
    const id = input.id ?? randomUUID();
    const session = await this.changeTimers(selector, current => {
      if (current.archived === true) throw new PaneError('ERR_SESSION_ARCHIVED', `Session ${current.name} is archived, so its triggers can't be changed.`, 'Restore it first.');
      const triggers = current.triggers ?? [];
      const previous = triggers.find(trigger => trigger.id === input.id);
      if (input.id && !previous) throw triggerGone(current.name);
      const why = input.why?.replace(/\s+/g, ' ').trim();
      const setBy: SessionTriggerSetBy = source === 'agent'
        ? { by: 'agent', at: new Date().toISOString(), agent: agentConfig(current.agent)?.label ?? 'The agent', ...(why && { why }), ...((input.limit || input.until) && { stops: true }) }
        : { by: 'person', at: new Date().toISOString() };
      const trigger = savedTrigger(id, input, previous, current, Date.now(), setBy);
      const next = { ...current, triggers: previous ? triggers.map(item => item.id === id ? trigger : item) : [...triggers, trigger] };
      const did = !previous ? 'Added' : previous.enabled === trigger.enabled ? 'Changed' : trigger.enabled ? 'Turned on' : 'Paused';
      return { next, message: `${did} trigger ${trigger.name}.`, source };
    });
    const trigger = session.triggers?.find(item => item.id === id);
    if (!trigger) throw triggerGone(session.name);
    return { session, trigger };
  }

  async deleteTrigger(selector: OrchestrationSessionSelector, id: string, source: OrchestrationActivity['source']): Promise<OrchestrationSessionRecord> {
    return this.changeTimers(selector, current => {
      const trigger = current.triggers?.find(item => item.id === id);
      if (!trigger) throw triggerGone(current.name);
      const { triggers = [], ...rest } = current;
      const left = triggers.filter(item => item.id !== id);
      return { next: left.length > 0 ? { ...rest, triggers: left } : rest, message: `Deleted trigger ${trigger.name}.`, source };
    });
  }

  /**
   * The Session's agent (or a person, on the command line) says a repeating trigger is done. One its limit just
   * stopped takes the word too: the agent says so during that last run.
   */
  async stopTrigger(selector: OrchestrationSessionSelector, id: string, source: 'user' | 'agent', why?: string): Promise<OrchestrationSessionRecord> {
    return this.changeTimers(selector, current => {
      const trigger = current.triggers?.find(item => item.id === id);
      if (!trigger) throw triggerGone(current.name);
      if (trigger.cron === undefined) throw new PaneError('ERR_TRIGGER_ONCE', `The trigger ${trigger.name} runs once, so there is nothing to stop. Nothing was changed.`, 'To cancel it, delete it with `runpane sessions remove-trigger`.');
      if (trigger.stopped && trigger.stopped.by !== 'limit') return null;
      const said = why?.replace(/\s+/g, ' ').trim();
      const stopped = {
        at: trigger.stopped?.at ?? new Date().toISOString(),
        ...(source === 'agent' ? { by: 'agent' as const, agent: agentConfig(current.agent)?.label ?? 'The agent' } : { by: 'person' as const }),
        ...(said && { said }),
      };
      return { next: { ...current, triggers: current.triggers?.map(item => item.id === id ? stoppedTrigger(item, stopped) : item) }, message: `Stopped trigger ${trigger.name}.`, source };
    });
  }

  /** Run now: queues one run beside the schedule, even for a paused trigger. A run already waiting is that run. */
  async runTrigger(selector: OrchestrationSessionSelector, id: string): Promise<OrchestrationSessionRecord> {
    return this.changeTimers(selector, current => {
      if (current.archived === true) throw new PaneError('ERR_SESSION_ARCHIVED', `Session ${current.name} is archived, so its triggers can't run.`, 'Restore it first.');
      const trigger = current.triggers?.find(item => item.id === id);
      if (!trigger) throw triggerGone(current.name);
      if (trigger.waiting) return null;
      const waiting = { at: new Date().toISOString(), manual: true as const };
      return { next: { ...current, triggers: current.triggers?.map(item => item.id === id ? { ...item, waiting } : item) }, message: `Ran trigger ${trigger.name} now.`, source: 'user' };
    });
  }

  /** The person pointed at an agent's trigger: its bolt turns gray. */
  async seeTrigger(selector: OrchestrationSessionSelector, id: string): Promise<OrchestrationSessionRecord> {
    return this.changeTimers(selector, current => {
      const trigger = current.triggers?.find(item => item.id === id);
      if (!trigger?.setBy || trigger.setBy.seen) return null;
      const seen = { ...trigger, setBy: { ...trigger.setBy, seen: true as const } };
      return { next: { ...current, triggers: current.triggers?.map(item => item.id === id ? seen : item) }, message: '', source: 'user' };
    });
  }

  /**
   * The host's timer moves a trigger's run along; a change to null deletes it. `sent` is kept among the
   * Session's last trigger messages, for its chat. A trigger or Session deleted meanwhile is left alone.
   */
  async advanceTrigger(sessionId: string, id: string, change: (trigger: SessionTrigger) => SessionTrigger | null, sent?: SessionTriggerSent): Promise<void> {
    await this.changeTimers({ sessionId }, current => {
      const trigger = current.triggers?.find(item => item.id === id);
      if (!trigger) return null;
      const changed = change(trigger);
      const { triggers = [], triggerSent = [], ...rest } = current;
      const left = changed ? triggers.map(item => item.id === id ? changed : item) : triggers.filter(item => item.id !== id);
      const notes = sent ? [...triggerSent, sent].slice(-TRIGGER_SENT_KEPT) : triggerSent;
      const next = { ...rest, ...(left.length > 0 && { triggers: left }), ...(notes.length > 0 && { triggerSent: notes }) };
      return { next, message: changed ? '' : `Sent trigger ${trigger.name}.`, source: 'system' };
    }).catch(error => {
      if (!(error instanceof PaneError && error.code === 'ERR_SESSION_NOT_FOUND')) throw error;
    });
  }

  /** Every live Session's triggers, for the host's timer; none for a Session being moved. */
  triggers(): SessionWithTriggers[] {
    return this.store.look().sessions
      .filter(session => session.archived !== true && !session.move && !this.movingNow.has(session.id) && session.triggers?.length)
      .map(session => ({ id: session.id, name: session.name, agent: session.agent, triggers: clone(session.triggers ?? []) }));
  }

  /** Every live snoozed Session, for the host's timer; none for a Session being moved. */
  timers(): Array<{ id: string; name: string; snoozeUntil: number }> {
    return this.store.look().sessions.filter(session => session.archived !== true && !session.move && !this.movingNow.has(session.id) && session.snooze).map(session => ({
      id: session.id,
      name: session.name,
      snoozeUntil: Date.parse(session.snooze!.until),
    }));
  }

  private async changeTimers(
    selector: OrchestrationSessionSelector,
    change: (current: OrchestrationSessionRecord) => { next: OrchestrationSessionRecord; message: string; source: OrchestrationActivity['source'] } | null,
  ): Promise<OrchestrationSessionRecord> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = this.findSession(data, selector);
      const changed = change(current);
      if (!changed) return this.withComputed(clone(current));
      const next: OrchestrationSessionRecord = { ...changed.next, revision: current.revision + 1, updatedAt: new Date().toISOString(), activity: [...current.activity] };
      if (changed.message) next.activity.push(this.activity('updated', changed.message, changed.source));
      this.trimActivity(next);
      await this.store.save(replaceSession(data, next));
      this.emitChanged(next, 'updated');
      return this.withComputed(clone(next));
    });
  }

  /**
   * The target of a move: saves a Session record that arrives with its own ID, marked arriving, and
   * creates its hidden owner Pane. Nothing starts. An archived copy that moved away from here earlier
   * is replaced (moving a Session back); any other Session with this ID or name refuses.
   */
  async importArriving(record: OrchestrationSessionRecord): Promise<OrchestrationSessionRecord> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const existing = data.sessions.find(session => session.id === record.id);
      if (existing && existing.move?.state !== 'moved') {
        throw new PaneError('ERR_MOVE_SESSION_EXISTS', `This machine already has Session “${existing.name}” with the same ID, and it didn't move away from here, so the arriving copy wasn't saved.`, 'Archive or remove that Session here, then move again.');
      }
      const clash = data.sessions.find(session => session.id !== record.id && session.archived !== true && normalizeSessionName(session.name) === normalizeSessionName(record.name));
      if (clash) {
        throw new PaneError('ERR_MOVE_SESSION_NAME_TAKEN', `This machine already has a Session named “${clash.name}”, so the arriving copy wasn't saved.`, 'Rename one of them, then move again.');
      }
      const arriving: OrchestrationSessionRecord = clone(record);
      arriving.archived = false;
      delete arriving.archivedAt;
      const claimed = this.claimName(data, record.name, record.id);
      const sessions = existing ? claimed.data.sessions.map(session => session.id === record.id ? arriving : session) : [...claimed.data.sessions, arriving];
      await this.store.save({ ...claimed.data, sessions });
      panelManager.setOwnersArchived([arriving.internalSessionId], false);
      if (existing) {
        // The old archived copy's owner Pane comes back with the arriving one.
        const owner = databaseService.getSession(arriving.internalSessionId);
        if (owner?.archived) databaseService.restoreSession(arriving.internalSessionId);
      }
      this.createInternalSession(arriving);
      for (const renamed of claimed.renamed) this.emitChanged(renamed, 'updated');
      this.emitChanged(arriving, 'created');
      return clone(arriving);
    });
  }

  /**
   * Rewrites Pane's section of every open Session folder's AGENTS.md, so a changed setting reaches
   * Sessions already open. Only the marked section changes; the person's own lines stay. `only` picks
   * which folders, by what their AGENTS.md says now and their record.
   */
  async refreshSessionInstructions(only?: (instructions: string, record: OrchestrationSessionRecord) => boolean): Promise<void> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      for (const record of this.store.look().sessions) {
        if (record.archived === true) continue;
        try {
          if (only && !only(sessionInstructionsNow(record.id), record)) continue;
          prepareSessionWorkspace(record.id, record.profile, record);
        } catch (error) {
          console.warn(`[Sessions] Could not rewrite the instructions in Session ${record.id}'s folder:`, error);
        }
      }
    });
  }

  /** The target removes a Session it was building when the move fails, or the old archived copy it replaced is put back. */
  async removeArriving(sessionId: string, restore?: OrchestrationSessionRecord): Promise<void> {
    await withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = data.sessions.find(session => session.id === sessionId);
      if (!current) return;
      if (current.move?.state !== 'arriving') {
        throw new PaneError('ERR_MOVE_NOT_ARRIVING', `Session “${current.name}” isn't arriving here, so it wasn't removed.`, 'Nothing to do.');
      }
      const sessions = restore ? data.sessions.map(session => session.id === sessionId ? clone(restore) : session) : data.sessions.filter(session => session.id !== sessionId);
      const selectedSessionId = data.selectedSessionId === sessionId ? orderedSessions({ ...data, sessions }).find(session => session.archived !== true)?.id : data.selectedSessionId;
      await this.store.save({ ...data, sessions, selectedSessionId });
      if (restore?.archived === true) panelManager.setOwnersArchived([restore.internalSessionId], true);
      this.emit('changed', { sessionId, kind: 'updated' });
    });
  }

  async get(selector: OrchestrationSessionSelector): Promise<OrchestrationSessionRecord> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      return this.withComputed(clone(this.findSession(this.store.look(), selector)));
    });
  }

  async getView(selector: OrchestrationSessionSelector, select = false): Promise<OrchestrationSessionView<Session>> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      if (select) await this.selectUnlocked(selector);
      const record = clone(this.findSession(this.store.look(), selector));
      if (record.archived === true) {
        throw new Error(`Session ${record.name} is archived; restore it before opening it`);
      }
      if (record.move?.state === 'arriving') {
        throw new PaneError('ERR_SESSION_ARRIVING', `Session ${record.name} is still arriving from ${record.move.machine}, so it can't open yet.`, `Wait for the move to finish on ${record.move.machine}.`);
      }
      if (readOnlyPaneCaller()) {
        // A read-only device's view creates no tab and moves no one's last-used tab.
        const shown = panelManager.getPanel(record.panelIds[record.agent]);
        if (!shown) throw new PaneError('ERR_SESSION_NOT_OPENED', `Session ${record.name} has no agent tab yet, and a read-only device can't open one.`, 'Ask the computer\'s owner to open the Session there, then try again.');
        return await this.viewFromRecord(record, shown);
      }
      this.createInternalSession(record);
      const panel = await this.ensurePanelForAgent(record);
      const internalSession = this.sessionManager.getSession(record.internalSessionId);
      if (!internalSession) throw new Error(`Session ${record.id} internal terminal session is missing`);
      // A client opening its view: last used only, so other clients on this Session stay put.
      await panelManager.rememberActivePanel(internalSession.id, panel.id);
      return {
        session: withoutTodoNumber(clone(record)),
        internalSession,
        panel,
        agent: record.agent,
        cwd: sessionRuntimePath(sessionWorkspacePath(record.id), record),
        guidePath: sessionRuntimePath(await this.ensureGuidePath(), record),
        started: this.agentStarted(panel.id),
      };
    });
  }

  /**
   * The Session's view without changing anything (the sidebar cursor's peek, T-87): no
   * internal session or agent tab is created, no tab is remembered as active, nothing
   * starts. Null while its internal session or agent tab does not exist yet.
   */
  async peekView(selector: OrchestrationSessionSelector): Promise<OrchestrationSessionView<Session> | null> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const record = this.findSession(this.store.look(), selector);
      if (record.archived === true) {
        throw new Error(`Session ${record.name} is archived; restore it before opening it`);
      }
      if (record.move?.state === 'arriving') return null;
      const internalSession = this.sessionManager.getSession(record.internalSessionId);
      const panel = panelManager.getPanel(record.panelIds[record.agent]);
      if (!internalSession || !panel || panel.sessionId !== internalSession.id) return null;
      return {
        session: withoutTodoNumber(clone(record)),
        internalSession,
        panel,
        agent: record.agent,
        cwd: sessionRuntimePath(sessionWorkspacePath(record.id), record),
        // Where the guide lives; a peek writes nothing, so it is not created here (open does).
        guidePath: sessionRuntimePath(this.guidePathWithoutWriting(), record),
        started: this.agentStarted(panel.id),
      };
    });
  }

  private guidePathWithoutWriting(): string {
    if (!this.skillCacheManager) throw new Error('Pane Chat skill cache manager is not initialized');
    return this.skillCacheManager.paneChatGuidePath;
  }

  /** `terminal`: start the orchestrator in a terminal even with chat tabs on, for a client that can't show a chat (D-203). */
  async create(input: OrchestrationSessionCreateInput, sourcePanelId?: string, {
    terminal = () => false, select = true, backgroundSnapshot = false,
  }: {
    terminal?: (agent: PaneChatAgent) => boolean;
    /** Leave the selection alone when Pane creates a Session on its own. */
    select?: boolean;
    /** The app can show a starting tab. CLI callers expect the snapshot attempt to have finished. */
    backgroundSnapshot?: boolean;
  } = {}): Promise<OrchestrationSessionView<Session>> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      validateCreateInput(input);
      if (input.runtime === 'wsl') {
        if (process.platform !== 'win32') throw new Error('WSL Sessions require Windows');
        if (!input.wslDistribution?.trim()) throw new Error('WSL Session requires a distribution');
        const runtimeError = await validateWSLAvailable(input.wslDistribution);
        if (runtimeError) throw new Error(runtimeError);
        if (sourcePanelId) throw new Error('Moving a chat cannot change its runtime');
      } else if (input.wslDistribution) throw new Error('A native Session cannot specify a WSL distribution');
      const data = this.store.look();
      const name = this.freeDefaultName(data, input);
      const claimed = this.claimName(data, name);
      const sourcePanel = sourcePanelId ? panelManager.getPanel(sourcePanelId) : undefined;
      const sourcePane = sourcePanel ? this.sessionManager.getSession(sourcePanel.sessionId) : undefined;
      // SAFETY: Terminal panel launch metadata is persisted as TerminalPanelState.
      const sourceState = sourcePanel?.state.customState as TerminalPanelState | undefined;
      if (sourcePanelId) {
        if (!sourcePanel || sourcePanel.type !== 'terminal' || !sourcePane || sourcePane.isHidden || sourcePane.archived) {
          throw new Error('Choose an agent chat in an active worktree');
        }
        if (data.sessions.some(item => item.associations.some(link => link.paneId === sourcePane.id))) {
          throw new Error('This worktree already belongs to a Session');
        }
        if (!sourceState?.agentSessionId || !['claude', 'codex'].includes(sourceState.agentType ?? '') || sourceState.preserveLaunchCommand || !/^(?:claude|codex)(?:\s|$)/.test(sourceState.initialCommand ?? '') || /[;&|\n]|(?:^|\s)(?:resume|exec|--resume|--continue|--session-id)(?:\s|=|$)/.test(sourceState.initialCommand ?? '')) {
          throw new Error('Moving a chat requires a saved Claude or Codex conversation ID and a built-in launch command');
        }
        // Launch only an idle interactive command: positional prompts, cwd overrides,
        // and shell wrappers could replay work or bypass the private directory.
        if (!/^(?:claude|codex)(?:\s+(?:--yolo|--dangerously-skip-permissions|--model\s+(?:"[^"$`]+"|'[^']+'|[^\s"'$`]+)))*\s*$/.test(sourceState.initialCommand ?? '')
          || resolveAgentTypeFromCommand(sourceState.initialCommand ?? '') !== sourceState.agentType) {
          throw new Error('This launch command cannot be safely resumed in a Session; use a built-in interactive chat');
        }
        if (sourceState.agentType === 'claude' && !findClaudeSessionTranscript(sourceState.agentSessionId)) {
          throw new Error('The Claude conversation transcript is unavailable; the chat has not been moved');
        }
      }
      const now = new Date().toISOString();
      const id = `${ORCHESTRATION_SESSION_INTERNAL_ID_PREFIX}${randomUUID()}__`;
      const internalSessionId = `${id}terminal__`;
      const config = this.configManager.getConfig();
      const explicitAgent = input.agent ? normalizePaneChatAgent(input.agent) : undefined;
      // App defaults apply only when they fit the agent the caller asked for. OpenCode Sessions refuse
      // wrappers and custom resume, so such a default is left out instead of refusing the create.
      const fits = (command: string, resume?: CustomCommandResume | null) => {
        if (explicitAgent === 'opencode') return !resume && (!command.trim() || isDirectOpenCodeCommand(command));
        const commandAgent = launchAgent(command, resume);
        return !explicitAgent || commandAgent === undefined || commandAgent === explicitAgent;
      };
      const defaultCommand = config.defaultSessionCommand ?? '';
      const launchCommand = sourceState?.agentType ? sourceState.initialCommand!
        : input.launchCommand ?? (fits(defaultCommand) ? defaultCommand : '');
      const customResume = sourcePanel ? sourceState?.customResume
        : input.customResume !== undefined ? input.customResume
          // A resumed native conversation is the agent's own; no custom resume command applies.
          : input.resume ? null
          : fits('', config.defaultSessionResume) ? config.defaultSessionResume : null;
      const defaultAgent = normalizePaneChatAgent(config.defaultOrchestratorAgent);
      const agent = explicitAgent ?? launchAgent(launchCommand.trim() || agentTerminalCommand(defaultAgent), customResume)
        ?? defaultAgent;
      const explicitProfile = input.agentProfile ? await this.explicitAgentProfile(input, !!sourcePanel, terminal) : undefined;
      // A profile names its own agent and replaces the launch command and custom resume.
      const sessionAgent = explicitProfile?.agent ?? agent;
      const sessionLaunchCommand = explicitProfile ? '' : launchCommand;
      const sessionResume = explicitProfile ? null : customResume;
      resolveSessionAgent(sessionAgent, sessionLaunchCommand, sessionResume);
      this.assertAgentSupported(sessionAgent, input.runtime);
      const agentProfile = explicitProfile?.profile ?? (sourcePanel || terminal(sessionAgent) ? undefined
        : await this.implicitAgentProfile({ agent: sessionAgent, runtime: input.runtime, resume: input.resume, customResume: sessionResume, launchCommand: sessionLaunchCommand }));
      const record: OrchestrationSessionRecord = {
        // Omitted runtime is the native host; 'windows' is a legacy name for it.
        runtime: input.runtime === 'wsl' ? 'wsl' : undefined,
        wslDistribution: input.wslDistribution,
        id,
        name,
        nameIsDefault: !sourcePanel && input.nameFromFirstMessage ? true : undefined,
        promotedFrom: sourcePanel && sourcePane ? { paneId: sourcePane.id, panelId: sourcePanel.id } : undefined,
        archived: false,
        isPinned: input.isPinned ?? false,
        todoNumber: input.todoNumber,
        groupId: input.groupId,
        accounts: input.accounts,
        agent: sessionAgent,
        launchCommand: sessionLaunchCommand,
        customResume: sessionResume,
        resume: input.resume,
        openingPrompt: input.openingPrompt?.trim() || undefined,
        instructionMode: input.instructionMode ?? config.defaultSessionInstructionMode,
        profile: input.profile ?? config.defaultSessionProfile ?? DEFAULT_SESSION_PROFILE,
        internalSessionId,
        // A new Session is taught the workers' commands, and gets events from its first worker on.
        events: config.sessionWorkersEnabled === true ? true : undefined,
        panelIds: {
          // A promoted terminal keeps its own panel as its agent's orchestrator.
          // SAFETY: built from every configured agent id, so it has exactly the PaneChatAgent keys.
          ...Object.fromEntries(CONFIGURED_AGENT_IDS.map(agent => [agent, sourceState?.agentType === agent && sourcePanel ? sourcePanel.id : getOrchestrationPanelId(id, agent)])) as Record<PaneChatAgent, string>,
        },
        goal: input.goal?.trim() ?? '',
        context: input.context?.trim() ?? (sourcePane ? `Conversation promoted from Pane ${sourcePane.id}. Project files remain at ${sourcePane.worktreePath}. Continue project work there; this Session folder holds coordination artifacts.` : ''),
        decisions: [...(input.decisions ?? [])],
        blockers: [...(input.blockers ?? [])],
        nextAction: input.nextAction?.trim() ?? '',
        evidence: cloneLinks(input.evidence ?? []),
        outputs: cloneLinks(input.outputs ?? []),
        associations: sourcePane ? [{ paneId: sourcePane.id, panelIds: [], attachedAt: now }] : [],
        activity: [this.activity('created', `Created Session “${name}”.`, 'user')],
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      if (agentProfile) record.agentProfile = agentProfile;
      // How it starts is kept (D-510): a Session started through Agent Farm keeps its private CODEX_HOME.
      const started = this.chatLaunch(record);
      record.startedThrough = started && 'launch' in started && started.launch.kind === 'profile' && started.launch.fromSession ? 'agent-farm' : 'direct';
      const choices = { ...(input.model && { model: input.model }), ...(input.effort && { effort: input.effort }) };
      if (Object.keys(choices).length) {
        const launch = !terminal(record.agent) && started && 'launch' in started && agentConfig(record.agent)?.chat ? started.launch : undefined;
        const command = launch || input.effort ? undefined : commandWithModel(record, choices.model);
        if (!launch && command === undefined) {
          throw new PaneError('ERR_SESSION_CHOICES', `This Session would start ${configuredAgent(record.agent).title} in a terminal, where Pane can set only a model, and only on ${configuredAgent(record.agent).title}'s own launch command. No Session was created.`,
            'Turn on Chat tabs in Settings > AI & Agents, name the model in the launch command, or create the Session without model and effort.');
        }
        // A profile can also come from the launch command, this computer's default one included; only Pane's plain profile takes a model.
        const profile = record.agentProfile?.ref ?? (launch?.kind === 'profile' ? launch.profile : undefined);
        if (profile && !plainProfileAgent(profile)) {
          throw new PaneError('ERR_SESSION_CHOICES', `This Session would start the profile ${profile}, which brings its own model and effort. No Session was created.`,
            'Create the Session without model and effort, or change the launch command in Session options.');
        }
        // Kept until the Session's chat is made, so a create cut short and repaired later still starts on them.
        // A terminal has it in its launch command instead, which every restart and resume runs again.
        if (command !== undefined) record.launchCommand = command;
        else record.openingChoices = { agent: record.agent, ...choices };
      }
      // T-110 (D-4): every Profiles-on Session gets one snapshot, before its lead first starts.
      const profiles = this.profilesOn();
      if (profiles && backgroundSnapshot) record.firstAgentFarmSnapshot = null;
      else if (profiles) {
        try { record.agentFarmSnapshot = (await this.agentFarm().snapshot(sessionWorkspacePath(record.id))).path; }
        catch (error) {
          console.warn(`[Sessions] ${record.name} has no Agent Farm snapshot, so its agents read the installed plugins as before: ${reasonOf(error)}`);
          // Review F-2: the Session says it isn't pinned, so a greenfield update reaching it is no surprise.
          // Only a Session with a profile has a Reload profile that can act; any other one starts over (QA r3).
          const way = record.agentProfile ? 'until Reload profile' : 'for as long as it runs. Start a new Session to get one';
          record.activity.push(this.activity('updated', `No Agent Farm snapshot: Agent Farm couldn't save one (${reasonOf(error)}), so this Session's agents read the installed plugins ${way}.`, 'user'));
        }
      }
      const next: OrchestrationSessionStoreData = {
        ...claimed.data,
        selectedSessionId: select ? record.id : claimed.data.selectedSessionId,
        sessions: [...claimed.data.sessions, record],
      };
      try {
        if (sourcePanel) {
          // Validate the private location and guide before interrupting the source.
          prepareSessionWorkspace(record.id, record.profile, record);
          await this.ensureGuidePath();
          await terminalPanelManager.stopForPromotion(sourcePanel.id);
          const savedPanel = panelManager.getPanel(sourcePanel.id);
          if (!savedPanel || savedPanel.sessionId !== sourcePane?.id || decodeBoundary(savedPanel.state.customState, boundary.object({ agentSessionId: boundary.optional(boundary.string) })).agentSessionId !== sourceState?.agentSessionId) {
            throw new Error('The chat changed during promotion; reopen it and try again');
          }
        }
        await this.store.save(next);
      } catch (error) {
        if (sourcePanel) discardSessionScaffold(record);
        throw error;
      }
      try {
        // Persist the durable record before creating/publishing its hidden
        // terminal owner so a process exit can be repaired during startup.
        this.createInternalSession(record);
        const panel = await this.ensurePanelForAgent(record, terminal(record.agent));
        // A chat starts right away. A terminal may not mount until later, so start its copy here too.
        if (record.firstAgentFarmSnapshot === null && panel.type === 'terminal') {
          void this.initialSnapshot(record.id).catch(error => console.warn(reasonOf(error)));
        }
        const view = await this.viewFromRecord(record, panel);
        for (const renamed of claimed.renamed) this.emitChanged(renamed, 'updated');
        this.emitChanged(record, 'created');
        return view;
      } catch (error) {
        // If owner/panel provisioning started, keep the durable record linked
        // to those resources so startup can finish the same Session. Roll
        // back only when no resource was published and the write is otherwise
        // an unrecoverable duplicate-name orphan.
        const ownerExists = this.sessionManager.getSession(record.internalSessionId) !== undefined;
        const panelExists = panelManager.getPanel(record.panelIds[record.agent]) !== undefined;
        if (!ownerExists && !panelExists && discardSessionScaffold(record)) {
          await this.store.save(data);
          throw error;
        }
        for (const renamed of claimed.renamed) this.emitChanged(renamed, 'updated');
        this.emitChanged(record, 'created');
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Session “${record.name}” was saved but could not be opened: ${detail}. Reopen it from the Sessions list.`, { cause: error });
      }
    });
  }

  private readonly initialSnapshots = new Map<string, Promise<string>>();

  /** Chat and terminal starts share one copy. Only the short commit holds the Sessions lock. */
  async initialSnapshot(id: string): Promise<string> {
    const current = this.store.look().sessions.find(session => session.id === id);
    if (!current || current.archived || current.move || current.firstAgentFarmSnapshot === undefined) {
      throw new PaneError('ERR_SESSION_UNAVAILABLE', 'The Session is no longer open here.', 'Open the Session again to start its agent.');
    }
    const folder = sessionWorkspacePath(id);
    if (current.firstAgentFarmSnapshot !== null) return snapshotLocation(folder, current.firstAgentFarmSnapshot);
    const pending = this.initialSnapshots.get(id);
    if (pending) return pending;
    const copy: Promise<string> = this.agentFarm().snapshot(folder).then(snapshot => withLock('orchestration-sessions', async () => {
      const data = this.store.look();
      const latest = data.sessions.find(session => session.id === id);
      if (!latest || latest.archived || latest.move || this.initialSnapshots.get(id) !== copy) {
        throw new PaneError('ERR_SESSION_UNAVAILABLE', 'The Session closed while saving its profile files.', 'Open the Session again to start its agent.');
      }
      const next = { ...latest, firstAgentFarmSnapshot: snapshot.path, agentFarmSnapshot: snapshot.path, revision: latest.revision + 1, updatedAt: new Date().toISOString() };
      await this.store.save(replaceSession(data, next));
      this.emitChanged(next, 'updated');
      return snapshotLocation(folder, snapshot.path);
    })).catch(error => {
      // Undo may have reopened the Session while its invalidated start was still waiting.
      if (this.initialSnapshots.get(id) !== copy) return this.initialSnapshot(id);
      if (error instanceof PaneError && error.code === 'ERR_SESSION_UNAVAILABLE') throw error;
      const message = error instanceof PaneError ? error.message : `Could not save the Session's profile files. ${reasonOf(error)}`;
      throw new PaneError('AGENT_FARM_SNAPSHOT_FAILED', message, 'Restart the agent to try saving the files again.');
    }).finally(() => {
      if (this.initialSnapshots.get(id) === copy) this.initialSnapshots.delete(id);
    });
    this.initialSnapshots.set(id, copy);
    return copy;
  }

  async update(selector: OrchestrationSessionSelector, input: OrchestrationSessionUpdateInput): Promise<OrchestrationSessionRecord> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      validateUpdateInput(input);
      const data = this.store.look();
      const current = this.findSession(data, selector);
      if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
        throw new Error(`Session ${current.name} changed; expected revision ${input.expectedRevision}, found ${current.revision}`);
      }
      this.refuseProfileByLaunchCommand(current, input.launchCommand);
      const name = input.name?.trim() ?? current.name;
      // A new agent drops the previous agent's command and resume settings.
      const agentChanging = input.agent !== undefined && input.agent !== current.agent;
      const launchCommand = input.launchCommand ?? (agentChanging ? '' : current.launchCommand);
      const customResume = input.customResume !== undefined ? input.customResume : agentChanging ? undefined : current.customResume;
      // The resumed conversation belongs to the previous agent.
      const resume = agentChanging ? undefined : current.resume;
      const command = launchCommand?.trim() || agentTerminalCommand(input.agent ?? current.agent);
      const agent = input.agent ?? launchAgent(command, customResume) ?? current.agent;
      resolveSessionAgent(agent, command, customResume);
      const nextRecord: OrchestrationSessionRecord = {
        ...current,
        name,
        archived: input.archived ?? current.archived === true,
        isPinned: input.isPinned ?? current.isPinned === true,
        accounts: input.accounts ?? current.accounts,
        agent,
        launchCommand,
        customResume,
        resume,
        // The other agent's tab holds another conversation.
        latestMessage: agent === current.agent ? current.latestMessage : undefined,
        profile: input.profile ?? current.profile,
        instructionMode: input.instructionMode ?? current.instructionMode,
        goal: input.goal?.trim() ?? current.goal,
        context: input.context?.trim() ?? current.context,
        decisions: input.decisions ? [...input.decisions] : [...current.decisions],
        blockers: input.blockers ? [...input.blockers] : [...current.blockers],
        nextAction: input.nextAction?.trim() ?? current.nextAction,
        evidence: input.evidence ? cloneLinks(input.evidence) : cloneLinks(current.evidence),
        outputs: input.outputs ? cloneLinks(input.outputs) : cloneLinks(current.outputs),
        report: input.report === null ? undefined : input.report ? cloneReport(input.report) : current.report ? cloneReport(current.report) : undefined,
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
        activity: [...current.activity],
      };
      if (input.name !== undefined) delete nextRecord.nameIsDefault;
      // A Session that runs through Agent Farm keeps doing so with its new agent or launch command.
      // An unchanged command echoed back by a get, edit, update round trip changes nothing (review #1863).
      const commandChanging = input.launchCommand !== undefined && input.launchCommand.trim() !== (current.launchCommand ?? '').trim();
      const resumeChanging = input.customResume !== undefined && JSON.stringify(input.customResume) !== JSON.stringify(current.customResume);
      if (agentChanging || commandChanging || resumeChanging || input.archived) nextRecord.usageLimits = [];
      else if (input.accounts) {
        // Another account has limits of its own. A saved switch-back still waits for its reset.
        const { accounts } = input;
        nextRecord.usageLimits = current.usageLimits?.filter(limit => {
          const vendor = agentAccountVendor(limit.agent);
          return limit.previous || !vendor || accounts[vendor] === current.accounts?.[vendor];
        });
      }
      if (current.agentProfile && (agentChanging || commandChanging || resumeChanging)) {
        let agentProfile = await this.implicitAgentProfile(nextRecord);
        // A named profile stays while the agent does: a new launch command for the same agent doesn't drop it,
        // but one that runs another agent does (review F-2), as an explicit agent change already did.
        if (agentProfile && nextRecord.agent === current.agent && !plainProfileAgent(current.agentProfile.ref) && plainProfileAgent(agentProfile.ref)) {
          const hash = await this.agentFarm().pluginHash(profilePlugin(current.agentProfile.ref));
          agentProfile = hash === undefined ? agentProfile : { ref: current.agentProfile.ref, hash };
        }
        if (agentProfile) nextRecord.agentProfile = agentProfile;
        else delete nextRecord.agentProfile;
      }
      // Restore here: a Session that moved away runs here again, so it is no longer marked moved.
      if (input.archived === false && nextRecord.move?.state === 'moved') delete nextRecord.move;
      if (nextRecord.move && nextRecord.move.state !== 'moved' && input.archived !== undefined) {
        throw new PaneError('ERR_SESSION_MOVING', `Session ${current.name} is ${nextRecord.move.state === 'arriving' ? `arriving from ${nextRecord.move.machine}` : `moving to ${nextRecord.move.machine}`}, so it can't be archived or restored now.`, 'Wait for the move to finish.');
      }
      const unchanged: OrchestrationSessionRecord[] = [];
      const claimed = input.name !== undefined ? this.claimName(data, nextRecord.name, current.id) : { data, renamed: unchanged };
      this.assertAgentSupported(nextRecord.agent, nextRecord.runtime);
      if (nextRecord.archived === true && nextRecord.agent !== current.agent) {
        throw new Error(`Session ${current.name} is archived; restore it before changing its agent`);
      }
      if (nextRecord.agent !== current.agent && current.openingPrompt && current.firstAgentFarmSnapshot !== undefined) {
        // SAFETY: Both kinds of Session lead store the opening prompt and its delivery time here.
        const lead = panelManager.getPanel(current.panelIds[current.agent])?.state.customState as ChatPanelState | TerminalPanelState | undefined;
        if (lead?.initialInput === current.openingPrompt && !lead.initialInputSentAt) {
          throw new PaneError('ERR_SESSION_OPENING', 'The current agent still has the first message to send.', 'Wait for the first message to send, or restart the agent if it stopped. Then change agents.');
        }
      }
      const renamed = input.name !== undefined && nextRecord.name !== current.name;
      const updateMessage = input.report ? `Reported: ${input.report.summary}` : renamed ? `Renamed to “${nextRecord.name}”.` : 'Updated Session context.';
      const updateActivity = this.activity(input.report ? 'report' : 'updated', updateMessage, input.source ?? 'user');
      nextRecord.activity.push(updateActivity);
      if (input.report) {
        nextRecord.reportActivityId = updateActivity.id;
        nextRecord.reportAcceptedAt = updateActivity.at;
      } else if (input.report === null) {
        nextRecord.reportActivityId = undefined;
        nextRecord.reportAcceptedAt = undefined;
      }
      this.trimActivity(nextRecord);
      // Restore here after a move away: the orchestrator's tabs leave the move's hold first.
      if (input.archived === false && current.move?.state === 'moved') await releaseMoveHolds(current.internalSessionId);
      if (nextRecord.archived !== true) await this.ensurePanelForAgent(nextRecord);
      if (current.archived !== true && nextRecord.archived === true) nextRecord.archivedAt = new Date().toISOString();
      if (nextRecord.archived !== true) delete nextRecord.archivedAt;
      // Archiving pauses the Session's triggers, and restoring it leaves them paused.
      if (current.archived !== true && nextRecord.archived === true && nextRecord.triggers) nextRecord.triggers = nextRecord.triggers.map(pausedTrigger);
      const replaced = replaceSession(claimed.data, nextRecord);
      const isArchiving = current.archived !== true && nextRecord.archived === true;
      const selectedSessionId = isArchiving && data.selectedSessionId === current.id
        ? orderedSessions(replaced).find(session => session.id !== current.id && session.archived !== true)?.id
        : data.selectedSessionId;
      const nextData: OrchestrationSessionStoreData = {
        ...replaced,
        selectedSessionId,
      };
      await this.store.save(nextData);
      // An archive or restore can come with a report, whose change kind does not re-read the members.
      if ((current.archived === true) !== (nextRecord.archived === true)) {
        this.liveActivity.invalidateMembers();
        panelManager.setOwnersArchived([nextRecord.internalSessionId], nextRecord.archived === true);
      }
      for (const renamed of claimed.renamed) this.emitChanged(renamed, 'updated');
      this.emitChanged(nextRecord, input.report ? 'report' : 'updated', selectedSessionId !== data.selectedSessionId);
      // Every way of archiving (the app, a phone, the CLI, another machine) passes here.
      if (isArchiving) {
        this.initialSnapshots.delete(nextRecord.id);
        this.emit('archived', nextRecord.id);
      }
      return this.withComputed(clone(nextRecord));
    });
  }

  /**
   * A new launch command never changes which profile a Session runs (T-171, D5-A): a chat lead never
   * reads it again, and an Agent Farm terminal lead resumes the launch it recorded, so the change would
   * be accepted and then ignored (the Sales Follow Ups incident). Refused, naming switch-profile, which
   * switches both (a terminal lead since PR B). The same profile with other args is still a launch command change.
   */
  private refuseProfileByLaunchCommand(current: OrchestrationSessionRecord, launchCommand: string | undefined): void {
    if (launchCommand === undefined || launchCommand.trim() === (current.launchCommand ?? '').trim()) return;
    const ref = agentFarmRunProfile(launchCommand);
    const effective = this.effectiveProfile(current);
    if (!ref || !effective || ref === effective.ref) return;
    // A terminal lead switch-profile can't switch (no Agent Farm, a wrapper, a custom resume, WSL) starts the new command as given, as before.
    const lead = panelManager.getPanel(current.panelIds[current.agent]);
    if (lead?.type === 'terminal' && this.terminalProfileRefusal(current, lead)) return;
    const outcome = `${current.name} wasn't changed: launchCommand can't change a Session's profile (it runs ${effective.ref}).`;
    const next = switchProfileCommand(current.id, ref);
    throw new PaneError('SESSION_PROFILE_USE_SWITCH', `${outcome} Switch its profile instead.`, this.profilesOn() ? next : `Turn on Profiles in Settings > Advanced > Experimental, then run ${next}`);
  }

  async setAgent(selector: OrchestrationSessionSelector, agent: PaneChatAgent): Promise<OrchestrationSessionView<Session>> {
    const current = await this.get(selector);
    if (current.archived === true) {
      throw new Error(`Session ${current.name} is archived; restore it before opening it`);
    }
    const updated = await this.update({ sessionId: current.id }, { agent, source: 'user' });
    return withLock('orchestration-sessions', async () => {
      const panel = await this.ensurePanelForAgent(updated);
      return this.viewFromRecord(updated, panel);
    });
  }

  /**
   * Switch profile (T-63): the Session's agent runs `ref` from its next start, which waits for the
   * current reply. Between profiles of an agent that keeps its conversations (Claude) the conversation
   * goes on (session/load); otherwise (Claude and Codex, or Codex profiles, whose homes Agent Farm keeps
   * per profile) a new conversation starts in the Session's tab for that agent and is given the old
   * transcript. The Session's folder, Panes, to-dos and approvals stay. Undo is a switch back.
   *
   * `request.expect` is what the person agreed to; the switch is refused when the Session or the
   * switch's effect changed since (review F-1), and when the outgoing conversation can't be saved
   * whole for a new one (review F-3).
   */
  async switchProfile(selector: OrchestrationSessionSelector, request: OrchestrationSessionProfileSwitchRequest | OrchestrationSessionProfileSwitchCommand, source: 'user' | 'agent' = 'user', handoff?: { limit: SessionUsageLimit; conversationId?: string }): Promise<OrchestrationSessionProfileSwitch> {
    const outcome = 'The Session was not switched.';
    const ref = request.ref;
    this.refuseProfilesOff(outcome);
    const target = await this.profileTarget(ref, request.agent, outcome);
    // Review F-3: the cheap refusals come before the snapshot, which writes a folder.
    const before = this.switchChecks(await this.get(selector), target, ref, request, outcome);
    const snapshot = before.effect === 'current' ? undefined : await this.newSnapshot(selector, outcome);
    // D4-A: a terminal lead's new launch must resolve before anything stops.
    if (snapshot && before.fromPanel.type === 'terminal') {
      await this.checkLaunch(await this.get(selector), ref, snapshot.path, outcome, `Check the profile with agent-farm run ${ref} --explain in a Pane terminal, or pick another profile.`);
    }
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = this.findSession(data, selector);
      const { fromPanel, toPanel, effect, agentChanging, previous } = this.switchChecks(current, target, ref, request, outcome);
      const limit = handoff?.limit;
      if (handoff && (this.leadConversation(fromPanel.id) !== handoff.conversationId
        || (limit?.pending && limit.resetAt && limit.resetAt <= Date.now()))) {
        throw new PaneError('SESSION_PROFILE_CHANGED', 'The conversation or usage limit changed. The Session was not switched.', 'Check the Session before switching profiles.');
      }
      if (effect === 'current') return { session: this.withComputed(clone(current)), previous, effect, applied: 'now' };
      if (fromPanel.type === 'terminal') {
        const applied = await this.relaunchTerminalLead(data, current, fromPanel, {
          ref, profile: target.profile, snapshot, resumeFlag: 'switch-profile', source,
          divider: `Switched to ${profileDisplayName(ref)} · conversation kept`, failed: `Switch to ${profileDisplayName(ref)}`,
        });
        return { session: applied.session, previous, effect, applied: applied.applied };
      }
      const name = profileDisplayName(ref);
      const next: OrchestrationSessionRecord = {
        ...current, agent: target.agent, agentProfile: target.profile,
        revision: current.revision + 1, updatedAt: new Date().toISOString(), activity: [...current.activity],
      };
      if (snapshot) next.agentFarmSnapshot = snapshot.path;
      if (effect === 'new-conversation') next.latestMessage = undefined;
      if (limit) {
        // Save the return profile with the switch, so a restart cannot lose it.
        next.usageLimits = current.usageLimits?.filter(item => item.agent !== limit.agent);
        if (!limit.previous) next.usageLimits?.push({ ...limit, pending: false, previous: previous.ref, fallback: ref });
      } else if (current.usageLimits) {
        // A manual switch supersedes any automatic return.
        next.usageLimits = current.usageLimits.map(({ agent, detectedAt, panelId, resetAt }) => ({ agent, detectedAt, panelId, resetAt }));
      }
      if (agentChanging) { next.launchCommand = ''; next.customResume = undefined; next.resume = undefined; }
      // A launch command that runs its own Agent Farm profile gives way to the switched one, args and all (review F-2).
      const own = this.chatLaunch(current, true);
      if (own && 'launch' in own && own.launch.kind === 'profile' && own.launch.fromSession !== true) next.launchCommand = '';
      const launch = this.profileChatLaunch(next, outcome);
      for (const panel of new Set([fromPanel, toPanel])) if (panel) this.chatTabs().setSessionFolder(panel.id, sessionWorkspacePath(current.id));
      const limited = limit && configuredAgent(limit.agent).label;
      const reason = limit
        ? limit.previous
          ? `${limited}'s usage limit has reset. Resume any unfinished work from the latest handoff.`
          : `${limited} hit its usage limit${limit.resetAt ? ` (resets ${new Date(limit.resetAt).toISOString()})` : ''}. Take over the interrupted request at the last unfinished step. Check what already ran before repeating any action.`
        : agentChanging
        ? `${configuredAgent(target.agent).title} can't continue a ${configuredAgent(current.agent).title} conversation, so Pane started a new one when this Session switched to ${name}.`
        : `${configuredAgent(target.agent).title} keeps each profile's conversations apart, so Pane started a new one when this Session switched to ${name}.`;
      // Chat sends bypass the Session lock. Keep the transcript current until the switch commits.
      let release = effect === 'new-conversation' ? this.chatTabs().holdForHandoff(fromPanel.id) : undefined;
      let applied: 'now' | 'after-turn';
      try {
        // The outgoing conversation is saved before anything changes; a failure, or history not at hand, refuses the switch (review F-3).
        let transcript: string | undefined;
        if (effect === 'new-conversation') {
          try {
            transcript = this.chatTabs().exportConversation(fromPanel.id).transcript;
            if (limit && !transcript) throw new PaneError('SESSION_PROFILE_TRANSCRIPT', 'The conversation is empty.', 'Open the Session and check its history.');
          }
          catch (error) {
            throw new PaneError('SESSION_PROFILE_TRANSCRIPT', `${current.name}'s conversation could not be saved for ${name} (${reasonOf(error).replace(/\.$/, '')}). ${outcome}`, error instanceof PaneError && error.next ? error.next : 'Try the switch again.');
          }
        }
        const divider = effect === 'kept' ? `Switched to ${name} · conversation kept`
          : `Switched to ${name} · new ${configuredAgent(target.agent).title} conversation${transcript ? ', given the transcript' : ''}`;
        next.activity.push(this.activity('updated', `${divider}.`, source));
        this.trimActivity(next);
        await this.store.save(replaceSession(data, next));
        // A new conversation was refused mid-reply above, so only a kept one waits for the reply to end.
        applied = this.chatTabs().replying(fromPanel.id) ? 'after-turn' : 'now';
        const relaunch: ChatTabRelaunch = { launch, divider };
        if (effect === 'new-conversation') relaunch.newConversation = transcript ? { transcript, reason } : { reason };
        if (!agentChanging) {
          this.chatTabs().relaunch(fromPanel.id, relaunch);
        } else {
          if (toPanel) this.chatTabs().relaunch(toPanel.id, relaunch);
          else await this.ensurePanelForAgent(next, false, { divider: { leading: true, text: divider, at: new Date().toISOString(), ...dividerProfiles(launchProfileRef(next.agent, launch), undefined) }, transcript, reason });
          void this.chatTabs().stop(fromPanel.id, { message: `${current.name} now runs ${name}, in its ${configuredAgent(target.agent).title} tab.`, next: `Switch the Session back to a ${configuredAgent(current.agent).title} profile to use this tab again.` })
            .catch(error => console.warn(`[Sessions] ${current.name}'s ${configuredAgent(current.agent).title} tab did not stop: ${reasonOf(error)}`))
            .finally(release);
          release = undefined;
        }
      } finally {
        release?.();
      }
      this.pluginHashes.set(profilePlugin(ref), target.profile.hash);
      if (snapshot) this.snapshotChanged.delete(next.id);
      this.emitChanged(next, 'updated');
      return { session: this.withComputed(clone(next)), previous, effect, applied };
    });
  }

  /**
   * Switch profile for the CLI and agents (T-171): the same switch as the menu's, with the host reading
   * what it does in place of the person's choice. A new conversation needs `newConversation`. `previous`
   * names what the lead really ran (its effective profile) when the Session had no profile, so switching
   * back to it undoes the switch.
   */
  async switchProfileByCommand(selector: OrchestrationSessionSelector, command: OrchestrationSessionProfileSwitchCommand, source: 'user' | 'agent'): Promise<OrchestrationSessionProfileSwitch> {
    return this.switchProfile(selector, command, source);
  }

  /** What a Switch to `ref` does to `current`, or why it is refused, before anything is written. */
  private switchChecks(current: OrchestrationSessionRecord, target: { profile: SessionAgentProfile; agent: PaneChatAgent }, ref: string, request: OrchestrationSessionProfileSwitchRequest | OrchestrationSessionProfileSwitchCommand, outcome: string) {
    if ('expectedRevision' in request && request.expectedRevision !== undefined && request.expectedRevision !== current.revision) {
      throw new PaneError('SESSION_PROFILE_CHANGED', `${current.name} changed: expected revision ${request.expectedRevision}, found ${current.revision}. ${outcome}`, `Read it again with runpane sessions get --session ${current.id}, then switch again.`);
    }
    const fromPanel = this.profileChatPanel(current, 'switched', true);
    // The menu checks against what the person saw (the Session's profile); the CLI against what the lead
    // really runs, so a legacy lead choosing its saved profile is no switch (review #1863).
    const fromCli = !('expect' in request);
    const previous = { agent: current.agent, ref: current.agentProfile?.ref ?? (fromCli ? this.effectiveProfile(current)?.ref : undefined) };
    const effect = profileSwitchEffect(previous, { agent: target.agent, ref });
    const agentChanging = target.agent !== current.agent;
    const toPanel = agentChanging ? panelManager.getPanel(current.panelIds[target.agent]) : fromPanel;
    if (effect !== 'current') {
      // D1-A: a terminal keeps a conversation across profiles only between Claude profiles (Agent Farm --switch-profile).
      if (fromPanel.type === 'terminal' && effect === 'new-conversation') {
        throw new PaneError('SESSION_PROFILE_TERMINAL', `${current.name}'s lead runs in a terminal, which keeps only a Claude conversation across profiles, and ${profileDisplayName(ref)} would start a new ${configuredAgent(target.agent).title} conversation. ${outcome}`, `Switch the Session to chat first (right-click its tab, then Switch to chat), or start a new Session with ${profileDisplayName(ref)}.`);
      }
      // From the CLI the host reads the switch's effect itself; a new conversation still needs the caller's word (T-171).
      if (fromCli && effect === 'new-conversation' && request.newConversation !== true) {
        throw new PaneError('SESSION_PROFILE_NEEDS_CONFIRM', `Switching ${current.name} to ${profileDisplayName(ref)} starts a new ${configuredAgent(target.agent).title} conversation, given the old one's transcript. ${outcome}`, `${switchProfileCommand(current.id, ref)} --new-conversation`);
      }
      const expect = 'expect' in request ? request.expect : { agent: previous.agent, ref: previous.ref, effect };
      // What the person saw when they chose must still hold: a new conversation is never started unasked (review F-1).
      if (expect.agent !== previous.agent || (expect.ref ?? undefined) !== previous.ref || expect.effect !== effect) {
        throw new PaneError('SESSION_PROFILE_CHANGED', `${current.name} changed since you chose ${profileDisplayName(ref)}${effect === 'new-conversation' ? ', and the switch would now start a new conversation' : ''}. ${outcome}`, 'Open the Session\'s menu and choose the profile again.');
      }
      this.assertAgentSupported(target.agent, current.runtime);
      if (toPanel && toPanel !== fromPanel && toPanel.type !== 'chat') {
        throw new PaneError('SESSION_PROFILE_TERMINAL', `${current.name}'s ${configuredAgent(target.agent).title} tab is a terminal, which can't run a profile. ${outcome}`, `Start a new Session with ${profileDisplayName(ref)}.`);
      }
      // A new conversation is given the transcript as it stands, so the reply in progress must end first.
      if (effect === 'new-conversation' && this.chatTabs().replying(fromPanel.id)) {
        throw new PaneError('SESSION_PROFILE_BUSY', `${current.name}'s ${configuredAgent(current.agent).title} is still replying. ${outcome}`, `Switch to ${profileDisplayName(ref)} again when the reply ends, or press Stop first.`);
      }
    }
    return { fromPanel, toPanel, effect, agentChanging, previous };
  }

  /**
   * Reload profile (T-63): the Session's agent takes its profile's saved files at its next start, which
   * waits for the current reply, and continues the conversation. A Session whose lead runs in a
   * terminal (D-9) takes a new snapshot only: its lead keeps running, and tabs opened afterwards get it.
   */
  async reloadProfile(selector: OrchestrationSessionSelector, source: 'user' | 'agent' = 'user', expect?: OrchestrationSessionProfileReloadRequest['expect']): Promise<OrchestrationSessionRecord> {
    return (await this.reloadProfileByCommand(selector, source, expect)).session;
  }

  /** Reload profile, saying when it applies (T-171, `runpane sessions reload-profile`). `expect` is what the person saw. */
  async reloadProfileByCommand(selector: OrchestrationSessionSelector, source: 'user' | 'agent', expect?: OrchestrationSessionProfileReloadRequest['expect']): Promise<OrchestrationSessionProfileReload> {
    const outcome = 'Nothing was reloaded.';
    this.refuseProfilesOff(outcome);
    const refuseChanged = (record: OrchestrationSessionRecord) => {
      if (!expect || (expect.agent === record.agent && expect.ref === record.agentProfile?.ref)) return;
      throw new PaneError('SESSION_PROFILE_CHANGED', `${record.name} changed since you chose Reload profile. ${outcome}`, 'Open the Session\'s menu and choose Reload profile again.');
    };
    // Review F-3: every refusal comes before the snapshot, which writes a folder.
    const before = await this.get(selector);
    refuseChanged(before);
    const mode = this.reloadMode(before, outcome);
    const launchRef = mode === 'terminal' ? this.effectiveProfile(before)?.ref : mode === 'lead' ? before.agentProfile?.ref : undefined;
    if (mode === 'terminal' && !launchRef) throw new PaneError('SESSION_PROFILE_NONE', `${before.name} has no profile to reload. ${outcome}`, 'Use Switch profile to give it one.');
    const fix = launchRef ? `Fix its files in ${path.join(agentFarmConfigRoot(getAppDirectory()), 'plugins', profilePlugin(launchRef))}, then reload the profile again.` : '';
    let checked: { ref: string; hash: string } | undefined;
    if (launchRef) {
      if (before.agentProfile) await this.bringProfileCurrent(before.agentProfile.ref);
      // Before reloadableProfile, so a broken file is named instead of its profile reading as gone.
      const problem = await this.agentFarm().pluginProblem(profilePlugin(launchRef));
      if (problem) throw this.unstartable(before, launchRef, problem, outcome, fix);
      if (before.agentProfile) checked = await this.reloadableProfile(before, before.agentProfile.ref, outcome);
    }
    // T-110 (D-2): the lead, and tabs opened from now on, move to a new snapshot of what is installed.
    const snapshot = await this.newSnapshot(selector, outcome);
    // D4-A: the lead's profile must resolve from the new snapshot before the lead stops.
    if (launchRef && snapshot) await this.checkLaunch(before, launchRef, snapshot.path, outcome, fix);
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = this.findSession(data, selector);
      refuseChanged(current);
      if (this.reloadMode(current, outcome) !== mode) throw new PaneError('SESSION_PROFILE_CHANGED', `${current.name} changed while it was reloading. ${outcome}`, 'Reload profile again.');
      if (mode === 'terminal') {
        const panel = panelManager.getPanel(current.panelIds[current.agent]);
        const ref = this.effectiveProfile(current)?.ref;
        if (!panel || !ref || ref !== launchRef || (checked && checked.ref !== current.agentProfile?.ref)) throw new PaneError('SESSION_PROFILE_CHANGED', `${current.name} changed profile while it was reloading. ${outcome}`, 'Reload profile again.');
        const name = profileDisplayName(ref);
        return this.relaunchTerminalLead(data, current, panel, {
          ref, profile: checked ? { ref, hash: checked.hash } : undefined, snapshot, resumeFlag: 'reload', source,
          divider: `Reloaded ${name} · conversation kept`, failed: `Reload of ${name}`,
        });
      }
      const next: OrchestrationSessionRecord = { ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(), activity: [...current.activity] };
      if (snapshot) next.agentFarmSnapshot = snapshot.path;
      if (mode === 'snapshot') {
        next.activity.push(this.activity('updated', 'Reloaded the Session\'s Agent Farm snapshot · its lead keeps running as it is, and tabs opened from now on use the new one. The lead keeps the snapshot it started with: to run a lead on the new one, start a new Session.', source));
        this.trimActivity(next);
        await this.store.save(replaceSession(data, next));
        if (snapshot) this.snapshotChanged.delete(next.id);
        this.emitChanged(next, 'updated');
        return { session: this.withComputed(clone(next)), applied: 'snapshot-only' };
      }
      const profile = current.agentProfile;
      if (!profile || !checked || checked.ref !== profile.ref) throw new PaneError('SESSION_PROFILE_CHANGED', `${current.name} changed profile while it was reloading. ${outcome}`, 'Reload profile again.');
      const panel = this.profileChatPanel(current, 'reloaded');
      const name = profileDisplayName(profile.ref);
      next.agentProfile = { ref: profile.ref, hash: checked.hash };
      const launch = this.profileChatLaunch(next, outcome);
      const divider = `Reloaded ${name} · conversation kept`;
      next.activity.push(this.activity('updated', `${divider}.`, source));
      this.trimActivity(next);
      await this.store.save(replaceSession(data, next));
      const applied = this.chatTabs().replying(panel.id) ? 'after-turn' as const : 'now' as const;
      this.chatTabs().setSessionFolder(panel.id, sessionWorkspacePath(current.id));
      this.chatTabs().relaunch(panel.id, { launch, divider });
      this.pluginHashes.set(profilePlugin(profile.ref), checked.hash);
      if (snapshot) this.snapshotChanged.delete(next.id);
      this.emitChanged(next, 'updated');
      return { session: this.withComputed(clone(next)), applied };
    });
  }

  /**
   * How a Reload applies to a Session (D-9): `lead` restarts a chat lead on its profile; `terminal`
   * restarts a terminal lead that runs through Agent Farm, in the same conversation (T-171 PR B);
   * `snapshot` takes a new snapshot only, for a Session with one whose lead runs any other terminal.
   * Anything else is refused, with `outcome`.
   */
  private reloadMode(record: OrchestrationSessionRecord, outcome: string): 'lead' | 'terminal' | 'snapshot' {
    if (record.firstAgentFarmSnapshot === null || record.archived === true || record.move) {
      this.profileChatPanel(record, 'reloaded');
    }
    const lead = panelManager.getPanel(record.panelIds[record.agent]);
    if (lead?.type === 'chat') {
      // Review r2 N-5: a Session created with Profiles on whose agent or launch command later took no profile.
      if (!record.agentProfile) {
        const why = record.agentFarmSnapshot ? `has no profile now: its agent or launch command changed to one without one` : 'started before Sessions had profiles';
        throw new PaneError('SESSION_PROFILE_NONE', `${record.name} ${why}, so it has none to reload. ${outcome}`, 'Use Switch profile to give it one.');
      }
      // Review r2 F-3: refused before the snapshot, which writes a folder.
      if (this.configManager.getConfig().chatTabsEnabled !== true) throw new PaneError('SESSION_PROFILE_UNSUPPORTED', `Profiles run in chat tabs, which are off on this computer. ${outcome}`, 'Turn on Chat tabs in Settings > AI & Agents, then try again.');
      return 'lead';
    }
    if (lead?.type === 'terminal' && !this.terminalProfileRefusal(record, lead)) return 'terminal';
    if (record.agentFarmSnapshot) return 'snapshot';
    if (!record.agentProfile) throw new PaneError('SESSION_PROFILE_NONE', `${record.name} started before Sessions had profiles, so it has none to reload. ${outcome}`, 'Use Switch profile to give it one.');
    this.profileChatPanel(record, 'reloaded');
    return 'lead';
  }

  /** A chat lead's profile as Reload takes it: its plugin's hash, refused when the plugin or the profile is gone. */
  private async reloadableProfile(record: OrchestrationSessionRecord, ref: string, outcome: string): Promise<{ ref: string; hash: string }> {
    const hash = await this.agentFarm().pluginHash(profilePlugin(ref));
    if (hash === undefined) throw new PaneError('SESSION_PROFILE_UNKNOWN', `The plugin of ${ref} isn't installed in this computer's Pane. ${outcome}`, 'Restart Pane so it sets up its Agent Farm, or switch the Session to another profile.');
    // A ref Agent Farm no longer lists (T-83 P3), or a variant its profile no longer has (review F-6): the person picks a profile again.
    if (!plainProfileAgent(ref.split(':')[0])) {
      const list = await this.agentFarm().profiles();
      if (!list.error && !profileListed(list, ref)) {
        if (!this.goneProfiles.has(ref)) { this.goneProfiles.add(ref); this.emitChanged(record, 'updated'); }
        throw new PaneError('SESSION_PROFILE_GONE', `${record.name} runs the profile ${ref}, which this computer's Agent Farm no longer has. ${outcome}`, 'Pick a profile again: right-click the Session, then Switch profile.');
      }
    }
    return { ref, hash };
  }

  /**
   * A new snapshot of what is installed, for a Switch or Reload (T-110), saved in the Session's folder.
   * Undefined for a Session that can't be found here (the caller's own lookup refuses it); a snapshot
   * that can't be saved refuses the change with `outcome`.
   */
  private async newSnapshot(selector: OrchestrationSessionSelector, outcome: string): Promise<SessionSnapshot | undefined> {
    const record = await this.get(selector).catch(() => undefined);
    if (!record || record.archived === true || record.move) return undefined;
    try { return await this.agentFarm().snapshot(sessionWorkspacePath(record.id)); }
    catch (error) {
      if (error instanceof PaneError) throw new PaneError(error.code, `${error.message} ${outcome}`, error.next);
      throw new PaneError('AGENT_FARM_SNAPSHOT_FAILED', `Agent Farm couldn't save ${record.name}'s snapshot: ${reasonOf(error)}. ${outcome}`, 'Restart Pane, then try again.');
    }
  }

  /** Switch and Reload exist only with Profiles on (T-63); off, Sessions behave as on main. */
  private refuseProfilesOff(outcome: string): void {
    if (this.profilesOn()) return;
    throw new PaneError('SESSION_PROFILE_UNSUPPORTED', `Profiles is off on this computer, so a Session's profile can't change. ${outcome}`, 'Turn on Profiles in Settings > Advanced > Experimental, then try again.');
  }

  /**
   * The Session's agent tab for a Switch or Reload: a chat tab, or with `terminals` a terminal that runs
   * through Agent Farm (T-171 PR B); refused for one that can't change profile now.
   */
  private profileChatPanel(record: OrchestrationSessionRecord, done: 'switched' | 'reloaded', terminals = false): ToolPanel {
    const outcome = done === 'switched' ? 'The Session was not switched.' : 'Nothing was reloaded.';
    if (record.firstAgentFarmSnapshot === null) throw new PaneError('ERR_SESSION_SNAPSHOT_PENDING', `The Session still needs its first profile snapshot. ${outcome}`, 'Wait for the agent to start, or retry from the Session if saving failed.');
    if (record.archived === true) throw new PaneError('SESSION_ARCHIVED', `${record.name} is archived. ${outcome}`, 'Restore it first.');
    if (record.move) throw new PaneError('ERR_SESSION_MOVING', `${record.name} ${record.move.state === 'moved' ? `moved to ${record.move.machine}` : record.move.state === 'arriving' ? `is arriving from ${record.move.machine}` : `is moving to ${record.move.machine}`}. ${outcome}`, record.move.state === 'moved' ? `Change it on ${record.move.machine}.` : 'Wait for the move to finish.');
    const panel = panelManager.getPanel(record.panelIds[record.agent]);
    if (panel?.type === 'chat') return panel;
    if (terminals && panel?.type === 'terminal') {
      const why = this.terminalProfileRefusal(record, panel);
      if (!why) return panel;
      throw new PaneError('SESSION_PROFILE_TERMINAL', `${record.name}'s lead runs in a terminal and ${why}, so its profile can't change. ${outcome}`, 'Start a new Session with the profile, or switch this Session to chat first.');
    }
    throw new PaneError('SESSION_PROFILE_TERMINAL', `${record.name} runs its agent in a terminal, which can't change profile. ${outcome}`, 'Start a new Session with the profile, or switch this Session to chat first.');
  }

  /**
   * Why a terminal lead can't change profile (D1-A), or undefined when it can: one that runs
   * `agent-farm run`, natively, with Agent Farm's own resume. A wrapper or a custom resume starts
   * its agent its own way, and WSL runs no Pane Agent Farm.
   */
  private terminalProfileRefusal(record: Pick<OrchestrationSessionRecord, 'runtime' | 'customResume' | 'agent'>, panel: ToolPanel): string | undefined {
    // SAFETY: a Session's terminal lead keeps its launch in TerminalPanelState (buildTerminalState).
    const state = (panel.state.customState ?? {}) as TerminalPanelState;
    if (record.runtime === 'wsl') return 'runs in WSL';
    if (state.launchMode === 'wrapped') return 'runs a wrapper, which starts its agent its own way';
    const resume = state.customResume ?? record.customResume;
    if (resume && !isStandardCustomResume(resume)) return 'its launch settings use a custom resume command';
    if (!isAgentFarmLaunchCommand(state.initialCommand)) return `doesn't run through Agent Farm (it runs ${state.initialCommand?.trim() || configuredAgent(record.agent).title})`;
    return undefined;
  }

  /** `agent-farm run <ref> --snapshot <folder> --explain` from the Session's folder; refused with what Agent Farm said (D4-A). */
  private async checkLaunch(record: OrchestrationSessionRecord, ref: string, snapshot: string, outcome: string, next: string): Promise<void> {
    const folder = sessionWorkspacePath(record.id);
    const refused = await this.agentFarm().explain(ref, snapshotLocation(folder, snapshot), sessionRuntimePath(folder, record));
    if (refused !== undefined) throw this.unstartable(record, ref, refused, outcome, next);
  }

  private unstartable(record: OrchestrationSessionRecord, ref: string, reason: string, outcome: string, next: string): PaneError {
    return new PaneError('SESSION_PROFILE_UNSTARTABLE', `Agent Farm can't start ${ref} for ${record.name}: ${reason.replace(/\.$/, '')}. ${outcome}`, next);
  }

  /**
   * A terminal lead's Switch or Reload (T-171 PR B): the record takes the new profile, snapshot and
   * launch command, and the lead restarts on that command at the end of its turn, resuming its
   * conversation with `resumeFlag` the first time (Agent Farm 0.3.2). When the restart fails, the
   * terminal reports it and rollBackRelaunch puts the record back (D4-A). Runs under the lock.
   */
  private async relaunchTerminalLead(data: OrchestrationSessionStoreData, current: OrchestrationSessionRecord, panel: ToolPanel, change: {
    ref: string; profile: SessionAgentProfile | undefined; snapshot: SessionSnapshot | undefined; resumeFlag: 'switch-profile' | 'reload';
    divider: string; failed: string; source: 'user' | 'agent';
  }): Promise<{ session: OrchestrationSessionRecord; applied: 'now' | 'after-turn' }> {
    // SAFETY: a Session's terminal lead keeps its launch in TerminalPanelState (buildTerminalState).
    const state = (panel.state.customState ?? {}) as TerminalPanelState;
    const next: OrchestrationSessionRecord = { ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(), activity: [...current.activity] };
    if (change.profile) next.agentProfile = change.profile;
    if (change.snapshot) next.agentFarmSnapshot = change.snapshot.path;
    const folder = next.agentFarmSnapshot ? snapshotLocation(sessionWorkspacePath(next.id), next.agentFarmSnapshot) : undefined;
    // A Reload while a switch waits stays a switch, on the new snapshot: the launch it resumes still has the old profile.
    const resumeFlag = state.pendingRelaunch?.resumeFlag === 'switch-profile' ? 'switch-profile' : change.resumeFlag;
    // Agent Farm takes --reload or --snapshot, not both; a resume keeps the snapshot its launch recorded.
    const shellType = this.terminals().shellType(panel.id);
    const switched = resumeFlag === 'switch-profile' ? terminalLaunch(change.ref, folder, state.initialCommand, shellType) : undefined;
    if (resumeFlag === 'switch-profile' && !switched) {
      throw new PaneError('SESSION_PROFILE_TERMINAL', `${current.name}'s lead runs in ${shellType ?? 'a shell'}, which can't pass its snapshot folder (${folder ?? ''}) to Agent Farm literally. Nothing changed.`, 'Switch the Session to chat first (right-click its tab, then Switch to chat), or move the Session to a folder without % or ! in its path.');
    }
    next.launchCommand = switched ?? withoutSnapshot(state.initialCommand?.trim() || current.launchCommand || '');
    next.activity.push(this.activity('updated', `${change.divider}.`, change.source));
    this.trimActivity(next);
    await this.store.save(replaceSession(data, next));
    const applied = this.terminals().midTurn(panel.id) ? 'after-turn' as const : 'now' as const;
    const backOn = profileDisplayName(this.effectiveProfile(current)?.ref ?? plainProfileRef(current.agent) ?? current.agent);
    const rollback: TerminalRelaunchRollback = { failed: change.failed, backOn };
    if (current.agentProfile) rollback.agentProfile = clone(current.agentProfile);
    if (current.agentFarmSnapshot) rollback.agentFarmSnapshot = current.agentFarmSnapshot;
    if (current.launchCommand) rollback.launchCommand = current.launchCommand;
    const request: TerminalRelaunchRequest = { initialCommand: next.launchCommand, resumeFlag, divider: change.divider, rollback };
    if (folder) request.agentFarmSnapshot = folder;
    try {
      await this.terminals().relaunch(panel.id, request);
    } catch (error) {
      await this.store.save(data);
      const next = error instanceof PaneError && error.next ? error.next : 'Try again.';
      throw new PaneError('SESSION_PROFILE_RELAUNCH', `${current.name}'s lead couldn't be set to restart: ${reasonOf(error).replace(/\s*Nothing changed\.?$/, '').replace(/\.$/, '')}. Nothing changed.`, next);
    }
    if (change.profile) this.pluginHashes.set(profilePlugin(change.ref), change.profile.hash);
    if (change.snapshot) this.snapshotChanged.delete(next.id);
    this.emitChanged(next, 'updated');
    return { session: this.withComputed(clone(next)), applied };
  }

  /**
   * A terminal lead's restart failed (D4-A): the terminal is back on its old command and conversation, so
   * the record goes back to what it ran, and the activity says why. A failure for a launch the Session
   * has since moved on from changes nothing.
   */
  private async rollBackRelaunch(event: TerminalRelaunchFailure): Promise<void> {
    const rollback = event.relaunch.rollback;
    if (!rollback) return;
    await withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = data.sessions.find(session => session.panelIds[session.agent] === event.panelId);
      if (!current || (current.launchCommand ?? '').trim() !== event.relaunch.initialCommand.trim()) return;
      const next: OrchestrationSessionRecord = { ...current, launchCommand: rollback.launchCommand ?? '', revision: current.revision + 1, updatedAt: new Date().toISOString(), activity: [...current.activity] };
      if (rollback.agentProfile) next.agentProfile = clone(rollback.agentProfile);
      else delete next.agentProfile;
      if (rollback.agentFarmSnapshot) next.agentFarmSnapshot = rollback.agentFarmSnapshot;
      else delete next.agentFarmSnapshot;
      next.activity.push(this.activity('updated', `${rollback.failed} failed: ${event.reason.trim().replace(/\.$/, '')}; back on ${rollback.backOn}.`, 'system'));
      this.trimActivity(next);
      await this.store.save(replaceSession(data, next));
      this.emitChanged(next, 'updated');
    });
  }

  /** Each profile plugin's newest hash, for the changed mark; refreshed when Sessions are listed (see refreshPluginHashes). */
  private readonly pluginHashes = new Map<string, string>();
  /** Profiles (refs without a variant) live Sessions run that Agent Farm's list no longer has, for the gone mark (T-83 P3). */
  private readonly goneProfiles = new Set<string>();
  /** Each snapshot folder's plugin hashes; a snapshot never changes once written (T-110). */
  private readonly snapshotHashes = new Map<string, Record<string, string>>();
  /** Sessions with a snapshot in which some plugin differs from the installed one, for the changed mark (T-110). */
  private readonly snapshotChanged = new Set<string>();
  /** Each installed plugin's receipt-listed files' hash, which a snapshot's plugins compare with (review r2). */
  private readonly receiptHashes = new Map<string, string>();
  private pluginHashesCheckedAt = 0;
  private pluginHashesChecking?: Promise<void>;

  private profileWatch: ReturnType<typeof setInterval> | null = null;

  /**
   * Re-checks the plugins every 10 s on the host, so a Session's Changed dot lights while nothing
   * lists Sessions (an idle sidebar, QA F1). Started once at startup; reads nothing with Profiles off.
   */
  watchProfileChanges(): void {
    if (this.profileWatch) return;
    this.profileWatch = setInterval(() => {
      void this.refreshPluginHashes(false, 'timer').catch(error => console.warn(`[Sessions] Could not check Sessions' profiles for changes: ${reasonOf(error)}`));
    }, PLUGIN_HASH_INTERVAL_MS);
    this.profileWatch.unref?.();
  }

  stopWatchingProfileChanges(): void {
    if (this.profileWatch) clearInterval(this.profileWatch);
    this.profileWatch = null;
  }

  /**
   * Hashes the plugins live Sessions run, at most every few seconds, and announces the Sessions whose
   * profile changed since (T-63). PR 5's Save calls it after a save, with `force`.
   */
  refreshPluginHashes(force = false, from: 'list' | 'timer' = 'list'): Promise<void> {
    // With Profiles off nothing shows the mark, so no plugin is read.
    if (!this.profilesOn()) return Promise.resolve();
    // The gone mark lists Agent Farm's profiles (a process): listing and Save refresh it on its own
    // throttle, so the 10 s hash check never holds it back (review r2 N-1); the timer never runs it.
    const gone = from === 'timer' ? Promise.resolve() : this.refreshGoneMarks(force);
    return Promise.all([gone, this.refreshHashes(force)]).then(() => undefined);
  }

  private goneCheckedAt = 0;
  private goneChecking?: Promise<void>;

  /** Marks live Sessions whose profile Agent Farm no longer lists, at most every 10 s unless forced. */
  private refreshGoneMarks(force: boolean): Promise<void> {
    if (this.goneChecking) return this.goneChecking;
    if (!force && Date.now() - this.goneCheckedAt < PLUGIN_HASH_INTERVAL_MS) return Promise.resolve();
    this.goneCheckedAt = Date.now();
    this.goneChecking = (async () => {
      const sessions = this.store.look().sessions.filter(session => session.archived !== true && !session.move && session.agentProfile);
      const goneChanged = await this.refreshGoneProfiles(sessions.map(session => session.agentProfile!.ref));
      for (const session of sessions) if (goneChanged.has(session.agentProfile!.ref)) this.emitChanged(session, 'updated');
    })().finally(() => { this.goneChecking = undefined; });
    return this.goneChecking;
  }

  /** Hashes the plugins live Sessions run and marks those whose profile or snapshot changed (see refreshPluginHashes). */
  private refreshHashes(force: boolean): Promise<void> {
    if (this.pluginHashesChecking) return this.pluginHashesChecking;
    if (!force && Date.now() - this.pluginHashesCheckedAt < PLUGIN_HASH_INTERVAL_MS) return Promise.resolve();
    this.pluginHashesCheckedAt = Date.now();
    this.pluginHashesChecking = (async () => {
      const live = this.store.look().sessions.filter(session => session.archived !== true && !session.move);
      const sessions = live.filter(session => session.agentProfile);
      // T-110: a Session with a snapshot compares every plugin in it, so plugins workers run count too.
      const snapshotted = live.filter(session => session.agentFarmSnapshot);
      const heldEntries = await mapWithConcurrency(
        snapshotted,
        6,
        async (session) => [session.id, await this.snapshotHashesOf(session)] as const,
      );
      const held = new Map<string, Record<string, string>>(heldEntries);
      // Review F-4: a Session with a snapshot is marked from its snapshot, never from the whole-folder hash.
      const plugins = [...new Set(sessions.filter(session => !session.agentFarmSnapshot).map(session => profilePlugin(session.agentProfile!.ref)))];
      // Only what a snapshot would copy counts: a cache or .DS_Store beside the plugin's files never marks a Session.
      const receiptPlugins = [...new Set([...held.values()].flatMap(hashes => Object.keys(hashes)))];
      const receiptEntries = await mapWithConcurrency(
        receiptPlugins,
        6,
        async (plugin) => [plugin, await this.agentFarm().receiptHash(plugin).catch(() => undefined)] as const,
      );
      for (const [plugin, hash] of receiptEntries) {
        if (hash === undefined) this.receiptHashes.delete(plugin); else this.receiptHashes.set(plugin, hash);
      }
      const pluginEntries = await mapWithConcurrency(
        plugins,
        6,
        async (plugin) => [plugin, await this.agentFarm().pluginHash(plugin).catch(() => undefined)] as const,
      );
      const changed = new Set<string>();
      for (const [plugin, hash] of pluginEntries) {
        if (hash === undefined || this.pluginHashes.get(plugin) === hash) continue;
        this.pluginHashes.set(plugin, hash);
        changed.add(plugin);
      }
      const flipped = new Set<string>();
      for (const session of snapshotted) {
        // A plugin no longer installed here doesn't count: Reload couldn't take it either.
        const differs = Object.entries(held.get(session.id) ?? {}).some(([plugin, hash]) => { const installed = this.receiptHashes.get(plugin); return installed !== undefined && installed !== hash; });
        if (differs === this.snapshotChanged.has(session.id)) continue;
        if (differs) this.snapshotChanged.add(session.id); else this.snapshotChanged.delete(session.id);
        flipped.add(session.id);
      }
      for (const session of live) {
        const own = !session.agentFarmSnapshot && !!session.agentProfile && changed.has(profilePlugin(session.agentProfile.ref));
        if (own || flipped.has(session.id)) this.emitChanged(session, 'updated');
      }
    })().finally(() => { this.pluginHashesChecking = undefined; });
    return this.pluginHashesChecking;
  }

  /** The plugin hashes of a Session's snapshot, read once per snapshot; empty when it can't be read. */
  private async snapshotHashesOf(record: OrchestrationSessionRecord): Promise<Record<string, string>> {
    const folder = snapshotLocation(sessionWorkspacePath(record.id), record.agentFarmSnapshot ?? '');
    const cached = this.snapshotHashes.get(folder);
    if (cached) return cached;
    try {
      const hashes = await this.agentFarm().snapshotHashes(folder);
      this.snapshotHashes.set(folder, hashes);
      return hashes;
    } catch (error) {
      console.warn(`[Sessions] Could not read ${record.name}'s Agent Farm snapshot for changes: ${reasonOf(error)}`);
      return {};
    }
  }

  /**
   * Marks the refs (with their variants) among `refs` that Agent Farm's list no longer has, and returns
   * those whose mark changed. Pane's plain profiles are never gone, and a list that couldn't be read
   * changes nothing.
   */
  private async refreshGoneProfiles(refs: readonly string[]): Promise<Set<string>> {
    const named = [...new Set(refs.filter(ref => !plainProfileAgent(ref.split(':')[0])))];
    const changed = new Set<string>();
    if (!named.length) return changed;
    const list = await this.agentFarm().profiles().catch(() => undefined);
    if (!list || list.error) return changed;
    for (const ref of named) {
      const gone = !profileListed(list, ref);
      if (gone === this.goneProfiles.has(ref)) continue;
      if (gone) this.goneProfiles.add(ref); else this.goneProfiles.delete(ref);
      changed.add(ref);
    }
    return changed;
  }

  /**
   * Switch to chat: the Session whose agent runs in `fromPanelId` now runs it in the chat tab
   * `toPanelId`, which becomes its permanent tab. Any other tab is left alone.
   *
   * Saving the record is the single commit point. The chat is permanent before the record can
   * name it, so a Session never owns a chat that can be closed, and nothing has to be undone once
   * the record is saved. A store write that throws did not land (it publishes by atomic rename),
   * so on failure the terminal is the confirmed owner; `chatReleased` says whether the chat could
   * be made closable again.
   */
  async adoptAgentPanel(fromPanelId: string, toPanelId: string): Promise<SessionAdoption> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const record = data.sessions.find(session => session.panelIds[session.agent] === fromPanelId);
      if (!record) {
        this.moveWorkerName(data, fromPanelId, toPanelId);
        return { owner: 'chat' };
      }
      const target = panelManager.getPanel(toPanelId);
      if (!target) return { owner: 'terminal', chatReleased: true, reason: `chat tab ${toPanelId} is missing` };
      const release = async (reason: string): Promise<SessionAdoption> => {
        try { await panelManager.updatePanel(toPanelId, { metadata: { ...target.metadata, permanent: false } }); }
        catch (error) { return { owner: 'terminal', chatReleased: false, reason: `${reason}; the chat tab could not be made closable again: ${reasonOf(error)}` }; }
        if (panelManager.getPanel(toPanelId)?.metadata.permanent) return { owner: 'terminal', chatReleased: false, reason: `${reason}; the chat tab could not be made closable again` };
        return { owner: 'terminal', chatReleased: true, reason };
      };
      try {
        await panelManager.updatePanel(toPanelId, { metadata: { ...target.metadata, permanent: true } });
        // updatePanel resolves without writing when the database refuses the row.
        if (!panelManager.getPanel(toPanelId)?.metadata.permanent) throw new Error('the chat tab could not be saved as permanent');
        await this.store.save(replaceSession(data, {
          ...record,
          panelIds: { ...record.panelIds, [record.agent]: toPanelId },
          // The promoted conversation lives on in the chat tab.
          promotedFrom: record.promotedFrom?.panelId === fromPanelId ? { ...record.promotedFrom, panelId: toPanelId } : record.promotedFrom,
          revision: record.revision + 1,
          updatedAt: new Date().toISOString(),
        }));
      } catch (error) {
        return release(reasonOf(error));
      }
      // Committed. Closing the terminal clears this mark again if this write fails.
      const previous = panelManager.getPanel(fromPanelId);
      if (previous?.metadata.permanent) {
        await panelManager.updatePanel(fromPanelId, { metadata: { ...previous.metadata, permanent: false } })
          .catch(error => console.warn(`[OrchestrationSessionManager] ${fromPanelId} stays marked permanent for now: ${reasonOf(error)}`));
      }
      this.emitChanged(this.findSession(this.store.look(), { sessionId: record.id }), 'updated');
      return { owner: 'chat' };
    });
  }

  /** A handoff opened tab `toPanelId` to take over from `fromPanelId`: it is the worker of that name now. */
  async replaceWorkerTab(fromPanelId: string, toPanelId: string): Promise<void> {
    await withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      this.moveWorkerName(this.store.read(), fromPanelId, toPanelId);
    });
  }

  /**
   * Gives tab `panelId` the name `runpane start` was asked for, or a free one when another start took it
   * first; without a tab, only checks that the Session can give it.
   */
  async nameWorker(selector: OrchestrationSessionSelector, name: string, panelId?: string): Promise<NamedWorker> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.read();
      const current = this.findSession(data, selector);
      if (!isWorkerName(name)) {
        throw new PaneError('ERR_WORKER_NAME', `"${name}" can't name a worker. Nothing was changed.`, 'Use up to 40 lowercase letters, digits and single dashes, such as search-page.');
      }
      const holder = Object.entries(current.workerNames ?? {}).find(([, held]) => held === name)?.[0];
      const lost = holder !== undefined && holder !== panelId;
      if (lost && !panelId) {
        throw new PaneError('ERR_WORKER_NAME_TAKEN', `${current.name} has, or had, a worker named ${name}. Nothing was changed.`, `Send it work with \`runpane send ${name} "…"\`, or start the new worker under another name.`);
      }
      if (!panelId || holder === panelId) return { name };
      const given = lost ? current.workerNames?.[panelId] ?? freeName(name, new Set(Object.values(current.workerNames ?? {}))) : name;
      this.store.write(replaceSession(data, { ...current, workerNames: { ...current.workerNames, [panelId]: given } }));
      return lost ? { name: given, problem: {
        code: 'ERR_WORKER_NAME_TAKEN',
        message: `Another worker took the name ${name} first, so this one is running as ${given}.`,
        next: `Send it work with \`runpane send ${given} "…"\`. Do not start it again.`,
      } } : { name };
    });
  }

  /** Frees the name of a tab `runpane start` took back. */
  async dropWorkerName(selector: OrchestrationSessionSelector, panelId: string): Promise<void> {
    await withLock('orchestration-sessions', async () => {
      const data = this.store.read();
      const current = this.findSession(data, selector);
      const { [panelId]: dropped, ...workerNames } = current.workerNames ?? {};
      if (dropped) this.store.write(replaceSession(data, { ...current, workerNames }));
    });
  }

  /** The Session gets events from now on, and its folder the instructions that go with them. */
  async turnOnEvents(sessionId: string): Promise<void> {
    if (usesWorkersGuide(this.store.membership(sessionId))) return;
    await withLock('orchestration-sessions', async () => {
      const data = this.store.read();
      const record: OrchestrationSessionRecord = { ...this.findSession(data, { sessionId }), events: true };
      this.store.write(replaceSession(data, record));
      try { prepareSessionWorkspace(record.id, record.profile, record); }
      catch (error) { console.warn(`[Sessions] Could not rewrite the instructions in Session ${record.id}'s folder; Pane tries again when its agent starts:`, error); }
    });
  }

  /** Open Sessions that get events now, with their orchestrator's tab. Reads the in-memory store without the lock. */
  eventSessions(): Array<{ id: string; orchestratorPanelId: string | null }> {
    return this.store.memberships().filter(session => !session.archived && usesWorkersGuide(session))
      .map(session => ({ id: session.id, orchestratorPanelId: session.agentPanelId }));
  }

  /** The name `runpane send` takes for a tab, or for a Pane's first worker; one that has none yet gets one. */
  async workerName(sessionId: string, paneId: string, panelId?: string): Promise<string | undefined> {
    const find = () => {
      const record = this.store.read().sessions.find(session => session.id === sessionId);
      const tabs = panelId ? [panelId] : record?.associations.find(association => association.paneId === paneId)?.workerTabs
        ?? panelManager.getPanelsForSession(paneId).map(panel => panel.id);
      return tabs.flatMap(tab => record?.workerNames?.[tab] ?? [])[0];
    };
    return find() ?? await this.workers({ sessionId }).then(find, () => undefined);
  }

  /** Sessions a Pane works for, or that a tab of it does. */
  workedForBy(paneId: string, panelId?: string): string[] {
    if (panelId) return this.memberSessionIds(paneId, panelId);
    return this.store.memberships().filter(session => session.associations.some(association => association.paneId === paneId)).map(session => session.id);
  }

  /** What a tab of this computer is doing, as `runpane workers` says it. */
  async workerStatusOf(panelId: string): Promise<WorkerStatus | undefined> {
    const panel = panelManager.getPanel(panelId);
    return panel && this.workerStatus(panel, this.journalOf?.(panel.sessionId) ?? []);
  }

  /** Never fails what replaced the tab: a name that can't be moved is only given again. */
  private moveWorkerName(data: OrchestrationSessionStoreData, fromPanelId: string, toPanelId: string): void {
    const paneId = panelManager.getPanel(toPanelId)?.sessionId;
    if (!paneId || panelManager.getPanel(fromPanelId)?.sessionId !== paneId) return;
    const record = data.sessions.find(session => session.associations.some(association => association.paneId === paneId));
    if (!record) return;
    try {
      this.store.write(replaceSession(data, {
        ...record,
        workerNames: record.workerNames && moveWorker(record.workerNames, fromPanelId, toPanelId),
        // A link that names its tabs has the new one too.
        associations: record.associations.map(association => association.paneId === paneId && association.panelIds.includes(fromPanelId) && !association.panelIds.includes(toPanelId)
          ? { ...association, panelIds: [...association.panelIds, toPanelId] } : association),
      }));
    } catch (error) {
      console.warn(`[OrchestrationSessionManager] Tab ${toPanelId} did not take over the worker name of ${fromPanelId}: ${reasonOf(error)}`);
    }
  }

  /** The launch a Session saved for its agent tab `panelId` (its template's when none was set); undefined for any other tab. */
  agentLaunchCommand(panelId: string): string | undefined {
    const record = this.store.look().sessions.find(session => session.panelIds[session.agent] === panelId);
    if (!record) return undefined;
    return record.launchCommand?.trim() || agentTerminalCommand(record.agent);
  }

  async associate(selector: OrchestrationSessionSelector, input: OrchestrationAssociationInput): Promise<OrchestrationSessionRecord> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      validateAssociationInput(input);
      const data = this.store.look();
      const current = this.findSession(data, selector);
      const pane = this.sessionManager.getSession(input.paneId);
      if (!pane || pane.isHidden) throw new Error(`Pane ${input.paneId} is missing or hidden`);
      if (pane.archived) throw new Error(`Cannot associate archived Pane ${input.paneId}`);
      const panelIds = input.panelIds ? [...new Set(input.panelIds)] : [];
      for (const panelId of panelIds) {
        const panel = panelManager.getPanel(panelId);
        if (!panel || panel.sessionId !== input.paneId) throw new Error(`Panel ${panelId} does not belong to Pane ${input.paneId}`);
      }
      for (const other of data.sessions) {
        if (other.id === current.id) continue;
        if (other.associations.some(association => association.paneId === input.paneId)) {
          throw new PaneError(
            'ERR_PANE_ALREADY_ASSOCIATED',
            `Pane ${pane.name} is already associated with Session ${other.name}`,
            `It stays with ${other.name}. To move it, detach it there first with \`runpane sessions detach --session ${other.id} --pane ${pane.id}\`, then associate it.`,
          );
        }
      }
      const linked = current.associations.find(item => item.paneId === input.paneId);
      const joined = !linked;
      const association: OrchestrationAssociation = {
        paneId: input.paneId,
        panelIds,
        attachedAt: new Date().toISOString(),
      };
      const nextRecord = {
        ...current,
        associations: [...current.associations.filter(item => item.paneId !== input.paneId), association],
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
        activity: [...current.activity, this.activity('associated', `Associated Pane “${pane.name}”.`, 'user', input.paneId)],
      };
      this.trimActivity(nextRecord);
      await this.store.save(replaceSession(data, nextRecord));
      if (!current.associations.some(item => item.paneId === input.paneId) && pane.isFavorite) {
        try {
          const updated = databaseService.setSessionFavorite(pane.id, false);
          if (!updated) throw new Error(`Could not clear pin for Pane ${pane.id}`);
        } catch (error) {
          await this.store.save(data);
          throw error;
        }
        pane.isFavorite = false;
        pane.favoritePinnedAt = undefined;
        this.sessionManager.emit('session-updated', pane);
      }
      this.emitChanged(nextRecord, 'associated', false, joined ? [input.paneId] : []);
      return this.withComputed(clone(nextRecord));
    });
  }

  /**
   * Adds a Pane on another saved machine. This computer can't see that Pane, so the caller names it;
   * its reports reach this Session over the machine's connection (`RemoteMemberEvents`).
   */
  async associateRemote(selector: OrchestrationSessionSelector, member: { paneId: string; name: string; panelIds?: string[]; machine: OrchestrationMemberMachine }): Promise<OrchestrationSessionRecord> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = this.findSession(data, selector);
      const owner = data.sessions.find(other => other.id !== current.id && other.associations.some(association => association.paneId === member.paneId));
      if (owner) {
        throw new PaneError('ERR_PANE_ALREADY_ASSOCIATED',
          `Pane ${member.name} on ${member.machine.label} is already associated with Session ${owner.name}`,
          `It stays with ${owner.name}. To move it, detach it there first with \`runpane sessions detach --session ${owner.id} --pane ${member.paneId}\`, then associate it.`);
      }
      const linked = current.associations.find(item => item.paneId === member.paneId);
      const joined = !linked;
      const association: OrchestrationAssociation = {
        paneId: member.paneId,
        panelIds: [...new Set(member.panelIds ?? [])],
        attachedAt: new Date().toISOString(),
        machine: { id: member.machine.id, label: member.machine.label },
        name: member.name,
        workerTabs: linked?.workerTabs,
      };
      const nextRecord = {
        ...current,
        associations: [...current.associations.filter(item => item.paneId !== member.paneId), association],
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
        activity: [...current.activity, this.activity('associated', `Associated Pane “${member.name}” on ${member.machine.label}.`, 'user', member.paneId)],
      };
      this.trimActivity(nextRecord);
      await this.store.save(replaceSession(data, nextRecord));
      this.emitChanged(nextRecord, 'associated', false, joined ? [member.paneId] : []);
      return this.withComputed(clone(nextRecord));
    });
  }

  /** The remote member with this Pane id, and its Session; reads the in-memory store without the lock or a copy. */
  remoteMember(paneId: string): RemoteMemberRecord | undefined {
    return this.store.remoteMember(paneId);
  }

  /** The Pane ids of this saved machine's members in Sessions that are not archived. */
  remoteMemberPaneIds(machineId: string): string[] {
    return this.store.remoteMemberPaneIds(machineId);
  }

  /** Where the next catch-up read of a saved machine's journal starts, kept beside the remote members. */
  remoteCursor(machineId: string): RemoteJournalCursor | undefined {
    return this.store.remoteCursor(machineId);
  }

  saveRemoteCursor(machineId: string, cursor: RemoteJournalCursor): void {
    this.store.saveRemoteCursor(machineId, cursor);
  }

  /** Detach all of this computer's members, including archived Sessions, in one store write. */
  async forgetMachine(machineId: string): Promise<number> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const removed = new Map<string, string[]>();
      const sessions = data.sessions.map(session => {
        const members = session.associations.filter(item => item.machine?.id === machineId);
        if (!members.length) return session;
        removed.set(session.id, members.map(item => item.paneId));
        const next = {
          ...session,
          associations: session.associations.filter(item => item.machine?.id !== machineId),
          revision: session.revision + 1,
          updatedAt: new Date().toISOString(),
          activity: [...session.activity, this.activity('detached', `Detached the Panes on ${members[0].machine?.label}.`, 'user')],
        };
        this.trimActivity(next);
        return next;
      });
      if (removed.size) await this.store.save({ ...data, sessions });
      for (const session of sessions) {
        const ids = removed.get(session.id);
        if (ids) this.emitChanged(session, 'detached', false, ids);
      }
      this.store.forgetRemoteCursor(machineId);
      this.clearOutage(machineId);
      return [...removed.values()].flat().length;
    });
  }

  private clearOutage(machineId: string): void {
    clearTimeout(this.outages.get(machineId)?.timer);
    this.outages.delete(machineId);
  }

  /** A missing route has no connection clock. Start at the first observed outage, even for an old member. */
  private remoteStale(machineId: string): boolean {
    if (!this.remoteMachines?.connection) return false;
    const connection = this.remoteMachines.connection(machineId);
    if (connection && connection.status !== 'offline') {
      this.clearOutage(machineId);
      return false;
    }
    const outage = this.outages.get(machineId) ?? { since: connection?.offlineSince ? Date.parse(connection.offlineSince) : Date.now() };
    const remaining = outage.since + remoteMemberStaleMs() - Date.now();
    if (remaining <= 0) return true;
    if (!outage.timer) {
      outage.timer = setTimeout(() => {
        outage.timer = undefined;
        this.remoteConnectionChanged(machineId);
      }, Math.min(remaining, 2_147_483_647));
      outage.timer.unref();
      this.outages.set(machineId, outage);
    }
    return false;
  }

  remoteConnectionChanged(machineId: string): void {
    if (this.remoteMachines?.connection?.(machineId)?.status === 'online') this.clearOutage(machineId);
    for (const session of this.store.look().sessions) {
      if (!session.archived && session.associations.some(member => member.machine?.id === machineId)) {
        this.remoteStale(machineId);
        this.emit('changed', { sessionId: session.id, kind: 'updated' });
      }
    }
  }

  /** Reads remote members through the host's machine connections. */
  setRemoteMachines(access: RemoteMachineAccess | undefined): void {
    for (const id of this.outages.keys()) this.clearOutage(id);
    this.remoteMachines = access;
  }

  /** False when the saved machine's Pane predates remote members; undefined when that isn't known yet. */
  remoteMachineForwardsReports(machineId: string): boolean | undefined {
    return this.remoteMachines?.forwardsReports(machineId);
  }

  async detach(selector: OrchestrationSessionSelector, target?: string | RemoteDetachTarget): Promise<OrchestrationSessionRecord> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = this.findSession(data, selector);
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- IPC decoded the union of a Pane id and a specific remote attachment.
      const { paneId, expected } = typeof target === 'string' ? { paneId: target } : { paneId: target?.paneId, expected: target };
      if (expected && !current.associations.some(member => member.paneId === paneId
        && member.machine?.id === expected.machineId && member.attachedAt === expected.attachedAt)) {
        throw new PaneError('ERR_MEMBER_CHANGED', 'The remote member changed before it could be detached.', 'Refresh the Session overview and check the current worker.');
      }
      const removed = paneId ? current.associations.filter(item => item.paneId === paneId) : current.associations;
      if (paneId && removed.length === 0) throw new Error(`Session ${current.name} is not associated with Pane ${paneId}`);
      const paneName = paneId ? this.sessionManager.getSession(paneId)?.name : undefined;
      const message = !paneId ? 'Detached all Panes.' : paneName ? `Detached Pane “${paneName}”.` : `Detached Pane ${paneId}.`;
      const nextRecord = {
        ...current,
        associations: paneId ? current.associations.filter(item => item.paneId !== paneId) : [],
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
        activity: [...current.activity, this.activity('detached', message, 'user', paneId)],
      };
      this.trimActivity(nextRecord);
      await this.store.save(replaceSession(data, nextRecord));
      this.emitChanged(nextRecord, 'detached', false, removed.map(item => item.paneId));
      return this.withComputed(clone(nextRecord));
    });
  }

  /** Reads a Pane's entries in the watch journal; set once the journal exists. */
  setJournal(journalOf: (paneId: string) => readonly RunpaneWorkspaceEntry[]): void {
    this.journalOf = journalOf;
  }

  /** Reads a member Pane's pull request; set once the PR watch exists. */
  setPullRequests(pullRequestOf: (paneId: string) => OrchestrationPanePr | undefined): void {
    this.pullRequestOf = pullRequestOf;
  }

  /** A member Pane changed. Refresh every open overview that shows it. */
  notifyPaneOverview(paneId: string): void {
    for (const session of this.store.memberships()) {
      if (!session.archived && session.associations.some(association => association.paneId === paneId)) this.emit('overview-updated', { sessionId: session.id });
    }
  }

  /** A view this long after the last one starts a new visit; sooner (a window refocused) is the same one. */
  private noteVisit(paneId: string, lastViewedAt: string | undefined, now: number): void {
    const last = lastViewedAt ? parseSessionTimestampMs(lastViewedAt) : Number.NaN;
    if (!Number.isNaN(last) && now - last >= NEW_VISIT_MS) this.previousVisits.set(paneId, new Date(last).toISOString());
  }

  /** The overview with what only the live board shows: the previous visit and the agent's status file. */
  async boardOverview(selector: OrchestrationSessionSelector): Promise<OrchestrationSessionOverview> {
    const overview = await this.overview(selector);
    // Read before this visit is noted, the last view is the previous visit.
    const previousOpenedAt = this.previousVisits.get(overview.session.internalSessionId) ?? this.withComputed(overview.session).openedAt;
    if (previousOpenedAt) overview.previousOpenedAt = previousOpenedAt;
    const statusFile = await readSessionStatusFile(sessionWorkspacePath(overview.session.id));
    if (statusFile) overview.statusFile = statusFile;
    return overview;
  }

  async overview(selector: OrchestrationSessionSelector): Promise<OrchestrationSessionOverview> {
    // Only the record is read under the lock: member Panes (git, and Panes on other computers with
    // their own timeouts) are read after it, so opening another Session never waits behind them.
    const record = await withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      return clone(this.findSession(this.store.look(), selector));
    });
    const panes = await Promise.all(record.associations.map(association => this.readPaneOverview(association)));
    // Only terminals carry an agent state; a page or Files tab never makes the Session's status unknown.
    const statuses = panes.flatMap(pane => pane.panels.filter(panel => panel.type === 'terminal').map(panel => panel.state));
    const status = resolveOverallStatus(record.associations.length === 0, statuses, panes);
    const report = record.report
      ? { ...cloneReport(record.report), freshness: isReportCurrent(record) ? 'current' as const : 'stale' as const }
      : undefined;
    const result: OrchestrationSessionOverview = {
      session: withoutTodoNumber(clone(record)),
      status,
      panes,
      // Stable sort keeps later-recorded activity first when timestamps tie.
      activity: [...record.activity].reverse().sort((left, right) => right.at.localeCompare(left.at)),
      report,
      refreshedAt: new Date().toISOString(),
    };
    const terminalReason = this.terminalReason(record);
    if (terminalReason) result.terminalReason = terminalReason;
    return result;
  }

  /** `runpane workers`: the Session's agent tabs by name, each with what it is doing. A tab without a name gets one here. */
  async workers(selector: OrchestrationSessionSelector): Promise<SessionWorkers> {
    const record = await withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      return clone(this.findSession(this.store.read(), selector));
    });
    const read = await Promise.all(record.associations.map(association => this.readPaneOverview(association, true)));
    const panes = read.filter(pane => !pane.archived && !pane.missing).map(pane => ({
      pane,
      name: pane.name,
      reached: !pane.machine || pane.machine.state === 'online',
      // A computer with a Pane from before this one lists its agent tabs without what they are doing.
      tabs: pane.panels.filter(panel => panel.worker !== undefined || (pane.machine !== undefined && panel.agentType !== undefined)),
    }));
    const { names, associations } = await withLock('orchestration-sessions', async () => {
      const data = this.store.read();
      const current = this.findSession(data, { sessionId: record.id });
      const before = current.workerNames ?? {};
      const names = nameWorkers(before, panes);
      const associations = current.associations.map(association => {
        const read = association.machine && panes.find(({ pane, reached }) => reached && pane.paneId === association.paneId);
        const workerTabs = read?.tabs.map(tab => tab.panelId);
        return workerTabs && workerTabs.join() !== association.workerTabs?.join() ? { ...association, workerTabs } : association;
      });
      if (names !== before || associations.some((association, index) => association !== current.associations[index])) {
        this.store.write(replaceSession(data, { ...current, workerNames: names, associations }));
      }
      return { names, associations };
    });
    const workers: SessionWorker[] = [];
    const problems: string[] = [];
    for (const { pane, reached, tabs } of panes) {
      const older = `Pane on ${pane.machine?.label} is older and can't say; update it there`;
      const unread = pane.machine?.state === 'older-pane' ? older : `${pane.machine?.label} can't be reached`;
      if (!reached) problems.push(`Pane ${pane.name} was not read: ${unread}.`);
      const pr = pane.pr ?? (pane.git?.prNumber === undefined ? undefined : { number: pane.git.prNumber, url: pane.git.prUrl, state: pane.git.prState });
      for (const panelId of reached ? tabs.map(tab => tab.panelId) : associations.find(association => association.paneId === pane.paneId)?.workerTabs ?? []) {
        const name = names[panelId];
        if (!name) continue;
        const tab = tabs.find(candidate => candidate.panelId === panelId);
        const status: WorkerStatus = tab?.worker ?? { state: 'unknown', detail: reached ? older : unread };
        workers.push({
          name, state: status.state, since: status.since ?? null, detail: status.detail, agent: tab?.agentType, branch: pane.branch,
          pr: pr && { number: pr.number, url: pr.url, state: pr.state },
          machine: pane.machine?.label, paneId: pane.paneId, panelId,
        });
      }
    }
    return { session: { id: record.id, name: record.name }, workers, problems };
  }

  /**
   * What a phone alert about a Pane is titled and grouped under: a Session's own pane is the
   * Session, a worker is "Session › Pane", and any other Pane stands alone. `groupPaneId` is the
   * Session's workspace pane, which the phone opens a Session by. Reads the in-memory store, like
   * `workspaceMembership`.
   */
  alertSubject(paneId: string): MobileAlertSubject {
    const sessions = this.store.look().sessions;
    const own = sessions.find(session => session.internalSessionId === paneId);
    if (own) return { title: own.name, groupPaneId: paneId };
    const parent = sessions.find(session => session.associations.some(association => association.paneId === paneId));
    const paneName = this.sessionManager.getSession(paneId)?.name
      ?? parent?.associations.find(association => association.paneId === paneId)?.name ?? '';
    if (!parent) return { title: paneName, groupPaneId: paneId };
    return { title: paneName ? `${parent.name} › ${paneName}` : parent.name, groupPaneId: parent.internalSessionId };
  }

  /**
   * The Session an Approvals item from this Pane (and tab) belongs to: the Session whose
   * workspace Pane it is, which makes it the orchestrator's, or the Session it is associated
   * with. Archived Sessions don't count. Reads the in-memory store, like `alertSubject`.
   */
  approvalSession(paneId: string, panelId?: string): NotifySession | undefined {
    const sessions = this.store.memberships().filter(session => !session.archived);
    const own = sessions.find(session => session.internalSessionId === paneId
      || (panelId !== undefined && session.panelIds.includes(panelId)));
    if (own) return { id: own.id, name: own.name, paneId: own.internalSessionId, orchestrator: true };
    const parent = sessions.find(session => session.associations.some(association => association.paneId === paneId
      && (association.panelIds.length === 0 || panelId === undefined || association.panelIds.includes(panelId))));
    return parent ? { id: parent.id, name: parent.name, paneId: parent.internalSessionId } : undefined;
  }

  /** Every open Session for Approvals, by id, from one read: a fallback item keeps the Session its report was filed in. */
  /** A Session's name and state, archived too; undefined once it's gone. Approvals' liveness reads it. */
  approvalSessionRecord(sessionId: string): { name: string; paneId: string; archived: boolean } | undefined {
    const session = this.store.memberships().find(candidate => candidate.id === sessionId);
    return session && { name: session.name, paneId: session.internalSessionId, archived: session.archived === true };
  }

  /**
   * To-dos (D-408): a Session's name, orchestrator tab, archived flag and live member Panes, read
   * from the in-memory store without the lock (the to-do service reads it on every status).
   */
  todoSessionInfo(sessionId: string): TodoSessionRecord | undefined {
    return this.todoSessionInfos([sessionId]).get(sessionId);
  }

  /** `todoSessionInfo` for many Sessions with one query. A Session that is gone has no entry. */
  todoSessionInfos(sessionIds: readonly string[]): Map<string, TodoSessionRecord> {
    // Membership only: cloning the whole store (every Session's history) stalls the 2 s to-dos tick.
    const wanted = new Set(sessionIds);
    const records = this.store.memberships(wanted);
    const open = new Set(openPaneIds(records.flatMap(record => record.associations.map(association => association.paneId))));
    return new Map(records.map(record => [record.id, {
      id: record.id, name: record.name, agent: record.agent, orchestratorPanelId: record.agentPanelId,
      ownPaneId: record.internalSessionId, archived: record.archived,
      paneIds: record.associations.map(association => association.paneId).filter(paneId => open.has(paneId)),
    }]));
  }

  /** The agent of the Session each of these tabs orchestrates, for the tabs that still exist, from one read of the store. */
  orchestratorAgents(panelIds: readonly string[]): Map<string, PaneChatAgent> {
    const sessions = this.store.memberships();
    const byPanel = new Map(sessions.flatMap((session, index) => session.panelIds.map(panelId => [panelId, index] as const)).reverse());
    const byOwnPane = new Map(sessions.map((session, index) => [session.internalSessionId, index] as const).reverse());
    const agents = new Map<string, PaneChatAgent>();
    for (const panel of databaseService.getPanelTypes(panelIds)) {
      const index = byPanel.get(panel.id);
      // As todoSessionOfPanel: a Session listed earlier that owns the tab's Pane answers for the tab.
      if (index !== undefined && index <= (byOwnPane.get(panel.session_id) ?? index)) agents.set(panel.id, sessions[index].agent);
    }
    return agents;
  }

  /** To-dos: the Session a tab works in, and whether it is that Session's orchestrator. Reads without the lock. */
  todoSessionOfPanel(panelId: string, paneId: string | undefined): TodoPanelSession | undefined {
    const sessions = this.store.memberships();
    const own = sessions.find(session => session.panelIds.includes(panelId) || (paneId !== undefined && session.internalSessionId === paneId));
    if (own) return { sessionId: own.id, sessionName: own.name, orchestrator: own.panelIds.includes(panelId), ownPane: true, agent: own.agent };
    const member = paneId === undefined ? undefined : sessions.find(session => session.associations.some(association => association.paneId === paneId));
    return member ? { sessionId: member.id, sessionName: member.name, orchestrator: false, ownPane: false, agent: member.agent } : undefined;
  }

  /** The finished move that took this tab to another computer; its copy here can't run until it is restored, which lifts the move's hold. */
  movedAway(panelId: string): SessionMoveMark | undefined {
    const panel = panelManager.getPanel(panelId);
    const hold = panel && (pausedMarkOf(panel) ?? chatPausedMarkOf(panel));
    if (!panel || hold?.by !== 'move') return undefined;
    return this.store.look().sessions.find(session => session.move?.state === 'moved' && session.move.machine === hold.machine
      && (session.internalSessionId === panel.sessionId || session.associations.some(association => association.paneId === panel.sessionId)))?.move;
  }

  /**
   * The Session's current members, for a Session-scoped `runpane watch`. The journal calls this on
   * every read, so it reads the in-memory store without taking the Session lock.
   */
  workspaceMembership(sessionId: string): WorkspaceSessionMembership | undefined {
    const record = this.store.membership(sessionId);
    if (!record) return undefined;
    return {
      panes: new Map(record.associations.filter(association => {
        if (association.machine) return true;
        const pane = this.sessionManager.getSession(association.paneId);
        return pane !== undefined && !pane.archived;
      }).map(association => [association.paneId, association.panelIds])),
      ownPaneIds: new Set([record.internalSessionId]),
      ownPanelIds: new Set(record.panelIds),
    };
  }

  /**
   * The Sessions a panel works for: those associated with its Pane, for every panel or this one.
   * A Session's own orchestrator Pane never counts. Reads the in-memory store without the lock.
   */
  memberSessionIds(paneId: string, panelId: string): string[] {
    return this.store.look().sessions
      .filter(record => record.internalSessionId !== paneId && !Object.values(record.panelIds).includes(panelId))
      .filter(record => record.associations.some(association => association.paneId === paneId
        && (association.panelIds.length === 0 || association.panelIds.includes(panelId))))
      .map(record => record.id);
  }

  /** Auto-continue: every open Session, its orchestrator tab and its worker Panes, those on other machines included. */
  autoContinueSessions(): Array<{ id: string; name: string; orchestratorPanelId: string | null; paneIds: string[] }> {
    return this.store.memberships().filter(session => !session.archived).map(session => ({
      id: session.id, name: session.name, orchestratorPanelId: session.agentPanelId,
      paneIds: session.associations.filter(association => association.machine || this.sessionManager.getSession(association.paneId)?.archived === false)
        .map(association => association.paneId),
    }));
  }

  /** The Session's chat Pane and its Panes that are not archived: what Pause and Resume act on. */
  pausablePaneIds(sessionId: string): string[] {
    const record = this.store.look().sessions.find(session => session.id === sessionId);
    return record ? this.pausablePaneIdsOf(record) : [];
  }

  private pausablePaneIdsOf(
    record: Pick<OrchestrationSessionRecord, 'associations' | 'internalSessionId'>,
    isOpen = (paneId: string) => this.sessionManager.getSession(paneId)?.archived === false,
  ): string[] {
    const members = record.associations.map(association => association.paneId).filter(isOpen);
    return [...new Set([record.internalSessionId, ...members])];
  }

  /** Tells clients that the Sessions holding these Panes may have paused or resumed. */
  notifyPausedChange(paneIds: readonly string[]): void {
    for (const record of this.store.look().sessions) {
      if (paneIds.includes(record.internalSessionId) || record.associations.some(association => paneIds.includes(association.paneId))) {
        this.emit('changed', { sessionId: record.id, kind: 'paused' });
      }
    }
  }

  /**
   * A Pane was marked viewed. When it is a Session's own chat Pane and the Session's agent finished a
   * turn since the last view, the Session is read: record the view after that turn and tell every
   * client, so a sidebar clears its mark at once. Nothing to clear writes and sends nothing.
   */
  async notifyViewed(paneId: string): Promise<void> {
    await withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = data.sessions.find(session => session.internalSessionId === paneId);
      const viewed = current && viewedReadState(current.readState);
      if (!current || !viewed) return;
      await this.store.save(replaceSession(data, { ...current, readState: viewed }));
      this.emit('changed', { sessionId: current.id, kind: 'viewed' });
    });
  }

  /**
   * Whether marking `paneId` viewed should write its view time (`sessions.last_viewed_at`, and with
   * it a Pane update to every client). A Session's chat Pane with nothing to clear, viewed under a
   * minute ago, needs no write: window focus would otherwise update it, and re-read every machine's
   * Panes in All machines, each time. Any other Pane is written as before.
   */
  async viewNeedsWrite(paneId: string, lastViewedAt: string | undefined, now = Date.now()): Promise<boolean> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const record = this.store.look().sessions.find(session => session.internalSessionId === paneId);
      if (record) this.noteVisit(paneId, lastViewedAt, now);
      if (!record || viewedReadState(record.readState)) return true;
      const lastMs = lastViewedAt ? parseSessionTimestampMs(lastViewedAt) : Number.NaN;
      return Number.isNaN(lastMs) || now - lastMs >= VIEW_REFRESH_MS;
    });
  }

  /** The Panes and lead tabs `withComputed` reads for these Sessions, read now with one query each. */
  private readsFor(records: readonly OrchestrationSessionSummary[]) {
    const paneIds = new Set(records.flatMap(record => [record.internalSessionId, ...record.associations.map(association => association.paneId)]));
    return {
      panes: this.sessionManager.paneStates([...paneIds]),
      leads: panelManager.getPanels(records.map(record => record.panelIds[record.agent])),
    };
  }

  /**
   * Adds what a read computes, never stored: `paused` when its chat and every Pane in it are paused,
   * `openedAt`, its chat Pane's last view, and `agentProfileChanged` when the profile's plugin changed
   * since the Session's agent took it (T-63).
   */
  private withComputed<Session extends OrchestrationSessionSummary>(stored: Session, reads = this.readsFor([stored])): Session {
    // The transcript cursors name host files and conversations: they stay in the host's store (review #1764 F-3).
    const { replyCursors: _hostOnly, ...rest } = withoutTodoNumber(stored);
    // SAFETY: Only the optional host-only field was removed.
    const record = rest as Session;
    const profile = record.agentProfile;
    const newest = profile && this.profilesOn() ? this.pluginHashes.get(profilePlugin(profile.ref)) : undefined;
    const gone = !!profile && this.profilesOn() && this.goneProfiles.has(profile.ref);
    // Review F-1 (D-9): the mark shows only where Reload can act on it (any Session with a snapshot, or a chat lead's profile).
    const lead = reads.leads.get(record.panelIds[record.agent]);
    const changed = record.agentFarmSnapshot ? this.profilesOn() && this.snapshotChanged.has(record.id)
      : newest !== undefined && newest !== profile?.hash && lead?.type === 'chat';
    const agentProfileChanged = !gone && changed ? true as const : undefined;
    const agentProfileGone = gone ? true as const : undefined;
    const viewedAt = reads.panes.get(record.internalSessionId)?.lastViewedAt;
    const openedMs = viewedAt ? parseSessionTimestampMs(viewedAt) : NaN;
    const openedAt = Number.isNaN(openedMs) ? undefined : new Date(openedMs).toISOString();
    const effectiveProfile = this.effectiveProfile(record, lead ?? null);
    const named = agentFarmRunProfile(record.launchCommand);
    const launchCommandIgnored = named && effectiveProfile && named !== effectiveProfile.ref
      ? { ref: named, next: switchProfileCommand(record.id, named) } : undefined;
    const chatMark = lead && (pausedMarkOf(lead) ?? chatPausedMarkOf(lead));
    // Only a move starts what it stopped again.
    const chatPaused = chatMark && chatMark.by !== 'move' ? true as const : undefined;
    const refused = lead?.type === 'terminal' ? this.terminalProfileRefusal(record, lead) : undefined;
    const terminalLead = lead?.type === 'terminal' ? (refused ? { refused: `Its lead runs in a terminal and ${refused}.` } : {}) : undefined;
    const ownCheckBack = Object.values(record.panelIds).map(panelId => claudeCheckBacks.of(panelId)).filter(item => item !== undefined).sort((first, second) => first.at - second.at)[0];
    const checkBack = ownCheckBack ? { at: new Date(ownCheckBack.at).toISOString(), ...(ownCheckBack.reason && { reason: ownCheckBack.reason }) } : undefined;
    const computed = { openedAt, chatPaused, agentProfileChanged, agentProfileGone, effectiveProfile, launchCommandIgnored, terminalLead, checkBack, ...(record.triggers && { triggers: record.triggers.map(trigger => computedTrigger(trigger, Date.now())) }) };
    let latest: TerminalPausedMark | undefined;
    for (const paneId of this.pausablePaneIdsOf(record, id => reads.panes.get(id)?.archived === false)) {
      const pane = reads.panes.get(paneId);
      const mark = paneId === record.internalSessionId ? this.ownPanePausedMark(pane, lead) : pane?.paused;
      if (!mark) return { ...record, paused: undefined, ...computed };
      if (!latest || mark.at > latest.at) latest = mark;
    }
    return { ...record, paused: latest, ...computed };
  }

  /**
   * The profile a Session's agent really starts with (T-171), for `sessions get`: its profile; else
   * what its lead tab starts (a chat tab's saved launch, a terminal's Agent Farm command); else the agent
   * on its own. Never the record's launch command on its own, which a chat lead doesn't read (plan §1).
   */
  private effectiveProfile(
    record: Pick<OrchestrationSessionRecord, 'agent' | 'agentProfile' | 'startedThrough' | 'panelIds'>,
    lead: ToolPanel | null | undefined = panelManager.getPanel(record.panelIds[record.agent]),
  ): SessionEffectiveProfile | undefined {
    if (record.agentProfile && this.throughAgentFarm(record)) return { ref: record.agentProfile.ref, source: 'agentProfile' };
    const fromLead = panelProfileRef(lead ?? undefined);
    if (fromLead) return { ref: fromLead, source: 'lead-tab' };
    const plain = plainProfileRef(record.agent);
    return plain ? { ref: plain, source: 'agent' } : undefined;
  }

  /**
   * The Session's own Pane's paused mark. Its terminal tabs' mark counts as before, even while the
   * chat runs (`sessions pause` leaves chats running). Its agent's chat tab counts too: auto-pause
   * and a move mark only the chat tab's state (T-134 QA F-1), so a chat-only Pane is paused when its
   * chat is; with terminal tabs beside it, those must be paused too, and the later mark is the Pane's.
   * A chat woken (by a message or by opening it) after its terminal tabs paused makes the Session awake.
   */
  private ownPanePausedMark(pane: PaneState | undefined, agent: ToolPanel | undefined): TerminalPausedMark | undefined {
    const paneMark = pane?.paused;
    if (agent?.type !== 'chat') return paneMark;
    const chat = decodeChatPanelState(agent.state.customState);
    const chatMark = chat?.paused;
    if (!chatMark) return paneMark && chat?.resumedAt && chat.resumedAt > paneMark.at ? undefined : paneMark;
    if (!pane?.hasTerminals) return chatMark;
    if (!paneMark) return undefined;
    return paneMark.at > chatMark.at ? paneMark : chatMark;
  }

  /**
   * What each open Session's activity counts: its orchestrator's own agent tabs, and the agent
   * tabs of its Panes that still exist and are not archived (an association's tab subset where
   * it has one). Other tabs in the orchestrator's Pane, shells and browsers never count. Reads the
   * in-memory store without the lock, like `workspaceMembership`.
   */
  activityMembers(): SessionActivityMembers[] {
    const types = new Map<string, 'chat' | 'terminal'>();
    const counted = (panels: Array<PanelTypeRow | undefined>, paneId?: string) => panels.flatMap(panel => {
      if (!panel || (paneId !== undefined && panel.session_id !== paneId)) return [];
      if (panel.type !== 'terminal' && panel.type !== 'chat') return [];
      types.set(panel.id, panel.type);
      return [panel.id];
    });
    // Read every 2 s for every open Session, so three queries for them all and only the columns it needs: the
    // Panes' archived flags and the tabs' ids and types, never whole rows with their parsed state.
    const sessions = this.store.memberships().filter(session => !session.archived);
    const associations = sessions.flatMap(session => session.associations);
    const openPanes = new Set(openPaneIds(associations.map(association => association.paneId)));
    // Only tabs that exist: a Session keeps a panel id for each agent, most never created.
    const named = new Map(databaseService.getPanelTypes([
      ...sessions.flatMap(session => session.panelIds), ...associations.flatMap(association => association.panelIds),
    ]).map(panel => [panel.id, panel]));
    const ofPane = new Map<string, PanelTypeRow[]>([...openPanes].map(paneId => [paneId, []]));
    for (const panel of databaseService.getPanelTypesForSessions([...openPanes])) ofPane.get(panel.session_id)?.push(panel);
    const members = sessions.map(session => ({
      sessionId: session.id,
      orchestratorPanelIds: counted(session.panelIds.map(panelId => named.get(panelId))),
      panes: session.associations.filter(association => openPanes.has(association.paneId)).map(association => ({
        paneId: association.paneId,
        panelIds: association.panelIds.length > 0
          ? counted(association.panelIds.map(panelId => named.get(panelId)), association.paneId)
          : counted(ofPane.get(association.paneId) ?? []),
      })),
    }));
    this.activityPanelTypes = types;
    return members;
  }

  /** The hidden owner Pane of each Session that is not archived, read like `activeMemberPaneIds`. */
  ownerPaneIds(): string[] {
    return this.store.look().sessions
      .filter(session => session.archived !== true)
      .map(session => session.internalSessionId);
  }

  /** The hidden Pane can keep a previous agent's tab and its creation name after a switch or rename. */
  resumableSessionOwners() {
    const owners = new Map<string, { name: string; panelId: string }>();
    let sessions: OrchestrationSessionRecord[];
    try {
      sessions = this.store.look().sessions;
    } catch (error) {
      console.warn(`[Sessions] Could not read Sessions for resume. Continuing with repository Panes: ${reasonOf(error)}`);
      return owners;
    }
    for (const session of sessions) {
      if (session.archived || session.move || this.movingNow.has(session.id)) continue;
      const panelId = session.panelIds[session.agent];
      if (panelId) owners.set(session.internalSessionId, { name: `${ORCHESTRATION_SESSION_TITLE}: ${session.name}`, panelId });
    }
    return owners;
  }

  /**
   * Panes associated with a Session that is not archived, for the Session PR monitor. Reads the
   * in-memory store without taking the Session lock, like `workspaceMembership`.
   */
  activeMemberPaneIds(): string[] {
    const paneIds = this.store.look().sessions
      .filter(session => session.archived !== true)
      .flatMap(session => session.associations.map(association => association.paneId));
    return [...new Set(paneIds)];
  }

  /**
   * The Session a Pane belongs to: the Session whose orchestrator panel or
   * hidden terminal owner this is, or the Session it is associated with.
   */
  async sessionIdForPane(paneId: string, panelId?: string): Promise<string | undefined> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const sessions = this.store.look().sessions;
      const byPanel = panelId ? sessions.find(session => Object.values(session.panelIds).includes(panelId)) : undefined;
      return (byPanel
        ?? sessions.find(session => session.internalSessionId === paneId)
        ?? sessions.find(session => session.associations.some(association => association.paneId === paneId)))?.id;
    });
  }

  /** Replaces how a finished turn is checked for a readable message; tests pass a stub. */
  setReplyProbe(probe: ReplyProbe): void {
    this.replyProbe = probe;
  }

  /**
   * Persist meaningful live state transitions and notify visible overviews. When a Session's own
   * agent finishes a turn that ended with a message the person can read, stamps `agentRepliedAt`
   * with the time the turn ended, so the sidebar bolds the Session until it is opened, and keeps the
   * message's preview as `latestMessage` unless the turn was cut off.
   */
  async notifyLiveActivity(panelId: string, state: AgentState, evidence: { turnEndedWithText?: boolean; turnText?: string; turnCutOff?: boolean; turnError?: string; quota?: { resetsAt?: string }; agentType?: string } = {}): Promise<void> {
    const endedTurns: Array<{ sessionId: string; turn: number; endedAt: string }> = [];
    // One after another, as they came: whoever waits for the lock may get it in any order.
    const recorded = this.lastRecorded.then(() => withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const panel = panelManager.getPanel(panelId);
      const parentPaneId = panel?.sessionId;
      const changed: OrchestrationSessionRecord[] = [];
      const refreshed: Array<{ panelId: string; sessionId: string; state: AgentState }> = [];
      let nextData = data;
      for (const current of data.sessions) {
        const isOrchestratorPanel = Object.values(current.panelIds).includes(panelId);
        const association = parentPaneId
          ? current.associations.find(item => item.paneId === parentPaneId && (item.panelIds.length === 0 || item.panelIds.includes(panelId)))
          : undefined;
        if (!isOrchestratorPanel && !association) continue;
        const lastForPanel = [...current.activity].reverse().find(activity => activity.panelId === panelId);
        if (lastForPanel?.kind === state) {
          refreshed.push({ panelId, sessionId: current.id, state });
          continue;
        }
        const now = new Date().toISOString();
        const nextRecord: OrchestrationSessionRecord = {
          ...current,
          revision: current.revision + 1,
          updatedAt: now,
          activity: [...current.activity, this.activity(state, `Agent state changed to ${state}.`, 'agent', association?.paneId, panelId)],
        };
        const agent = evidence.agentType;
        if ((state === 'idle' || (state === 'blocked' && panel?.type === 'terminal')) && lastForPanel?.kind === 'working' && isConfiguredAgent(agent) && plainProfileRef(agent)
          && (association || current.panelIds[current.agent] === panelId)) {
          const time = Date.parse(now);
          const hit = sessionLimit(panel?.type === 'terminal'
            ? { agent, screen: terminalPanelManager.getTerminalSnapshot(panelId)?.screenText, blocked: state === 'blocked' }
            : evidence, time);
          const existing = current.usageLimits?.find(item => item.agent === agent);
          const lead = current.panelIds[current.agent] === panelId && current.agent === agent;
          if (hit && (!existing || (lead && existing.panelId !== panelId) || (existing.resetAt && existing.resetAt <= time))) {
            nextRecord.usageLimits = [...(current.usageLimits ?? []).filter(item => item.agent !== agent), {
              agent, panelId, detectedAt: time, ...hit, pending: lead,
            }];
          } else if (existing && state === 'idle' && !hit && existing.panelId === panelId && !evidence.turnError && !evidence.turnCutOff) {
            nextRecord.usageLimits = current.usageLimits?.filter(item => item !== existing);
          }
        }
        // The Session's own agent finished a turn: it takes its place in the read order now, so a
        // view while its text is still being checked wins. A chat tab says at once how it ended.
        if (isOrchestratorPanel && state === 'idle' && lastForPanel?.kind === 'working') {
          const turn = (current.readState?.clock ?? 0) + 1;
          nextRecord.readState = { viewed: 0, replied: 0, ...current.readState, clock: turn };
          if (evidence.turnEndedWithText === true) {
            nextRecord.readState.replied = turn;
            nextRecord.agentRepliedAt = now;
            nextRecord.latestMessage = latestMessageAfter(current, { text: evidence.turnText, cutOff: evidence.turnCutOff }, now);
          } else if (evidence.turnEndedWithText === undefined) {
            endedTurns.push({ sessionId: current.id, turn, endedAt: now });
          }
        }
        this.trimActivity(nextRecord);
        nextData = replaceSession(nextData, nextRecord);
        changed.push(nextRecord);
        refreshed.push({ panelId, sessionId: current.id, state });
      }
      if (nextData !== data) {
        await this.store.save(nextData);
        for (const item of changed) this.emitChanged(item, item.activity.at(-1)?.kind ?? state);
      }
      for (const item of refreshed) this.emit('overview-updated', item);
    }));
    this.lastRecorded = recorded.catch(() => undefined);
    const finished = recorded.then(async () => {
      // A terminal tab's transcript is read outside the lock.
      for (const ended of endedTurns) {
        const reply = await this.replyProbe.turnEnded(panelId);
        if (reply.replied) {
          await this.stampAgentReply(ended.sessionId, ended.turn, ended.endedAt, reply);
        }
      }
    });
    this.pendingActivity.add(finished);
    try { await finished; }
    finally { this.pendingActivity.delete(finished); }
  }

  /** Where the reply probe last finished reading `panelId`'s transcripts, as saved with its Session. */
  private async replyCursorsOf(panelId: string): Promise<TranscriptCursor[]> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const saved = this.store.look().sessions.find(session => session.replyCursors?.panelId === panelId)?.replyCursors;
      return saved ? saved.cursors.map(cursor => ({ ...cursor })) : [];
    });
  }

  private async saveReplyCursors(panelId: string, cursors: readonly TranscriptCursor[]): Promise<void> {
    await withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = data.sessions.find(session => Object.values(session.panelIds).includes(panelId));
      if (!current) return;
      await this.store.save(replaceSession(data, { ...current, replyCursors: { panelId, cursors: cursors.map(cursor => ({ ...cursor })) } }));
    });
  }

  /**
   * Records turn `turn` as a reply, unless a later reply came after it. With a view after it the
   * person has read it, so only the latest message changes.
   */
  private async stampAgentReply(sessionId: string, turn: number, at: string, reply: TurnReply): Promise<void> {
    await withLock('orchestration-sessions', async () => {
      const data = this.store.look();
      const current = data.sessions.find(session => session.id === sessionId);
      const state = current?.readState;
      if (!current || !state || turn <= state.replied) return;
      const seen = turn <= state.viewed;
      if (seen && reply.cutOff) return;
      const latest = { ...current, latestMessage: latestMessageAfter(current, reply, at) };
      await this.store.save(replaceSession(data, seen ? latest : { ...latest, readState: { ...state, replied: turn }, agentRepliedAt: at }));
      this.emit('changed', { sessionId, kind: 'replied' });
    });
  }

  /** Drops the latest message of the Session this tab leads: the tab's conversation no longer has it. */
  async forgetLatestMessage(panelId: string): Promise<void> {
    await withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const current = data.sessions.find(session => session.panelIds[session.agent] === panelId);
      if (!current) return;
      const handoff = current.usageLimits?.some(limit => limit.pending || limit.previous);
      if (!current.latestMessage && !handoff) return;
      const next = { ...current, latestMessage: undefined };
      if (handoff) {
        // A different conversation has no outstanding offer or automatic return.
        next.usageLimits = current.usageLimits?.filter(limit => !limit.pending && !limit.previous);
        next.revision++;
      }
      await this.store.save(replaceSession(data, next));
      if (handoff) this.emit('usage-limits', next);
      this.emit('changed', { sessionId: current.id, kind: 'cleared' });
    });
  }

  /**
   * Record a worker's `runpane report` as activity on every Session its panel is associated
   * with. Returns the ids of those Sessions.
   */
  async recordAgentReport(panelId: string, report: TerminalAgentReport): Promise<string[]> {
    return withLock('orchestration-sessions', async () => {
      await this.ensureInitializedUnlocked();
      const data = this.store.look();
      const parentPaneId = panelManager.getPanel(panelId)?.sessionId;
      if (!parentPaneId) return [];
      const changed: OrchestrationSessionRecord[] = [];
      let nextData = data;
      for (const current of data.sessions) {
        const association = current.associations.find(item =>
          item.paneId === parentPaneId && (item.panelIds.length === 0 || item.panelIds.includes(panelId)));
        if (!association) continue;
        const nextRecord: OrchestrationSessionRecord = {
          ...current,
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
          activity: [...current.activity, this.activity('report', agentReportMessage(report), 'agent', parentPaneId, panelId)],
        };
        // A worker's report ends a snooze for good; its wake-up message still goes.
        if (current.snooze) wakeInPlace(nextRecord);
        this.trimActivity(nextRecord);
        nextData = replaceSession(nextData, nextRecord);
        changed.push(nextRecord);
      }
      if (nextData !== data) {
        await this.store.save(nextData);
        for (const item of changed) this.emitChanged(item, 'report');
      }
      return changed.map(item => item.id);
    });
  }

  private async ensureInitializedUnlocked(): Promise<void> {
    if (this.initialized) return;
    const data = this.store.read();
    const migrated = await this.migrateLegacySessions(data);
    const normalizedArchiveState = this.normalizePersistedSessionArchiveState(migrated);
    const normalizedPinState = this.normalizePersistedSessionPinState(normalizedArchiveState);
    const normalizedAgents = this.normalizePersistedSessionAgents(normalizedPinState);
    const normalized = { ...normalizedAgents, sessions: normalizedAgents.sessions.map(record =>
      record.launchCommand !== undefined && record.profile !== undefined ? record : {
        ...record,
        launchCommand: record.launchCommand ?? '',
        profile: record.profile ?? DEFAULT_SESSION_PROFILE,
      }) };
    // Every step above returns the records it leaves alone as they were.
    const changed = normalized.selectedSessionId !== data.selectedSessionId || normalized.sessions.length !== data.sessions.length
      || normalized.sessions.some((record, index) => record !== data.sessions[index]);
    if (changed) await this.store.save(normalized);
    // Repair persisted launch metadata before any restored terminal can replay
    // a pre-upgrade bootstrap. Keep agent IDs and buffers, including inactive agents.
    // One broken Session must not block the others, Pane Chat included.
    let withFailures: OrchestrationSessionStoreData = normalized;
    const panes = this.sessionManager.paneStates(normalized.sessions.map(record => record.internalSessionId));
    panelManager.setOwnersArchived(normalized.sessions.filter(record => record.archived === true).map(record => record.internalSessionId), true);
    // An open Session's tabs stay in memory, since they may start while this runs.
    let panels: Map<string, ToolPanel> | undefined;
    try {
      panels = panelManager.getPanels(normalized.sessions.flatMap(record => Object.values(record.panelIds)), true);
    } catch (error) {
      // One unreadable tab fails the whole read, so each Session reads its own below.
      console.warn(`[OrchestrationSessionManager] Could not read every Session's tabs at once: ${reasonOf(error)}`);
    }
    for (const record of normalized.sessions) {
      try {
        // Throws for a launch Pane can't run.
        this.sessionLaunch(record);
        const prepared = await this.reconcilePersistedSessionOwner(record, panes.get(record.internalSessionId));
        await this.finishPromotion(record);
        // An archived Session's folder may have expired; its tab recreates it once the Session is restored and opened.
        if (!prepared && record.archived !== true && !Object.values(record.panelIds).some(id => this.agentStarted(id))) {
          prepareSessionWorkspace(record.id, record.profile, record);
        }
        for (const agent of PANE_CHAT_AGENTS) {
          const panel = panels ? panels.get(record.panelIds[agent]) : panelManager.getPanel(record.panelIds[agent]);
          if (panel) {
            // Inactive agents retain their own command and transcript identity.
            // SAFETY: Session-owned terminal panels persist TerminalPanelState exclusively.
            const state = panel.state.customState as TerminalPanelState | undefined;
            await this.refreshPanelLaunchState(panel, agent === record.agent ? record : {
              ...record, agent, launchCommand: state?.initialCommand, customResume: state?.customResume,
            });
          }
        }
      } catch (error) {
        const message = `Session could not be restored: ${error instanceof Error ? error.message : String(error)}`;
        console.error(`[OrchestrationSessionManager] ${record.name} (${record.id}): ${message}`);
        if (record.activity.at(-1)?.message === message) continue;
        const failed = { ...record, revision: record.revision + 1, activity: [...record.activity, this.activity('updated', message, 'system')] };
        this.trimActivity(failed);
        withFailures = replaceSession(withFailures, failed);
      }
    }
    if (withFailures !== normalized) await this.store.save(withFailures);
    this.initialized = true;
  }

  private normalizePersistedSessionAgents(data: OrchestrationSessionStoreData): OrchestrationSessionStoreData {
    let changed = false;
    const sessions = data.sessions.map(session => {
      const agent = session.runtime === 'wsl' ? session.agent : resolveSupportedPaneChatAgent(session.agent);
      if (agent === session.agent) return session;
      changed = true;
      return { ...session, agent };
    });
    return changed ? { ...data, sessions } : data;
  }

  private normalizePersistedSessionArchiveState(data: OrchestrationSessionStoreData): OrchestrationSessionStoreData {
    let changed = false;
    // A Session archived before archive retention existed starts its retention period now, not at its last update.
    const now = new Date().toISOString();
    const sessions = data.sessions.map(session => {
      if (session.archived === true && !session.archivedAt) {
        changed = true;
        return { ...session, archivedAt: now };
      }
      if (session.archived !== undefined) return session;
      changed = true;
      return { ...session, archived: false };
    });
    let selectedSessionId = data.selectedSessionId;
    if (selectedSessionId && sessions.find(session => session.id === selectedSessionId)?.archived === true) {
      selectedSessionId = sessions.find(session => session.archived !== true)?.id;
      changed = true;
    }
    if (!changed) return data;
    return { ...data, sessions, selectedSessionId };
  }

  private normalizePersistedSessionPinState(data: OrchestrationSessionStoreData): OrchestrationSessionStoreData {
    let changed = false;
    const sessions = data.sessions.map(session => {
      if (session.isPinned !== undefined) return session;
      changed = true;
      return { ...session, isPinned: false };
    });
    return changed ? { ...data, sessions } : data;
  }

  /** Returns whether it wrote the Session's folder. */
  private async reconcilePersistedSessionOwner(record: OrchestrationSessionRecord, owner: PaneState | undefined): Promise<boolean> {
    // The original Pane Chat keeps its fixed owner. Older supplemental rows
    // get independent owners; persisted IDs make interrupted moves retryable.
    if (record.internalSessionId === PANE_CHAT_SESSION_ID) return false;
    const prepared = this.createInternalSession(record, owner);
    if (!PANE_CHAT_AGENTS.some(agent => record.id === getLegacyAgentSessionId(agent))) return prepared;
    for (const panelId of Object.values(record.panelIds)) {
      const panel = panelManager.getPanel(panelId);
      if (panel?.sessionId === PANE_CHAT_SESSION_ID) {
        await panelManager.movePanel(panelId, PANE_CHAT_SESSION_ID, record.internalSessionId);
      } else if (panel && panel.sessionId !== record.internalSessionId) {
        throw new Error('Imported chat has conflicting ownership');
      }
    }
    return prepared;
  }

  private async migrateLegacySessions(data: OrchestrationSessionStoreData): Promise<OrchestrationSessionStoreData> {
    let sessions = [...data.sessions];
    let selectedSessionId = data.selectedSessionId;
    const existingLegacy = sessions.find(session => session.id === LEGACY_ORCHESTRATION_SESSION_ID);
    let legacy: OrchestrationSessionRecord = existingLegacy ?? await this.migrateLegacyPaneChat();
    if (!existingLegacy) {
      sessions.push(legacy);
      selectedSessionId ??= legacy.id;
    }

    // Fresh upgrades retain all fixed agent panels in one Session. Only repair
    // supplemental rows written by older versions; never create new ones.
    for (const agent of PANE_CHAT_AGENTS) {
      const imported = sessions.find(session => session.id === getLegacyAgentSessionId(agent));
      if (!imported || imported.internalSessionId !== PANE_CHAT_SESSION_ID) continue;
      if (canReuniteLegacySession(legacy, imported, agent)) {
        const reunited: OrchestrationSessionRecord = { ...legacy, panelIds: { ...legacy.panelIds, [agent]: imported.panelIds[agent] } };
        legacy = reunited;
        sessions = sessions.filter(session => session.id !== imported.id)
          .map(session => session.id === reunited.id ? reunited : session);
        if (selectedSessionId === imported.id) selectedSessionId = legacy.id;
      } else {
        // A row that has its own files, settings, or another conversation is now
        // independent user work. Preserve it in place, removing only the shared
        // database owner. Its workspace path and every panel ID stay unchanged.
        sessions = sessions.map(session => session.id === imported.id
          ? { ...session, internalSessionId: `${ORCHESTRATION_SESSION_INTERNAL_ID_PREFIX}${session.id}` }
          : session);
      }
    }
    return { ...data, selectedSessionId, sessions };
  }

  private async migrateLegacyPaneChat(): Promise<OrchestrationSessionRecord> {
    const now = new Date().toISOString();
    const configuredAgent = normalizePaneChatAgent(this.configManager.getConfig().defaultOrchestratorAgent);
    const supportedAgent = resolveSupportedPaneChatAgent(configuredAgent);
    if (supportedAgent !== configuredAgent) {
      await this.configManager.updateConfig({ defaultOrchestratorAgent: supportedAgent });
    }
    const state = this.paneChatManager ? await this.paneChatManager.getOrCreate() : undefined;
    const agent = state?.agent && isAgentSupportedOnPlatform(state.agent, process.platform)
      ? state.agent
      : supportedAgent;
    this.assertAgentSupported(agent);
    return {
      id: LEGACY_ORCHESTRATION_SESSION_ID,
      name: state?.session.name || 'Pane Chat',
      archived: false,
      isPinned: false,
      agent,
      internalSessionId: state?.session.id ?? PANE_CHAT_SESSION_ID,
      panelIds: {
        // SAFETY: built from every configured agent id, so it has exactly the PaneChatAgent keys.
        ...Object.fromEntries(CONFIGURED_AGENT_IDS.map(id => [id, getPaneChatPanelId(id)])) as Record<PaneChatAgent, string>,
      },
      goal: '',
      context: '',
      decisions: [],
      blockers: [],
      nextAction: '',
      evidence: [],
      outputs: [],
      associations: [],
      activity: [{
        id: randomUUID(),
        kind: 'created',
        message: 'Imported the existing Pane Chat terminal history.',
        at: now,
        source: 'system',
      }],
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
  }

  /** Creates the Session's own Pane, or points it at the Session's folder. Returns whether it wrote that folder. */
  private createInternalSession(
    record: OrchestrationSessionRecord,
    existing: { worktreePath: string } | undefined = this.sessionManager.getSession(record.internalSessionId),
  ): boolean {
    const running = existing !== undefined && Object.values(record.panelIds).some(id => this.agentStarted(id));
    // An archived Session's folder may have expired: name it, create it only when the Session is restored and opened.
    const prepare = !running && record.archived !== true;
    const workspace = prepare ? prepareSessionWorkspace(record.id, record.profile, record) : sessionWorkspacePath(record.id);
    if (existing) {
      if (existing.worktreePath !== workspace) {
        const updated = databaseService.updateSession(record.internalSessionId, { worktree_path: workspace });
        if (!updated) throw new Error('Could not update Session workspace location');
      }
      return prepare;
    }
    const session = this.sessionManager.createSessionWithId(
      record.internalSessionId,
      `${ORCHESTRATION_SESSION_TITLE}: ${record.name}`,
      workspace,
      record.goal,
      'orchestration-session',
      'ignore',
      undefined,
      false,
      undefined,
      'none',
      undefined,
      undefined,
      false,
      { detached: true, hidden: true },
    );
    this.sessionManager.updateSession(session.id, { status: 'stopped' });
    return prepare;
  }

  /** The store is the recovery journal if the app exits between owner writes. */
  private async finishPromotion(record: OrchestrationSessionRecord): Promise<void> {
    if (!record.promotedFrom) return;
    const { paneId, panelId } = record.promotedFrom;
    const panel = panelManager.getPanel(panelId);
    if (!panel) throw new Error('Promoted chat is missing; refusing to replace its history');
    const needsTransfer = panel.sessionId === paneId;
    if (needsTransfer) {
      await terminalPanelManager.stopForPromotion(panelId);
      await panelManager.movePanel(panelId, paneId, record.internalSessionId);
    } else if (panel.sessionId !== record.internalSessionId) {
      throw new Error('Promoted chat has conflicting ownership');
    }
    const pane = this.sessionManager.getSession(paneId);
    if (needsTransfer && pane?.isFavorite) {
      if (!databaseService.setSessionFavorite(paneId, false)) throw new Error('Could not clear the child worktree pin');
      pane.isFavorite = false;
      pane.favoritePinnedAt = undefined;
      this.sessionManager.emit('session-updated', pane);
    }
  }

  /** `switched`: a Switch profile opens this tab: its conversation starts with the divider and is given the transcript. */
  private async ensurePanelForAgent(record: OrchestrationSessionRecord, terminal = false, switched?: { divider: ChatDivider; transcript?: string; reason: string }): Promise<ToolPanel> {
    if (!Object.values(record.panelIds).some(id => this.agentStarted(id))) {
      prepareSessionWorkspace(record.id, record.profile, record);
      // A profile written while Profiles was on doesn't follow the agent once it is off.
      if (!this.throughAgentFarm(record)) clearSessionProfile(sessionWorkspacePath(record.id));
    }
    await this.finishPromotion(record);
    const panelId = record.panelIds[record.agent];
    const existing = panelManager.getPanel(panelId);
    // A chat-tab orchestrator keeps its conversation in its own state; there is no terminal launch to refresh.
    if (existing?.type === 'chat') return existing;
    if (existing) {
      await this.refreshPanelLaunchState(existing, record);
      return panelManager.getPanel(panelId) ?? existing;
    }
    const chat = terminal ? undefined : this.chatLaunch(record, !!switched);
    if (chat && 'launch' in chat && agentConfig(record.agent)?.chat) {
      const workspace = sessionRuntimePath(sessionWorkspacePath(record.id), record);
      const state: ChatPanelState = { agent: record.agent, launch: chat.launch, cwd: workspace, status: 'starting', orchestrationSessionId: record.id, sessionFolder: workspace };
      const opening = switched ? switched.transcript && transcriptPrompt(switched.transcript, switched.reason) : await this.firstPrompt(record);
      if (record.firstAgentFarmSnapshot === null) state.pendingSnapshotSessionId = record.id;
      if (opening) state.initialInput = opening;
      // The model and effort the Session was created with, for its first chat only.
      const { agent: chosenFor, ...choices } = record.openingChoices ?? {};
      if (!switched && chosenFor === record.agent && !Object.values(record.panelIds).some(id => panelManager.getPanel(id))) state.initialChoices = choices;
      if (switched) state.dividers = [switched.divider];
      const panel = await panelManager.createPanel({
        id: panelId, sessionId: record.internalSessionId, type: 'chat',
        title: `${record.name} · ${configuredAgent(record.agent).title}`,
        initialState: { customState: state }, metadata: { permanent: true },
      });
      void this.chatTabs().ensure(panel.id).catch(error => console.warn(`[Sessions] ${record.name}'s chat did not start: ${error instanceof Error ? error.message : String(error)}`));
      return panel;
    }
    return panelManager.createPanel({
      id: panelId,
      sessionId: record.internalSessionId,
      type: 'terminal',
      title: `${record.name} · ${configuredAgent(record.agent).title}`,
      initialState: await this.buildTerminalState(record),
      metadata: { permanent: true },
    });
  }

  /**
   * D-16: with chat tabs on, a new Claude or Codex Session runs its orchestrator in a chat
   * tab. Sessions that resume or promote a terminal conversation, run in WSL, use a truly
   * custom resume, or launch a wrapper keep their terminal (`sessionChatLaunch` says why).
   * `inChat`: the lead already runs in a chat tab, wherever its conversation began.
   */
  private chatLaunch(record: Pick<OrchestrationSessionRecord, 'agent' | 'runtime' | 'resume' | 'promotedFrom' | 'customResume' | 'launchCommand' | 'agentProfile' | 'startedThrough'> & Partial<Pick<OrchestrationSessionRecord, 'id' | 'agentFarmSnapshot'>>, inChat = false) {
    if (this.configManager.getConfig().chatTabsEnabled !== true) return undefined;
    const result = sessionChatLaunch({
      agent: record.agent, runtime: record.runtime, resume: record.resume, promoted: !!record.promotedFrom, inChat, customResume: record.customResume,
      launchCommand: record.launchCommand?.trim() || agentTerminalCommand(record.agent),
    });
    // T-63: a Session with a profile runs it through Agent Farm; the agent on its own is pane/<agent>,
    // which keeps the full access its launch command gave it. A launch command's own profile stays as it is.
    // With Profiles off (Settings › Advanced), a saved profile is ignored and the agent starts as on main,
    // unless the Session started through Agent Farm (D-510).
    // A launch command's profile other than the Session's (a Switch, review F-2) gives way to the Session's.
    if (!record.agentProfile || !this.throughAgentFarm(record) || !('launch' in result)) return result;
    if (result.launch.kind === 'profile' && result.launch.profile === record.agentProfile.ref) return result;
    // Marked as Pane's choice, so the tab starts its agent on its own again once Profiles is off (review F-5),
    // unless the Session started through Agent Farm, which keeps it (D-510).
    const launch: ChatTabLaunch = { kind: 'profile', profile: record.agentProfile.ref, fromSession: true };
    if (record.startedThrough === 'agent-farm') launch.keepsAgentFarm = true;
    if (result.launch.fullAccess === true || (result.launch.kind === 'agent' && result.launch.mode)) launch.fullAccess = true;
    // T-110: the lead resolves from the Session's snapshot at every start, so a restart keeps its version.
    if (record.id && record.agentFarmSnapshot) launch.snapshot = snapshotLocation(sessionWorkspacePath(record.id), record.agentFarmSnapshot);
    return { launch };
  }

  /** The launch a chat lead restarts on for a Switch or Reload, or the refusal naming what stands in the way. */
  private profileChatLaunch(record: OrchestrationSessionRecord, outcome: string): ChatTabLaunch {
    const chat = this.chatLaunch(record, true);
    if (!chat) throw new PaneError('SESSION_PROFILE_UNSUPPORTED', `Profiles run in chat tabs, which are off on this computer. ${outcome}`, 'Turn on Chat tabs in Settings > AI & Agents, then try again.');
    if ('terminalReason' in chat) throw new PaneError('SESSION_PROFILE_UNSUPPORTED', `${record.name} can't restart on a profile: ${chat.terminalReason} ${outcome}`, 'Start a new Session with the profile.');
    return chat.launch;
  }

  private agentFarmPort?: SessionAgentFarm;
  private receiptHashCache?: ReceiptHashes;
  private profileSyncPort?: (plugin: string) => Promise<void>;

  /**
   * Profile sync (T-63 PR 6): brings a profile's plugin up to date from your other computers before a
   * Session starts, switches to or reloads it. Waits a few seconds at most and never throws.
   */
  attachProfileSync(port: (plugin: string) => Promise<void>): void { this.profileSyncPort = port; }

  private async bringProfileCurrent(ref: string): Promise<void> {
    if (plainProfileAgent(ref.split(':')[0])) return;
    await this.profileSyncPort?.(profilePlugin(ref)).catch(error => console.warn(`[Sessions] ${ref} wasn't brought up to date from your other computers: ${reasonOf(error)}`));
  }

  /** Settings › Advanced › Profiles (T-63): off, Sessions start their agent directly, as before T-63. */
  private profilesOn(): boolean { return profilesEnabled(this.configManager.getConfig()); }

  /**
   * Whether a Session's agent runs through Pane's Agent Farm now: always for one that started through it
   * (D-510), so its conversation stays where it was saved; otherwise only while Profiles is on.
   */
  private throughAgentFarm(record: Pick<OrchestrationSessionRecord, 'startedThrough'>): boolean {
    return record.startedThrough === 'agent-farm' || this.profilesOn();
  }

  /** Pane's own Agent Farm, for a Session's profile; tests pass their own. */
  attachAgentFarm(port: SessionAgentFarm): void { this.agentFarmPort = port; }

  private agentFarm(): SessionAgentFarm {
    return this.agentFarmPort ?? {
      pluginHash: plugin => installedPluginHash(agentFarmConfigRoot(getAppDirectory()), plugin),
      profiles: () => listPaneAgentFarmProfiles(getAppDirectory()),
      harness: ref => paneAgentFarmHarness(getAppDirectory(), ref),
      snapshot: folder => createPaneSessionSnapshot(getAppDirectory(), folder),
      snapshotHashes: snapshotPluginHashes,
      // One cache for the life of the host: a plugin is reread only when its files change on disk (review F-4).
      receiptHash: plugin => (this.receiptHashCache ??= new ReceiptHashes(agentFarmConfigRoot(getAppDirectory()))).hash(plugin),
      explain: (ref, snapshot, cwd) => explainPaneAgentFarmLaunch(getAppDirectory(), snapshot ? [ref, '--snapshot', snapshot] : [ref], cwd),
      pluginProblem: plugin => panePluginProblem(getAppDirectory(), plugin),
    };
  }

  /**
   * The profile a new chat Session runs when the caller named none (T-63): the launch command's own
   * Agent Farm profile, or the agent on its own (`pane/<agent>`). Undefined when the Session keeps a
   * terminal, its agent isn't one Agent Farm runs, or Pane's plugin isn't installed: it then starts
   * its agent directly, as before. Always undefined while Profiles is off, so a Session created or
   * changed then has no profile, except one that started through Agent Farm (D-510).
   */
  private async implicitAgentProfile(record: Pick<OrchestrationSessionRecord, 'agent' | 'runtime' | 'resume' | 'customResume' | 'launchCommand' | 'startedThrough'>): Promise<SessionAgentProfile | undefined> {
    if (!this.throughAgentFarm(record)) return undefined;
    const chat = this.chatLaunch({ ...record, promotedFrom: undefined, agentProfile: undefined });
    if (!chat || !('launch' in chat)) return undefined;
    const ref = chat.launch.kind === 'profile' ? chat.launch.profile : plainProfileRef(record.agent);
    if (!ref) return undefined;
    const hash = await this.agentFarm().pluginHash(profilePlugin(ref));
    if (hash === undefined) {
      console.warn(`[Sessions] ${ref} isn't installed in Pane's Agent Farm, so the Session starts ${configuredAgent(record.agent).title} directly.`);
      return undefined;
    }
    return { ref, hash };
  }

  /** The profile a caller named for a new Session, and the agent it runs; refused when it can't start. */
  private async explicitAgentProfile(input: OrchestrationSessionCreateInput, promoted: boolean, terminal: (agent: PaneChatAgent) => boolean): Promise<{ profile: SessionAgentProfile; agent: PaneChatAgent }> {
    const ref = input.agentProfile ?? '';
    const refuse = (code: string, message: string, next: string): never => { throw new PaneError(code, `${message} No Session was created.`, next); };
    if (!this.profilesOn()) refuse('SESSION_PROFILE_UNSUPPORTED', `Profiles is off on this computer, so the Session can't start with ${ref}.`, 'Turn on Profiles in Settings > Advanced > Experimental, or leave out the profile.');
    if (promoted || input.resume) refuse('SESSION_PROFILE_UNSUPPORTED', `A Session that continues an earlier conversation can't start with the profile ${ref}.`, 'Create the Session without a profile.');
    if (input.runtime === 'wsl') refuse('SESSION_PROFILE_UNSUPPORTED', `Profiles run in chat tabs, which don't run in WSL, so the Session can't start with ${ref}.`, 'Create a native Session, or leave out the profile.');
    if (this.configManager.getConfig().chatTabsEnabled !== true) refuse('SESSION_PROFILE_UNSUPPORTED', `Profiles run in chat tabs, which are off on this computer, so the Session can't start with ${ref}.`, 'Turn on Chat tabs in Settings > AI & Agents, then try again.');
    const target = await this.profileTarget(ref, input.agent, 'No Session was created.');
    if (terminal(target.agent)) return refuse('SESSION_PROFILE_UNSUPPORTED', `This app can't show the chat tab a profile runs in, so the Session can't start with ${ref}.`, 'Create the Session from the desktop app, or leave out the profile.');
    return target;
  }

  /**
   * The agent a profile runs and its plugin's hash, for a new Session or a Switch (T-63); refused with
   * `outcome` ("No Session was created.") when the profile isn't here or Pane can't run its agent.
   */
  private async profileTarget(ref: string, agentHint: PaneChatAgent | undefined, outcome: string): Promise<{ profile: SessionAgentProfile; agent: PaneChatAgent }> {
    await this.bringProfileCurrent(ref);
    const refuse = (code: string, message: string, next: string): never => { throw new PaneError(code, `${message} ${outcome}`, next); };
    const [qualified, variant] = ref.split(':');
    const plain = plainProfileAgent(qualified);
    let agent: PaneChatAgent | undefined = plain;
    if (plain && variant) refuse('SESSION_PROFILE_UNKNOWN', `${qualified} has no variants, so ${ref} can't start.`, `Name ${qualified} without a variant.`);
    if (!agent) {
      const list: AgentFarmProfileList = await this.agentFarm().profiles();
      const entry = list.profiles.find(candidate => candidate.ref === qualified);
      // A name Agent Farm 0.3.0 retired says so, and which profiles replace it (D-510).
      const retired = entry || list.error ? undefined : retiredProfileError(qualified);
      if (retired) return refuse(retired.code, retired.message, retired.next ?? '');
      if (!entry) return refuse('SESSION_PROFILE_UNKNOWN', `This computer's Pane has no Agent Farm profile named ${qualified}.${list.error ? ` ${list.error}` : ''}`, 'List them with agent-farm profiles list in a Pane terminal, or install the profile\'s plugin first.');
      if (variant && !entry.variants?.some(candidate => candidate.name === variant)) {
        refuse('SESSION_PROFILE_UNKNOWN', `${qualified} has no variant named ${variant}.`, entry.variants?.length ? `Pick one of ${entry.variants.map(candidate => candidate.name).join(', ')}.` : `Name ${qualified} without a variant.`);
      }
      // The list gives only the default variant's harness; Agent Farm says another variant's, checked
      // before anything is saved, so the chat can't refuse it later (review F-4).
      const otherVariant = !!variant && variant !== entry.defaultVariant;
      const harness = otherVariant ? await this.agentFarm().harness(ref) : entry.harness;
      if (!harness) return refuse('SESSION_PROFILE_UNKNOWN', `Pane couldn't read which agent the variant ${ref} runs from its Agent Farm.`, 'Restart Pane so it sets up its Agent Farm, then try again.');
      if (otherVariant && agentHint && normalizePaneChatAgent(agentHint) !== harness) {
        refuse('SESSION_PROFILE_AGENT_MISMATCH', `The variant ${ref} runs ${harness}, not ${agentHint}.`, `Pass agent ${harness}, or leave out agent so the profile picks it.`);
      }
      agent = normalizePaneChatAgent(harness);
      if (!agentConfig(agent)?.chat?.adapter || agent !== harness) refuse('SESSION_PROFILE_UNSUPPORTED', `The profile ${ref} runs ${harness}, which Pane can't start through Agent Farm.`, 'Pick a Claude or Codex profile.');
    }
    if (!agent) return refuse('SESSION_PROFILE_UNSUPPORTED', `Pane can't tell which agent ${ref} runs.`, 'Pick a Claude or Codex profile.');
    const hash = await this.agentFarm().pluginHash(profilePlugin(ref));
    if (hash === undefined) return refuse('SESSION_PROFILE_UNKNOWN', `The plugin of ${ref} isn't installed in this computer's Pane.`, 'Restart Pane so it sets up its Agent Farm, or install the plugin, then try again.');
    return { profile: { ref, hash }, agent };
  }

  /** Why a Session with chat tabs on runs in a terminal, for its overview. */
  private terminalReason(record: OrchestrationSessionRecord): string | undefined {
    const result = this.chatLaunch(record);
    if (!result || panelManager.getPanel(record.panelIds[record.agent])?.type !== 'terminal') return undefined;
    return 'terminalReason' in result ? result.terminalReason : 'It started in a terminal, because Chat tabs were off then or a Pane app that cannot show chat tabs created it, and a Session keeps the kind of tab it started with.';
  }

  private chatTabPort?: SessionChatTabs;
  private terminalPort?: SessionTerminals;
  private stopTerminalFailures?: () => void;

  /** Terminals a Session's lead runs in (T-171 PR B); tests pass their own. Listens for failed restarts to roll them back. */
  attachTerminals(port: SessionTerminals): void {
    this.stopTerminalFailures?.();
    this.terminalPort = port;
    this.stopTerminalFailures = port.onRelaunchFailed(event => {
      void this.rollBackRelaunch(event).catch(error => console.warn(`[Sessions] Could not put back the Session of tab ${event.panelId} after its restart failed: ${reasonOf(error)}`));
    });
  }

  private terminals(): SessionTerminals {
    if (!this.terminalPort) this.attachTerminals(hostSessionTerminals());
    // SAFETY: attachTerminals just set it.
    return this.terminalPort as SessionTerminals;
  }

  /** Chat tabs the Session drives; tests pass their own. */
  attachChatTabs(port: SessionChatTabs): void { this.chatTabPort = port; }

  private chatTabs(): SessionChatTabs { return this.chatTabPort ?? getChatTabManager(); }

  /** Whether the Session's agent runs: its terminal process, or its chat tab's adapter. */
  private agentStarted(panelId: string): boolean {
    return terminalPanelManager.isTerminalInitialized(panelId) || this.chatTabs().isRunning(panelId);
  }

  private async refreshPanelLaunchState(panel: ToolPanel, record: OrchestrationSessionRecord): Promise<void> {
    // A chat keeps its conversation in its own state; there is no terminal launch to refresh.
    if (panel.type === 'chat') return;
    // SAFETY: Session-owned terminal panels persist their launch fields in the
    // TerminalPanelState custom state; resume ids and terminal buffers are
    // retained by spreading this previously validated state below.
    const current = panel.state.customState as TerminalPanelState | undefined;
    // Validate saved OpenCode metadata before record overlays can erase an
    // incompatible wrapper/resume setting or reset the conversation selector.
    if (record.agent === 'opencode' || current?.agentType === 'opencode'
      || resolveAgentTypeFromCommand(current?.initialCommand) === 'opencode') {
      resolveSessionAgent('opencode', current?.initialCommand ?? '', current?.customResume);
      if (current?.launchMode === 'wrapped') throw openCodeSessionLaunchError('OpenCode Sessions cannot use wrapped launches');
    }
    const desired = await this.buildTerminalState(record);
    const isInitialized = terminalPanelManager.isTerminalInitialized(panel.id);
    const nextCustomState: TerminalPanelState = isInitialized
      ? {
          ...current,
          initialCommand: desired.initialCommand,
          initialInput: desired.initialInput,
          initialInputMode: desired.initialInputMode,
          initialInputSubmitStrategy: desired.initialInputSubmitStrategy,
          initialInputDeliveryVersion: desired.initialInputDeliveryVersion,
          agentType: desired.agentType,
          orchestrationSessionId: desired.orchestrationSessionId,
          orchestrationWorkspace: desired.orchestrationWorkspace,
          orchestrationProfile: desired.orchestrationProfile,
          preserveLaunchCommand: desired.preserveLaunchCommand,
          customResume: desired.customResume,
          isCliPanel: true,
        }
      : { ...current, ...desired };
    // A conversation the tab already has (it may have moved on since) wins over the record's resume.
    if (!isInitialized && current?.agentSessionId && desired.agentSessionId) {
      nextCustomState.agentSessionId = current.agentSessionId;
      nextCustomState.hasClaudeSessionId = current.hasClaudeSessionId;
    }
    if ((current?.agentType && current.agentType !== desired.agentType) || current?.customResume?.mode !== desired.customResume?.mode) {
      nextCustomState.customResumeStarted = undefined;
      nextCustomState.agentSessionId = undefined;
      nextCustomState.hasClaudeSessionId = undefined;
      nextCustomState.wasInterrupted = undefined;
    }
    if (current?.agentSessionId !== nextCustomState.agentSessionId) {
      clearPanelSessionIdLog(panel.id);
    }
    if (current?.agentSessionId && current.agentSessionId !== nextCustomState.agentSessionId) {
      console.log(`[OrchestrationSessionManager] Session ${record.id} panel ${panel.id}: saved conversation ${current.agentSessionId} ${nextCustomState.agentSessionId ? `replaced by ${nextCustomState.agentSessionId}` : 'cleared'} by the Session's launch (agent ${current.agentType ?? 'unknown'} -> ${desired.agentType}, resume ${current.customResume?.mode ?? 'none'} -> ${desired.customResume?.mode ?? 'none'}).`);
    }
    const nextTitle = `${record.name} · ${configuredAgent(record.agent).title}`;
    const stateNeedsRefresh = JSON.stringify(current?.customResume) !== JSON.stringify(nextCustomState.customResume)
      || current?.initialCommand !== nextCustomState.initialCommand
      || current?.initialInput !== nextCustomState.initialInput
      || current?.initialInputMode !== nextCustomState.initialInputMode
      || current?.initialInputSubmitStrategy !== nextCustomState.initialInputSubmitStrategy
      || current?.initialInputDeliveryVersion !== nextCustomState.initialInputDeliveryVersion
      || current?.orchestrationProfile !== nextCustomState.orchestrationProfile
      || current?.orchestrationWorkspace !== nextCustomState.orchestrationWorkspace
      || current?.preserveLaunchCommand !== nextCustomState.preserveLaunchCommand
      || current?.agentType !== nextCustomState.agentType
      || current?.orchestrationSessionId !== nextCustomState.orchestrationSessionId
      || current?.isCliPanel !== nextCustomState.isCliPanel
      || current?.agentSessionId !== nextCustomState.agentSessionId;
    if (!stateNeedsRefresh && panel.title === nextTitle) return;
    await panelManager.updatePanel(panel.id, {
      title: nextTitle,
      state: stateNeedsRefresh ? { ...panel.state, customState: nextCustomState } : undefined,
    });
  }

  /** The command a Session's terminal starts and the agent it runs. Throws for a launch Pane can't run. */
  private sessionLaunch(record: OrchestrationSessionRecord) {
    const command = record.launchCommand?.trim() || agentTerminalCommand(record.agent);
    // The default command, with or without a picked model, gets what Pane adds to it (Codex's helper agents).
    const picked = record.launchCommand?.trim() ? pickedModel(command, record.agent) : '';
    const own = record.runtime === 'wsl' || picked === undefined ? undefined : this.skillCacheManager?.launchCommand(record.agent);
    const initialCommand = own ? `${own}${picked}` : command;
    const effectiveAgent = launchAgent(initialCommand, record.customResume);
    const resolvedAgent = record.agent === 'opencode' || effectiveAgent === 'opencode'
      ? resolveSessionAgent(record.agent, initialCommand, record.customResume)
      : launchAgent(command, record.customResume);
    return { command, initialCommand, resolvedAgent };
  }

  private async buildTerminalState(record: OrchestrationSessionRecord): Promise<TerminalPanelState> {
    const { command, initialCommand, resolvedAgent } = this.sessionLaunch(record);
    // A command that starts with the agent's executable and chains nothing lets the terminal add its own
    // resume or session flags; anything else runs as given.
    const nativeCommand = resolvedAgent === 'opencode'
      || (resolvedAgent !== undefined && configuredAgent(resolvedAgent).executables.includes(command.split(/\s/)[0]) && !/[;&|\n]/.test(command));
    // A resumed conversation is created with its id, so even a tab repaired at startup resumes it.
    const resumed: TerminalPanelState = {};
    if (record.resume) resumed.agentSessionId = record.resume;
    if (record.resume && record.agent === 'claude') resumed.hasClaudeSessionId = true;
    return {
      ...resumed,
      initialCommand,
      customResume: record.customResume,
      initialInput: record.resume ? undefined : await this.firstPrompt(record),
      initialInputMode: 'argument',
      initialInputSubmitStrategy: 'enter',
      initialInputDeliveryVersion: ORCHESTRATION_BOOTSTRAP_VERSION,
      agentType: resolvedAgent ?? record.agent,
      orchestrationSessionId: record.id,
      ...(record.firstAgentFarmSnapshot === null && { pendingSnapshotSessionId: record.id }),
      orchestrationWorkspace: sessionRuntimePath(sessionWorkspacePath(record.id), record),
      orchestrationProfile: record.profile,
      preserveLaunchCommand: !nativeCommand,
      isCliPanel: true,
      isCliReady: false,
    };
  }

  /**
   * A Session speaks first only with the opening prompt it was created with, or, for the
   * built-in Pane Chat, the migrate offer (see paneChatMigrateOffer).
   */
  private async firstPrompt(record: OrchestrationSessionRecord): Promise<string | undefined> {
    if (record.customResume) return undefined;
    if (record.openingPrompt) {
      // The prompt belongs to the Session: once any of its agent tabs sent it, no tab sends it again.
      const sent = Object.values(record.panelIds).some(panelId => {
        // SAFETY: Session-owned terminal panels persist TerminalPanelState as their custom state.
        const state = panelManager.getPanel(panelId)?.state.customState as TerminalPanelState | undefined;
        return state?.initialInput === record.openingPrompt && Boolean(state?.initialInputSentAt);
      });
      if (!sent) return record.openingPrompt;
      await this.forgetOpeningPrompt(record);
      return undefined;
    }
    if (record.id !== LEGACY_ORCHESTRATION_SESSION_ID) return undefined;
    // SAFETY: Session-owned terminal panels persist TerminalPanelState as their custom state.
    const current = panelManager.getPanel(record.panelIds[record.agent])?.state.customState as TerminalPanelState | undefined;
    return paneChatFirstPrompt(record.agent, current, this.skillCacheManager?.paneChatSkillsRoot);
  }

  /**
   * A terminal sent the opening prompt. Its own sent marker does not survive a later
   * rebuild of the launch state, so the record drops the prompt for good.
   */
  private async forgetOpeningPrompt(record: OrchestrationSessionRecord): Promise<void> {
    delete record.openingPrompt;
    const data = this.store.look();
    await this.store.save({
      ...data,
      sessions: data.sessions.map(session => session.id === record.id ? { ...session, openingPrompt: undefined } : session),
    });
  }

  private async ensureGuidePath(): Promise<string> {
    if (!this.skillCacheManager) throw new Error('Pane Chat skill cache manager is not initialized');
    return this.skillCacheManager.ensurePaneChatGuide();
  }

  private async viewFromRecord(record: OrchestrationSessionRecord, panel: ToolPanel): Promise<OrchestrationSessionView<Session>> {
    const internalSession = this.sessionManager.getSession(record.internalSessionId);
    if (!internalSession) throw new Error(`Session ${record.id} internal terminal session is missing`);
    return {
      session: withoutTodoNumber(clone(record)),
      internalSession,
      panel,
      agent: record.agent,
      cwd: sessionRuntimePath(sessionWorkspacePath(record.id), record),
      // Making sure the guide is there writes it; a read-only device runs no agent that reads it.
      guidePath: readOnlyPaneCaller() ? '' : sessionRuntimePath(await this.ensureGuidePath(), record),
      started: this.agentStarted(panel.id),
    };
  }

  /** What the agent in a tab on this machine is doing now; undefined for no such tab, or one with no agent. */
  async agentTabStatus(panelId: string): Promise<WorkerStatus | undefined> {
    const panel = panelManager.getPanel(panelId);
    return panel ? this.workerStatus(panel, []) : undefined;
  }

  /** What an agent tab is doing; undefined for a tab with no agent. */
  private async workerStatus(panel: ToolPanel, journal: readonly RunpaneWorkspaceEntry[]): Promise<WorkerStatus | undefined> {
    // Progress sent after a done report means the worker took up work again.
    const report = panel.progress ? undefined : readPanelAgentReport(panel);
    if (panel.type === 'chat') {
      const evidence = this.chatTabs().workerEvidence(panel.id);
      return evidence ? chatWorkerStatus({ ...evidence, report }) : { state: 'unknown' };
    }
    if (panel.type !== 'terminal') return undefined;
    // SAFETY: terminal panels persist TerminalPanelState as their custom state.
    const state = (panel.state.customState ?? {}) as TerminalPanelState;
    if (!state.isCliPanel && !isAgentFarmLaunchCommand(state.initialCommand)) return undefined;
    const evidence = await terminalPanelManager.workerEvidence(panel.id);
    // A new tab whose terminal hasn't been made yet, such as one that waits for its Pane's setup.
    if (!evidence.terminal && !state.isInitialized) evidence.absent = 'starting';
    return terminalWorkerStatus(panel.id, { ...evidence, paused: pausedMarkOf(panel) !== undefined, report, askedAt: state.askedAt, journal });
  }

  private async readPaneOverview(association: OrchestrationAssociation, withWorkers = false): Promise<OrchestrationPaneOverview> {
    if (association.machine) return this.readRemotePaneOverview(association, association.machine);
    const pane = this.sessionManager.getSession(association.paneId);
    if (!pane) {
      return {
        paneId: association.paneId,
        name: association.paneId,
        archived: false,
        missing: true,
        panels: association.panelIds.map(panelId => missingPanel(panelId)),
      };
    }
    // A whole-Pane link lists every tab, with Explorer and Diff (the inspector's Files and Changes) last.
    const allPanels = association.panelIds.length === 0
      ? [...panelManager.getPanelsForSession(pane.id)].sort((a, b) => Number(isInspectorPanel(a)) - Number(isInspectorPanel(b)))
      : association.panelIds.map(panelId => panelManager.getPanel(panelId)).filter((panel): panel is ToolPanel => panel !== undefined);
    const panels: OrchestrationPanelOverview[] = allPanels.map(panel => {
      const customState = decodeBoundary(panel.state.customState ?? {}, boundary.object({
        agentType: boundary.optional(boundary.enumeration(...CLI_AGENT_TYPES)),
        agent: boundary.optional(boundary.string),
        isInitialized: boundary.optional(boundary.boolean),
      }));
      const snapshot = panel.type === 'terminal' ? terminalPanelManager.getTerminalSnapshot(panel.id) : null;
      const chat = panel.type === 'chat';
      const initialized = chat ? this.chatTabs().isRunning(panel.id) : panel.type === 'terminal' && terminalPanelManager.isTerminalInitialized(panel.id);
      const panelAgent = snapshot?.agentType ?? customState.agentType ?? (chat ? customState.agent : undefined);
      const overview: OrchestrationPanelOverview = {
        panelId: panel.id,
        title: panel.title,
        type: panel.type,
        agentType: isPaneChatAgent(panelAgent) ? panelAgent : undefined,
        state: chat ? this.chatTabs().agentState(panel.id) : terminalPanelManager.getAgentStatus(panel.id) ?? 'unknown',
        initialized: initialized || customState.isInitialized === true,
        lastActivityAt: snapshot?.lastActivityTime,
      };
      if (panel.progress) overview.progress = panel.progress;
      const report = panelOverviewReport(panel);
      if (report) overview.report = report;
      // A chat takes over in its own Pane, where the name moved as it was switched.
      if (withWorkers && panel.type === 'terminal') overview.replacesPanelId = panel.metadata.replacesPanelId;
      return overview;
    });
    if (withWorkers) {
      const journal = this.journalOf?.(pane.id) ?? [];
      await Promise.all(allPanels.map(async (panel, index) => { panels[index].worker = await this.workerStatus(panel, journal); }));
    }
    const panelIds = new Set(allPanels.map(panel => panel.id));
    for (const panelId of association.panelIds) {
      if (!panelIds.has(panelId)) panels.push(missingPanel(panelId));
    }
    const report = newestAgentReport(allPanels);
    const cachedGit = this.gitStatusManager?.getCachedStatus(pane.id);
    const branch = await this.readCurrentBranch(pane);
    const overview: OrchestrationPaneOverview = {
      paneId: pane.id,
      name: pane.name,
      worktreePath: pane.worktreePath,
      branch,
      archived: Boolean(pane.archived),
      missing: false,
      panels,
      git: cachedGit ? {
        state: cachedGit.status.state,
        ahead: cachedGit.status.ahead,
        behind: cachedGit.status.behind,
        hasUncommittedChanges: cachedGit.status.hasUncommittedChanges,
        hasUntrackedFiles: cachedGit.status.hasUntrackedFiles,
        prNumber: cachedGit.status.prNumber,
        prUrl: cachedGit.status.prUrl,
        prTitle: cachedGit.status.prTitle,
        prState: cachedGit.status.prState,
      } : undefined,
    };
    if (report) overview.report = report;
    const pr = this.pullRequestOf?.(pane.id);
    if (pr) overview.pr = pr;
    return overview;
  }

  /** A Pane's own row, as its machine reports it to a Session on another computer. */
  async paneOverview(paneId: string): Promise<OrchestrationPaneOverview> {
    return this.readPaneOverview({ paneId, panelIds: [], attachedAt: new Date().toISOString() }, true);
  }

  private async readRemotePaneOverview(association: OrchestrationAssociation, machine: OrchestrationMemberMachine): Promise<OrchestrationPaneOverview> {
    const unavailable = (reason: string, state: 'unreachable' | 'older-pane' = 'unreachable'): OrchestrationPaneOverview => ({
      paneId: association.paneId,
      name: association.name ?? association.paneId,
      archived: false,
      missing: false,
      panels: [],
      machine: { ...machine, state, reason, ...(!readOnlyPaneCaller() && state === 'unreachable' && this.remoteStale(machine.id) && { stale: true }) },
    });
    // A read-only device reaches this computer, not the owner's other ones through it.
    if (readOnlyPaneCaller()) return unavailable('Reading another machine requires full access.');
    if (!this.remoteMachines) return unavailable('Remote connections are unavailable on this Session host.');
    let read;
    try {
      read = await this.remoteMachines.readPane(machine.id, association.paneId);
    } catch (error) {
      // Transport and decoding errors can contain credentials or remote data.
      return unavailable(error instanceof PaneError && error.code === 'ERR_MACHINE_TIMEOUT'
        ? 'The overview request timed out. Check the connection and retry.'
        : 'Could not read the remote Pane. Check the saved connection and its credentials.');
    }
    if (read === 'no-route') return unavailable('No usable route to this machine. Check the saved machine on the Session host.');
    if (read === 'offline') return unavailable('The connection is offline. Check the remote host and saved credentials.');
    if (read === 'older-pane') return unavailable('Update Pane on the remote machine to receive reports.', 'older-pane');
    const panels = association.panelIds.length === 0 ? read.panels : read.panels.filter(panel => association.panelIds.includes(panel.panelId));
    return { ...read, panels, machine: { ...machine, state: 'online' } };
  }

  private async readCurrentBranch(pane: Session): Promise<string | undefined> {
    const context = this.sessionManager.getProjectContext(pane.id);
    if (!context || !pane.worktreePath) return undefined;
    // An archived Pane's worktree is usually gone, and each command on a WSL host starts wsl.exe.
    if (pane.archived) return readBranchFromGitHead(pane.worktreePath, context.pathResolver);
    return await currentBranch(pane.worktreePath, context.commandRunner, context.pathResolver).catch(() => '') || undefined;
  }

  private findSession(data: OrchestrationSessionStoreData, selector: OrchestrationSessionSelector): OrchestrationSessionRecord {
    if (!selector.sessionId && !selector.name) throw new Error('Session id or name is required');
    let matches = data.sessions.filter(session =>
      (selector.sessionId ? session.id === selector.sessionId : true) &&
      (selector.name ? session.name === selector.name : true),
    );
    // RunPane's single --session selector accepts either a stable id or an
    // exact name. Keep the transport shape unambiguous by trying the id first,
    // then treating an unmatched id-shaped value as the exact name.
    if (matches.length === 0 && selector.sessionId && !selector.name) {
      matches = data.sessions.filter(session => session.name === selector.sessionId);
    }
    const selectorLabel = selector.name ?? selector.sessionId;
    if (matches.length === 0) throw new PaneError('ERR_SESSION_NOT_FOUND', `Session ${selectorLabel} not found`, 'Pick a Session from `runpane sessions list --json`.');
    if (matches.length > 1) throw new PaneError('ERR_SESSION_AMBIGUOUS', `Session selector ${selectorLabel} is ambiguous`, 'Use the Session id from `runpane sessions list --json`.');
    return matches[0];
  }

  private assertAgentSupported(agent: PaneChatAgent, runtime?: 'windows' | 'wsl'): void {
    if (!isAgentSupportedOnPlatform(agent, runtime === 'wsl' ? 'wsl' : process.platform)) {
      throw new Error(`${configuredAgent(agent).title} is not supported on ${process.platform}.`);
    }
  }

  private activity(kind: OrchestrationActivity['kind'], message: string, source: OrchestrationActivity['source'], paneId?: string, panelId?: string): OrchestrationActivity {
    return { id: randomUUID(), kind, message, at: new Date().toISOString(), source, paneId, panelId };
  }

  private trimActivity(record: OrchestrationSessionRecord): void {
    record.activity = record.activity.slice(-resolveSessionRetention(this.configManager.getConfig().retention).sessionActivity);
  }

  /**
   * The name a new Session gets. A default one nobody typed ("New chat") is the client's guess from the
   * list it last read, so two creates close together ask for the same one: the later gets the next free.
   */
  private freeDefaultName(data: OrchestrationSessionStoreData, input: OrchestrationSessionCreateInput): string {
    const name = input.name.trim();
    const taken = data.sessions.some(session => session.archived !== true && normalizeSessionName(session.name) === normalizeSessionName(name));
    return input.nameFromFirstMessage && taken ? nextOrchestrationSessionName(data.sessions) : name;
  }

  /**
   * Names stay unique (D-764): a name an active Session (other than `ownerId`) holds refuses, and an
   * archived Session holding it is renamed “<Name> (archived Dec 21)”, then “… 2”, so the name is free.
   */
  private claimName(data: OrchestrationSessionStoreData, name: string, ownerId?: string) {
    const holders = data.sessions.filter(session => session.id !== ownerId && normalizeSessionName(session.name) === normalizeSessionName(name));
    if (holders.some(session => session.archived !== true)) throw new Error(`A Session named ${name} already exists`);
    const taken = new Set([name, ...data.sessions.map(session => session.name)].map(normalizeSessionName));
    const renamed = holders.map(holder => {
      const at = new Date(holder.archivedAt ?? holder.updatedAt);
      const base = `${holder.name} (archived ${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})`;
      let next = base;
      for (let count = 2; taken.has(normalizeSessionName(next)); count++) next = `${base} ${count}`;
      taken.add(normalizeSessionName(next));
      const now = new Date().toISOString();
      const record = { ...holder, name: next, revision: holder.revision + 1, updatedAt: now, activity: [...holder.activity, this.activity('updated', `Renamed to “${next}” so a new Session could be named “${name}”.`, 'system')] };
      delete record.nameIsDefault;
      this.trimActivity(record);
      return record;
    });
    return { data: renamed.reduce(replaceSession, data), renamed };
  }

  /** `paneIds` names the Panes an associate or detach added or removed; the workspace journal records them. */
  leadConversation(panelId: string): string | undefined {
    const panel = panelManager.getPanel(panelId);
    if (panel?.type === 'chat') return decodeChatPanelState(panel.state.customState)?.acpSessionId;
    return decodeOptionalBoundary(panel?.state.customState, boundary.object({ agentSessionId: boundary.optional(boundary.string) }))?.agentSessionId;
  }

  /** Reconnect outstanding cards and reset timers to the persisted limits at startup. */
  watchUsageLimits(listener: (session: OrchestrationSessionRecord) => void): () => void {
    this.on('usage-limits', listener);
    for (const session of this.store.look().sessions) if (session.usageLimits?.length) listener(session);
    return () => this.off('usage-limits', listener);
  }

  async settleUsageLimit(sessionId: string, limit: SessionUsageLimit): Promise<void> {
    await withLock('orchestration-sessions', async () => {
      const data = this.store.look();
      const current = this.findSession(data, { sessionId });
      const item = current.usageLimits?.find(entry => entry.agent === limit.agent && entry.detectedAt === limit.detectedAt);
      if (!item || item.previous !== limit.previous) return;
      const usageLimits = current.usageLimits?.filter(entry => entry !== item) ?? [];
      if (!item.resetAt || item.resetAt > Date.now()) usageLimits.push({ ...item, pending: false });
      const next = { ...current, usageLimits, revision: current.revision + 1 };
      await this.store.save(replaceSession(data, next));
      this.emitChanged(next, 'updated');
    });
  }

  private emitChanged(
    record: OrchestrationSessionRecord,
    kind: OrchestrationActivity['kind'] | 'selected',
    selectionChanged = false,
    paneIds?: string[],
  ): void {
    if (record.usageLimits) this.emit('usage-limits', record);
    const change = selectionChanged ? { sessionId: record.id, kind, selectionChanged: true } : { sessionId: record.id, kind };
    this.emit('changed', paneIds ? { ...change, sessionName: record.name, paneIds } : change);
  }
}

/** The command that switches a Session to `ref` (T-171), for errors and `launchCommandIgnored`. */
/** The terminal's own host: Pane's terminals, for a Session's terminal lead (T-171 PR B). */
export function hostSessionTerminals(): SessionTerminals {
  return {
    relaunch: (panelId, request) => terminalPanelManager.relaunch(panelId, request),
    midTurn: panelId => terminalPanelManager.isMidTurn(panelId),
    onRelaunchFailed: listener => {
      terminalPanelManager.on('relaunch-failed', listener);
      return () => { terminalPanelManager.off('relaunch-failed', listener); };
    },
    shellType: panelId => terminalPanelManager.launchShellType(panelId),
  };
}

/** Those of these Panes that exist and are not archived. */
function openPaneIds(paneIds: readonly string[]): string[] {
  return databaseService.getPaneStates(paneIds).filter(pane => !pane.archived).map(pane => pane.id);
}

/**
 * A terminal lead's launch on `ref` (T-171 PR B): `agent-farm run <ref> --snapshot <folder>`, through the
 * same `agent-farm` its command ran (Pane's shim in its terminals). A plain profile keeps the full access
 * the agent's own command gave it, as a chat's does.
 */
function terminalLaunch(ref: string, snapshot: string | undefined, current: string | undefined, shellType: string | undefined): string | undefined {
  const words = current?.trim() ? tokenizeShellCommand(current.trim(), process.platform) ?? [] : [];
  const at = words.findIndex(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  const cli = at >= 0 && words[at]?.split(/[\\/]/).pop()?.replace(/\.cmd$/i, '') === 'agent-farm' ? words.slice(0, at + 1) : ['agent-farm'];
  const args = ['run', ref];
  if (snapshot) args.push('--snapshot', snapshot);
  const plain = plainProfileAgent(ref.split(':')[0]);
  if (plain) for (const flag of configuredAgent(plain).terminal.fullAccessArgs) args.push(`--native-arg=${flag}`);
  // Quoted for the lead's own shell: cmd and PowerShell don't read POSIX quotes (review #1886).
  return shellCommandLine([...cli, ...args], shellType);
}

/** A launch command without its `--snapshot <folder>`, for a resume that takes `--reload` (Agent Farm takes one or the other). */
function withoutSnapshot(command: string): string {
  return command.replace(/\s--snapshot(?:=|\s+)(?:'[^']*'|"[^"]*"|\S+)/g, '').trim();
}

function switchProfileCommand(sessionId: string, ref: string): string {
  return `runpane sessions switch-profile --session ${sessionId} --profile ${ref}`;
}

/**
 * The launch command of a Session whose terminal starts on `model`: its agent's own command with the
 * model added. Undefined when the Session brings a command or resume of its own, or its agent isn't
 * one whose model Pane knows how to name. "default" is the agent's own choice, so it adds nothing.
 */
function commandWithModel({ agent, launchCommand, customResume }: Pick<OrchestrationSessionRecord, 'agent' | 'launchCommand' | 'customResume'>, model: string | undefined): string | undefined {
  const own = agentTerminalCommand(agent);
  if (!model || customResume || !agentConfig(agent)?.chat?.profileModel || (launchCommand?.trim() || own) !== own) return undefined;
  if (model === 'default') return launchCommand ?? '';
  // It goes on a shell's command line, so only what model names are made of, never $(…) or a backtick.
  if (!/^\w[\w.:/[\]-]*$/.test(model)) {
    throw new PaneError('ERR_SESSION_CHOICES', `${JSON.stringify(model)} is not a model name Pane can put on a launch command. No Session was created.`,
      'Use only letters, digits and . _ : / - [ ] in the model name.');
  }
  // Quoted because the shell reads brackets: Claude's long-context models end in [1m].
  return `${own} --model ${/[[\]]/.test(model) ? `"${model}"` : model}`;
}

/** What `commandWithModel` added to the agent's own command; undefined for any other command. */
function pickedModel(command: string, agent: PaneChatAgent): string | undefined {
  const own = agentTerminalCommand(agent);
  const added = command.startsWith(own) ? command.slice(own.length) : undefined;
  return added !== undefined && /^ --model (?:"[\w.:/[\]-]+"|[\w.:/-]+)$/.test(added) ? added : undefined;
}

function launchAgent(command: string, resume?: CustomCommandResume | null): PaneChatAgent | undefined {
  const commandAgent = resolveAgentTypeFromCommand(command);
  if (commandAgent === 'opencode') return commandAgent;
  const agent = customResumeAgentType(resume) ?? commandAgent;
  return isPaneChatAgent(agent) ? agent : undefined;
}

/** An explicit agent wins; a launch command for a different agent is rejected. */
function resolveSessionAgent(explicit: PaneChatAgent | undefined, command: string, resume?: CustomCommandResume | null): PaneChatAgent | undefined {
  const commandAgent = launchAgent(command, resume);
  try {
    if (explicit === 'opencode' || commandAgent === 'opencode') {
      if (resume) throw new Error('OpenCode Sessions cannot use custom resume settings');
      if (command.trim()) assertDirectOpenCodeLaunchCommand(command, process.platform === 'win32');
    }
    if (explicit && commandAgent && commandAgent !== explicit) {
      throw new Error(`The launch command runs ${commandAgent}, but the Session agent is ${explicit}; change one to match`);
    }
  } catch (cause) {
    if (explicit !== 'opencode' && commandAgent !== 'opencode') throw cause;
    throw openCodeSessionLaunchError(cause);
  }
  return explicit ?? commandAgent;
}

function isDirectOpenCodeCommand(command: string): boolean {
  try {
    assertDirectOpenCodeLaunchCommand(command, process.platform === 'win32');
    return true;
  } catch {
    return false;
  }
}

function validateCreateInput(input: OrchestrationSessionCreateInput): void {
  if (!input.name || input.name.trim().length === 0) throw new Error('Session name is required');
  if (input.customResume) validateCustomCommandResume(input.customResume);
  if (input.todoNumber !== undefined && !(Number.isInteger(input.todoNumber) && input.todoNumber > 0)) {
    throw new PaneError('ERR_SESSION_TODO_NUMBER', `A Session's to-do number must be a positive whole number, not ${input.todoNumber}; the Session was not created.`, 'Pass the to-do\'s number (12 for T-12), or leave it out.');
  }
  if (input.resume !== undefined) {
    if (!/^[A-Za-z0-9._:-]{1,200}$/.test(input.resume)) throw new Error('Session resume must be a native session id');
    if (input.customResume) throw new Error('A Session resumes either a native session id or a custom resume command, not both');
  }
  if ((input.model !== undefined || input.effort !== undefined) && input.agentProfile) {
    throw new PaneError('ERR_SESSION_CHOICES', `The profile ${input.agentProfile} brings its own model and effort, so a Session can't set them too. No Session was created.`,
      'Leave out model and effort, or pick one of the profile\'s variants (plugin/profile:variant).');
  }
  if (input.openingPrompt !== undefined) {
    if (input.resume !== undefined || input.customResume) {
      throw new PaneError('ERR_SESSION_OPENING_PROMPT', 'A resumed conversation cannot take an opening prompt; the Session was not created.', 'Create the Session without resume, or without the opening prompt.');
    }
    if (!input.openingPrompt.trim().startsWith(PANE_ONE_TIME_PROMPT_OPENING)) {
      throw new PaneError('ERR_SESSION_OPENING_PROMPT', `A Session's opening prompt must begin with "${PANE_ONE_TIME_PROMPT_OPENING}" so its launch sends it only once; the Session was not created.`, `Start the opening prompt with "${PANE_ONE_TIME_PROMPT_OPENING}".`);
    }
  }
  validateLinks(input.evidence, 'evidence');
  validateLinks(input.outputs, 'outputs');
}

function validateUpdateInput(input: OrchestrationSessionUpdateInput): void {
  if (input.name !== undefined && input.name.trim().length === 0) throw new Error('Session name is required');
  if (input.archived !== undefined) decodeBoundary(input.archived, boundary.boolean);
  if (input.isPinned !== undefined) decodeBoundary(input.isPinned, boundary.boolean);
  if (input.customResume) validateCustomCommandResume(input.customResume);
  validateLinks(input.evidence, 'evidence');
  validateLinks(input.outputs, 'outputs');
  if (input.report) {
    validateLinks(input.report.evidence, 'report evidence');
    if (input.report.evidence.length === 0) throw new Error('Report evidence is required');
  }
  if (input.expectedRevision !== undefined && (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 0)) {
    throw new Error('Expected revision must be a non-negative integer');
  }
}

function normalizeSessionName(name: string): string {
  return name.trim().toLocaleLowerCase();
}

function resolveSupportedPaneChatAgent(agent: PaneChatAgent): PaneChatAgent {
  return isAgentSupportedOnPlatform(agent, process.platform) ? agent : DEFAULT_PANE_CHAT_AGENT;
}

function getLegacyAgentSessionId(agent: PaneChatAgent): string {
  return `${LEGACY_AGENT_SESSION_ID_PREFIX}${agent}`;
}

function canReuniteLegacySession(
  legacy: OrchestrationSessionRecord,
  imported: OrchestrationSessionRecord,
  agent: PaneChatAgent,
): boolean {
  // Be conservative: even unrecognized files/settings may represent user work.
  // Retain such rows as isolated Sessions rather than silently merging content.
  const defaultName = `${legacy.name} · ${PANE_CHAT_AGENT_LABELS[agent]}`;
  if (imported.revision !== 1 || imported.name !== defaultName || imported.agent !== agent
    || imported.archived !== legacy.archived || imported.isPinned !== legacy.isPinned
    || imported.launchCommand || (imported.profile && imported.profile !== DEFAULT_SESSION_PROFILE)
    || imported.goal || imported.context || imported.nextAction || imported.report
    || imported.decisions.length || imported.blockers.length || imported.evidence.length
    || imported.outputs.length || imported.associations.length || imported.promotedFrom
    || imported.activity.length !== 1 || imported.activity[0].kind !== 'created'
    || !isPristineSessionWorkspace(imported)) return false;
  if (imported.panelIds[agent] !== getPaneChatPanelId(agent)) return false;
  const original = panelManager.getPanel(imported.panelIds[agent]);
  if (original && (original.sessionId !== PANE_CHAT_SESSION_ID
    || terminalPanelManager.isTerminalInitialized(original.id))) return false;
  if (legacy.panelIds[agent] !== imported.panelIds[agent] && panelManager.getPanel(legacy.panelIds[agent])) return false;
  return PANE_CHAT_AGENTS.every(other => other === agent || !panelManager.getPanel(imported.panelIds[other]));
}

function validateAssociationInput(input: OrchestrationAssociationInput): void {
  if (!input.paneId || input.paneId.trim().length === 0) throw new Error('Pane id is required');
}

function validateLinks(links: OrchestrationLink[] | undefined, label: string): void {
  if (!links) return;
  for (const link of links) {
    if (!/^(?:https?:\/\/|file:\/\/|grain:\/\/)/i.test(link.url)) throw new Error(`${label} URL must use https, file, or grain scheme`);
  }
}

/** Sessions the saved order does not name (new ones) first, newest first; then the saved order. */
function orderedSessions(data: OrchestrationSessionStoreData): OrchestrationSessionRecord[] {
  const position = new Map((data.order ?? []).map((id, index) => [id, index]));
  return [...data.sessions].sort((left, right) => {
    const leftPosition = position.get(left.id) ?? -1;
    const rightPosition = position.get(right.id) ?? -1;
    if (leftPosition !== rightPosition) return leftPosition - rightPosition;
    return right.createdAt.localeCompare(left.createdAt);
  });
}

/** A Session's view time is rewritten at most this often when there is nothing to clear (a phone's Recent orders by it). */
const VIEW_REFRESH_MS = 60_000;
const NEW_VISIT_MS = 5 * 60_000;

/** The read state after a view: the next clock value, when a turn ended since the last view; otherwise nothing changes. */
function viewedReadState(state: SessionReadState | undefined): SessionReadState | undefined {
  if (!state || state.clock <= state.viewed) return undefined;
  return { ...state, clock: state.clock + 1, viewed: state.clock + 1 };
}

/** The record's latest message after a reply: unchanged by one cut off, absent when Pane could not read its text. */
function latestMessageAfter(record: OrchestrationSessionRecord, { text, cutOff }: Pick<TurnReply, 'text' | 'cutOff'>, at: string): OrchestrationSessionRecord['latestMessage'] {
  if (cutOff) return record.latestMessage;
  const preview = text && messagePreview(text);
  return preview ? { text: preview, at } : undefined;
}

function replaceSession(data: OrchestrationSessionStoreData, record: OrchestrationSessionRecord): OrchestrationSessionStoreData {
  return { ...data, sessions: data.sessions.map(session => session.id === record.id ? record : session) };
}

/** A copy of the record without the fields a summary list leaves out; the stored record is untouched. */
function summaryOf(record: OrchestrationSessionRecord): OrchestrationSessionSummary {
  // Drop them before cloning, so the long activity log is never copied.
  const summary: Partial<OrchestrationSessionRecord> = { ...record };
  for (const field of ORCHESTRATION_SESSION_DETAIL_FIELDS) delete summary[field];
  // SAFETY: Every field but the detail fields came from a whole record, and those were just removed.
  return clone(summary as OrchestrationSessionSummary);
}

/**
 * A Session as every reader gets it. To-dos is removed, and released apps and phones hide a Session
 * that carries a to-do's number, so the number stays in the store: an older Pane opening the same
 * data still finds it there.
 */
function withoutTodoNumber<Session extends OrchestrationSessionSummary>(record: Session): Session {
  const { todoNumber: _stored, ...rest } = record;
  // SAFETY: Only the optional field was removed.
  return rest as Session;
}

function clone<Value>(value: Value): Value {
  // SAFETY: Values cloned here are constrained by the Session boundary types and contain JSON data only.
  return JSON.parse(JSON.stringify(value)) as Value;
}

function cloneLinks(links: OrchestrationLink[]): OrchestrationLink[] {
  return links.map(link => ({ ...link }));
}

function cloneReport(report: OrchestrationReport): OrchestrationReport {
  return { ...report, evidence: cloneLinks(report.evidence) };
}

/** Activity text for a worker report: `Worker reported ready: PR #747 at fc5dce9.` */
function agentReportMessage(report: TerminalAgentReport): string {
  const details = [
    report.pr !== undefined ? `PR #${report.pr}` : undefined,
    report.head ? `at ${report.head.slice(0, 7)}` : undefined,
  ].filter(Boolean).join(' ');
  const question = report.question ? ` Question: ${report.question}` : '';
  return `Worker reported ${report.state}${details ? `: ${details}` : ''}.${question}`;
}

/** A panel's latest report, with its JSON object summary as `data` (derived on read, so older reports get it too). */
function panelOverviewReport(panel: ToolPanel): OrchestrationPanelReport | undefined {
  const report = readPanelAgentReport(panel);
  if (!report) return undefined;
  const data = agentReportData(report);
  return data ? { ...report, data } : report;
}

/** The most recent report among a Pane's panels, tagged with the panel that sent it. */
function newestAgentReport(panels: readonly ToolPanel[]): (TerminalAgentReport & { panelId: string }) | undefined {
  let newest: (TerminalAgentReport & { panelId: string }) | undefined;
  for (const panel of panels) {
    const report = readPanelAgentReport(panel);
    if (report && (!newest || report.reportedAt > newest.reportedAt)) newest = { ...report, panelId: panel.id };
  }
  return newest;
}

function isInspectorPanel(panel: ToolPanel): boolean {
  return panel.type === 'explorer' || panel.type === 'diff';
}

/**
 * Whether Agent Farm's list still has a Session's profile: as a profile, or as an agent a profile links
 * to, which a Session started from a launch link's command runs (T-83 P3). A list with nothing from the
 * ref's plugin (Pane's first start, before it installs greenfield) proves nothing, so it counts as listed;
 * Reload then refuses a plugin that stays missing on its own (SESSION_PROFILE_UNKNOWN).
 */
/**
 * Whether Agent Farm's list still has `ref` (`plugin/profile[:variant]`): the profile with that variant
 * when the list names its variants (review F-6), or an agent a profile links to.
 */
function profileListed(list: AgentFarmProfileList, ref: string): boolean {
  const [qualified, variant] = ref.split(':');
  const plugin = qualified.split('/')[0];
  if (!list.profiles.some(entry => entry.plugin === plugin)) return true;
  const entry = list.profiles.find(candidate => candidate.ref === qualified);
  if (entry) return !variant || !entry.variants?.length || entry.variants.some(candidate => candidate.name === variant);
  return !!list.linked?.some(linked => linked === qualified || linked === `${plugin}/*`);
}

function missingPanel(panelId: string): OrchestrationPanelOverview {
  return { panelId, title: panelId, state: 'unknown', initialized: false, missing: true };
}

function resolveOverallStatus(
  hasNoAssociations: boolean,
  states: AgentState[],
  panes: OrchestrationPaneOverview[],
): OrchestrationSessionStatus {
  if (hasNoAssociations) return 'unassociated';
  if (panes.some(pane => pane.missing || pane.archived) || panes.some(pane => pane.panels.some(panel => panel.missing))) return 'unknown';
  if (states.includes('blocked')) return 'blocked';
  if (states.includes('working')) return 'working';
  if (states.includes('unknown') || states.length === 0) return 'unknown';
  return 'idle';
}

function isReportCurrent(record: OrchestrationSessionRecord): boolean {
  const report = record.report;
  if (!report) return false;
  const acceptedAt = Date.parse(record.reportAcceptedAt ?? report.reportedAt);
  if (!Number.isFinite(acceptedAt) || acceptedAt > Date.now()) return false;
  const markerIndex = record.reportActivityId
    ? record.activity.findIndex(activity => activity.id === record.reportActivityId)
    : -1;
  const laterActivity = markerIndex >= 0
    ? record.activity.slice(markerIndex + 1)
    : record.activity.filter(activity => Date.parse(activity.at) > acceptedAt);
  return !laterActivity.some(activity => !isOrchestratorActivity(record, activity));
}

function isOrchestratorActivity(record: OrchestrationSessionRecord, activity: OrchestrationActivity): boolean {
  return activity.panelId !== undefined && Object.values(record.panelIds).includes(activity.panelId);
}

/** To-dos' view of a Session (todoSessionInfo). */
export interface TodoSessionRecord {
  id: string;
  name: string;
  agent: PaneChatAgent;
  orchestratorPanelId: string | null;
  ownPaneId: string;
  archived: boolean;
  paneIds: string[];
}

/** To-dos' view of the Session a tab works in (todoSessionOfPanel). */
export interface TodoPanelSession {
  sessionId: string;
  sessionName: string;
  orchestrator: boolean;
  /** The tab is in the Session's own Pane, whose name is the Session's: the tab's own title names it. */
  ownPane: boolean;
  agent: PaneChatAgent;
}

/** Ends a record's snooze where it is: its wake-up message becomes a trigger that goes now. */
function wakeInPlace(record: OrchestrationSessionRecord): void {
  const snooze = record.snooze;
  if (!snooze) return;
  delete record.snooze;
  if (snooze.message) record.triggers = [...(record.triggers ?? []), onceTriggerNow(snooze.message, snooze.at)];
}

/** A message to send now, as a once trigger the person set at `setAt`. */
function onceTriggerNow(message: string, setAt: string): SessionTrigger {
  const now = Date.now();
  return {
    id: randomUUID(), name: triggerNameFrom(message), prompt: message, at: new Date(now).toISOString(), enabled: true,
    countedTo: new Date(now - 1).toISOString(), runs: [], setBy: { by: 'person', at: setAt },
  };
}

function triggerGone(name: string): PaneError {
  return new PaneError('ERR_TRIGGER_GONE', `Session ${name} has no such trigger any more. Nothing was changed.`, 'Check its triggers with `runpane sessions get`, or in Pane.');
}
