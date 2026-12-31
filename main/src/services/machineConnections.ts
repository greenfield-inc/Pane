import type { WebSocket } from 'ws';
import { MACHINE_HEALTH_ARCHIVE_FINISHED_CHANNEL, MACHINE_HEALTH_CLEANUP_CHANNEL, MACHINE_HEALTH_IGNORE_LEAK_CHANNEL, MACHINE_HEALTH_PAUSE_IDLE_CHANNEL, MACHINE_HEALTH_RESTART_PROCESS_CHANNEL, MACHINE_HEALTH_STOP_APP_CHANNEL, MACHINE_HEALTH_STOP_PROCESSES_CHANNEL } from '../../../shared/types/machineHealth';
import os from 'os';
import { RemotePaneClient, type RemotePaneClientController } from '../daemon/client/remotePaneClient';
import { decodeComputerRoutesReport, isOwnComputer, isWatchedComputer, routeProfile, routesReachableHere, usableRoutes, type RemoteComputer } from '../../../shared/types/remoteComputers';
import type { ConfigManager } from './configManager';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import { READ_ONLY_ACCESS_CODE } from '../../../shared/types/accessLevel';
import { READ_ONLY_HOST_ANSWERS } from '../../../shared/remoteClient/readOnlyHost';
import { PaneError, reasonOf } from '../../../shared/paneError';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import type { PaneEventArgument } from '../core/eventSink';
import type { RemotePaneConnectionProfile, RemotePaneConnectionStatus } from '../../../shared/types/remoteDaemon';
import { WORKER_STATES, type OrchestrationPanelOverview } from '../../../shared/types/orchestrationSession';
import { configuredAgentSchema } from '../../../shared/agents';
import { SESSION_GROUP_CHANNELS } from '../../../shared/types/sessionGroups';
import { ACCOUNT_ACTIONS } from '../../../shared/types/agentAccounts';
import { SESSION_MOVE_CHANNELS } from '../../../shared/types/sessionMove';
import { agentReportFields } from './workspaceJournalSchema';
import type { RemoteMachineAccess } from './orchestrationSessionManager';
import type { DaemonHostServices } from '../ipc/types';
import { RemoteMemberEvents } from './remoteMemberEvents';
import { readingMachines } from '../daemon/readingMachines';
import { personPresence, type ToldComputer } from '../daemon/personPresence';
import { PERSON_ACTIVE_CHANNEL } from '../../../shared/remoteClient/readChannels';
import { withTimeoutFallback } from '../utils/withTimeout';
import { STALE_STREAM_TIMEOUT_MS } from '../../../shared/remoteClient/recoveryCycle';
import {
  LOCAL_MACHINE_ID,
  MACHINE_EVENT_CHANNELS,
  MACHINE_HEALTH_ACTIONS,
  MACHINE_READ_CHANNELS,
  MACHINE_UPLOAD_CHANNELS,
  SESSION_TIMER_ACTIONS,
  OWNER_ONLY_MACHINE_READS,
  type MachineHealthAction,
  type MachineConnectionsEvent,
  type MachineEventChannel,
  type MachineLatency,
  type MachineResult,
  type MachineState,
} from '../../../shared/types/machineConnections';

/** A client gives up after its reconnect budget; a saved machine may sleep for hours, so try again this often. */
const RETRY_AFTER_GIVE_UP_MS = 60_000;
/**
 * A saved relay computer that has not answered once since Pane opened is probably gone, not asleep:
 * after this long it is retried about once a minute instead of every 5 s. It still reconnects at
 * once when it reaches this computer first, or on Retry.
 */
const UNANSWERED_SLOW_AFTER_MS = 2 * 60_000;
/** A computer the side check proved is checked again after this long. */
const SIDE_CHECK_AGAIN_MS = 24 * 60 * 60 * 1000;
/** After a side check that proved nothing, the next waits this long, doubling up to an hour. */
const SIDE_CHECK_BACKOFF_MS = 60_000;
const SIDE_CHECK_BACKOFF_MAX_MS = 60 * 60 * 1000;
/**
 * A stream is called dead 12 s after its last heartbeat. A machine last heard longer ago than this
 * when it is called offline was not being listened to: this computer was asleep or its stream was
 * closed, so that silence says nothing about the machine.
 */
const LAST_HEARD_COUNTS_WITHIN_MS = STALE_STREAM_TIMEOUT_MS + 18_000;

/** How long `stop` waits for commands still on their way to other computers. */
const FINISH_SENDING_MS = 2_000;

type RemoteClientOptions = NonNullable<ConstructorParameters<typeof RemotePaneClient>[1]>;
export type MachineClient = Pick<RemotePaneClient, 'connect' | 'disconnect' | 'retryNow' | 'invoke' | 'suspend' | 'resume' | 'openPortStream' | 'openScreenStream' | 'measureLatency' | 'lastHeardAt' | 'profile'>;
export type CreateMachineClient = (profile: RemotePaneConnectionProfile, options: RemoteClientOptions) => MachineClient;

export interface MachineConnectionsDeps {
  configManager: Pick<ConfigManager, 'getConfig' | 'on' | 'off'>;
  /** Runs a command on this computer, as its own command registry does. */
  invokeLocal: (channel: string, args: PaneCommandValue[]) => Promise<PaneCommandValue>;
  createClient?: CreateMachineClient;
  /** Readies a route before it is dialed, and saves what a computer reports about itself; the remote client controller's. */
  routes?: Pick<RemotePaneClientController, 'prepareRoute' | 'saveRoutesReport'>;
  /**
   * Marks a saved computer as the person's own when its Tailscale owner is this computer's login (D-500).
   * Checked on each connect over a Tailscale route, where Tailscale itself names the peer.
   */
  ownership?: {
    /** Whether the named Tailscale machine's owner is this computer's login; undefined when Tailscale here can't say. */
    check(tailnet: { name: string; domain: string }): Promise<boolean | undefined>;
    /** Saves the result as the computer's `mine` mark, bound to the relay key of the machine it was proved for. */
    save(computerId: string, mine: boolean, relay?: RelayKey | null): Promise<void>;
    /**
     * The side check: one short owner-authenticated read over the named Tailscale machine, through
     * this computer's Tailscale, for the relay key it holds. Null when it has none; undefined when it
     * can't be reached.
     */
    relayKey?(tailnet: { name: string; domain: string }, secret: string): Promise<RelayKey | null | undefined>;
  };
}

/** A relay key: the id and fingerprint a Same network or relay route is pinned to. */
type RelayKey = { computerId: string; fingerprint: string };

