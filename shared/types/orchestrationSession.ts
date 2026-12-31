import type { SessionInstructionMode } from './sessionProfile';
import type { SessionMoveMark } from './sessionMove';
import type { CustomCommandResume } from './customCommandResume';
import type { AgentState } from './agentStatus';
import type { PaneChatAgent } from './paneChat';
import type { SessionPanelLayout, TerminalAgentReport, TerminalPausedMark, ToolPanel, ToolPanelType } from './panels';
import type { ChatTabView } from './chatTab';
import type { AgentChatConfigOption } from './agentChat';
import type { RunpanePaneArchiveBlockCode } from './runpaneOrchestration';
import { boundary, decodeOptionalBoundary, type JsonObject } from '../validation/boundaryDecoder';
import type { SessionAgentProfile } from './agentFarmProfiles';
import type { SessionTrigger, SessionTriggerSent } from './sessionTrigger';
import type { AccountChoices } from './agentAccounts';

/** Stable identifier of the built-in orchestration session imported from Pane Chat. */
export const LEGACY_ORCHESTRATION_SESSION_ID = 'legacy-pane-chat';
export const ORCHESTRATION_SESSION_INTERNAL_ID_PREFIX = '__orchestration_session_';
export const ORCHESTRATION_SESSION_STORE_VERSION = 1 as const;

/** How many entries each Session keeps before the oldest are dropped; `retention` in config.json overrides each one. */
export interface SessionRetention {
  /** Activity entries kept per Session. */
  sessionActivity: number;
  /** Inbox items kept per Session. */
  sessionInbox: number;
}
const positiveIntegerSchema = boundary.refine(boundary.number, value => Number.isInteger(value) && value > 0, 'expected a positive integer');
export const DEFAULT_SESSION_RETENTION: SessionRetention = { sessionActivity: 500, sessionInbox: 1000 };

/** The configured retention, with the default for any value that is missing or not a positive integer. */
export function resolveSessionRetention(configured: Partial<SessionRetention> | undefined): SessionRetention {
  const pick = (key: keyof SessionRetention): number =>
    decodeOptionalBoundary(configured?.[key], positiveIntegerSchema) ?? DEFAULT_SESSION_RETENTION[key];
  return { sessionActivity: pick('sessionActivity'), sessionInbox: pick('sessionInbox') };
}

export function isOrchestrationInternalSessionId(sessionId: string): boolean {
  return sessionId === '__pane_chat_session__' || sessionId.startsWith(ORCHESTRATION_SESSION_INTERNAL_ID_PREFIX);
}

/** Default name for a new Session: "New chat", then "New chat 2", "New chat 3", ... */
export function nextOrchestrationSessionName(sessions: readonly { name: string }[]): string {
  const existingNames = new Set(sessions.map(session => session.name.trim().toLocaleLowerCase()));
  if (!existingNames.has('new chat')) return 'New chat';

  let suffix = 2;
  while (existingNames.has(`new chat ${suffix}`)) suffix += 1;
  return `New chat ${suffix}`;
}

export type OrchestrationSessionStatus = 'working' | 'blocked' | 'idle' | 'unknown' | 'unassociated';

export interface OrchestrationLink {
  label: string;
  url: string;
  kind?: 'evidence' | 'output' | 'ticket' | 'pull-request' | 'other';
  provenance?: string;
  addedAt: string;
}

export interface OrchestrationReport {
  summary: string;
  status: 'reported' | 'verified';
  evidence: OrchestrationLink[];
  reportedAt: string;
  provenance: string;
}

export interface OrchestrationAssociation {
  paneId: string;
  /** An empty list means the whole Pane. Tabs share a Pane worktree. */
  panelIds: string[];
  attachedAt: string;
  /** Set for a Pane on another saved machine: that machine's saved profile id and label. */
  machine?: OrchestrationMemberMachine;
  /** A remote Pane's name when it joined; a local Pane's name is read from this computer. */
  name?: string;
  /** The agent tabs a remote Pane had when last read, listed while its computer is away. */
  workerTabs?: string[];
}

