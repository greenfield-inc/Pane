import type { PaneCloudAsk } from './paneCloud';
import type { ReadOnlyMark } from './accessLevel';
import type { JsonObject, JsonValue } from '../validation/boundaryDecoder';
import type { AccountAction } from './agentAccounts';
import type { TodoAction, TodoCreateInput } from './todos';
import type { NotifyRemoteCommand } from './notify';
import type { OrchestrationSessionCreateInput, OrchestrationSessionProfileReloadRequest, OrchestrationSessionProfileSwitchRequest } from './orchestrationSession';
import type { SessionTriggerInput } from './sessionTrigger';
import type { PanePermissionResponse } from './permissions';

/**
 * The renderer's way to read from, hear from and act on any machine the desktop knows: this
 * computer and every saved machine. Main keeps one connection per saved machine.
 */

/** The machine id of this computer; every other machine's id is its saved profile id. */
export const LOCAL_MACHINE_ID = 'local';

export interface MachineState {
  /** `LOCAL_MACHINE_ID`, or the saved profile id. */
  id: string;
  /** "This computer", or the saved profile's label. */
  label: string;
  kind: 'local' | 'remote';
  /** `connecting` until a saved machine first answers; `offline` once it stops answering. */
  status: 'online' | 'connecting' | 'offline';
  /** When it went offline (ISO 8601); null unless `status` is `offline`. */
  offlineSince: string | null;
  /**
   * When a saved machine last sent an event or heartbeat, by this computer's clock (ISO 8601): how
   * long it has been offline is measured from here. Set when it goes offline; absent while it is
   * online, for one that has not answered since Pane opened (nothing is kept across a restart), and
   * when this computer was not listening before the outage (it was asleep): then `offlineSince` starts the count.
   */
  lastHeardAt?: string;
  /** When a saved machine last came online (ISO 8601); absent unless `status` is `online`. */
  onlineSince?: string;
  /** The machine's install id ("Show cards on" names it by this): this computer's own, or a saved machine's from its last connection. Absent until it answers, and from releases before it. */
  installId?: string;
  /** The route a saved computer's connection is on (`ComputerRoute.id`): the dot on its pill. */
  routeId?: string;
  /** Whether the machine's Pane sends its Session members' reports; absent until it first answers. */
  workspaceEntries?: boolean;
  /**
   * Whether the machine lets this computer change its Sessions' profiles, as it said when it last
   * connected: false when it doesn't know this computer as its owner's; absent before it first
   * answers and from an older Pane, which lets no other computer.
   */
  profileChanges?: boolean;
  /** With `profileChanges` false: it knows the person's Tailscale login, but a computer saved there is turned off. */
  profileChangesLoginOff?: boolean;
  /** "read" when this computer only watches the machine (its saved token says so); absent for full access. */
  access?: ReadOnlyMark;
  /**
   * True when the saved machine is the person's own (D-500): its "This is my computer" switch is on,
   * or, with the switch never set, its Tailscale owner is this computer's Tailscale login. Only these
   * machines are mirrored. Absent for this computer and for every other machine.
   */
  mine?: true;
}

/** A saved machine's round trip: `ms` null when it did not answer; `routeId` the route it was measured over (`ComputerRoute.id`). */
export interface MachineLatency {
  ms: number | null;
  routeId: string | null;
}