/** What a machine said about itself when it connected. */
type HostFacts = Pick<NonNullable<Parameters<NonNullable<RemoteClientOptions['onConnectionStateChange']>>[2]>, 'hostMachineId' | 'hostWorkspaceEntries' | 'hostProfileChanges' | 'hostProfileChangesLoginOff'>;

interface RemoteMachine {
  key: string;
  profile: RemotePaneConnectionProfile;
  client: MachineClient;
  state: MachineState;
  retryTimer: NodeJS.Timeout | null;
  lastArrivalRetry?: number;
}

/** A host channel and its arguments, for one allowed command. */
interface Invocation {
  channel: string;
  args: PaneCommandValue[];
}

const readChannels = new Set<string>(MACHINE_READ_CHANNELS);
const MACHINE_HEALTH_ACTION_CHANNELS = {
  cleanup: MACHINE_HEALTH_CLEANUP_CHANNEL,
  'pause-idle': MACHINE_HEALTH_PAUSE_IDLE_CHANNEL,
  'archive-finished': MACHINE_HEALTH_ARCHIVE_FINISHED_CHANNEL,
  'stop-processes': MACHINE_HEALTH_STOP_PROCESSES_CHANNEL,
  'restart-process': MACHINE_HEALTH_RESTART_PROCESS_CHANNEL,
  'ignore-leak': MACHINE_HEALTH_IGNORE_LEAK_CHANNEL,
  'stop-app': MACHINE_HEALTH_STOP_APP_CHANNEL,
} as const satisfies Record<MachineHealthAction, string>;
const eventChannels = new Set<string>(MACHINE_EVENT_CHANNELS);
/** A shown chat's events: its messages as they change, and its view (status, approvals, questions). */
const FOLLOWED_CHAT_CHANNELS = ['chat-tab:event', 'chat-tab:view'] as const;
type FollowedChatChannel = typeof FOLLOWED_CHAT_CHANNELS[number];
const isFollowedChatChannel = (channel: string): channel is FollowedChatChannel => FOLLOWED_CHAT_CHANNELS.some(candidate => candidate === channel);
const followedChatSchema = boundary.object({ panelId: boundary.nonEmptyString });
/** One followed chat's event, as the host sent it on `channel` (plain JSON; the renderer checks its fields). */
export type FollowedChatListener = (channel: FollowedChatChannel, payload: JsonValue) => void;
/** A saved computer's name in `personPresence`, for what it says over the connection this one opened. */
const savedPresenceKey = (computerId: string): string => `saved:${computerId}`;
const isMachineEventChannel = (channel: string): channel is MachineEventChannel => eventChannels.has(channel);
const itemSchema = boundary.object({ kind: boundary.enumeration('pane', 'session'), id: boundary.nonEmptyString });
const commandTypeSchema = boundary.object({
  type: boundary.enumeration('notify', 'answer-permission', 'pin', 'pause', 'resume', 'archive', 'rename', 'create-pane', 'create-session', 'preview-switch-to-chat', 'switch-to-chat', 'switch-profile', 'reload-profile', 'submit-to-agent', 'machine-health', 'todo-act', 'todo-create', 'move-session', 'upload', 'group-session', 'session-timer', 'account'),
});
const groupsEnabledSchema = boundary.object({ success: boundary.literal(true), data: boundary.boolean });

const commandSchemas = {
  notify: boundary.object({ command: boundary.jsonObject }),
  'answer-permission': boundary.object({ requestId: boundary.nonEmptyString, response: boundary.jsonObject }),
  pin: boundary.object({ target: itemSchema, pinned: boundary.boolean }),
  archive: boundary.object({ target: itemSchema, checked: boundary.optional(boundary.boolean) }),
  pause: boundary.object({ target: itemSchema }),
  resume: boundary.object({ target: boundary.object({ kind: boundary.enumeration('pane', 'session', 'panel'), id: boundary.nonEmptyString }) }),
  rename: boundary.object({ target: itemSchema, name: boundary.nonEmptyString }),
  'create-pane': boundary.object({ request: boundary.jsonObject }),
  'create-session': boundary.object({ input: boundary.jsonObject }),
  'preview-switch-to-chat': boundary.object({ sessionId: boundary.nonEmptyString }),
  'switch-to-chat': boundary.object({ sessionId: boundary.nonEmptyString, panelIds: boundary.array(boundary.nonEmptyString) }),
  'switch-profile': boundary.object({ sessionId: boundary.nonEmptyString, request: boundary.jsonObject }),
  'reload-profile': boundary.object({ sessionId: boundary.nonEmptyString, request: boundary.jsonObject }),
  'machine-health': boundary.object({ action: boundary.enumeration(...MACHINE_HEALTH_ACTIONS), request: boundary.jsonObject }),
  'submit-to-agent': boundary.object({ panelId: boundary.nonEmptyString, input: boundary.nonEmptyString }),
  'todo-act': boundary.object({ action: boundary.jsonObject }),
  'todo-create': boundary.object({ input: boundary.jsonObject }),
  'move-session': boundary.object({ channel: boundary.enumeration(...Object.values(SESSION_MOVE_CHANNELS)), request: boundary.jsonObject }),
  'group-session': boundary.object({ sessionId: boundary.nonEmptyString, groupId: boundary.nullable(boundary.nonEmptyString) }),
  'session-timer': boundary.object({ action: boundary.enumeration(...SESSION_TIMER_ACTIONS), sessionId: boundary.nonEmptyString, request: boundary.jsonObject }),
  account: boundary.object({ action: boundary.enumeration(...ACCOUNT_ACTIONS), request: boundary.jsonObject }),
  upload: boundary.object({ channel: boundary.enumeration(...MACHINE_UPLOAD_CHANNELS), args: boundary.array(boundary.json) }),
};

/** Sent to another machine only when it said it takes them from this computer (`MachineState.profileChanges`); an older Pane refuses them. */
const PROFILE_CHANGE_CHANNELS: ReadonlySet<string> = new Set(['orchestration-sessions:switch-profile', 'orchestration-sessions:reload-profile']);

/**
 * The desktop's one connection to each saved machine, shared by key sharing and All machines.
 * Forwards each machine's list, permission, Notify and settings events tagged with the machine,
 * serves its list reads, and runs a short list of commands on it. This computer is the machine
 * `LOCAL_MACHINE_ID` and needs no connection.
 */