export interface OrchestrationMemberMachine {
  id: string;
  label: string;
  /** Added to summaries so another computer can match this host's saved profile to its own. */
  installId?: string;
  /** The Session host's connection, computed when it lists the Session. */
  state?: 'online' | 'unreachable' | 'older-pane';
  stale?: boolean;
}

export function remoteMemberStatus(machine: OrchestrationMemberMachine): string {
  if (machine.state === 'older-pane') return 'needs a Pane update';
  if (machine.state === 'online') return 'online';
  return machine.stale ? 'unreachable (stale)' : 'unreachable';
}

export type OrchestrationActivityKind =
  | 'created'
  | 'updated'
  | 'associated'
  | 'detached'
  | 'working'
  | 'blocked'
  | 'idle'
  | 'unknown'
  /** The Session's own report, or (with a panelId) a worker's `runpane report`. */
  | 'report';

export interface OrchestrationActivity {
  id: string;
  kind: OrchestrationActivityKind;
  message: string;
  at: string;
  source: 'user' | 'agent' | 'system';
  paneId?: string;
  panelId?: string;
}

/** See `OrchestrationSessionRecord.readState`. */
export interface SessionReadState {
  clock: number;
  viewed: number;
  replied: number;
}

export interface SessionSnooze {
  until: string;
  message?: string;
  /** When it was snoozed. */
  at: string;
}

/** A message from Send a message later, which Pane no longer has: the store reads it as a once trigger. */
export interface SessionLaterMessage {
  id: string;
  at: string;
  message: string;
  due?: true;
}