/** The reads `machines:read` serves; each takes the arguments the same channel takes today. */
export const MACHINE_READ_CHANNELS = [
  'sessions:get-all-with-projects',
  'orchestration-sessions:list',
  'orchestration-sessions:runtimes',
  // The Agent Farm profiles a Session can start with there (T-63).
  'chat-tab:profiles',
  'permission:getPending',
  'notify:remote-snapshot',
  // To-dos (D-409): another machine's to-dos, for the To-dos list.
  'todos:snapshot',
  'todos:detail',
  'autopilot:read-doc',
  'autopilot:doc-preview',
  'notify:summary-page',
  // The original of an image an approval's page shows shrunk to send (D-680).
  'notify:page-image',
  // A picture sent with a comment on an approval; nothing on the host changes.
  'notify:comment-image',
  // Another local page a link in an approval's page names; nothing on the host changes.
  'notify:linked-page',
  'panels:agent-statuses',
  'orchestration-sessions:activity-list',
  // Host snapshots (T-116): the owner's other machines keep each chat Session ready ahead of opening.
  'orchestration-sessions:snapshots',
  // A trigger's next runs and time zone there; it changes nothing.
  'orchestration-sessions:preview-schedule',
  // One Session's view, tabs, layout and newest 200 messages, read-only (T-87): the arrow keys show a
  // Session the mirror lacks, and fill a mirrored one's full window behind its first paint (T-116 PR 6).
  'orchestration-sessions:peek',
  // A chat's earlier messages, read only (D-19): "Earlier messages" on another machine's shown chat.
  'chat-tab:history',
  'projects:get-all',
  'projects:list-branches',
  'projects:detect-branch',
  'remote:pwa-affordances',
  // Machine health (Resources): the snapshot, inventory, finished Panes, relief offer, cleanup history and other apps.
  'resource-monitor:machine-health',
  'resource-monitor:machine-inventory',
  'resource-monitor:machine-finished-panes',
  'resource-monitor:machine-relief',
  'resource-monitor:machine-cleanup-history',
  'resource-monitor:machine-apps',
  // The owner's Claude and ChatGPT accounts there, and what is left of each, for New Session. It refuses a teammate.
  'accounts:list',
  'accounts:status',
  // The same with who each is signed in as, for Settings > Accounts. That computer answers only its owner's own computers.
  'accounts:own:list',
  'accounts:own:status',
  // Usage & Limits: one machine's usage report, accounts and provider limits.
  'usage:get-report',
] as const;
export type MachineReadChannel = typeof MACHINE_READ_CHANNELS[number];

/**
 * Reads that copy a chat's content ahead of opening it (T-116 PR 6), or name the person's accounts: served only from
 * the person's own machines (`MachineState.mine`), as the mirror is. A teammate's machine is refused before anything is sent.
 */
export const OWNER_ONLY_MACHINE_READS: ReadonlySet<string> = new Set<MachineReadChannel>(['orchestration-sessions:peek', 'chat-tab:history', 'accounts:own:list', 'accounts:own:status']);

/** The events forwarded on `machines:event`: lists, statuses, permissions, Notify and settings, never terminal output. */
export const MACHINE_EVENT_CHANNELS = [
  'session:created',
  'session:updated',
  'session:deleted',
  'sessions:loaded',
  'panel:created',
  'panel:updated',
  'panel:deleted',
  'panel:agentStatus',
  'panel:activityStatus',
  'orchestration-sessions:changed',
  'orchestration-sessions:activity',
  // A chat Session's host snapshot changed: `{ sessionId, revision }`, at most once a second per Session.
  'session-snapshot:changed',
  'project:updated',
  'project:list-changed',
  'permission:request',
  'permission:resolved',
  'notify:shared-changed',
  'remote:settings-changed',
  // Its Session Groups changed, so this desktop syncs them again.
  'session-groups:changed',
  // A profile changed there (a save, or one that arrived), so this desktop syncs again (T-63 PR 6).
  'profiles:changed',
  'workspace:entry',
  // Its Claude and ChatGPT accounts changed; carries nothing.
  'accounts:changed',
  'resource-monitor:machine-health-changed',
  'resource-monitor:machine-inventory-changed',
] as const;
export type MachineEventChannel = typeof MACHINE_EVENT_CHANNELS[number];

/** A Pane (`sessions:*` row) or a Session (orchestration Session) on one machine. */
export interface MachineItemRef {
  kind: 'pane' | 'session';
  id: string;
}