export class MachineConnections {
  private readonly machines = new Map<string, RemoteMachine>();
  private readonly latencies = new Map<string, Promise<MachineLatency>>();
  /** Per computer: when the side check last proved its owner, and when it may run again after one that didn't. */
  private readonly sideChecks = new Map<string, { provedAt?: number; failures: number; retryAt: number }>();
  private readonly listeners = new Set<(event: MachineConnectionsEvent) => void>();
  /** The chats a window shows from another machine (T-116 PR 6), keyed `machine\0panel`: only these chats' events are passed on. */
  private readonly followedChats = new Map<string, Set<FollowedChatListener>>();
  private readonly sending = new Set<Promise<unknown>>();
  private readonly createClient: CreateMachineClient;
  private readonly onConfigUpdated = () => this.refresh();
  private stopRetryOnArrival: (() => void) | null = null;
  private stopMembers?: () => void;
  private memberStateChanged?: (machineId: string) => void;

  constructor(private readonly deps: MachineConnectionsDeps) {
    this.createClient = deps.createClient ?? ((profile, options) => new RemotePaneClient(profile, options));
  }

  /** Subscribe before opening streams so the first connection catches up on missed reports. */
  followSessionMembers({ orchestrationSessionManager: sessions, workspaceJournal: journal }: DaemonHostServices): void {
    if (!sessions || !journal) return;
    const events = new RemoteMemberEvents({
      machines: { subscribe: listener => this.subscribe(listener), invoke: (id, channel, args) => this.invokeOn(id, channel, args) },
      journal,
      members: sessions,
    });
    const unsubscribe = events.start();
    sessions.setRemoteMachines(remoteMachineAccess(this));
    this.memberStateChanged = id => sessions.remoteConnectionChanged(id);
    this.stopMembers = () => {
      unsubscribe();
      this.memberStateChanged = undefined;
      sessions.setRemoteMachines(undefined);
    };
  }

  start(): void {
    this.deps.configManager.on('config-updated', this.onConfigUpdated);
    // Only the returning install can wake its own connection early. Repeated streams
    // from that install share one retry budget while the machine stays offline.
    this.stopRetryOnArrival = readingMachines.onArrive(installId => {
      for (const [id, machine] of this.machines) {
        if (machine.state.status !== 'offline' || (machine.state.installId ?? this.savedComputer(id)?.machineId) !== installId) continue;
        if (machine.lastArrivalRetry !== undefined && Date.now() - machine.lastArrivalRetry < RETRY_AFTER_GIVE_UP_MS) continue;
        machine.lastArrivalRetry = Date.now();
        this.retryIfOffline(id);
      }
    });
    this.refresh();
  }

  async stop(): Promise<void> {
    this.stopMembers?.();
    this.stopMembers = undefined;
    this.deps.configManager.off('config-updated', this.onConfigUpdated);
    this.stopRetryOnArrival?.();
    this.stopRetryOnArrival = null;
    // Closing a connection cuts off what is on its way, such as an approval closed as Pane quits.
    if (this.sending.size > 0) await withTimeoutFallback(Promise.allSettled(this.sending), FINISH_SENDING_MS, undefined);
    const machines = [...this.machines.values()];
    this.machines.clear();
    await Promise.all(machines.map(machine => this.close(machine)));
  }

  /**
   * Closes every saved machine's stream before this computer sleeps, so the machines it reads stop
   * counting it as reading ("Show cards on") instead of holding a half-open stream. `resume` reopens them.
   */
  suspend(): void {
    for (const machine of this.machines.values()) machine.client.suspend();
  }

  resume(): void {
    for (const machine of this.machines.values()) machine.client.resume();
  }

  list(): MachineState[] {
    const local: MachineState = { id: LOCAL_MACHINE_ID, label: 'This computer', kind: 'local', status: 'online', offlineSince: null };
    const installId = this.deps.configManager.getConfig().machineId;
    if (installId) local.installId = installId;
    return [local, ...[...this.machines.values()].map(machine => ({ ...machine.state }))];
  }

  /** Every machine's events, resyncs and state changes. Returns the unsubscribe. */
  subscribe(listener: (event: MachineConnectionsEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /**
   * Passes on one chat's `chat-tab:event` and `chat-tab:view` from one machine (T-116 PR 6), for a
   * window showing it read-only. They already arrive on the machine's stream; they never go on
   * `machines:event`, so no other chat's content reaches the renderer. Returns the unfollow.
   */
  followChat(machineId: string, panelId: string, listener: FollowedChatListener): () => void {
    const key = `${machineId}\0${panelId}`;
    let listeners = this.followedChats.get(key);
    if (!listeners) { listeners = new Set(); this.followedChats.set(key, listeners); }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.followedChats.get(key) === listeners) this.followedChats.delete(key);
    };
  }

  private passOnChat(machineId: string, channel: string, argument: PaneEventArgument): void {
    if (this.followedChats.size === 0 || !isFollowedChatChannel(channel)) return;
    const panelId = decodeOptionalBoundary(argument, followedChatSchema)?.panelId;
    const listeners = panelId ? this.followedChats.get(`${machineId}\0${panelId}`) : undefined;
    if (!listeners) return;
    // Only a followed chat's event is decoded: the stream carries every chat's content.
    const payload = decodeOptionalBoundary(argument, boundary.json);
    if (payload === undefined) return;
    for (const listener of [...listeners]) {
      try {
        listener(channel, payload);
      } catch (error) {
        console.warn('[MachineConnections] A chat listener failed:', reasonOf(error));
      }
    }
  }

  /**
   * The connection to each saved machine this computer has full access to, for main-process callers
   * that share this computer's data (key sharing, secret leases). Never reaches the renderer.
   */
  remotes(): Array<{ id: string; invoke: MachineClient['invoke'] }> {
    return [...this.machines.values()].filter(machine => machine.state.access !== 'read').map(machine => ({ id: machine.profile.id, invoke: (channel, args) => machine.client.invoke(channel, args) }));
  }

  /** The connected computers told whether the person is at this one: full access, and not turned off under "This is my computer". */
  toldOfActivity(): ToldComputer[] {
    return [...this.machines.values()]
      .filter(({ state }) => state.status === 'online' && this.sharesActivity(state))
      .map(({ state, client }) => ({ id: state.id, tell: active => client.invoke(PERSON_ACTIVE_CHANNEL, [active]) }));
  }

  private sharesActivity(state: MachineState): boolean {
    return state.access !== 'read' && this.savedComputer(state.id)?.mineOverride !== false;
  }