export interface OrchestrationSessionRecord {
  /** Omitted means the native host. 'windows' is a legacy alias for native and is dropped on read. */
  runtime?: 'windows' | 'wsl';
  wslDistribution?: string;
  /** Agent tab id to its short name (`runpane workers`), closed tabs' too, so none is reused. A Pane from before it drops them; they are given again. */
  workerNames?: Record<string, string>;
  /** Created with Sessions: Branches and Workers on, or its orchestrator has run `runpane next` or a card `runpane ask`: while that is on, Pane types events into its tab and gives it the workers guide. A Session moved by `sessionWorkersInExistingEnabled` has no mark (usesWorkersGuide). */
  events?: true;
  /** Durable recovery anchor for an in-place conversation transfer. */
  promotedFrom?: { paneId: string; panelId: string };
  /** Set while the Session moves to or from another machine, and on the source once it moved. */
  move?: SessionMoveMark;
  id: string;
  name: string;
  /** The name is the default one; the Session agent renames it once (see sessionWorkspace.ts). */
  nameIsDefault?: boolean;
  /** Durable UI archive marker. Older records omit this field and read as active. */
  archived?: boolean;
  /** When the Session was archived; Pane deletes its folder the retention period later. Startup sets it for Sessions archived before it existed. */
  archivedAt?: string;
  /** Durable UI pin marker. Older records omit this field and read as unpinned. */
  isPinned?: boolean;
  /** The accounts its orchestrator and workers use where they differ from the computer's defaults (docs/ACCOUNTS.md). Stored. */
  accounts?: AccountChoices;
  /**
   * The to-do this Session belongs to (T-n), written with the record's first write so no list shows
   * it as a Session of its own, even before the to-do stores the Session's id. Older records omit it.
   */
  todoNumber?: number;
  /**
   * Set while the Session is snoozed: it sits under Snoozed until `until` (ISO 8601, one exact
   * moment), when the host wakes it and sends `message`, if any. Waking it early, a question from it
   * or a worker's report ends it for good. Stored.
   */
  snooze?: SessionSnooze;
  /** Messages the host sends the Session's agent once or on a schedule (docs/SESSIONS.md, "Triggers"), a snooze's wake-up message among them. Stored. */
  triggers?: SessionTrigger[];
  /** The last trigger messages that reached the agent, oldest first, so its chat can say where each came from. Stored. */
  triggerSent?: SessionTriggerSent[];
  /** When the Session's own Claude agent checks back by itself (its ScheduleWakeup), while ahead. Computed when read, never stored. */
  checkBack?: { at: string; reason?: string };
  /** The Session Group it belongs to, if any (one at most). Stored. */
  groupId?: string;
  /** Set while the Session's chat and every Pane in it are paused. Computed when read, never stored. */
  paused?: TerminalPausedMark;
  /**
   * True while the Session's own chat is paused and opening the Session may start it, whatever its Panes and
   * the tabs beside it do. Computed when read, never stored. An older host leaves it out: opening starts nothing there.
   */
  chatPaused?: true;
  /** When someone last opened the Session, on the desktop or a phone (its chat Pane's last view). Computed when read, never stored. */
  openedAt?: string;
  /**
   * The profile's plugin changed since the Session's agent last took it (T-63), or, for a Session with
   * a snapshot, any plugin in it differs from the installed one (T-110): Reload profile takes the new
   * one. Computed when read, never stored.
   */
  agentProfileChanged?: true;
  /**
   * The Session's profile is no longer in this computer's Agent Farm (T-83 P3: greenfield 0.1.0 removed
   * most profiles): Reload can't take it, and the person picks a profile again with Switch profile.
   * Computed when read, never stored.
   */
  agentProfileGone?: true;
  /**
   * When the Session's own agent last finished a turn that ended with a message the person can
   * read (full precision). Stored; for display only: `readState` decides unread.
   */
  agentRepliedAt?: string;
  /**
   * The start of the last message the Session's own agent finished, as one line of plain text, and
   * when its turn ended. Stored; absent when Pane can't read that message, when the Session moved
   * to another conversation or agent since, and on older records.
   */
  latestMessage?: { text: string; at: string };
  usageLimits?: SessionUsageLimit[];
  /**
   * The host's order of the Session's last reply and last view, so no clock decides unread
   * (sessionIsUnread). `clock` counts every finished turn of the Session's agent and every view
   * that cleared something; `replied` and `viewed` are the clock values of the last of each.
   * Stored; older records omit it and read as read.
   */
  readState?: SessionReadState;
  /**
   * Where the host last finished reading the Session agent's terminal transcripts for replies
   * (sessionReply.ts): the tab, and per transcript (path and identity, the last 8) the offset.
   * Stored, so a restart or a return to an earlier conversation neither replays an old reply nor
   * misses a new one.
   */
  replyCursors?: { panelId: string; cursors: Array<{ file: string; id: string; offset: number; fresh?: boolean }> };
  /**
   * The Agent Farm profile the Session's agent really starts with (T-171): its `agentProfile`; else
   * what its lead tab starts (a chat tab's saved launch, a terminal's launch command); else the agent
   * on its own (`pane/<agent>`). Undefined for an agent Agent Farm doesn't run. Computed when read, never stored.
   */
  effectiveProfile?: SessionEffectiveProfile;
  /**
   * The record's launch command names another profile than `effectiveProfile`, which nothing starts
   * (T-171: a Session from before `sessions update` refused that). `next` is the command that switches.
   * Computed when read, never stored.
   */
  launchCommandIgnored?: { ref: string; next: string };
  /**
   * The Session's lead runs in a terminal (T-171 PR B). Switch restarts it on another Claude profile in the
   * same conversation, and Reload restarts it on its own; a switch that would start a new conversation is
   * refused. `refused` says why it can't change profile at all (no Agent Farm, a wrapper, a custom resume,
   * WSL). Computed when read, never stored.
   */
  terminalLead?: { refused?: string };
  agent: PaneChatAgent;
  /** Empty uses the selected built-in agent command. */
  launchCommand?: string;
  customResume?: CustomCommandResume | null;
  /**
   * A native conversation of `agent` the Session's tab resumes (`runpane handoff` moving a
   * Session). Saved with the record, so a tab created or repaired at startup still resumes it.
   */
  resume?: string;
  /**
   * The agent's first message in a new conversation, kept until a terminal has sent it
   * so a tab created or repaired before launch still sends it. Dropped once sent.
   */
  openingPrompt?: string;
  /** The model and effort a Session was created with, set by its first chat before its opening prompt (`OrchestrationSessionCreateInput.model`). */
  openingChoices?: { agent: PaneChatAgent; model?: string; effort?: string };
  /** Snapshot of the behavior profile, independent of app defaults. */
  profile?: string;
  instructionMode?: SessionInstructionMode;
  /**
   * The Agent Farm profile the Session's agent runs (T-63): `pane/claude` or `pane/codex` for the agent
   * on its own, or a profile such as `greenfield/orchestrator`, with its plugin's content hash. Sessions
   * from before T-63, and those whose agent keeps a terminal, have none and start the agent directly.
   */
  agentProfile?: SessionAgentProfile;
  /**
   * How the Session started (D-510): through Pane's Agent Farm (a profile, or plain Claude or Codex with
   * Profiles on), or directly. One started through Agent Farm keeps launching and resuming through it
   * after Profiles turns off, so its conversation is still found. Sessions saved before this have none
   * and follow the switch.
   */
  startedThrough?: 'agent-farm' | 'direct';
  /**
   * The Session's Agent Farm snapshot (T-110, Profiles on): a frozen copy of every installed plugin,
   * which its lead and every Agent Farm tab in its Panes read until Reload profile takes a new one.
   * Relative to the Session folder (`.agent-farm/snapshots/<digest>`), so it holds after a move.
   * Sessions created with Profiles off or before T-110 have none.
   */
  agentFarmSnapshot?: string;
  /** Tabs opened during background capture keep its path across Reload, even if they start later. Null until saved. */
  firstAgentFarmSnapshot?: string | null;
  /** Hidden detached Pane session that owns the durable terminal conversation. */
  internalSessionId: string;
  /** Deterministic terminal panel for each supported agent. */
  panelIds: Record<PaneChatAgent, string>;
  goal: string;
  context: string;
  decisions: string[];
  blockers: string[];
  nextAction: string;
  evidence: OrchestrationLink[];
  outputs: OrchestrationLink[];
  associations: OrchestrationAssociation[];
  activity: OrchestrationActivity[];
  report?: OrchestrationReport;
  /** Server generated marker for the report activity used for freshness checks. */
  reportActivityId?: string;
  /** Server time at which the report was accepted, independent of reportedAt. */
  reportAcceptedAt?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface OrchestrationSessionStoreData {
  version: typeof ORCHESTRATION_SESSION_STORE_VERSION;
  selectedSessionId?: string;
  /**
   * The order people arranged Sessions in, oldest first when absent. Sessions it does not name
   * (new ones, or any written by a Pane that predates ordering) follow it by creation time.
   * Optional so the store stays at version 1: an older Pane ignores it and drops it on its next write.
   */
  order?: string[];
  sessions: OrchestrationSessionRecord[];
}

export interface OrchestrationSessionListResult<TSession extends OrchestrationSessionSummary = OrchestrationSessionRecord> {
  sessions: TSession[];
  selectedSessionId?: string;
}

/**
 * The fields a summary list leaves out (T-127): the activity log and the profile are most of a
 * record's size, and a list row, the All machines feed and a host switch read neither.
 */
export const ORCHESTRATION_SESSION_DETAIL_FIELDS = ['activity', 'profile'] as const;

/** A Session as a summary list sends it; read the full record with `orchestration-sessions:get`. */
export type OrchestrationSessionSummary = Omit<OrchestrationSessionRecord, typeof ORCHESTRATION_SESSION_DETAIL_FIELDS[number]>;

/**
 * What `orchestration-sessions:list`, `:select` and `:reorder` take last. `summary` asks for
 * summary records; a host older than T-127 ignores it and sends full ones, which still read as summaries.
 */
export interface OrchestrationSessionListOptions {
  summary?: boolean;
}

/** The options a list reader sends when summaries are all it needs. */
export const SESSION_LIST_SUMMARY = { summary: true } as const satisfies OrchestrationSessionListOptions;

export interface OrchestrationSessionView<TSession = unknown> {
  session: OrchestrationSessionRecord;
  internalSession: TSession;
  panel: ToolPanel;
  agent: PaneChatAgent;
  cwd: string;
  guidePath: string;
  started: boolean;
}

/**
 * Everything a desktop needs to show a Session, in one call (T-87): what `get`,
 * `panels:list`, `panels:get-layout` and `chat-tab:get` returned one after another.
 *
 * - `orchestration-sessions:peek` (the sidebar cursor passing over a Session) only reads:
 *   it saves nothing, creates nothing and starts no agent. `view` is null when the
 *   Session's tab has not been created yet; opening it creates it.
 * - `orchestration-sessions:open` (the cursor settled, Enter, a click) is `get` plus the
 *   rest, starts the chat's agent as `chat-tab:get` does, and with `select` saves the
 *   selection and returns the list `select` returns.
 */
export interface OrchestrationSessionOpenResult<TSession = unknown> {
  view: OrchestrationSessionView<TSession> | null;
  /** The Session's tabs, as `panels:list` returns them for this client. */
  panels: ToolPanel[];
  /** The host's last-used tab layout, as `panels:get-layout` returns it. */
  layout: SessionPanelLayout | null;
  /** The agent's chat with its newest messages, when the agent tab is a chat. */
  chat?: ChatTabView;
  /**
   * With a chat agent, `open` only: whether this open started it. False when the open said
   * `resume: false` and main kept the chat paused; its view's status says nothing about that.
   */
  chatStarted?: boolean;
  /** With `select`: the Session list after saving the selection. */
  list?: OrchestrationSessionListResult<OrchestrationSessionSummary>;
}

export interface OrchestrationSessionOpenOptions {
  /** Save this Session as the selected one, as `select` does. */
  select?: boolean;
  /** False when the sidebar cursor settled by itself: a paused chat stays paused (Enter or a click resumes it). */
  resume?: boolean;
}

export interface OrchestrationGitSummary {
  state: string;
  ahead?: number;
  behind?: number;
  hasUncommittedChanges?: boolean;
  hasUntrackedFiles?: boolean;
  prNumber?: number;
  prUrl?: string;
  prTitle?: string;
  prState?: string;
}

export interface OrchestrationPanelOverview {
  panelId: string;
  title: string;
  /** The tab's panel type; absent on a missing panel. */
  type?: ToolPanelType;
  agentType?: PaneChatAgent;
  state: AgentState;
  initialized: boolean;
  lastActivityAt?: string;
  missing?: boolean;
  /** This panel's latest `runpane report`. */
  report?: OrchestrationPanelReport;
  progress?: string;
  /** The tab in another Pane whose work was handed to this one. */
  replacesPanelId?: string;
  /** What this agent tab is doing, for `runpane workers`; only in `runpane:panes:overview`, and absent on a tab with no agent. */
  worker?: WorkerStatus;
}

export const WORKER_STATES = ['starting', 'busy', 'idle', 'waiting', 'usage-limit', 'exited', 'done', 'unknown'] as const;
export type WorkerState = typeof WORKER_STATES[number];

/** What an agent tab is doing. `since`: when Pane last saw the state change, absent when it didn't. */
export interface WorkerStatus {
  state: WorkerState;
  since?: string;
  /** Why, in a few words: the vendor's usage-limit notice, or how the agent ended. */
  detail?: string;
}

/** One worker of a Session, as `runpane workers` lists it. */
export interface SessionWorker {
  name: string;
  state: WorkerState;
  since: string | null;
  detail?: string;
  agent?: string;
  branch?: string;
  pr?: { number: number; url?: string; state?: string };
  /** The computer it runs on, when not this one. */
  machine?: string;
  paneId: string;
  panelId: string;
}

export interface SessionWorkers {
  session: { id: string; name: string };
  workers: SessionWorker[];
  /** Panes on other computers that could not be read, each as a sentence. */
  problems: string[];
}

/**
 * A panel's report as the overview returns it. `data` is the summary parsed as
 * given when it is a complete JSON object; a plain-text, array, scalar, invalid,
 * truncated, or more than 64 levels deep summary has no `data`.
 */
export interface OrchestrationPanelReport extends TerminalAgentReport {
  data?: JsonObject;
}

export interface OrchestrationPaneOverview {
  paneId: string;
  name: string;
  worktreePath?: string;
  branch?: string;
  archived: boolean;
  missing: boolean;
  panels: OrchestrationPanelOverview[];
  git?: OrchestrationGitSummary;
  /** The newest `runpane report` among the Pane's panels, with the panel that sent it. */
  report?: TerminalAgentReport & { panelId: string };
  /**
   * Set for a Pane on another saved machine. `unreachable`: that machine did not answer, so the
   * rest of the row is what was known when it joined. `older-pane`: its Pane predates remote
   * members, so its reports don't reach this computer until it is updated.
   */
  machine?: OrchestrationMemberMachine & { state: 'online' | 'unreachable' | 'older-pane'; reason?: string };
  /** The Pane's pull request as the host's PR watch last read it. Absent with none watched, or from an older Pane. */
  pr?: OrchestrationPanePr;
}

/** Where a pull request's checks stand. */
export type OrchestrationPrChecks = 'passed' | 'failed' | 'pending';

/** What the live board needs of a Pane's pull request, from the reads the PR watch already makes. */
export interface OrchestrationPanePr {
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  /** Absent until the watch has read them. */
  checks?: OrchestrationPrChecks;
  openedAt?: string;
  /** When it merged or closed. */
  endedAt?: string;
}

/** The steps of a piece of work on the live board, in order. */
export const SESSION_BOARD_STEPS = ['plan', 'build', 'test', 'review', 'merge'] as const;
export type SessionBoardStep = typeof SESSION_BOARD_STEPS[number];

/**
 * What an orchestrator wrote in its Session folder's `.agent/status.json`, as the host decoded it
 * for the live board: plain text, and links whose scheme is http, https, file or pane only.
 */
export interface SessionStatusFile {
  items: Array<{ name: string; paneId?: string; pr?: number; step?: SessionBoardStep; state?: 'now' | 'need' | 'blocked' | 'failed' | 'done'; next?: string }>;
  done: Array<{ label: string; link?: string; detail?: string }>;
  decisions: Array<{ id?: string; item?: string; answer: string; by?: string; when?: string }>;
  /** Its sources, then its links. */
  pages: Array<{ label: string; link: string; note?: string; group?: string }>;
}

export interface OrchestrationSessionOverview {
  session: OrchestrationSessionRecord;
  status: OrchestrationSessionStatus;
  panes: OrchestrationPaneOverview[];
  activity: OrchestrationActivity[];
  report?: OrchestrationReport & { freshness: 'current' | 'stale' };
  refreshedAt: string;
  /** With chat tabs on, why this Session's orchestrator runs in a terminal instead of a chat. */
  terminalReason?: string;
  /** When the person last opened the Session before this visit, on any device. Absent on a first visit, or from an older Pane. */
  previousOpenedAt?: string;
  /** Absent when the Session folder holds no readable status file, or from an older Pane. */
  statusFile?: SessionStatusFile;
}

/** `orchestration-sessions:runtimes`: where a new Session can run on a machine, and how its first message gets there. */
export interface SessionRuntimes {
  /** The WSL distributions a Session can run in; none outside Windows. */
  distributions: string[];
  /** A terminal agent takes an opening prompt on its launch line (a POSIX shell, or WSL); PowerShell and cmd don't. Absent from Pane before T-63. */
  promptAtLaunch?: boolean;
  /** Chat tabs are on there, so a Session that can run in one opens in a chat. Absent from Pane before T-63. */
  chatTabs?: boolean;
  /**
   * The model and effort each chat agent offers, by agent id, as its newest chat tab there last showed
   * them; an agent that has not run a chat has none. Present only where Session create takes `model`
   * and `effort`.
   */
  chatChoices?: Partial<Record<string, SessionAgentChoices>>;
  /** Session create takes `accounts`. An older Pane would drop them and start on its default. */
  accountChoice?: boolean;
}

/** One agent's Model and Effort settings, as its chat's settings show them. */
export interface SessionAgentChoices {
  model?: AgentChatConfigOption;
  effort?: AgentChatConfigOption;
}

export interface OrchestrationSessionCreateInput {
  /** Omit for the native host. 'windows' is accepted as a legacy alias for native. */
  runtime?: 'windows' | 'wsl';
  wslDistribution?: string;
  name: string;
  /** The person left the name blank; the Session agent names the Session once it understands the work. */
  nameFromFirstMessage?: boolean;
  isPinned?: boolean;
  /** The Session Group it starts in (the window's chosen group), so its agent reads the group's instructions from its first start. */
  groupId?: string;
  /** The to-do (T-n) this Session is created for; see `OrchestrationSessionRecord.todoNumber`. */
  todoNumber?: number;
  /** The accounts it starts on in place of the computer's defaults; `SessionRuntimes.accountChoice` says the computer takes them. */
  accounts?: AccountChoices;
  agent?: PaneChatAgent;
  launchCommand?: string;
  customResume?: CustomCommandResume | null;
  /**
   * An Agent Farm profile (`plugin/profile[:variant]`) for the Session's agent, which then runs the
   * profile's harness. Omitted: the agent on its own (`pane/<agent>`), or the launch command's profile.
   */
  agentProfile?: string;
  /**
   * The model and effort the Session's chat starts on, a choice's value or its shown name
   * (`SessionRuntimes.chatChoices` lists them). Only for an agent on its own: a profile brings its own.
   * A Session that starts in a terminal takes `model` alone, as a choice's value, on its launch command.
   */
  model?: string;
  effort?: string;
  /**
   * A native session id of `agent` to resume: the Session's agent tab resumes that conversation
   * when it first opens, instead of starting a new one. `runpane handoff` uses it to move a Session.
   */
  resume?: string;
  /**
   * Sent once as the agent's first message; must begin with `PANE_ONE_TIME_PROMPT_OPENING`.
   * The desktop's Pane Chat offer uses it; it is not part of the runpane contract.
   */
  openingPrompt?: string;
  profile?: string;
  instructionMode?: SessionInstructionMode;
  goal?: string;
  context?: string;
  decisions?: string[];
  blockers?: string[];
  nextAction?: string;
  evidence?: OrchestrationLink[];
  outputs?: OrchestrationLink[];
}

export interface OrchestrationSessionUpdateInput {
  name?: string;
  archived?: boolean;
  isPinned?: boolean;
  accounts?: AccountChoices;
  agent?: PaneChatAgent;
  launchCommand?: string;
  customResume?: CustomCommandResume | null;
  profile?: string;
  instructionMode?: SessionInstructionMode;
  goal?: string;
  context?: string;
  decisions?: string[];
  blockers?: string[];
  nextAction?: string;
  evidence?: OrchestrationLink[];
  outputs?: OrchestrationLink[];
  report?: OrchestrationReport | null;
  expectedRevision?: number;
  source?: OrchestrationActivity['source'];
}

/** A Pane archiving its Session would take along; `blocked` is why a plain archive keeps it open. */
export interface OrchestrationSessionArchivePane {
  paneId: string;
  name: string;
  blocked?: RunpanePaneArchiveBlockCode;
}

/** `orchestration-sessions:archive-preview`: the Panes archiving the Session would take, unsafe ones flagged. Changes nothing. */
export interface OrchestrationSessionArchivePreview {
  sessionId: string;
  panes: OrchestrationSessionArchivePane[];
}

/**
 * `orchestration-sessions:archive`: the Panes the person approved in the archive dialog.
 * `archivePaneIds` were safe in the preview and are checked again, so one that became unsafe stays
 * open; `forcePaneIds` were shown as unsafe and archived anyway. Every other Pane stays open.
 */
export interface OrchestrationSessionArchiveSelection {
  archivePaneIds: string[];
  forcePaneIds: string[];
}

/** What archiving a Session did with each Pane it considered. */
export interface OrchestrationSessionArchivedPanes {
  archivedPaneIds: string[];
  keptPanes: Array<{ paneId: string; name: string; code: RunpanePaneArchiveBlockCode }>;
  failedPanes: Array<{ paneId: string; name: string; error: string }>;
}

export interface OrchestrationSessionArchiveResult extends OrchestrationSessionArchivedPanes {
  session: OrchestrationSessionRecord;
}

export interface SessionUsageLimit {
  agent: PaneChatAgent;
  panelId: string;
  detectedAt: number;
  resetAt?: number;
  /** Only an interrupted lead can request a handoff. */
  pending?: boolean;
  /** Text alone needs confirmation even in automatic mode. */
  advisory?: boolean;
  /** The profile to restore, and the one that took over. */
  previous?: string;
  fallback?: string;
}

export interface OrchestrationSessionSelector {
  sessionId?: string;
  name?: string;
}

export interface RemoteDetachTarget {
  paneId: string;
  machineId: string;
  attachedAt: string;
}

export interface OrchestrationAssociationInput {
  paneId: string;
  panelIds?: string[];
}

/**
 * A Session's live activity, decided on the host that runs its agents (sessionActivity.ts):
 * `working` while its orchestrator or one of its Panes is really mid-turn, else `idle`.
 * Sent as `orchestration-sessions:activity` and read as a baseline with
 * `orchestration-sessions:activity-list`. A host without them reads as idle.
 */
export interface SessionActivity {
  sessionId: string;
  state: 'working' | 'idle';
  /** Panes of the Session with a tab working, for the "N working" label. */
  workingPanes: number;
}

/** Where a Session's `effectiveProfile` comes from (T-171). */
export interface SessionEffectiveProfile {
  ref: string;
  source: 'agentProfile' | 'lead-tab' | 'agent';
}

/** What Switch profile did (T-63), for the Undo toast and the divider. */
export interface OrchestrationSessionProfileSwitch {
  session: OrchestrationSessionRecord;
  /** The agent and profile the Session ran before; Undo switches back to them. No ref: the agent on its own, from before T-63. */
  previous: { agent: PaneChatAgent; ref?: string };
  /** `kept`: the same conversation goes on; `new-conversation`: a new one, given the transcript; `current`: nothing changed. */
  effect: 'current' | 'kept' | 'new-conversation';
  /** `now`: the agent restarts on the profile at once; `after-turn`: once it finishes the reply it is in (T-171). */
  applied: 'now' | 'after-turn';
}

/**
 * A Switch profile from the CLI or an agent (T-171, `runpane sessions switch-profile`). The host reads
 * what the switch does itself, and starts a new conversation only with `newConversation`, the CLI's
 * stand-in for the menu's confirm sheet. `expectedRevision` refuses a switch of a Session that changed.
 */
export interface OrchestrationSessionProfileSwitchCommand {
  ref: string;
  agent?: PaneChatAgent;
  newConversation?: boolean;
  expectedRevision?: number;
}

/** What Reload profile did (T-171): `snapshot-only` for a terminal lead, which keeps running and only tabs opened later take the new snapshot. */
export interface OrchestrationSessionProfileReload {
  session: OrchestrationSessionRecord;
  applied: 'now' | 'after-turn' | 'snapshot-only';
}

/**
 * A Switch profile request (T-63). `expect` is what the person saw and agreed to: the Session's agent
 * and profile when they chose, and what the switch does to its conversation (a new conversation is
 * confirmed first). The host refuses the switch when either no longer holds, so a stale menu asks again.
 */
export interface OrchestrationSessionProfileSwitchRequest {
  ref: string;
  /** The agent `ref` runs, for a profile variant the host can't tell on its own (Undo passes the previous agent). */
  agent?: PaneChatAgent;
  expect: { agent: PaneChatAgent; ref?: string; effect: 'kept' | 'new-conversation' };
}

/**
 * What the person saw when they chose Reload profile: the Session's agent and profile. The host refuses
 * the reload when either changed. A reload always keeps the conversation, so it states no effect.
 */
export interface OrchestrationSessionProfileReloadRequest {
  expect: { agent: PaneChatAgent; ref?: string };
}