/** The only actions `machines:run` performs on a named machine. Anything else is refused. */
export type MachineCommand =
  | { type: 'notify'; command: NotifyRemoteCommand }
  | { type: 'answer-permission'; requestId: string; response: PanePermissionResponse }
  | { type: 'pin'; target: MachineItemRef; pinned: boolean }
  /** `checked`: the person read what archiving this Pane would delete for good (`ARCHIVE_WOULD_LOSE_WORK`). */
  | { type: 'archive'; target: MachineItemRef; checked?: boolean }
  /** Pause stops every tab of the Pane, or the Session's chat and Panes; resume restarts them. */
  | { type: 'pause' | 'resume'; target: MachineItemRef }
  | { type: 'rename'; target: MachineItemRef; name: string }
  /** `request` is the `CreateSessionRequest` that `sessions:create` takes. */
  | { type: 'create-pane'; request: object }
  | { type: 'create-session'; input: OrchestrationSessionCreateInput }
  /** What switching a Session's terminal agent tabs to chat would do, then doing it to the confirmed `panelIds`. */
  | { type: 'preview-switch-to-chat'; sessionId: string }
  | { type: 'switch-to-chat'; sessionId: string; panelIds: string[] }
  /** Switch and Reload profile, as the person chose them; another machine takes them only with `MachineState.profileChanges`. */
  | { type: 'switch-profile'; sessionId: string; request: OrchestrationSessionProfileSwitchRequest }
  | { type: 'reload-profile'; sessionId: string; request: OrchestrationSessionProfileReloadRequest }
  /** Sends `input` to an agent tab as the person's message (`runpane panels submit`); Move to machine… uses it. */
  | { type: 'submit-to-agent'; panelId: string; input: string }
  /** The Move dialog's calls on the machine the Session lives on (`SESSION_MOVE_CHANNELS`). */
  | { type: 'move-session'; channel: string; request: JsonObject }
  /** Snooze and triggers on a Session there: the same calls the Session's own menu makes (`SESSION_TIMER_ACTIONS`). */
  | ({ type: 'session-timer'; sessionId: string } & SessionTimerCall)
  /** Moves a Session into a Session Group (out of any other), or out of all with null. */
  | { type: 'group-session'; sessionId: string; groupId: string | null; /** The questions the person said yes to: what it starts saving to Pane Cloud. */ yes?: PaneCloudAsk[] }
  /** Deletes what `organization` has of a Session that isn't saved to it any more. */
  | { type: 'delete-saved'; sessionId: string; organization: string }
  /** One call of the chunked file copy (`uploadToHost`) to that machine: a file attached to a reply to one of its approvals. */
  | { type: 'upload'; channel: MachineUploadChannel; args: JsonValue[] }
  /** Machine health on that machine, through its own engine and protections. */
  | { type: 'machine-health'; action: MachineHealthAction; request: object }
  /** To-dos (D-409): the person's action on that machine's to-do (Stop, Resume, Start anyway…), or a new to-do there. */
  | { type: 'todo-act'; action: TodoAction }
  | { type: 'todo-create'; input: TodoCreateInput }
  /** Settings › Accounts on one of the person's own machines (`accounts:own:<action>` there); any other is refused before anything is sent. */
  | { type: 'account'; action: AccountAction; request: JsonObject };

/** What All machines can do to a Session's snooze and triggers on another machine; each is `orchestration-sessions:<action>` there. */
export const SESSION_TIMER_ACTIONS = ['snooze', 'wake', 'save-trigger', 'delete-trigger', 'run-trigger', 'see-trigger'] as const;
export type SessionTimerAction = typeof SESSION_TIMER_ACTIONS[number];
/** One snooze or trigger call, each action with its own request. */
export type SessionTimerCall =
  | { action: 'snooze'; request: { until: number; message?: string } }
  | { action: 'wake'; request: Record<string, never> }
  | { action: 'save-trigger'; request: SessionTriggerInput & { id?: string } }
  | { action: 'delete-trigger' | 'run-trigger' | 'see-trigger'; request: { id: string } };

/** The calls `uploadToHost` makes, which `machines:run` carries to another machine for a reply's attachments. */
export const MACHINE_UPLOAD_CHANNELS = ['terminal:upload-start', 'terminal:upload-chunk', 'terminal:upload-commit', 'terminal:upload-cancel', 'terminal:paste-file'] as const;
export type MachineUploadChannel = typeof MACHINE_UPLOAD_CHANNELS[number];

/** What Resources and its cards can ask another machine to do, each through that machine's own checks. */
export const MACHINE_HEALTH_ACTIONS = ['cleanup', 'pause-idle', 'archive-finished', 'stop-processes', 'restart-process', 'ignore-leak', 'stop-app'] as const;
export type MachineHealthAction = typeof MACHINE_HEALTH_ACTIONS[number];

/** A read's or command's answer, exactly as the machine gave it, tagged with that machine. */
export interface MachineResult {
  machineId: string;
  data: unknown;
}

/** What `machines:event` carries. */
export type MachineConnectionsEvent =
  /** One machine's event, as its own channel would deliver it. */
  | { type: 'event'; machineId: string; channel: MachineEventChannel; args: unknown[] }
  /** The machine (re)connected and sends no replay: read its lists again. */
  | { type: 'resync'; machineId: string }
  /** A machine was added, removed, or went online or offline. */
  | { type: 'machines'; machines: MachineState[] };