  /** Runs any host channel on a saved machine, for main-process callers (Session members). Never reaches the renderer. */
  async invokeOn(machineId: string, channel: string, args: PaneCommandValue[], timeoutMs?: number): Promise<PaneCommandValue> {
    const machine = this.machines.get(machineId);
    if (!machine) throw unknownMachine(machineId);
    // Only a member Pane's overview is read there; everything else is sent for this computer's own work.
    if (channel !== 'runpane:panes:overview') refuseReadOnly(machine);
    const call = machine.client.invoke(channel, args);
    if (timeoutMs === undefined) return call;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PaneError('ERR_MACHINE_TIMEOUT', `${machine.profile.label} did not answer within ${timeoutMs / 1000} s.`, `Check that Pane is running on ${machine.profile.label}.`)), timeoutMs);
    });
    try {
      return await Promise.race([call, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** One raw byte stream to a loopback port on a saved machine, without switching to it (a linked Mac's device hub). Main only. */
  openPortStream(machineId: string, port: number): WebSocket {
    const machine = this.machines.get(machineId);
    if (!machine) throw unknownMachine(machineId);
    refuseReadOnly(machine);
    return machine.client.openPortStream(port);
  }

  /** A saved machine's screen, for the ticket it gave this computer. Main only (`ComputerScreens`). */
  openScreenStream(machineId: string, ticket: string): WebSocket {
    const machine = this.machines.get(machineId);
    if (!machine) throw unknownMachine(machineId);
    refuseReadOnly(machine);
    return machine.client.openScreenStream(ticket);
  }

  /**
   * A saved machine's round trip over the route its connection is on, named so the caller can tell it
   * is the route it shows. Not online: no answer, without a request. Asked again while one measurement
   * runs, it answers with that one, so quick reopens of a menu never stack handshakes.
   */
  measureLatency(machineId: string): Promise<MachineLatency> {
    const machine = this.machines.get(machineId);
    if (!machine) return Promise.reject(unknownMachine(machineId));
    const routeId = machine.state.routeId ?? null;
    if (machine.state.status !== 'online') return Promise.resolve({ ms: null, routeId });
    const running = this.latencies.get(machineId);
    if (running) return running;
    const measured = machine.client.measureLatency()
      .then((ms): MachineLatency => ({ ms, routeId }))
      .finally(() => this.latencies.delete(machineId));
    this.latencies.set(machineId, measured);
    return measured;
  }

  /**
   * The route a saved machine's connection is on, and the address it dialed there, when the machine
   * is online and sent an event or heartbeat in the last `ms`; null otherwise. A switch to it can skip
   * the connection checklist and the route's address lookup (T-128).
   */
  answeredWithin(machineId: string, ms: number): { routeId: string | null; baseUrl: string } | null {
    const machine = this.machines.get(machineId);
    if (machine?.state.status !== 'online') return null;
    const heard = machine.client.lastHeardAt();
    if (heard === null || Date.now() - heard > ms) return null;
    return { routeId: machine.state.routeId ?? null, baseUrl: machine.client.profile.baseUrl };
  }

  /** A saved machine's current state, or undefined for an unknown id. */
  machineState(machineId: string): MachineState | undefined {
    const machine = this.machines.get(machineId);
    return machine ? { ...machine.state } : undefined;
  }

  /** An event raised on this computer; list events are forwarded as `LOCAL_MACHINE_ID`'s. */
  forwardLocal(channel: string, args: PaneEventArgument[]): void {
    // This computer's followed chat, shown read-only in a window on another machine (T-116 D-20).
    if (this.followedChats.size > 0) this.passOnChat(LOCAL_MACHINE_ID, channel, args[0]);
    if (isMachineEventChannel(channel)) this.emit({ type: 'event', machineId: LOCAL_MACHINE_ID, channel, args });
  }

  async read(machineId: string, channel: string, args: PaneCommandValue[] = []): Promise<MachineResult> {
    if (!readChannels.has(channel)) {
      throw new PaneError('ERR_MACHINE_READ_REFUSED',
        `Pane can't read "${channel}" from another machine: only its lists can be read this way. Nothing was read.`,
        `Use one of ${MACHINE_READ_CHANNELS.join(', ')}.`);
    }
    const saved = this.machines.get(machineId);
    if (saved && OWNER_ONLY_MACHINE_READS.has(channel) && saved.state.mine !== true) {
      throw new PaneError('MACHINE_READ_OWNER_ONLY',
        `Pane reads "${channel}" only from your own computers, and ${saved.state.label} isn't marked as yours. Nothing was read.`,
        `${channel.startsWith('accounts:') ? 'If it is yours, turn' : 'Open the Session there with Enter, or turn'} on "This is my computer" for it in Settings › Remote Access › Computers.`);
    }
    const answer = saved?.state.access === 'read' ? READ_ONLY_HOST_ANSWERS.get(channel) : undefined;
    return { machineId, data: answer !== undefined ? answer : await this.invoke(machineId, { channel, args }) };
  }

  /** Runs one allowed command on the named machine. Anything outside the list is refused before it is sent. */
  async run(machineId: string, command: PaneCommandValue): Promise<MachineResult> {
    const invocation = toInvocation(command);
    if (machineId !== LOCAL_MACHINE_ID && PROFILE_CHANGE_CHANNELS.has(invocation.channel) && this.machineState(machineId)?.profileChanges !== true) {
      throw new PaneError('SESSION_PROFILE_LOCAL_ONLY',
        'That computer takes no profile change from this one. Nothing was sent.',
        'Right-click the Session in Pane on that computer.');
    }
    const saved = this.machines.get(machineId);
    if (saved && invocation.channel.startsWith('accounts:own:') && saved.state.mine !== true) {
      throw new PaneError('MACHINE_ACCOUNTS_OWNER_ONLY',
        `Pane changes accounts only on your own computers, and ${saved.state.label} isn't marked as yours. Nothing was sent.`,
        'If it is yours, turn on "This is my computer" for it in Settings › Remote Access › Computers.');
    }
    if (machineId !== LOCAL_MACHINE_ID && invocation.channel === SESSION_GROUP_CHANNELS.assign) await this.refuseGroupsOff(machineId);
    return { machineId, data: await this.invoke(machineId, invocation, { write: true }) };
  }

  /** A computer with Session Groups off hides its groups: say so rather than file the Session in one it does not show. */
  private async refuseGroupsOff(machineId: string): Promise<void> {
    const answer = await this.invoke(machineId, { channel: SESSION_GROUP_CHANNELS.enabled, args: [] }, { write: true });
    if (decodeOptionalBoundary(answer, groupsEnabledSchema)?.data !== false) return;
    const label = this.machines.get(machineId)?.profile.label ?? machineId;
    throw new PaneError('ERR_SESSION_GROUPS_OFF_THERE',
      `Session Groups is off on ${label}. Nothing was changed.`,
      `Turn on Session Groups on ${label} in Settings › Advanced › Experimental, then try again.`);
  }

  /**
   * The window just connected to this machine, so it answers: an offline background connection to it
   * retries now instead of waiting out its backoff, which is up to a minute for one that had not answered.
   */
  retryIfOffline(machineId: string): void {
    if (this.machines.get(machineId)?.state.status === 'offline') void this.retry(machineId).catch(() => undefined);
  }

  /** Reconnects a saved machine now instead of waiting for its next retry. */
  async retry(machineId: string): Promise<void> {
    const machine = this.machines.get(machineId);
    if (!machine) throw unknownMachine(machineId);
    clearRetry(machine);
    await machine.client.retryNow();
  }

  private async invoke(machineId: string, { channel, args }: Invocation, options: { write?: boolean } = {}): Promise<PaneCommandValue> {
    if (machineId === LOCAL_MACHINE_ID) {
      // This computer's Notify takes the sender the HTTP server would add for a remote screen.
      return this.deps.invokeLocal(channel, channel === 'notify:remote-command' ? [...args, { device: os.hostname().split('.')[0] }] : args);
    }
    const machine = this.machines.get(machineId);
    if (!machine) throw unknownMachine(machineId);
    // Reads work over a stream that is still connecting; a write waits for the machine to answer.
    if (options.write) refuseReadOnly(machine);
    if (options.write && machine.state.status !== 'online') {
      throw new PaneError('ERR_MACHINE_OFFLINE',
        `${machine.profile.label} is not connected, so the action was not sent. Nothing was changed.`,
        `Use Retry on ${machine.profile.label}, then try again once it is back.`);
    }
    const answer = machine.client.invoke(channel, args);
    if (options.write) {
      const done = () => { this.sending.delete(answer); };
      this.sending.add(answer);
      void answer.then(done, done);
    }
    return answer;
  }

  /** One connection per saved computer; a changed route or credential reconnects. */
  private refresh(): void {
    const computers = this.deps.configManager.getConfig().remoteDaemon?.client.computers ?? [];
    const wanted = new Map(computers.map(computer => [computer.id, computer]));
    let changed = false;
    for (const [id, machine] of this.machines) {
      const computer = wanted.get(id);
      if (computer && connectionKey(computer) === machine.key) {
        if (machine.state.label !== computer.label) { machine.state.label = computer.label; changed = true; }
        if (this.updateMine(machine, computer)) changed = true;
        continue;
      }
      this.machines.delete(id);
      personPresence.disconnected(savedPresenceKey(id));
      this.memberStateChanged?.(id);
      void this.close(machine);
      changed = true;
    }
    for (const [id, computer] of wanted) {
      if (this.machines.has(id)) continue;
      // One malformed saved address must not prevent the host or its other routes from starting.
      const routes = usableRoutes(computer).filter(route => URL.canParse(route.baseUrl));
      if (!routes.length) continue;
      this.open(computer, routes);
      changed = true;
    }
    if (changed) this.emitMachines();
  }

  private open(computer: RemoteComputer, usable: RemoteComputer['routes']): void {
    const profile = routeProfile(computer, usable[0]);
    const id = profile.id;
    const isCurrent = (): boolean => this.machines.get(id) === machine;
    const routes = routesReachableHere(usable, Object.values(os.networkInterfaces()).flatMap((entries) => entries ?? []))
      .map((route) => ({ routeId: route.id, kind: route.kind, profile: routeProfile(computer, route) }));
    const machine: RemoteMachine = {
      key: connectionKey(computer),
      profile,
      retryTimer: null,
      state: { id, label: profile.label, kind: 'remote', status: 'connecting', offlineSince: null, ...(isWatchedComputer(computer) && { access: 'read' as const }), ...(ownedNow(computer, undefined) && { mine: true as const }) },
      client: this.createClient(profile, {
        machineId: this.deps.configManager.getConfig().machineId,
        routes,
        unansweredSlowAfterMs: UNANSWERED_SLOW_AFTER_MS,
        prepareRoute: (route) => this.deps.routes?.prepareRoute(route) ?? Promise.resolve(route.profile),
        eventSink: {
          send: (channel, ...args) => {
            if (!isCurrent()) return;
            if (isMachineEventChannel(channel)) this.emit({ type: 'event', machineId: id, channel, args });
            else if (channel === PERSON_ACTIVE_CHANNEL) { if (this.sharesActivity(machine.state)) personPresence.report(savedPresenceKey(id), args[0] === true); }
            else this.passOnChat(id, channel, args[0]);
          },
        },
        onConnectionStateChange: (status, _error, metadata) => {
          if (!isCurrent()) return;
          if (metadata?.hostRoutes) void this.deps.routes?.saveRoutesReport(id, metadata.routeId, metadata.hostRoutes);
          const moved = metadata?.routeId !== undefined && machine.state.routeId !== metadata.routeId;
          if (metadata?.routeId && moved) { machine.state.routeId = metadata.routeId; this.emitMachines(); }
          const arrived = status === 'connected' && (machine.state.status !== 'online' || moved);
          this.updateStatus(machine, status, metadata);
          if (machine.state.status === 'offline') personPresence.disconnected(savedPresenceKey(id));
          // Whether the mark counts depends on the route the connection is on now.
          const saved = this.savedComputer(id);
          if (saved && this.updateMine(machine, saved)) this.emitMachines();
          // A new connection, or one moved to another route: the route it is on decides what it proves.
          if (arrived) void this.checkOwnership(id, machine.state.routeId);
          if (status === 'connected') clearRetry(machine);
          if (status === 'error' && !machine.retryTimer) {
            machine.retryTimer = setTimeout(() => {
              machine.retryTimer = null;
              if (isCurrent()) void machine.client.connect().catch(() => undefined);
            }, RETRY_AFTER_GIVE_UP_MS);
          }
        },
        onResyncRequired: () => { if (isCurrent()) this.emit({ type: 'resync', machineId: id }); },
      }),
    };
    this.machines.set(id, machine);
    void this.checkOwnership(id, undefined);
    void machine.client.connect().catch(() => undefined);
  }

  /**
   * Checks again whether a saved computer is the person's own, and saves the mark when it changed
   * (D-500). Only a connection over one of its Tailscale routes proves which machine answers: that
   * route's name is looked up in this computer's Tailscale, which connected to that very peer. A
   * Tailscale name the host reported about itself is never trusted on its own (review S-6), so over
   * any other route, or before connecting, the mark stays as it is. A computer with no Tailscale
   * route has no mark. Connected on a key-pinned route, a side check over Tailscale may prove it
   * (`sideCheck`). When Tailscale here can't say, the mark is left as it is.
   */
  private async checkOwnership(computerId: string, connectedRouteId: string | undefined): Promise<void> {
    const ownership = this.deps.ownership;
    if (!ownership) return;
    const saved = () => this.deps.configManager.getConfig().remoteDaemon?.client.computers.find(computer => computer.id === computerId);
    const computer = saved();
    if (!computer) return;
    const via = computer.routes.find(route => route.id === connectedRouteId);
    const hasTailscale = computer.routes.some(route => route.kind === 'tailscale');
    try {
      let matches: boolean | undefined;
      let relay: RelayKey | null | undefined;
      if (!hasTailscale) matches = false;
      else if (via?.kind === 'tailscale' && via.tailnetMachine && via.tailnetDomain) {
        matches = await ownership.check({ name: via.tailnetMachine, domain: via.tailnetDomain });
        // The relay key of the machine this Tailscale connection reached, read over it (review MF-1).
        if (matches) relay = await this.connectedRelayKey(computerId);
      } else if (via?.relay) {
        matches = await this.sideCheck(computer, via.relay);
        relay = via.relay;
      }
      const now = saved();
      if (matches === undefined || !now) return;
      if (matches === (now.mine === 'tailscale') && (!matches || sameKey(now.mineRelay, relay ?? undefined))) return;
      await ownership.save(computerId, matches, matches ? relay ?? null : undefined);
    } catch (error) {
      console.warn(`[MachineConnections] Could not check whether ${computer.label} is yours:`, reasonOf(error));
    }
  }

  /**
   * Connected on a key-pinned route (Same network or the relay): reads each of the computer's
   * Tailscale machines once, over Tailscale, for the relay key it holds. Only one holding the key
   * this connection is pinned to is the machine connected, so only its Tailscale owner decides; a
   * name the host claimed reaches another machine, with another key, and proves nothing. Runs once
   * per connect while unmarked (backing off after one that proved nothing) and once a day after.
   */
  private async sideCheck(computer: RemoteComputer, pinned: { computerId: string; fingerprint: string }): Promise<boolean | undefined> {
    const relayKey = this.deps.ownership?.relayKey;
    const ownership = this.deps.ownership;
    if (!relayKey || !ownership) return undefined;
    const record = this.sideChecks.get(computer.id) ?? { failures: 0, retryAt: 0 };
    this.sideChecks.set(computer.id, record);
    const now = Date.now();
    // A proof, either way, is checked again a day later (review S-7); a mark bound to another key isn't a proof for this one.
    const proved = record.provedAt !== undefined && (computer.mine !== 'tailscale' || sameKey(computer.mineRelay, pinned));
    const due = proved ? now - (record.provedAt ?? 0) >= SIDE_CHECK_AGAIN_MS : now >= record.retryAt;
    if (!due) return undefined;
    let proven: boolean | undefined;
    for (const route of computer.routes) {
      if (route.kind !== 'tailscale' || !route.tailnetMachine || !route.tailnetDomain) continue;
      const tailnet = { name: route.tailnetMachine, domain: route.tailnetDomain };
      const key = await relayKey(tailnet, route.token);
      if (!key || key.computerId !== pinned.computerId || key.fingerprint !== pinned.fingerprint) continue;
      proven = await ownership.check(tailnet);
      if (proven !== undefined) break;
    }
    if (proven === undefined) {
      record.retryAt = Date.now() + Math.min(SIDE_CHECK_BACKOFF_MS * 2 ** record.failures, SIDE_CHECK_BACKOFF_MAX_MS);
      record.failures += 1;
    } else {
      record.provedAt = Date.now();
      record.failures = 0;
      record.retryAt = 0;
    }
    return proven;
  }

  /** The relay key the machine at the other end of this connection reports (`computers:routes-report`); undefined when it reports none. */
  private async connectedRelayKey(computerId: string): Promise<RelayKey | undefined> {
    const machine = this.machines.get(computerId);
    if (!machine) return undefined;
    try {
      const relay = decodeComputerRoutesReport(decodeOptionalBoundary(await machine.client.invoke('computers:routes-report', []), boundary.json))?.relay;
      return relay ? { computerId: relay.id, fingerprint: relay.fingerprint } : undefined;
    } catch {
      return undefined;
    }
  }

  private savedComputer(computerId: string): RemoteComputer | undefined {
    return this.deps.configManager.getConfig().remoteDaemon?.client.computers.find(computer => computer.id === computerId);
  }

  /** Sets `state.mine` from the saved computer and the route the connection is on; true when it changed. */
  private updateMine(machine: RemoteMachine, computer: RemoteComputer): boolean {
    const route = machine.state.status === 'online' ? computer.routes.find(candidate => candidate.id === machine.state.routeId) ?? null : undefined;
    const mine = ownedNow(computer, route);
    if (mine === (machine.state.mine === true)) return false;
    if (mine) machine.state.mine = true;
    else delete machine.state.mine;
    return true;
  }

  private async close(machine: RemoteMachine): Promise<void> {
    clearRetry(machine);
    await machine.client.disconnect();
  }

  private updateStatus(machine: RemoteMachine, status: RemotePaneConnectionStatus, host: HostFacts = {}): void {
    const { state } = machine;
    const facts = () => `${state.status}|${state.offlineSince}|${state.lastHeardAt}|${state.installId}|${state.workspaceEntries}|${state.profileChanges}|${state.profileChangesLoginOff}`;
    const before = facts();
    if (host.hostMachineId) state.installId = host.hostMachineId;
    if (host.hostWorkspaceEntries !== undefined) {
      state.workspaceEntries = host.hostWorkspaceEntries;
      // Read from the same `ready` event, so a Pane that went back to an older version loses it.
      state.profileChanges = host.hostProfileChanges;
      state.profileChangesLoginOff = host.hostProfileChangesLoginOff;
    }
    if (status === 'connected') {
      if (state.status !== 'online') state.onlineSince = new Date().toISOString();
      state.status = 'online';
      state.offlineSince = null;
      machine.lastArrivalRetry = undefined;
      delete state.lastHeardAt;
    } else if (status === 'reconnecting' || status === 'error') {
      // The time it first stopped answering, kept through every retry.
      if (state.status !== 'offline') {
        const now = Date.now();
        state.offlineSince = new Date(now).toISOString();
        // The stream is called dead up to 12 s after its last heartbeat: the outage began then. After
        // this computer slept, the last heartbeat is from before the sleep, which is no outage of the
        // machine's: the count then starts now.
        const heard = machine.client.lastHeardAt();
        if (heard !== null && now - heard <= LAST_HEARD_COUNTS_WITHIN_MS) state.lastHeardAt = new Date(heard).toISOString();
      }
      state.status = 'offline';
      delete state.onlineSince;
    }
    if (facts() !== before) {
      this.emitMachines();
      this.memberStateChanged?.(state.id);
    }
  }

  private emitMachines(): void {
    this.emit({ type: 'machines', machines: this.list() });
  }

  private emit(event: MachineConnectionsEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.warn('[MachineConnections] A listener failed:', reasonOf(error));
      }
    }
  }
}

/** The one host channel each allowed command runs, with its arguments. */
function toInvocation(command: PaneCommandValue): Invocation {
  const type = decodeOptionalBoundary(command, commandTypeSchema)?.type;
  if (!type) {
    const named = decodeOptionalBoundary(command, boundary.object({ type: boundary.string }))?.type;
    throw new PaneError('ERR_MACHINE_COMMAND_REFUSED',
      `Pane can't run ${named ? `"${named}"` : 'that command'} on another machine: only answering Notify and permissions, pin, pause, resume, archive, rename, create, switching a Session to chat, asking a Session's agent to hand it off, machine health actions, moving a Session, putting one in a group, snoozing it, setting its triggers, copying a file for a reply and managing accounts on your own computers are allowed. Nothing was sent.`,
      'Switch to that machine to do this there.');
  }
  try {
    switch (type) {
      case 'notify':
        return { channel: 'notify:remote-command', args: [decodeBoundary(command, commandSchemas.notify).command] };
      case 'answer-permission': {
        const { requestId, response } = decodeBoundary(command, commandSchemas['answer-permission']);
        return { channel: 'permission:respond', args: [requestId, response] };
      }
      case 'pin': {
        const { target, pinned } = decodeBoundary(command, commandSchemas.pin);
        // `sessions:toggle-favorite` flips; this sets the state, so overlapping pins agree.
        return target.kind === 'pane'
          ? { channel: 'runpane:panes:pin', args: [{ paneId: target.id, pinned }] }
          : { channel: 'orchestration-sessions:update', args: [{ sessionId: target.id }, { isPinned: pinned }] };
      }
      case 'pause':
      case 'resume': {
        const { target } = decodeBoundary(command, commandSchemas[type]);
        if (target.kind === 'panel') return { channel: 'runpane:panels:resume', args: [{ panelId: target.id }] };
        return target.kind === 'pane'
          ? { channel: `runpane:panes:${type}`, args: [{ paneId: target.id }] }
          : { channel: `runpane:sessions:${type}`, args: [{ sessionId: target.id }] };
      }
      case 'archive': {
        const { target, checked } = decodeBoundary(command, commandSchemas.archive);
        return target.kind === 'pane'
          ? { channel: 'sessions:delete', args: checked ? [target.id, { checked }] : [target.id] }
          : { channel: 'orchestration-sessions:update', args: [{ sessionId: target.id }, { archived: true }] };
      }
      case 'rename': {
        const { target, name } = decodeBoundary(command, commandSchemas.rename);
        return target.kind === 'pane'
          ? { channel: 'sessions:rename', args: [target.id, name] }
          : { channel: 'orchestration-sessions:update', args: [{ sessionId: target.id }, { name }] };
      }
      case 'create-pane':
        return { channel: 'sessions:create', args: [decodeBoundary(command, commandSchemas['create-pane']).request] };
      case 'create-session':
        // This desktop shows chat tabs, so the Session may start as one (D-203).
        return { channel: 'orchestration-sessions:create', args: [decodeBoundary(command, commandSchemas['create-session']).input, { chatTabs: true, chatAgents: true, select: false }] };
      case 'preview-switch-to-chat':
        return { channel: 'chat-tab:preview-session-switch', args: [decodeBoundary(command, commandSchemas['preview-switch-to-chat']).sessionId] };
      case 'switch-to-chat': {
        const { sessionId, panelIds } = decodeBoundary(command, commandSchemas['switch-to-chat']);
        return { channel: 'chat-tab:switch-session', args: [sessionId, panelIds] };
      }
      case 'switch-profile': {
        // The host decodes the request and checks it against what the person saw.
        const { sessionId, request } = decodeBoundary(command, commandSchemas['switch-profile']);
        return { channel: 'orchestration-sessions:switch-profile', args: [{ sessionId }, request] };
      }
      case 'reload-profile': {
        const { sessionId, request } = decodeBoundary(command, commandSchemas['reload-profile']);
        return { channel: 'orchestration-sessions:reload-profile', args: [{ sessionId }, request] };
      }
      case 'move-session': {
        // The Move dialog in All machines drives a move that machine runs; only the dialog's own calls pass.
        const { channel, request } = decodeBoundary(command, commandSchemas['move-session']);
        return { channel, args: [request] };
      }
      case 'machine-health': {
        // The host decodes the request and applies its own tiers and protections.
        const { action, request } = decodeBoundary(command, commandSchemas['machine-health']);
        return { channel: MACHINE_HEALTH_ACTION_CHANNELS[action], args: [request] };
      }
      case 'submit-to-agent': {
        // Sent as the person's message, the way the move dialog sends it to the host on screen.
        const { panelId, input } = decodeBoundary(command, commandSchemas['submit-to-agent']);
        return { channel: 'runpane:panels:submit', args: [{ panelId, input, source: 'user' }] };
      }
      // To-dos (D-409): the host decodes the action and applies its own rules, as the person.
      case 'todo-act':
        return { channel: 'todos:act', args: [decodeBoundary(command, commandSchemas['todo-act']).action] };
      case 'todo-create':
        return { channel: 'todos:create', args: [decodeBoundary(command, commandSchemas['todo-create']).input] };
      case 'group-session': {
        const { sessionId, groupId } = decodeBoundary(command, commandSchemas['group-session']);
        return { channel: SESSION_GROUP_CHANNELS.assign, args: [{ sessionIds: [sessionId], group: groupId }] };
      }
      case 'session-timer': {
        // The host decodes the request and applies its own checks, as for its own menu.
        const { action, sessionId, request } = decodeBoundary(command, commandSchemas['session-timer']);
        return { channel: `orchestration-sessions:${action}`, args: [{ sessionId }, request] };
      }
      case 'account': {
        const { action, request } = decodeBoundary(command, commandSchemas.account);
        // Shaped like `terminal:input`, so the keys arrive in order (shared/remoteInputQueue.ts).
        if (action === 'sign-in-type') return { channel: 'accounts:own:sign-in-type', args: [request.run, request.data] };
        return { channel: `accounts:own:${action}`, args: [request] };
      }
      case 'upload': {
        // A file for a reply to one of that machine's approvals, copied as a chat's paste is; the host checks each call.
        const { channel, args } = decodeBoundary(command, commandSchemas.upload);
        return { channel, args };
      }
    }
  } catch (error) {
    throw new PaneError('ERR_MACHINE_COMMAND_INVALID',
      `Pane can't send "${type}" to another machine: ${reasonOf(error)}. Nothing was sent.`,
      'Fix the field named above and try again.');
  }
}

function clearRetry(machine: RemoteMachine): void {
  if (machine.retryTimer) clearTimeout(machine.retryTimer);
  machine.retryTimer = null;
}

/** Nothing is sent to a machine this computer is paired Read only with, so it never sees what its host would refuse. */
function refuseReadOnly(machine: RemoteMachine): void {
  if (machine.state.access !== 'read') return;
  throw new PaneError(READ_ONLY_ACCESS_CODE,
    `This computer is paired Read only with ${machine.profile.label}, so the action was not sent. Nothing was changed.`,
    `Ask ${machine.profile.label}'s owner for full access.`);
}

function unknownMachine(machineId: string): PaneError {
  return new PaneError('ERR_MACHINE_UNKNOWN',
    `No saved machine has the id "${machineId}", so nothing was sent.`,
    'Read the machine list again with machines:list and use one of its ids.');
}

/** A route's level is in its token, so a new level arrives as a new token. */
function connectionKey(computer: RemoteComputer): string {
  return computer.routes.map((route) => `${route.id}\n${route.baseUrl}\n${route.token}`).join('\n');
}

/** How long a Session overview waits for a member's machine before showing it unreachable. */
const MEMBER_READ_TIMEOUT_MS = 4_000;
const panelOverviewSchema: BoundarySchema<OrchestrationPanelOverview> = boundary.object({
  panelId: boundary.string,
  title: boundary.string,
  type: boundary.optional(boundary.enumeration('terminal', 'chat', 'diff', 'explorer', 'editor', 'logs', 'dashboard', 'setup-tasks', 'browser', 'notes', 'device', 'computer')),
  agentType: boundary.optional(configuredAgentSchema),
  state: boundary.enumeration('blocked', 'working', 'idle', 'unknown'),
  initialized: boundary.boolean,
  lastActivityAt: boundary.optional(boundary.string),
  missing: boundary.optional(boundary.boolean),
  progress: boundary.optional(boundary.string),
  report: boundary.optional(boundary.object({ ...agentReportFields, data: boundary.optional(boundary.jsonObject) })),
  replacesPanelId: boundary.optional(boundary.string),
  worker: boundary.optional(boundary.object({
    state: boundary.enumeration(...WORKER_STATES), since: boundary.optional(boundary.string), detail: boundary.optional(boundary.string),
  })),
});
/** A member's row as its machine's `runpane:panes:overview` returns it. */
const paneOverviewResultSchema = boundary.object({
  pane: boundary.object({
    paneId: boundary.string,
    name: boundary.string,
    worktreePath: boundary.optional(boundary.string),
    branch: boundary.optional(boundary.string),
    archived: boundary.boolean,
    missing: boundary.boolean,
    panels: boundary.array(panelOverviewSchema),
    git: boundary.optional(boundary.object({
      state: boundary.string,
      ahead: boundary.optional(boundary.number),
      behind: boundary.optional(boundary.number),
      hasUncommittedChanges: boundary.optional(boundary.boolean),
      hasUntrackedFiles: boundary.optional(boundary.boolean),
      prNumber: boundary.optional(boundary.number),
      prUrl: boundary.optional(boundary.string),
      prTitle: boundary.optional(boundary.string),
      prState: boundary.optional(boundary.string),
    })),
    report: boundary.optional(boundary.object({ ...agentReportFields, panelId: boundary.string })),
    pr: boundary.optional(boundary.object({
      number: boundary.number, url: boundary.string, state: boundary.enumeration('open', 'merged', 'closed'),
      checks: boundary.optional(boundary.enumeration('passed', 'failed', 'pending')),
      openedAt: boundary.optional(boundary.string), endedAt: boundary.optional(boundary.string),
    })),
  }),
});

/** The Session manager's view of the saved machines: remote members' rows and whether each machine sends their reports. */
function remoteMachineAccess(machines: MachineConnections): RemoteMachineAccess {
  return {
    connection: machineId => machines.machineState(machineId),
    installId: machineId => machines.machineState(machineId)?.installId,
    forwardsReports: machineId => machines.machineState(machineId)?.workspaceEntries,
    readPane: async (machineId, paneId) => {
      const state = machines.machineState(machineId);
      if (!state) return 'no-route';
      if (state.status === 'offline') return 'offline';
      if (state.workspaceEntries === false) return 'older-pane';
      const result = decodeBoundary(await machines.invokeOn(machineId, 'runpane:panes:overview', [{ paneId }], MEMBER_READ_TIMEOUT_MS), paneOverviewResultSchema);
      return result.pane;
    },
  };
}

function sameKey(left: RelayKey | undefined, right: RelayKey | undefined): boolean {
  return left !== undefined && right !== undefined && left.computerId === right.computerId && left.fingerprint === right.fingerprint;
}

/**
 * Whether a saved computer counts as the person's own now (D-500, review MF-1). The switch wins. A
 * Tailscale mark counts while offline (its copy stays), on a Tailscale route (checked by name on every
 * connect), and on a Same network or relay route only when that route is pinned to the relay key
 * the mark was proved for. On any other route (`null`: one this computer can't place, an SSH or
 * public address), it doesn't. `route` undefined: not connected.
 */
export function ownedNow(computer: RemoteComputer, route: RemoteComputer['routes'][number] | null | undefined): boolean {
  if (!isOwnComputer(computer)) return false;
  if (computer.mineOverride !== undefined || route === undefined) return true;
  if (route?.kind === 'tailscale') return true;
  return route?.relay !== undefined && sameKey(computer.mineRelay, route.relay);
}
