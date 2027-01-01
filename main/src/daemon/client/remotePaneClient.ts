import { tokenAccess } from '../../../../shared/types/accessLevel';
import { READ_ONLY_HOST_ANSWERS } from '../../../../shared/remoteClient/readOnlyHost';
import { decodeUpdateIntent } from '../../../../shared/remoteClient/updateIntent';
import { pinnedServerIdentity } from '../relay/keyPinning';
import { DirectPath } from '../relay/directPath';
import { findPaneDirect } from '../relay/paneDirect';
import { RELAY_CLIENT_COMMANDS } from '../../../../shared/types/relay';
import { COMPUTER_ROUTE_LABELS, applyRoutesReport, decodeComputerRoutesReport, verifiedTailnetName, primaryProfile, routeProfile, routesReachableHere, usableRoutes, type ComputerRoute, type ComputerRouteKind, type ComputerRoutesReport } from '../../../../shared/types/remoteComputers';
import { EventEmitter } from 'events';
import { lookup as defaultLookup, Resolver } from 'dns';
import http, { type IncomingMessage, type RequestOptions } from 'http';
import https from 'https';
import { isIP, type LookupFunction } from 'net';
import { hostname as getOsHostname, networkInterfaces } from 'os';
import WebSocket, { type ClientOptions } from 'ws';
import { Readable } from 'stream';
import { createBrotliDecompress, createGunzip, createZstdDecompress } from 'zlib';
import { noopPaneEventSink, type PaneEventSink } from '../../core/eventSink';
import type { ConfigManager } from '../../services/configManager';
import type { AnalyticsManager } from '../../services/analyticsManager';
import { getRemoteFailureCategory, trackRemotePaneEvent } from '../../services/remoteAnalytics';
import { isPaneDaemonEventChannel } from '../server';
import {
  createDefaultRemotePaneConnectionState,
  normalizeRemoteDaemonConfig,
  type RemoteDaemonHeartbeatPayload,
  type RemotePaneConnectionProfile,
  type RemotePaneConnectionState,
  type RemotePaneConnectionStatus,
} from '../../../../shared/types/remoteDaemon';
import type { RemoteDaemonEventEnvelope } from '../../../../shared/types/remoteDaemon';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import type { BoundarySchema, JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { PaneSseParser } from '../../../../shared/sseParser';
import { ConnectionLifecycle } from '../../../../shared/remoteClient/connectionLifecycle';
import { RemoteInputQueue } from '../../../../shared/remoteInputQueue';
import { decodeListeningPortsSnapshot, type ListeningPortsSnapshot } from '../../../../shared/types/listeningPorts';
import { localTargetOf } from '../../../../shared/utils/browserUrl';
import { createPortTunnel, type PortTunnel } from './portTunnel';
import { REMOTE_DEDUPLICATED_CHANNELS, REMOTE_READ_CHANNELS, REMOTE_RESTORE_CHANNELS, REMOTE_SEND_ONCE_CHANNELS, REMOTE_WRITES_BUSY_CODE } from '../../../../shared/remoteClient/readChannels';
import {
  RecoveryCycle,
  RELAY_MAX_RECONNECT_DELAY_MS,
  STALE_STREAM_TIMEOUT_MS,
  backoffDelayMs,
  relayRecoveryCycle,
} from '../../../../shared/remoteClient/recoveryCycle';
import { PaneError } from '../../../../shared/paneError';
import { WithdrawableSends } from '../../../../shared/withdrawableSends';
import type {
  RemoteConnectionCheck,
  RemoteConnectionCheckRow,
  RemoteConnectionCheckStage,
  RemoteVersionNotice,
  RestorePhase,
} from '../../../../shared/types/remoteDaemon';
import type { RemotePaneFailedCheck } from '../../services/remoteAnalytics';
import { lookupTailnetMachine, probeWorkspace, readTailscaleStatus } from '../../services/tailnetMachines';
import { listSshConfigHosts } from '../../services/sshConfigHosts';
import {
  addressOf,
  copyCommandRow,
  initialRows,
  probeHost,
  routeOf,
  runSshCommand,
  versionNotice,
  versionRow,
  type ConnectionCheckDependencies,
  type ProbeOutcome,
} from './connectionChecks';

/**
 * What a window is told when it must restore: a host restore names the machine, so the window
 * draws what it kept of it before reading its config (D-658); `repeat` only when set.
 */
interface ResyncPayload { hostChanged: boolean; restoreId: number; machineId?: string; repeat?: true }
function resyncPayload(restore: { id: number; hostChanged: boolean; repeat: boolean; machineId: string }): ResyncPayload {
  const payload: ResyncPayload = { hostChanged: restore.hostChanged, restoreId: restore.id };
  if (restore.hostChanged) payload.machineId = restore.machineId;
  if (restore.repeat) payload.repeat = true;
  return payload;
}

interface RemoteConnectionStateMetadata {
  lastSeenAt?: string | null;
  /** The host's Pane version from its ready event; absent before ready and from older hosts. */
  hostVersion?: string;
  /** The host's install id from its ready event; absent before ready and from older hosts. */
  hostMachineId?: string;
  /** Whether the host sends `workspace:entry` events; false from hosts before remote Session members. */
  hostWorkspaceEntries?: boolean;
  /** Whether the host lets this computer change its Sessions' profiles; undefined from hosts that let no other computer. */
  hostProfileChanges?: boolean;
  /** Why not, when it is the owner's Tailscale login and a computer saved on the host is turned off. */
  hostProfileChangesLoginOff?: boolean;
  /** What the host reported about itself on its ready event: its install id and routes. Older hosts omit it. */
  hostRoutes?: ComputerRoutesReport;
  /** The route the connection is on (`ComputerRoute.id`); absent for a connection with one route. */
  routeId?: string;
}

/** One way to reach the host: a computer's route as a connection profile, nearest first. */
export interface RemoteRouteCandidate {
  routeId: string;
  kind: ComputerRouteKind;
  profile: RemotePaneConnectionProfile;
}

/** One route's probe: the profile it was probed with and what the probe found. */
interface RouteProbe {
  profile: RemotePaneConnectionProfile;
  /** The route's name on the checklist. */
  route: RemoteConnectionCheck['route'];
  outcome: ProbeOutcome;
}

interface RemotePaneClientOptions {
  /**
   * This install's id (`AppConfig.machineId`), sent on the event stream so the host knows this machine
   * reads its cards. Only a saved machine's Notify connection sets it: the host then does not count
   * the stream as someone looking at it, so a desktop in remote mode leaves it unset.
   */
  machineId?: string;
  eventSink?: PaneEventSink;
  initialHandshakeTimeoutMs?: number;
  heartbeatStaleTimeoutMs?: number;
  /** How long restoration may take after the host's ready event. */
  restoreTimeoutMs?: number;
  /** How long one invoke waits for the host's answer. */
  requestTimeoutMs?: number;
  reconnectMaxDelayMs?: number;
  reconnectDurationMs?: number;
  onConnectionStateChange?: (
    status: RemotePaneConnectionStatus,
    errorMessage?: string | null,
    metadata?: RemoteConnectionStateMetadata,
  ) => void;
  onResyncRequired?: () => void | Promise<void>;
  /** Resolves the host's name before the Tailscale fallback; the system resolver unless a test fakes it. */
  dnsLookup?: LookupFunction;
  /** This computer's name, sent to the host as its device label; the OS hostname unless a test fakes it. */
  hostname?: () => string;
  /**
   * The computer's routes, nearest first (D-51). The client connects on the first that answers,
   * moves to the next when one drops, and moves back when a nearer one answers again. Absent: the
   * profile is the only route.
   */
  routes?: RemoteRouteCandidate[];
  /** Readies a route before it is dialed: a Tailscale address looked up, an SSH tunnel opened. */
  prepareRoute?: (route: RemoteRouteCandidate) => Promise<RemotePaneConnectionProfile>;
  /** How often a nearer route is checked while a farther one carries the connection. */
  routeRecheckMs?: number;
  /** With another route to move to, how long without any event before the stream counts as dropped. */
  failoverStaleTimeoutMs?: number;
  /**
   * For a connection nobody is looking at: a relay computer that has not answered once since this
   * client was made slows to the once-a-minute retry after this long, instead of after an hour.
   */
  unansweredSlowAfterMs?: number;
}

interface RemotePaneClientConnectOptions {
  retryOnInitialFailure?: boolean;
  resolveOnReady?: boolean;
  /**
   * The route to dial first, the one a live connection to the machine is already on, and the
   * address that connection dialed there. A Tailscale route then skips its address lookup once.
   */
  firstRoute?: LiveRoute | null;
  /**
   * The caller dials again if this first attempt fails, so its failure runs no diagnosis and
   * shows no checklist; the next attempt's own failure does (review F-6).
   */
  quietInitialFailure?: boolean;
  /**
   * A switch from a window on another machine (T-132, D-20): the window's own connection stays
   * until the new one is ready, so a cancel or a failed dial leaves it as it was (review SF-1).
   */
  keepCurrentUntilReady?: boolean;
}

interface RemoteInvokeSuccessPayload {
  ok: true;
  result?: JsonValue;
}

interface RemoteInvokeErrorPayload {
  ok: false;
  error: {
    message: string;
    code?: string;
    next?: string;
  };
}

type RemoteInvokeResponsePayload = RemoteInvokeSuccessPayload | RemoteInvokeErrorPayload;

interface JsonResponse {
  statusCode: number;
  body: string;
}

interface RemoteReadyEventPayload {
  replay: 'none';
  resync: 'refetch-state-after-reconnect';
  timestamp: string;
  paneVersion?: string;
  /** The host runs a write once per request id and answers a repeat with the first answer. Older hosts omit it. */
  deduplicatesRequestIds?: boolean;
  machineId?: string;
  /** `ComputerRoutesReport`, decoded where it is used. */
  computer?: JsonValue;
  workspaceEntries?: boolean;
  profileChanges?: boolean;
  profileChangesLoginOff?: boolean;
}

const remoteInvokeResponseSchema: BoundarySchema<RemoteInvokeResponsePayload> = boundary.union(
  boundary.object({
    ok: boundary.literal(true),
    result: boundary.optional(boundary.json),
  }),
  boundary.object({
    ok: boundary.literal(false),
    error: boundary.object({
      message: boundary.string,
      code: boundary.optional(boundary.string),
      next: boundary.optional(boundary.string),
    }),
  }),
);
const remoteErrorResponseSchema = boundary.object({
  error: boundary.object({ message: boundary.string }),
});
const remoteReadyEventSchema: BoundarySchema<RemoteReadyEventPayload> = boundary.object({
  replay: boundary.literal('none'),
  resync: boundary.literal('refetch-state-after-reconnect'),
  timestamp: boundary.string,
  paneVersion: boundary.optional(boundary.string),
  deduplicatesRequestIds: boundary.optional(boundary.boolean),
  machineId: boundary.optional(boundary.string),
  computer: boundary.optional(boundary.json),
  workspaceEntries: boundary.optional(boundary.boolean),
  profileChanges: boundary.optional(boundary.boolean),
  profileChangesLoginOff: boundary.optional(boundary.boolean),
});
const remoteHeartbeatSchema: BoundarySchema<RemoteDaemonHeartbeatPayload> = boundary.object({
  timestamp: boundary.nonEmptyString,
});
const remoteEventEnvelopeSchema: BoundarySchema<RemoteDaemonEventEnvelope> = boundary.object({
  channel: boundary.string,
  args: boundary.array(boundary.json),
  timestamp: boundary.string,
});

/** The part of `relay:client:computer`'s answer the direct path needs; null from a computer with phone access off. */
const relayComputerDirectSchema = boundary.nullable(boundary.object({
  direct: boundary.optional(boundary.object({
    nodeId: boundary.nonEmptyString,
    addrs: boundary.array(boundary.string),
    relayUrls: boundary.array(boundary.string),
  })),
}));

const REMOTE_DAEMON_RECONNECT_MAX_DELAY_MS = 30_000;
/** A request safe to repeat keeps retrying as long as an outage may last. */
const REMOTE_DAEMON_REQUEST_RETRY_BUDGET_MS = 300_000;
/** Answers that mean the request was cut off, not refused; only these are retried. */
const INTERRUPTION_CODES = new Set(['ERR_REMOTE_TRANSPORT', 'ERR_REMOTE_DELIVERY_UNKNOWN', 'ERR_REMOTE_STALE_RESPONSE']);
/**
 * With another route, a stream silent this long has the other routes checked: the host sends a
 * heartbeat every 5 s, so this is one missed heartbeat and margin. Moving to one that answers then
 * fits in the 10 s before the "Can't reach" banner shows.
 */
const ROUTE_FAILOVER_STALE_TIMEOUT_MS = 8_000;
/** How long one route gets to answer before the next is tried. */
const ROUTE_ATTEMPT_TIMEOUT_MS = 4_000;
/**
 * A Same network route's limit: a computer on this network answers in milliseconds, while an
 * address that only looks local (another home on the same 192.168.1.0/24) waits on ARP for seconds.
 */
const LAN_ROUTE_ATTEMPT_TIMEOUT_MS = 1_500;

function routeAttemptTimeout(kind: ComputerRouteKind): number {
  return kind === 'lan' ? LAN_ROUTE_ATTEMPT_TIMEOUT_MS : ROUTE_ATTEMPT_TIMEOUT_MS;
}
/** While a farther route carries the connection, how often the nearer ones are checked. */
const ROUTE_RECHECK_MS = 60_000;
const REMOTE_DAEMON_INITIAL_HANDSHAKE_TIMEOUT_MS = 10_000;
const REMOTE_DAEMON_RESTORE_TIMEOUT_MS = 30_000;
const REMOTE_DAEMON_REQUEST_TIMEOUT_MS = 15_000;
/** The heartbeat decides liveness; this many failed requests in a row with no success between also reconnect. */
const MAX_FAILED_REQUESTS_IN_A_ROW = 3;
const TAILSCALE_MAGIC_DNS_SERVER = '100.100.100.100';
const PORTS_LIST_CHANNEL = 'ports:list';
const PORTS_CHANGED_CHANNEL = 'ports:changed';
/** How a host's command registry refuses a command it does not have (`commandRegistry.ts`). */
const UNKNOWN_COMMAND_MESSAGE = 'No Pane daemon command registered';
const PORTS_LIST_RETRY_MS = 5_000;
/** A machine heard from this recently is reachable: switching to it skips the connection checklist (T-128). */
const RECENT_ANSWER_MS = 30_000;
/** How long the connection a switch leaves stays open, so switching back takes it instead of dialling (D-658). The host keeps an idle connection as long. */
const PARKED_CONNECTION_MS = 65_000;

/** Answers whether a saved machine answered in the last `ms`, and the route it is on; `MachineConnections.answeredWithin`. */
export type RecentAnswers = (computerId: string, ms: number) => LiveRoute | null;

/** Where a live connection to a machine is: its route and the address it dialed on it. */
interface LiveRoute { routeId: string | null; baseUrl: string }
// These view/flow-control operations restore a terminal without submitting work.
const REMOTE_RUNTIME_ID = createRemoteRuntimeId();
const MEDIA_RESPONSE_HEADERS = [
  'content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control',
  'x-content-type-options', 'content-security-policy',
  'access-control-allow-origin', 'access-control-expose-headers',
] as const;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const CONNECTION_CHECK_TIMEOUT_MS = 5_000;
/**
 * Restore bookkeeping that changes something each time it runs: a reply is written to the terminal
 * and an ack adds to a byte count. Neither may be sent twice, so neither rides a shared connection.
 */
const RUNS_EVERY_TIME_CHANNELS = new Set(['terminal:reply', 'terminal:ack']);
/** How many kept-alive connections a key-pinned host's requests share; more requests than this wait their turn. */
const PINNED_CONNECTIONS = 16;
/** What a reverse proxy such as Tailscale Serve answers when nothing listens behind it. */
const PROXY_BACKEND_DOWN_STATUSES = new Set([502, 503, 504]);

export type HostHealthCheck =
  | { kind: 'running'; elapsedMs: number }
  | { kind: 'not-running'; elapsedMs: number; detail: string }
  | { kind: 'unreachable'; detail: string };

type RemoteRequestOptions = RequestOptions & {
  servername?: string;
  checkServerIdentity?: ReturnType<typeof pinnedServerIdentity>;
};

/**
 * Asks a linked computer, with this computer's key, for this computer's own token there: null when it
 * gives none. Set while phone access runs (relayHost.ts); a linked computer replaces its tokens after
 * an unlink, so the window's connection to it gets a new one instead of stopping.
 */
type LinkTokenRenewer = (computerId: string) => Promise<string | null>;
let linkTokenRenewer: LinkTokenRenewer | null = null;

export function setLinkTokenRenewer(renewer: LinkTokenRenewer | null): void {
  linkTokenRenewer = renewer;
}

export class RemotePaneClient {
  private normalizedBaseUrl: URL;
  /** The route the connection uses now, as prepared for dialing. */
  private currentProfile: RemotePaneConnectionProfile;
  private routes: RemoteRouteCandidate[];
  private routeIndex = 0;
  private readonly prepareRoute?: (route: RemoteRouteCandidate) => Promise<RemotePaneConnectionProfile>;
  private readonly routeRecheckMs: number;
  private readonly failoverStaleTimeoutMs: number;
  private routeRecheckTimer: NodeJS.Timeout | null = null;
  private recheckingRoutes = false;
  private readonly eventSink: PaneEventSink;
  private readonly machineId?: string;
  private readonly initialHandshakeTimeoutMs: number;
  private readonly heartbeatStaleTimeoutMs: number;
  private readonly restoreTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly maxRetryDelayMs: number;
  /** How long a write whose answer was lost is resent with its id, from when it was issued: the reconnect budget. */
  private readonly writeResendBudgetMs: number;
  private failedRequestsInARow = 0;
  private readonly recovery: RecoveryCycle;
  private readonly onConnectionStateChange?: (
    status: RemotePaneConnectionStatus,
    errorMessage?: string | null,
    metadata?: RemoteConnectionStateMetadata,
  ) => void;
  private readonly onResyncRequired?: () => void | Promise<void>;
  private readonly dnsLookup: LookupFunction;
  private readonly hostname: () => string;
  /** A relay profile's direct QUIC path and the probes that pick between it and the relay; null without `pane-direct`. */
  private readonly direct: DirectPath | null;
  /**
   * Kept-alive connections to a key-pinned host, by pin. Node opens a new connection for every
   * request that carries its own key pin, so each request paid a TLS handshake: about 25 ms on the
   * same network and 400 ms through the relay. The pin moves onto an agent, which reuses them.
   */
  private readonly pinnedAgents = new Map<string, https.Agent>();
  private eventParser = new PaneSseParser();
  private eventRequest: http.ClientRequest | null = null;
  private eventResponse: IncomingMessage | null = null;
  /**
   * Starts active: a client answers one-off requests before `connect()`, as the connection checks use it.
   * It owns the reconnect, heartbeat and outage-deadline timers.
   */
  private readonly lifecycle = new ConnectionLifecycle(undefined, 'active');
  private failoverTimer: NodeJS.Timeout | null = null;
  private lastSeenAt: string | null = null;
  /** This computer's clock (ms) when the host last sent an event or heartbeat; `lastSeenAt` is the host's. */
  private lastHeardMs: number | null = null;
  /** Retry now was asked while an attempt was in flight: if that attempt fails, the next one skips its wait. Cleared whenever the attempt ends another way. */
  private retryAskedMidAttempt = false;
  /** Bumped per stream and whenever one is closed; callbacks from an older stream are ignored. */
  private streamGeneration = 0;
  private status: RemotePaneConnectionStatus = 'connecting';
  /** From the most recent ready event: the host de-duplicates writes by request id, so a lost write is resent. */
  private deduplicatesRequestIds = false;
  private requestCount = 0;
  private readonly chatSends = new WithdrawableSends();
  /** Writes waiting for the connection; each is told about every status change. */
  private readonly statusWaiters = new Set<() => void>();
  private readonly inputQueue = new RemoteInputQueue(
    (channel, args, signal) => this.resendsWrite(channel)
      ? this.sendWrite(channel, args, signal)
      : this.invokeRequest(channel, args, signal),
    undefined,
    () => this.deduplicatesRequestIds,
  );

  constructor(
    profile: RemotePaneConnectionProfile,
    options: RemotePaneClientOptions = {},
  ) {
    this.currentProfile = profile;
    this.normalizedBaseUrl = normalizeBaseUrl(profile.baseUrl);
    this.routes = options.routes?.length ? options.routes : [{ routeId: '', kind: profile.relay ? 'relay' : 'public', profile }];
    this.prepareRoute = options.prepareRoute;
    this.routeRecheckMs = options.routeRecheckMs ?? ROUTE_RECHECK_MS;
    this.failoverStaleTimeoutMs = options.failoverStaleTimeoutMs ?? ROUTE_FAILOVER_STALE_TIMEOUT_MS;
    this.eventSink = options.eventSink ?? noopPaneEventSink;
    this.machineId = options.machineId;
    this.initialHandshakeTimeoutMs = options.initialHandshakeTimeoutMs
      ?? REMOTE_DAEMON_INITIAL_HANDSHAKE_TIMEOUT_MS;
    this.heartbeatStaleTimeoutMs = options.heartbeatStaleTimeoutMs
      ?? STALE_STREAM_TIMEOUT_MS;
    this.restoreTimeoutMs = options.restoreTimeoutMs ?? REMOTE_DAEMON_RESTORE_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REMOTE_DAEMON_REQUEST_TIMEOUT_MS;
    // A computer with a relay route retries as a relay connection does: often, and while Pane is open.
    const viaRelay = this.routes.some((route) => route.kind === 'relay');
    this.maxRetryDelayMs = options.reconnectMaxDelayMs
      ?? (viaRelay ? RELAY_MAX_RECONNECT_DELAY_MS : REMOTE_DAEMON_RECONNECT_MAX_DELAY_MS);
    this.writeResendBudgetMs = options.reconnectDurationMs ?? REMOTE_DAEMON_REQUEST_RETRY_BUDGET_MS;
    this.recovery = viaRelay
      ? relayRecoveryCycle(this.maxRetryDelayMs, options.unansweredSlowAfterMs)
      : new RecoveryCycle(Math.random, this.writeResendBudgetMs, this.maxRetryDelayMs);
    this.onConnectionStateChange = options.onConnectionStateChange;
    this.onResyncRequired = options.onResyncRequired;
    this.dnsLookup = options.dnsLookup ?? defaultLookup;
    this.hostname = options.hostname ?? getOsHostname;
    // The direct QUIC path rides on the relay route only.
    const relayRoute = this.routes.find((route) => route.kind === 'relay' && route.profile.relay);
    const directBin = relayRoute ? findPaneDirect() : null;
    this.direct = relayRoute?.profile.relay && directBin
      ? new DirectPath({
          bin: directBin,
          baseUrl: normalizeBaseUrl(relayRoute.profile.baseUrl),
          fingerprint: relayRoute.profile.relay.fingerprint,
          label: profile.label,
          log: (line) => console.log(line),
          // The client already knows the relay failed: move at once instead of waiting out the heartbeat.
          onRelayFailed: () => this.dropRelayStream(),
        })
      : null;
  }

  /** The route in use, in the shape requests take. */
  get profile(): RemotePaneConnectionProfile {
    return this.currentProfile;
  }

  /** The route the connection is on; empty for a connection with one route. */
  get routeId(): string {
    return this.routes[this.routeIndex]?.routeId ?? '';
  }

  private onRelayRoute(): boolean {
    return this.routes[this.routeIndex]?.kind === 'relay';
  }

  /** Readies route `index` and makes it the one requests use. */
  private async useRoute(index: number): Promise<void> {
    const route = this.routes[index];
    const prepared = this.prepareRoute ? await this.prepareRoute(route) : route.profile;
    this.routeIndex = index;
    this.currentProfile = prepared;
    this.normalizedBaseUrl = normalizeBaseUrl(prepared.baseUrl);
  }

  /** Route indexes to try: nearest first, with the one that just failed last. */
  private routeOrder(failedRouteId?: string): number[] {
    const order = this.routes.map((_route, index) => index);
    if (!failedRouteId || this.routes.length < 2) return order;
    return [...order.filter((index) => this.routes[index].routeId !== failedRouteId), ...order.filter((index) => this.routes[index].routeId === failedRouteId)];
  }

  /** Opens the event stream on the first route that answers. */
  private async openOnRoutes(isReconnect: boolean, resolveOnReady = false, failedRouteId?: string): Promise<void> {
    const order = this.routeOrder(failedRouteId);
    let lastError = new Error('No route to the host');
    for (const [position, index] of order.entries()) {
      const final = position === order.length - 1;
      try {
        await this.useRoute(index);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (final) throw error;
        continue;
      }
      if (!this.lifecycle.active) return;
      try {
        await this.openEventStream(isReconnect, resolveOnReady, final ? undefined : routeAttemptTimeout(this.routes[index].kind), final);
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (final || this.closedByClient || this.recoveryStopped) throw error;
        console.info(`[Pane remote daemon] ${this.currentProfile.label}: route ${this.routes[index].kind} did not answer (${getErrorMessage(error, 'unknown error')}); trying the next`);
      }
    }
    throw lastError;
  }

  /** The relay failed a probe the direct path passed: drop the stream so it reopens over the direct path or the next route now. */
  private dropRelayStream(): void {
    if (!this.onRelayRoute() || this.status !== 'connected') return;
    this.handleUnexpectedDisconnect('The relay stopped answering');
  }

  /**
   * Checks the routes nearer than the one in use and moves to the first that answers. Runs every
   * minute while on a farther route, and when the network or the app wakes.
   */
  async recheckNearerRoutes(): Promise<void> {
    if (this.recheckingRoutes || this.routeIndex === 0 || this.status !== 'connected' || !this.lifecycle.active) return;
    this.recheckingRoutes = true;
    try {
      for (let index = 0; index < this.routeIndex; index += 1) {
        const route = this.routes[index];
        let prepared: RemotePaneConnectionProfile;
        try {
          prepared = this.prepareRoute ? await this.prepareRoute(route) : route.profile;
        } catch {
          continue;
        }
        const health = await this.checkHealthAt(prepared, routeAttemptTimeout(route.kind));
        if (health.kind !== 'running' || this.status !== 'connected' || !this.lifecycle.active) continue;
        console.info(`[Pane remote daemon] ${this.currentProfile.label}: moving back to ${route.kind}`);
        await this.moveToRoute(index);
        return;
      }
    } finally {
      this.recheckingRoutes = false;
    }
  }

  /** Reopens the stream on route `index` now, the way a reconnect does; on failure the usual recovery takes over. */
  private async moveToRoute(index: number): Promise<void> {
    const previous = this.routes[this.routeIndex]?.routeId;
    this.closeStream();
    this.armDeadline();
    try {
      await this.useRoute(index);
      await this.openEventStream(true, false, ROUTE_ATTEMPT_TIMEOUT_MS, false);
    } catch {
      // The nearer route answered its check but not the stream: carry on over the others.
      if (this.closedByClient) return;
      const failed = this.routes[index]?.routeId ?? previous;
      await this.openOnRoutes(true, false, failed).catch((error) => {
        this.scheduleReconnect(getErrorMessage(error, 'Remote host unavailable'), failed);
      });
    }
  }

  private armRouteRecheck(): void {
    this.clearRouteRecheck();
    if (this.routeIndex === 0 || this.closedByClient) return;
    this.routeRecheckTimer = setInterval(() => void this.recheckNearerRoutes(), this.routeRecheckMs);
  }

  private clearRouteRecheck(): void {
    if (this.routeRecheckTimer) clearInterval(this.routeRecheckTimer);
    this.routeRecheckTimer = null;
  }

  private get closedByClient(): boolean {
    return this.lifecycle.phase === 'disconnected';
  }

  /** While the system sleeps: no stream, heartbeat or reconnect until resume(). */
  private get suspended(): boolean {
    return this.lifecycle.phase === 'suspended';
  }

  private get recoveryStopped(): boolean {
    return this.lifecycle.phase === 'stopped';
  }

  /** Ends the event stream in use: its later callbacks are ignored and nothing keeps its sockets. */
  private closeStream(reason?: Error): void {
    this.streamGeneration += 1;
    const response = this.eventResponse;
    const request = this.eventRequest;
    this.eventResponse = null;
    this.eventRequest = null;
    this.eventParser.reset();
    this.clearHeartbeatStaleTimer();
    if (response && !response.destroyed) response.destroy(reason);
    if (request && !request.destroyed) request.destroy(reason);
  }

  /** A renewal running for this connection, shared by every request the old token failed. */
  private renewing: Promise<boolean> | null = null;

  /**
   * The route's link token was refused: asks the linked computer for a new one with this computer's key and
   * puts it on each route that had the old one. False for a read-only token, a route not pinned to a
   * computer's key, or when the computer gives none.
   */
  private renewLinkToken(): Promise<boolean> {
    const { relay, token } = this.currentProfile;
    if (!relay || !token || tokenAccess(token) === 'read' || !linkTokenRenewer) return Promise.resolve(false);
    const renewer = linkTokenRenewer;
    this.renewing ??= renewer(relay.computerId).then((renewed) => {
      // Replaced meanwhile, by a saved route the connection adopted.
      if (this.currentProfile.token !== token) return true;
      if (!renewed) return false;
      this.currentProfile = { ...this.currentProfile, token: renewed };
      this.routes = this.routes.map((route) => (route.profile.token === token ? { ...route, profile: { ...route.profile, token: renewed } } : route));
      return true;
    }, () => false).finally(() => { this.renewing = null; });
    return this.renewing;
  }

  /** A codeless profile without a password relies on Tailscale identity alone. */
  private authorizationHeader(): { Authorization?: string } {
    return this.profile.token ? { Authorization: `Bearer ${this.profile.token}` } : {};
  }

  /**
   * Takes the computer's routes as saved now (reordered, or with routes it reported). False when
   * the route in use is gone or changed, so the connection must be made again.
   */
  adoptRoutes(routes: readonly RemoteRouteCandidate[]): boolean {
    const current = this.routes[this.routeIndex];
    const index = routes.findIndex((route) => route.routeId === current.routeId && route.profile.id === current.profile.id
      && route.profile.token === current.profile.token
      && (route.profile.tailnetMachine ? route.profile.tailnetMachine === current.profile.tailnetMachine : route.profile.baseUrl === current.profile.baseUrl));
    if (index < 0) return false;
    this.routes = [...routes];
    this.routeIndex = index;
    if (this.status === 'connected') this.armRouteRecheck();
    return true;
  }

  async connect(options: RemotePaneClientConnectOptions = {}): Promise<void> {
    this.lifecycle.connect();
    this.recovery.reset();
    this.armDeadline();
    try {
      await this.openOnRoutes(false, options.resolveOnReady);
    } catch (error) {
      const message = getErrorMessage(error, 'Failed to connect to remote daemon event stream');
      if (options.retryOnInitialFailure ?? true) {
        this.scheduleReconnect(message);
      } else {
        this.reportStatus('error', message, message);
      }
      throw error;
    }
  }

  async retryNow(): Promise<void> {
    if (this.closedByClient || this.suspended) return;
    // An in-flight handshake/restoration already owns this attempt. It may have been dialed before the
    // host came back and be about to time out, so the attempt after it does not wait out the backoff.
    if (this.eventRequest && !this.lifecycle.isArmed('reconnect') && !this.recoveryStopped) {
      if (this.status !== 'connected') this.retryAskedMidAttempt = true;
      return;
    }
    this.lifecycle.clear('reconnect');
    if (this.recoveryStopped) { this.recovery.reset(); this.lifecycle.connect(); }
    this.armDeadline();
    try { await this.openOnRoutes(true); }
    catch (error) { this.scheduleReconnect(getErrorMessage(error, 'Remote host unavailable')); }
  }

  async disconnect(): Promise<void> {
    this.lifecycle.disconnect();
    this.retryAskedMidAttempt = false;
    this.closeStream();
    this.inputQueue.cancel(new Error('Remote Pane disconnected; pending terminal input was discarded'));
    for (const waiter of [...this.statusWaiters]) waiter();
    this.clearRouteRecheck();
    this.dropPinnedConnections();
    void this.direct?.close();
  }

  /** Closes the kept-alive connections: after a drop or sleep they may be dead, and the next request opens its own. */
  private dropPinnedConnections(): void {
    for (const agent of this.pinnedAgents.values()) agent.destroy();
    this.pinnedAgents.clear();
  }

  /** True while the host de-duplicates writes: a write issued while reconnecting waits instead of being refused. */
  get resendsWrites(): boolean {
    return this.deduplicatesRequestIds;
  }

  async invoke(channel: string, args: unknown[]): Promise<JsonValue | undefined> {
    if (channel === 'chat-tab:send') {
      const { operationId } = decodeBoundary(args[1], boundary.object({ operationId: boundary.string }));
      return this.chatSends.run(operationId, signal => this.resendsWrite(channel) ? this.sendWrite(channel, args, signal) : this.invokeRetried(channel, args, signal));
    }
    if (!retriesRequest(channel) || this.resendsWrite(channel)) return this.inputQueue.invoke(channel, args);
    return this.invokeRetried(channel, args);
  }

  /** Sends what is safe to repeat until it is answered, for as long as the retry budget lasts. */
  private async invokeRetried(channel: string, args: unknown[], signal?: AbortSignal): Promise<JsonValue | undefined> {
    const started = Date.now();
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.invokeRequest(channel, args, signal);
      } catch (error) {
        const wait = backoffDelayMs(attempt, Math.random, this.maxRetryDelayMs);
        const interrupted = error instanceof PaneError && INTERRUPTION_CODES.has(error.code);
        if (this.closedByClient || signal?.aborted || !interrupted || Date.now() - started + wait > REMOTE_DAEMON_REQUEST_RETRY_BUDGET_MS) throw error;
        await new Promise(resolve => setTimeout(resolve, wait));
        if (signal?.aborted) throw error;
      }
    }
  }

  /** Stops resending a chat message the person took back. */
  withdrawChatSend(operationId: string): void { this.chatSends.withdraw(operationId); }

  /** One raw byte stream to a forwarded port on the host, signed in like every other request. */
  openPortStream(port: number): WebSocket {
    return this.openStream(`ports/${port}`);
  }

  /** The host's live dictation stream: audio in, Deepgram's frames back, with the key the host holds. */
  openVoiceStream(): WebSocket {
    return this.openStream('voice/deepgram-stream');
  }

  private openStream(path: string): WebSocket {
    const endpoint = new URL(path, this.normalizedBaseUrl);
    const lookup = createTailscaleFallbackLookup(this.profile, endpoint, this.dnsLookup);
    const options: ClientOptions & { lookup?: LookupFunction } = { headers: this.authorizationHeader() };
    if (lookup) options.lookup = lookup;
    if (this.profile.relay) options.agent = this.direct?.agent() ?? new https.Agent({ checkServerIdentity: pinnedServerIdentity(this.profile.relay.fingerprint, this.profile.label) });
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
    return new WebSocket(endpoint, options);
  }

  /** Streams a preview file from the host's /media route, passing the byte range through. */
  async fetchMedia(file: { sessionId: string; filePath: string }, request: Request): Promise<Response> {
    const endpoint = new URL('media', this.normalizedBaseUrl);
    endpoint.searchParams.set('sessionId', file.sessionId);
    endpoint.searchParams.set('filePath', file.filePath);
    const requestHeaders: http.OutgoingHttpHeaders = {
      ...this.authorizationHeader(),
      'X-Pane-Remote-Runtime-Id': REMOTE_RUNTIME_ID,
    };
    const range = request.headers.get('Range');
    if (range) requestHeaders.Range = range;
    return await new Promise<Response>((resolve, reject) => {
      const outgoing = createRequest(endpoint, this.buildRequestOptions(endpoint, {
        method: request.method === 'HEAD' ? 'HEAD' : 'GET',
        signal: request.signal,
        headers: requestHeaders,
      }), (response) => {
        const status = response.statusCode ?? 502;
        const headers = new Headers();
        for (const name of MEDIA_RESPONSE_HEADERS) {
          const value = decodeOptionalBoundary(response.headers[name], boundary.string);
          if (value !== undefined) headers.set(name, value);
        }
        if (request.method === 'HEAD' || NULL_BODY_STATUSES.has(status)) {
          response.resume();
          resolve(new Response(null, { status, headers }));
          return;
        }
        // SAFETY: Node's toWeb adapter produces a byte stream from the HTTP response.
        resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, { status, headers }));
      });
      outgoing.on('error', reject);
      outgoing.end();
    });
  }

  /**
   * A timed GET /health. A refusal, or a proxy answering 502-504, means nothing serves Pane on a
   * host that answered; a timeout or failed lookup means the host itself was not reached.
   */
  async checkHealth(timeoutMs = CONNECTION_CHECK_TIMEOUT_MS): Promise<HostHealthCheck> {
    return this.checkHealthAt(this.currentProfile, timeoutMs);
  }

  private async checkHealthAt(profile: RemotePaneConnectionProfile, timeoutMs: number): Promise<HostHealthCheck> {
    const endpoint = new URL('health', normalizeBaseUrl(profile.baseUrl));
    const startedAt = Date.now();
    const result = await this.timedGet(endpoint, {}, timeoutMs, profile);
    const elapsedMs = Date.now() - startedAt;
    if ('statusCode' in result) {
      return PROXY_BACKEND_DOWN_STATUSES.has(result.statusCode)
        ? { kind: 'not-running', elapsedMs, detail: `HTTP ${result.statusCode}` }
        : { kind: 'running', elapsedMs };
    }
    return result.code === 'ECONNREFUSED'
      ? { kind: 'not-running', elapsedMs, detail: result.message }
      : { kind: 'unreachable', detail: result.message };
  }

  /**
   * The round trip to the host over the route in use, in whole ms: two GET /health on one kept-alive
   * connection, timing the second, so the TCP and TLS handshakes do not count. Null when it does not answer.
   */
  async measureLatency(timeoutMs = CONNECTION_CHECK_TIMEOUT_MS): Promise<number | null> {
    const endpoint = new URL('health', this.normalizedBaseUrl);
    const options = this.buildRequestOptions(endpoint, { method: 'GET' });
    // Node never reuses a socket for a request that carries its own key pin, so the pin moves onto an agent of its own.
    // The direct path's agent already keeps its connection.
    if (options.agent) return this.timeTwoGets(endpoint, options, timeoutMs);
    const { checkServerIdentity, ...rest } = options;
    const agentOptions: https.AgentOptions = { keepAlive: true, maxSockets: 1 };
    if (checkServerIdentity) agentOptions.checkServerIdentity = checkServerIdentity;
    const agent = endpoint.protocol === 'https:' ? new https.Agent(agentOptions) : new http.Agent(agentOptions);
    try {
      return await this.timeTwoGets(endpoint, { ...rest, agent }, timeoutMs);
    } finally {
      agent.destroy();
    }
  }

  private async timeTwoGets(endpoint: URL, options: RemoteRequestOptions, timeoutMs: number): Promise<number | null> {
    // One deadline for both requests, so "no answer" takes at most timeoutMs.
    const deadlineAt = performance.now() + timeoutMs;
    let elapsed = 0;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const startedAt = performance.now();
      const answered = await new Promise<boolean>((resolve) => {
        const request = createRequest(endpoint, options, (response) => {
          const ok = !PROXY_BACKEND_DOWN_STATUSES.has(response.statusCode ?? 0);
          // Read to the end, so the connection is free for the second request.
          response.on('end', () => resolve(ok)).resume();
        });
        const deadline = setTimeout(() => request.destroy(new Error('no answer')), Math.max(0, deadlineAt - startedAt));
        request.on('error', () => resolve(false));
        // A connection dropped mid-answer closes without an error or an end; the first outcome wins.
        request.on('close', () => { clearTimeout(deadline); resolve(false); });
        request.end();
      });
      if (!answered) return null;
      elapsed = performance.now() - startedAt;
    }
    return Math.max(1, Math.round(elapsed));
  }

  /** Whether the host accepts this profile's sign-in, without opening an event stream. */
  async checkSignIn(timeoutMs = CONNECTION_CHECK_TIMEOUT_MS): Promise<'accepted' | 'rejected'> {
    const endpoint = buildRemoteEndpoint(this.normalizedBaseUrl, 'events');
    endpoint.searchParams.set('auth_check', '1');
    const result = await this.timedGet(endpoint, this.authorizationHeader(), timeoutMs);
    // Anything else is left to the real connect, which reports it on the workspace row.
    return 'statusCode' in result && (result.statusCode === 401 || result.statusCode === 403) ? 'rejected' : 'accepted';
  }

  private timedGet(
    endpoint: URL,
    headers: http.OutgoingHttpHeaders,
    timeoutMs: number,
    profile: RemotePaneConnectionProfile = this.currentProfile,
  ): Promise<{ statusCode: number } | { code: string | undefined; message: string }> {
    const options = this.buildRequestOptions(endpoint, { method: 'GET', headers }, profile);
    // A probe tests the route itself, so it opens its own connection: a kept-alive socket from before a network change may be dead.
    options.agent ??= false;
    return new Promise((resolve) => {
      const request = createRequest(endpoint, options, (response) => {
        response.resume();
        resolve({ statusCode: response.statusCode ?? 0 });
      });
      // An absolute deadline, so a host that accepts the connection and never answers still fails.
      const deadline = setTimeout(() => {
        request.destroy(Object.assign(new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`), { code: 'ETIMEDOUT' }));
      }, timeoutMs);
      request.on('error', (error: NodeJS.ErrnoException) => resolve({ code: error.code, message: error.message }));
      request.on('close', () => clearTimeout(deadline));
      request.end();
    });
  }

  /** Drops the event stream for system sleep so it neither times out nor retries. */
  suspend(): void {
    if (this.closedByClient || this.suspended) return;
    // A connection that gave up stays stopped through sleep; one mid-outage keeps its deadline.
    this.lifecycle.suspend();
    this.retryAskedMidAttempt = false;
    this.closeStream();
    this.clearRouteRecheck();
    this.dropPinnedConnections();
    void this.direct?.update(undefined);
  }

  /** Sleep does not extend an outage that was already in progress. */
  resume(): void {
    if (!this.lifecycle.resume()) return;
    if (!this.recovery.remainingMs) { this.expireRecovery(); return; }
    this.armDeadline();
    // Waking may have changed networks: nearest route first.
    void this.openOnRoutes(true).catch((error) => {
      this.scheduleReconnect(getErrorMessage(error, 'Failed to reconnect to remote daemon event stream'));
    });
  }

  private resendsWrite(channel: string): boolean {
    return this.deduplicatesRequestIds && !REMOTE_READ_CHANNELS.has(channel) && !REMOTE_RESTORE_CHANNELS.has(channel) && !REMOTE_SEND_ONCE_CHANNELS.has(channel);
  }

  /**
   * Sends a write with one request id for its whole life. It waits while the connection recovers
   * and, when its answer is lost, is resent with the same id, which the host runs only once.
   */
  private async sendWrite(channel: string, args: unknown[], signal?: AbortSignal): Promise<JsonValue | undefined> {
    const requestId = `${REMOTE_RUNTIME_ID}:${Date.now().toString(36)}:${++this.requestCount}:${Math.random().toString(36).slice(2, 8)}`;
    const started = Date.now();
    let sent = false;
    for (let attempt = 0; ; attempt += 1) {
      const waited = await this.whenConnected(this.writeResendBudgetMs - (Date.now() - started), signal);
      // Checked again before every send: time asleep can pass the deadline without any timer firing.
      const outcome = waited === 'connected' && Date.now() - started >= this.writeResendBudgetMs ? 'timeout' : waited;
      if (outcome !== 'connected' && !sent) {
        throw new PaneError('ERR_REMOTE_OFFLINE',
          `Remote connection interrupted: the action was not sent because the connection to ${this.profile.label} was not restored. Nothing was changed.`,
          'Reconnect with Retry now, then submit it again.');
      }
      if (outcome !== 'connected') throw this.unconfirmedWrite(outcome === 'timeout' ? 'for five minutes' : 'until the connection gave up');
      if (sent && !this.deduplicatesRequestIds) {
        throw new PaneError('ERR_REMOTE_DELIVERY_UNKNOWN',
          `Delivery unknown: the answer was lost, and ${this.profile.label} now runs an older Pane that could run the action twice, so Pane did not resend it. It may have completed.`,
          `Check ${this.profile.label} before trying again.`);
      }
      sent = true;
      try {
        return await this.invokeRequest(channel, args, signal, requestId);
      } catch (error) {
        // A host whose memory of answers is full refused the write before running it.
        const interrupted = error instanceof PaneError && (INTERRUPTION_CODES.has(error.code) || error.code === REMOTE_WRITES_BUSY_CODE);
        if (!interrupted || signal?.aborted || this.closedByClient) throw error;
        const wait = backoffDelayMs(attempt, Math.random, this.maxRetryDelayMs);
        if (Date.now() - started + wait > this.writeResendBudgetMs) throw this.unconfirmedWrite('for five minutes');
        await new Promise(resolve => setTimeout(resolve, wait));
      }
    }
  }

  private unconfirmedWrite(howLong: string): PaneError {
    return new PaneError('ERR_REMOTE_DELIVERY_UNKNOWN',
      `Delivery unknown: Pane resent the action to ${this.profile.label} ${howLong} without a confirmation. It may have completed.`,
      `Check ${this.profile.label} before trying again.`);
  }

  /** Resolves once connected, when recovery gives up or the write is canceled ('stopped'), or after `timeoutMs`. */
  private whenConnected(timeoutMs: number, signal?: AbortSignal): Promise<'connected' | 'stopped' | 'timeout'> {
    const current = (): 'connected' | 'stopped' | null => {
      if (this.closedByClient || this.recoveryStopped || this.status === 'error' || signal?.aborted) return 'stopped';
      return this.status === 'connected' ? 'connected' : null;
    };
    const now = current();
    if (now) return Promise.resolve(now);
    if (timeoutMs <= 0) return Promise.resolve('timeout');
    return new Promise((resolve) => {
      const finish = (outcome: 'connected' | 'stopped' | 'timeout'): void => {
        clearTimeout(timer);
        this.statusWaiters.delete(check);
        signal?.removeEventListener('abort', check);
        resolve(outcome);
      };
      const check = (): void => {
        const outcome = current();
        if (outcome) finish(outcome);
      };
      const timer = setTimeout(() => finish('timeout'), timeoutMs);
      this.statusWaiters.add(check);
      signal?.addEventListener('abort', check);
    });
  }

  private async invokeRequest(channel: string, args: unknown[], signal?: AbortSignal, requestId?: string, renewed = false): Promise<JsonValue | undefined> {
    const endpoint = buildRemoteEndpoint(this.normalizedBaseUrl, 'invoke');
    const sentWith = this.currentProfile.token;
    let payload: RemoteInvokeResponsePayload;
    const generation = this.streamGeneration;
    // Reads and viewer bookkeeping change nothing the person must check, so losing one is only an interruption.
    const nothingToCheck = REMOTE_READ_CHANNELS.has(channel) || REMOTE_RESTORE_CHANNELS.has(channel);
    // A kept-alive connection can die unnoticed, losing the request sent on it. That only costs a
    // retry for a read, bookkeeping that is safe to repeat, or a write the host runs once per id;
    // anything else keeps its own connection.
    const sharesConnection = (nothingToCheck && !RUNS_EVERY_TIME_CHANNELS.has(channel)) || requestId !== undefined;
    const request: RequestOptions = {
      method: 'POST', signal,
      headers: {
        ...this.authorizationHeader(),
        'Content-Type': 'application/json; charset=utf-8',
        'X-Pane-Remote-Runtime-Id': REMOTE_RUNTIME_ID,
      },
    };
    try {
      const response = await requestJson(
        endpoint,
        this.buildRequestOptions(endpoint, request, this.currentProfile, sharesConnection),
        JSON.stringify(requestId ? { channel, args, requestId } : { channel, args }),
        this.requestTimeoutMs,
        // The host may have closed a kept-alive connection as this request went out on it: send it once
        // more on its own connection. Not when this client closed the connection itself, on leaving the host.
        sharesConnection ? { options: this.buildRequestOptions(endpoint, request), allowed: () => !this.closedByClient } : undefined,
      );
      // A host that keeps one command from this device still accepts its sign-in: only that call fails.
      const commandRefused = response.statusCode === 403 && response.body.includes('"ERR_WORKSPACE_ONLY_COMMAND"');
      if ((response.statusCode === 401 || response.statusCode === 403) && !commandRefused) {
        // A linked computer that replaced its tokens: once with this computer's own.
        if (!renewed && (this.currentProfile.token !== sentWith || await this.renewLinkToken())) return this.invokeRequest(channel, args, signal, requestId, true);
        this.stopRecovery('The host rejected your credentials. Open connection settings to sign in again.');
        throw new PaneError('ERR_REMOTE_AUTH', 'The host rejected your credentials.', 'Open connection settings to sign in again.');
      }
      try {
        payload = parseJsonResponse(response, 'Remote daemon returned an invalid invoke response', remoteInvokeResponseSchema);
      } catch (error) {
        // A host that de-duplicates answers every write with an envelope. A 404 or 5xx without one, or
        // a body that is not JSON at all, came from the path to it (a proxy while the route is down),
        // so the write is resent; JSON that fails the schema is the host's, a version mismatch.
        if (requestId && (response.statusCode === 404 || response.statusCode >= 500 || !isJson(response.body))) throw new Error(`HTTP ${response.statusCode} without an answer`);
        throw error;
      }
      this.failedRequestsInARow = 0;
    } catch (error) {
      if (error instanceof PaneError) throw error;
      // One failed request fails only itself while heartbeats arrive; a run of them reconnects.
      // A request that retries never counts: heartbeats decide liveness while it waits.
      const counts = !retriesRequest(channel) && !requestId && !signal?.aborted && generation === this.streamGeneration && !this.closedByClient;
      const reconnect = counts && ++this.failedRequestsInARow >= MAX_FAILED_REQUESTS_IN_A_ROW;
      const failure = new PaneError(nothingToCheck ? 'ERR_REMOTE_TRANSPORT' : 'ERR_REMOTE_DELIVERY_UNKNOWN',
        nothingToCheck ? `Remote connection interrupted: the host response was incomplete.${reconnect ? ' Pane is reconnecting.' : ''}`
          : `Delivery unknown: the remote response was interrupted. The action may have completed${retriesRequest(channel) ? '' : '; it was not replayed'}.`,
        reconnect ? 'Wait for reconnection and check the destination before trying again.' : 'Check the destination before trying again.');
      if (reconnect) {
        this.handleUnexpectedDisconnect(`${MAX_FAILED_REQUESTS_IN_A_ROW} requests in a row failed: ${getErrorMessage(error, 'no response')}`);
      }
      throw failure;
    }
    // An answer to a request id is the command's own answer, whichever stream it arrived on.
    if (this.closedByClient || (!requestId && generation !== this.streamGeneration)) {
      throw new PaneError('ERR_REMOTE_STALE_RESPONSE', nothingToCheck ? 'Remote connection interrupted: the host changed before its response arrived.' : `Delivery unknown: ${this.profile.label} changed connection before the response arrived.`, 'Check the original destination before trying again.');
    }

    if (!payload.ok) {
      throw new PaneError(payload.error.code ?? 'ERR_REMOTE_DAEMON_REQUEST_FAILED', payload.error.message, payload.error.next);
    }

    return payload.result;
  }

  private async openEventStream(isReconnect: boolean, resolveOnReady = false, handshakeTimeoutMs?: number, final = true): Promise<void> {
    this.lifecycle.clear('reconnect');
    const generation = ++this.streamGeneration;
    this.failedRequestsInARow = 0;
    const isStale = (): boolean => generation !== this.streamGeneration || this.closedByClient || this.recoveryStopped;
    const openedAt = performance.now();
    let readyAt = openedAt;
    this.reportStatus(isReconnect ? 'reconnecting' : 'connecting', 'opening the event stream');

    const endpoint = buildRemoteEndpoint(this.normalizedBaseUrl, 'events');

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let readyReceived = false;
      let handshakeTimer: NodeJS.Timeout | null = null;
      let request: http.ClientRequest | null = null;

      const clearHandshakeTimer = (): void => {
        if (handshakeTimer) {
          clearTimeout(handshakeTimer);
          handshakeTimer = null;
        }
      };

      const rejectBeforeReady = (message: string, destroyStream = false): void => {
        if (settled) {
          return;
        }

        if (isStale()) {
          // A newer stream owns the shared fields; this attempt just ends.
          settled = true;
          clearHandshakeTimer();
          resolve();
          return;
        }

        settled = true;
        clearHandshakeTimer();
        const activeResponse = this.eventResponse;
        const activeRequest = this.eventRequest ?? request;
        this.handleInitialConnectionFailure();

        if (destroyStream) {
          if (activeResponse && !activeResponse.destroyed) {
            activeResponse.destroy(new Error(message));
          }

          if (activeRequest && !activeRequest.destroyed) {
            activeRequest.destroy(new Error(message));
          }
        }

        reject(new Error(message));
      };

      // The handshake waits for the ready event; restoration then gets its own, longer limit.
      const armTimeout = (timeoutMs: number, message: string): void => {
        clearHandshakeTimer();
        handshakeTimer = setTimeout(() => {
          if (isStale()) { resolve(); return; }
          if (settled) { this.handleUnexpectedDisconnect(message); return; }
          rejectBeforeReady(message, true);
        }, Math.min(timeoutMs, this.recovery.remainingMs));
      };
      const handshakeMs = Math.min(handshakeTimeoutMs ?? this.initialHandshakeTimeoutMs, this.initialHandshakeTimeoutMs);
      armTimeout(handshakeMs, `Timed out waiting for remote daemon ready event after ${handshakeMs}ms`);

      const headers: http.OutgoingHttpHeaders = {
        ...this.authorizationHeader(),
        Accept: 'text/event-stream',
        'X-Pane-Client-Label': this.profile.label,
        // Percent-encoded: a Mac's name ("Sam’s MacBook Pro") is not a valid raw header value. The host decodes it.
        'X-Pane-Client-Device-Label': encodeURIComponent(getRemoteClientDeviceLabel(this.hostname)),
        'X-Pane-Remote-Runtime-Id': REMOTE_RUNTIME_ID,
      };
      // Names this install, so the host knows it reads its cards ("Show cards on").
      if (this.machineId) headers['X-Pane-Machine-Id'] = this.machineId;
      request = createRequest(endpoint, this.buildRequestOptions(endpoint, { method: 'GET', headers }), async (response) => {
        if (response.statusCode !== 200) {
          try {
            const body = await readResponseBody(response);
            if (isStale()) { resolve(); return; }
            const message = extractRemoteErrorMessage(body)
              ?? `Remote daemon event stream failed with status ${response.statusCode ?? 'unknown'}`;
            rejectBeforeReady(message, true);
            // One route refusing the credential leaves the others to try.
            if (final && (response.statusCode === 401 || response.statusCode === 403)) {
              // A linked computer that replaced its tokens: the next attempt uses this computer's own.
              const renewing = this.renewLinkToken();
              void renewing.then((renewedToken) => {
                if (!renewedToken) this.stopRecovery('The host rejected your credentials. Open connection settings to sign in again.');
              });
            }
          } catch (error) {
            rejectBeforeReady(getErrorMessage(error, 'Remote response interrupted'), true);
          }
          return;
        }

        if (isStale()) {
          response.destroy();
          return;
        }

        this.eventResponse = response;
        this.eventParser.reset();

        response.on('data', (chunk: Buffer) => {
          if (isStale()) return;
          const events = this.eventParser.pushBytes(chunk);
          for (const event of events) {
            if (event.event === 'ready') {
              if (readyReceived) continue;
              const readyPayload = parseRemoteReadyEventPayload(event.data);
              if (!readyPayload) { rejectBeforeReady('Invalid remote ready event', true); return; }
              readyReceived = true;
              this.deduplicatesRequestIds = readyPayload.deduplicatesRequestIds === true;
              this.markRemoteSeen();
              armTimeout(this.restoreTimeoutMs, `Workspace restoration timed out after ${this.restoreTimeoutMs}ms`);
              if (resolveOnReady && !settled) { settled = true; resolve(); }
              const host: Pick<RemoteConnectionStateMetadata, 'hostVersion' | 'hostMachineId' | 'hostRoutes' | 'hostWorkspaceEntries' | 'hostProfileChanges' | 'hostProfileChangesLoginOff'> = {
                hostVersion: readyPayload.paneVersion,
                hostMachineId: readyPayload.machineId,
                hostWorkspaceEntries: readyPayload.workspaceEntries === true,
                hostProfileChanges: readyPayload.profileChanges,
                hostProfileChangesLoginOff: readyPayload.profileChangesLoginOff,
              };
              const hostRoutes = decodeComputerRoutesReport(readyPayload.computer);
              if (hostRoutes) host.hostRoutes = hostRoutes;
              readyAt = performance.now();
              this.reportStatus('restoring', `host ready in ${Math.round(readyAt - openedAt)} ms`, null, host);
              void Promise.resolve().then(() => this.onResyncRequired?.()).then(() => {
                if (!isStale()) {
                  clearHandshakeTimer();
                  this.lifecycle.clear('deadline');
                  this.recovery.reset(true);
                  this.retryAskedMidAttempt = false;
                  this.reportStatus('connected', `workspace restored in ${Math.round(performance.now() - readyAt)} ms`);
                  this.armRouteRecheck();
                  if (this.onRelayRoute()) void this.refreshDirectPath();
                }
                if (!settled) { settled = true; resolve(); }
              }, error => {
                const message = getErrorMessage(error, 'Remote restoration failed');
                if (settled && !isStale()) this.handleUnexpectedDisconnect(message);
                else rejectBeforeReady(message, true);
              });
              continue;
            }

            if (event.event === 'heartbeat') {
              const heartbeatPayload = parseRemoteHeartbeatPayload(event.data);
              this.markRemoteSeen(heartbeatPayload?.timestamp);
              continue;
            }

            if (event.event !== 'daemon-event') {
              continue;
            }

            try {
              const envelope = decodeBoundary(JSON.parse(event.data), remoteEventEnvelopeSchema);
              if (!isPaneDaemonEventChannel(envelope.channel)) {
                continue;
              }

              this.markRemoteSeen(envelope.timestamp);
              this.eventSink.send(envelope.channel, ...envelope.args);
            } catch (error) {
              console.error('[Pane remote daemon] Failed to parse daemon event payload', error);
            }
          }
        });

        response.on('error', (error) => {
          const message = getErrorMessage(error, 'Remote daemon event stream errored');
          if (readyReceived && settled) {
            if (!isStale()) this.handleUnexpectedDisconnect(message);
            return;
          }

          rejectBeforeReady(message);
        });

        response.on('end', () => {
          const message = 'Remote daemon event stream ended';
          if (readyReceived && settled) {
            if (!isStale()) this.handleUnexpectedDisconnect(message);
            return;
          }

          rejectBeforeReady(message);
        });

        response.on('close', () => {
          const message = 'Remote daemon event stream closed';
          if (readyReceived && settled) {
            if (!isStale()) this.handleUnexpectedDisconnect(message);
            return;
          }

          rejectBeforeReady(message);
        });
      });

      this.eventRequest = request;

      request.on('error', (error) => {
        const message = getErrorMessage(error, 'Failed to connect to remote daemon event stream');
        rejectBeforeReady(message);
      });

      request.end();
    });
  }

  /** Asks the computer for its direct endpoint after each connect, so a changed address or restarted helper is picked up. */
  private async refreshDirectPath(): Promise<void> {
    if (!this.direct) return;
    try {
      const computer = decodeBoundary(await this.invokeRequest(RELAY_CLIENT_COMMANDS.computer, []), relayComputerDirectSchema);
      await this.direct.update(computer?.direct);
    } catch (error) {
      // An older computer without direct paths, or a failed request: the relay keeps carrying everything.
      console.warn(`[Pane remote daemon] ${this.profile.label}: no direct path: ${getErrorMessage(error, 'unknown error')}`);
    }
  }

  /** `sharesConnection`: a key-pinned host's request may ride a kept-alive connection instead of opening its own. */
  private buildRequestOptions(endpoint: URL, options: RequestOptions, profile: RemotePaneConnectionProfile = this.currentProfile, sharesConnection = false): RemoteRequestOptions {
    const lookup = createTailscaleFallbackLookup(profile, endpoint, this.dnsLookup);
    const requestOptions: RemoteRequestOptions = { ...options };
    if (lookup) {
      requestOptions.lookup = lookup;
    }
    if (endpoint.protocol === 'https:') {
      requestOptions.servername = endpoint.hostname;
      if (this.direct && profile === this.currentProfile && this.onRelayRoute()) requestOptions.agent = this.direct.agent();
      if (profile.relay && sharesConnection && !requestOptions.agent) requestOptions.agent = this.pinnedAgent(profile.relay.fingerprint, profile.label);
      else if (profile.relay) requestOptions.checkServerIdentity = pinnedServerIdentity(profile.relay.fingerprint, profile.label);
    }
    return requestOptions;
  }

  private pinnedAgent(fingerprint: string, label: string): https.Agent {
    let agent = this.pinnedAgents.get(fingerprint);
    if (!agent) {
      agent = new https.Agent({ keepAlive: true, maxSockets: PINNED_CONNECTIONS, checkServerIdentity: pinnedServerIdentity(fingerprint, label) });
      this.pinnedAgents.set(fingerprint, agent);
    }
    return agent;
  }

  private handleInitialConnectionFailure(): void {
    this.eventResponse = null;
    this.eventRequest = null;
    this.eventParser.reset();
    this.clearHeartbeatStaleTimer();
  }

  private handleUnexpectedDisconnect(message: string): void {
    const failedRouteId = this.routes.length > 1 ? this.routeId : undefined;
    this.clearRouteRecheck();
    // The network may have changed under the kept-alive connections: later requests open new ones.
    // The old ones finish what they carry, and their idle sockets close when the host times them out.
    this.pinnedAgents.clear();
    // A host that de-duplicates gets the in-flight input resent with its id, then the queued input in order.
    if (!this.deduplicatesRequestIds) this.inputQueue.cancel(new Error(message));
    this.closeStream(new Error(message));
    if (!this.lifecycle.active) return;

    // Another route may carry it at once; the backoff starts only when none does.
    if (failedRouteId !== undefined) {
      this.reportStatus('reconnecting', `${message}; trying the other routes`, message);
      this.armDeadline();
      void this.openOnRoutes(true, false, failedRouteId).catch((error) => {
        this.scheduleReconnect(getErrorMessage(error, message), failedRouteId);
      });
      return;
    }
    this.scheduleReconnect(message);
  }

  private armDeadline(): void {
    if (this.lifecycle.isArmed('deadline') || !Number.isFinite(this.recovery.remainingMs)) return;
    this.lifecycle.arm('deadline', () => this.expireRecovery(), this.recovery.remainingMs);
  }

  private expireRecovery(): void {
    this.stopRecovery('Could not reconnect within five minutes. Your workspace is kept. Choose Retry now or switch machine.');
  }

  private stopRecovery(message: string): void {
    if (!this.lifecycle.stop()) return;
    this.retryAskedMidAttempt = false;
    this.closeStream();
    // A host that de-duplicates has its waiting writes end themselves, each saying whether it was sent.
    if (!this.deduplicatesRequestIds) this.inputQueue.cancel(new Error(message));
    this.reportStatus('error', message, message);
  }

  private scheduleReconnect(message: string, failedRouteId?: string): void {
    if (!this.lifecycle.active || this.lifecycle.isArmed('reconnect')) return;
    this.armDeadline();
    const delay = this.retryAskedMidAttempt ? 0 : this.recovery.nextDelay();
    this.retryAskedMidAttempt = false;
    if (delay === null) { this.expireRecovery(); return; }
    this.reportStatus('reconnecting', `${message}; retrying in ${delay}ms`, message);
    this.lifecycle.arm('reconnect', () => {
      if (!this.recovery.remainingMs) { this.expireRecovery(); return; }
      void this.openOnRoutes(true, false, failedRouteId).catch(error => {
        this.scheduleReconnect(getErrorMessage(error, 'Failed to reconnect to remote daemon event stream'), failedRouteId);
      });
    }, delay);
  }

  /** Each status change is logged with its reason, so a reported drop can be traced. */
  private reportStatus(
    status: RemotePaneConnectionStatus,
    reason: string,
    errorMessage: string | null = null,
    host: Pick<RemoteConnectionStateMetadata, 'hostVersion' | 'hostMachineId' | 'hostRoutes' | 'hostWorkspaceEntries' | 'hostProfileChanges' | 'hostProfileChangesLoginOff'> = {},
  ): void {
    const route = this.routes[this.routeIndex];
    console.info(`[Pane remote daemon] ${this.profile.label}: ${status}${this.routes.length > 1 ? ` on ${route.kind}` : ''} (${reason})`);
    this.status = status;
    const metadata: RemoteConnectionStateMetadata = { lastSeenAt: this.lastSeenAt, ...host };
    if (route?.routeId) metadata.routeId = route.routeId;
    this.onConnectionStateChange?.(status, errorMessage, metadata);
    for (const waiter of [...this.statusWaiters]) waiter();
  }

  /** When, by this computer's clock (ms), the host last sent an event or heartbeat; null before the first. */
  lastHeardAt(): number | null {
    return this.lastHeardMs;
  }

  private markRemoteSeen(timestamp = new Date().toISOString()): string {
    this.lastSeenAt = timestamp;
    this.lastHeardMs = Date.now();
    this.clearHeartbeatStaleTimer();
    const staleMs = this.heartbeatStaleTimeoutMs;
    const armed = this.lifecycle.arm('heartbeat', () => this.handleUnexpectedDisconnect(`Remote daemon heartbeat timed out after ${staleMs}ms`), staleMs);
    if (armed && this.routes.length > 1 && this.failoverStaleTimeoutMs < staleMs) {
      this.failoverTimer = setTimeout(() => void this.moveIfAnotherRouteAnswers(), this.failoverStaleTimeoutMs);
    }
    return timestamp;
  }

  /**
   * The stream has missed a heartbeat: move to the first other route whose host answers. When none
   * does, the host itself may be down, so the connection stays as it is until the heartbeat limit,
   * as with one route, and the banner keeps its usual timing.
   */
  private async moveIfAnotherRouteAnswers(): Promise<void> {
    this.failoverTimer = null;
    const generation = this.streamGeneration;
    const current = this.routeIndex;
    for (const index of this.routeOrder(this.routes[current]?.routeId)) {
      if (index === current) continue;
      let prepared: RemotePaneConnectionProfile;
      try {
        prepared = this.prepareRoute ? await this.prepareRoute(this.routes[index]) : this.routes[index].profile;
      } catch {
        continue;
      }
      const health = await this.checkHealthAt(prepared, routeAttemptTimeout(this.routes[index].kind));
      if (generation !== this.streamGeneration || this.status !== 'connected' || this.closedByClient || this.suspended) return;
      if (health.kind !== 'running') continue;
      console.info(`[Pane remote daemon] ${this.currentProfile.label}: ${this.routes[current]?.kind} went silent; moving to ${this.routes[index].kind}`);
      await this.moveToRoute(index);
      return;
    }
  }

  private clearHeartbeatStaleTimer(): void {
    this.lifecycle.clear('heartbeat');
    if (this.failoverTimer) {
      clearTimeout(this.failoverTimer);
      this.failoverTimer = null;
    }
  }
}

interface RemotePaneClientControllerOptions {
  configManager: ConfigManager;
  rendererEventSink: PaneEventSink;
  rendererIds?: () => number[];
  analyticsManager?: Pick<AnalyticsManager, 'track'>;
  /** Looks up a codeless profile's machine on its tailnet; see `tailnetMachine`. */
  resolveTailnetMachineUrl?: (machine: TailnetMachineRef) => Promise<string>;
  /** The relay key the machine at a Tailscale name holds, read over Tailscale (review S-9); undefined when it can't be reached. */
  tailnetRelayKey?: (machine: { name: string; domain: string }, secret: string) => Promise<{ computerId: string; fingerprint: string } | null | undefined>;
  /** This app's Pane version, compared with the host's on the checklist's version row. */
  appVersion?: string;
  checkDependencies?: Partial<ConnectionCheckDependencies>;
  /** Pane started just after the computer did, before Tailscale could reach the saved host. */
  freshBoot?: boolean;
  /** Passed to each RemotePaneClient; see its `dnsLookup`. */
  dnsLookup?: LookupFunction;
  /** Opens the SSH tunnel of an SSH route and resolves the local address to dial. */
  prepareSshRoute?: (route: ComputerRoute) => Promise<string>;
}

const defaultCheckDependencies: ConnectionCheckDependencies = {
  readTailscaleStatus,
  lookupTailnetMachine,
  probeWorkspace,
  listSshHosts: () => listSshConfigHosts(),
  runSsh: runSshCommand,
};
/** How long a host gets to start serving after a fix ran on it. */
const HOST_FIX_SETTLE_MS = 30_000;
const HOST_FIX_POLL_MS = 2_000;

/** The host's Notify state; the controller emits it as `notify-shared` instead of sending it to the window. */
const NOTIFY_SHARED_CHANNEL = 'notify:shared-changed';

/**
 * Events: `state-changed` (connection state), `resync` (after each connect: refetch host state),
 * `notify-shared` (the host's Notify state).
 */
export class RemotePaneClientController extends EventEmitter {
  private configManager: ConfigManager | null = null;
  private rendererEventSink: PaneEventSink = noopPaneEventSink;
  private analyticsManager: Pick<AnalyticsManager, 'track'> | undefined;
  private resolveTailnetMachineUrl: ((machine: TailnetMachineRef) => Promise<string>) | undefined;
  private tailnetRelayKey: RemotePaneClientControllerOptions['tailnetRelayKey'];
  /** Failed Tailscale name checks, by name and key, until they may run again (review S-11). */
  private readonly tailnetNameFailures = new Map<string, number>();
  private prepareSshRoute: ((route: ComputerRoute) => Promise<string>) | undefined;
  private activeClient: RemotePaneClient | null = null;
  private rendererIds: () => number[] = () => [];
  private restoreSequence = 0;
  private pendingRestore: {
    id: number; hostChanged: boolean; repeat: boolean; machineId: string; waiting: Set<number>; resolve: () => void; reject: (error: Error) => void;
  } | null = null;
  /** The host the windows were last told to clear what they held for; none once they show this computer again (D-658). */
  private renderersResetFor: string | null = null;
  /** The connection the window last switched away from, kept for a switch back, with how it was shown (D-658). */
  private parked: { client: RemotePaneClient; state: RemotePaneConnectionState; timer: ReturnType<typeof setTimeout> } | null = null;
  private activationCommitted: (() => void) | null = null;
  private connectionGeneration = 0;
  /** Mirrors the active host's forwarded ports onto this machine's loopback. */
  private portTunnel: PortTunnel | null = null;
  /** The host's last Ports list, with where this desktop reaches each port. */
  private tunnelledSnapshot: ListeningPortsSnapshot | null = null;
  /** One pending re-read after the host failed to list its ports. */
  private portsListRetry: NodeJS.Timeout | null = null;
  private state = createDefaultRemotePaneConnectionState();
  private configListenerAttached = false;
  private remoteRuntimeUsageTracked = false;
  private appVersion: string | undefined;
  private checkDependencies = defaultCheckDependencies;
  private dnsLookup: LookupFunction | undefined;
  /** The checklist of the latest connect the user started, or of a connection that failed. */
  private check: RemoteConnectionCheck | null = null;
  private checkProfile: RemotePaneConnectionProfile | null = null;
  private checkSequence = 0;
  private recentAnswers: RecentAnswers | null = null;
  /** Bumped by each switch the user starts and by a cancel; a switch that sees it change stops before disconnecting. */
  private activationGeneration = 0;
  /** Rejects the probes of the switch in flight, while it can still be stopped; null otherwise. */
  private cancelPending: { profileId: string; cancel: () => void; beforeCommit?: boolean } | null = null;
  /** The switch whose dial is ready and waits for its caller to commit it; null otherwise. */
  private committing: string | null = null;
  /** The last switch its caller committed, and when: a cancel after it was too late (R4-SF-1). */
  private lastCommit: { profileId: string; at: number } | null = null;
  /** A switch that was ready and then cancelled before its caller committed it (QA 1781 F-3). */
  private cancelledBeforeCommit: string | null = null;
  /** Shows the staged connection as the window's, once its caller commits the switch; null otherwise. */
  private stagedPromotion: (() => void) | null = null;
  /** The connection a switch dials while the window keeps its own (`keepCurrentUntilReady`); null otherwise. */
  private stagedClient: RemotePaneClient | null = null;
  /** The SSH host and command behind each of the current check's run-on-host fixes. */
  private hostFixes = new Map<RemoteConnectionCheckStage, { alias: string; command: string }>();
  /** The version difference with the host named, from its latest ready event; null when they match. */
  private versionDifference: { profileId: string; notice: RemoteVersionNotice } | null = null;
  /** When this app last heard from each host, and its version; kept in memory only. */
  private readonly sightings = new Map<string, { at: string | null; version: string | null }>();

  /** Holds on config syncs: a switch in flight, until its caller has committed config. */
  private configSyncHolds = 0;
  /** A config write came in during a hold; it syncs once the last hold ends. */
  private configSyncSkipped = false;

  /**
   * Holds config syncs while a switch owns the connection: config still names the old machine
   * until the switch commits it, and a sync then would close the switch's connection and dial
   * one that tells the renderer the host did not change. Call the result once; a skipped sync
   * runs when the last hold ends, unless `syncSkipped` is false (the caller syncs itself).
   */
  holdConfigSync(): (syncSkipped?: boolean) => void {
    this.configSyncHolds += 1;
    let released = false;
    return (syncSkipped = true) => {
      if (released) return;
      released = true;
      this.configSyncHolds -= 1;
      if (!syncSkipped) this.configSyncSkipped = false;
      if (this.configSyncHolds > 0 || !this.configSyncSkipped) return;
      this.configSyncSkipped = false;
      this.configUpdatedListener();
    };
  }

  private readonly configUpdatedListener = () => {
    if (this.configSyncHolds > 0) {
      this.configSyncSkipped = true;
      return;
    }
    void this.syncToConfig().catch((error) => {
      this.setConnectionState({
        ...this.state,
        mode: 'remote',
        status: 'error',
        lastError: getErrorMessage(error, 'Failed to sync remote daemon client state'),
      });
    });
  };

  initialize(options: RemotePaneClientControllerOptions): void {
    if (this.configManager && this.configListenerAttached) {
      this.configManager.off('config-updated', this.configUpdatedListener);
      this.configListenerAttached = false;
    }

    this.rendererIds = options.rendererIds ?? (() => []);
    this.configManager = options.configManager;
    this.rendererEventSink = options.rendererEventSink;
    this.analyticsManager = options.analyticsManager;
    this.resolveTailnetMachineUrl = options.resolveTailnetMachineUrl;
    this.tailnetRelayKey = options.tailnetRelayKey;
    this.prepareSshRoute = options.prepareSshRoute;
    this.appVersion = options.appVersion;
    this.checkDependencies = { ...defaultCheckDependencies, ...options.checkDependencies };
    this.dnsLookup = options.dnsLookup;
    this.configManager.on('config-updated', this.configUpdatedListener);
    this.configListenerAttached = true;

    const opening = options.freshBoot ? this.openOnThisComputer() : Promise.resolve();
    void opening.then(() => this.syncToConfig()).catch((error) => {
      this.setConnectionState({
        ...this.state,
        mode: 'remote',
        status: 'error',
        lastError: getErrorMessage(error, 'Failed to initialize remote daemon client'),
      });
    });
  }

  getConnectionState(): RemotePaneConnectionState {
    const versionNotice = this.state.mode === 'remote' && this.versionDifference?.profileId === this.state.activeProfileId ? this.versionDifference.notice : null;
    return { ...this.state, check: this.check, versionNotice };
  }

  /** A late click on an old card must leave a retry, even to the same computer, alone. */
  dismissCheck(id: number): void {
    if (this.check?.id !== id || this.check.outcome === 'passed') return;
    const { profileId } = this.check;
    this.check = null;
    this.cancelActivation(profileId);
    this.publishState();
  }

  /** Lets a switch skip the checklist for a machine its own connection heard from recently. */
  setRecentAnswers(recentAnswers: RecentAnswers | null): void {
    this.recentAnswers = recentAnswers;
  }

  /**
   * Stops the switch in flight while it is still checking the other machine, so the window stays on
   * the machine it shows (D-6): a newer press doesn't wait for an older one's probes. Once the old
   * connection is closed the switch can't be stopped. Only a switch to `profileId` is stopped, so a
   * press never cancels another caller's connect (review F-4). Returns whether one was stopped.
   */
  cancelActivation(profileId: string): boolean {
    const pending = this.cancelPending;
    if (pending?.profileId !== profileId) return false;
    const { cancel } = pending;
    this.cancelPending = null;
    this.activationGeneration += 1;
    if (this.check?.outcome === 'running') {
      this.check = null;
      this.publishState();
    }
    cancel();
    return true;
  }

  /** `work`, unless `cancelActivation` stops it first. */
  private untilCancelled<T>(work: Promise<T>, profile: RemotePaneConnectionProfile): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const pending = { profileId: profile.id, cancel: () => reject(switchCancelled(profile)) };
      this.cancelPending = pending;
      work.then(resolve, reject).finally(() => {
        if (this.cancelPending === pending) this.cancelPending = null;
      });
    });
  }

  /** Switches the saved mode to this computer, as picking it does; the saved host stays listed. */
  private async openOnThisComputer(): Promise<void> {
    if (normalizeRemoteDaemonConfig(this.configManager?.getConfig().remoteDaemon).client.mode !== 'remote') return;
    await this.configManager?.updateConfigWith((latest) => {
      const remoteDaemon = normalizeRemoteDaemonConfig(latest.remoteDaemon);
      return { remoteDaemon: { ...remoteDaemon, client: { ...remoteDaemon.client, mode: 'local', activeProfileId: null } } };
    });
  }

  isRemoteModeActive(): boolean {
    return this.state.mode === 'remote';
  }

  /**
   * Points a host link to a forwarded port, such as one in terminal output, at where this desktop
   * reaches it. Null for a host loopback port without a tunnel here, including before the host's
   * Ports list arrives: opening it would reach this computer's own service instead.
   */
  toLocalUrl(url: string): string | null {
    if (!this.isRemoteModeActive()) return url;
    const target = localTargetOf(url, this.tunnelledSnapshot);
    return target.kind === 'load' ? target.url : null;
  }

  getActiveRemoteClient(): RemotePaneClient | null {
    return this.isRemoteModeActive() ? this.activeClient : null;
  }

  shouldForwardLocalRendererEvent(channel: string): boolean {
    // `git-status-updated-batch` and its like are several of this computer's events in one message.
    return !this.isRemoteModeActive() || !isPaneDaemonEventChannel(channel.replace(/-batch$/, ''));
  }

  async invoke<Result>(
    channel: string,
    args: unknown[],
    invokeLocal: () => Promise<Result>,
  ): Promise<Result | JsonValue | ListeningPortsSnapshot | undefined> {
    if (!this.isRemoteModeActive()) {
      return invokeLocal();
    }

    if (!this.activeClient) {
      // The connection banner explains why; the renderer shows "Remote connection interrupted:" failures nowhere else.
      throw new PaneError('ERR_REMOTE_OFFLINE', `Remote connection interrupted: the action was not sent because ${this.state.activeProfileLabel ?? 'the remote host'} is not connected.`, 'Use Retry now in the connection banner, or switch to This computer.');
    }

    const client = this.activeClient;
    if (this.state.access === 'read') {
      const answer = READ_ONLY_HOST_ANSWERS.get(channel);
      if (answer !== undefined) return answer;
    }
    // A host that de-duplicates writes lets one issued while reconnecting wait for the connection.
    const waits = this.state.status === 'reconnecting' && client.resendsWrites;
    if (this.state.status !== 'connected' && !waits && !REMOTE_READ_CHANNELS.has(channel)
      && !REMOTE_RESTORE_CHANNELS.has(channel)) {
      console.info(`[Pane remote daemon] ${client.profile.label}: ${channel} was not sent while ${this.state.status}`);
      throw new PaneError('ERR_REMOTE_OFFLINE', 'Remote connection interrupted: the action was not sent while the workspace is disconnected.', 'Wait for restoration before submitting it.');
    }
    let result: JsonValue | ListeningPortsSnapshot | undefined;
    if (channel === PORTS_LIST_CHANNEL) {
      result = await this.listTunnelledPorts(client, args);
    } else {
      try {
        result = await client.invoke(channel, args);
      } catch (error) {
        if (error instanceof Error && error.message.includes(UNKNOWN_COMMAND_MESSAGE)) throw hostOutdatedError(client.profile.label, channel);
        throw error;
      }
    }
    if (!this.remoteRuntimeUsageTracked) {
      this.remoteRuntimeUsageTracked = true;
      trackRemotePaneEvent(this.analyticsManager, 'remote_pane_remote_runtime_used', {
        surface: 'desktop',
        role: 'client',
        flow: 'usage',
        result: 'succeeded',
        connection_mode: 'remote',
        client_kind: 'desktop',
        remote_runtime_used: true,
      });
    }
    return result;
  }

  /**
   * Connects to a profile the user chose, running the connection checklist first unless the host was
   * heard from moments ago. A failed check throws and leaves the current connection as it was;
   * `recheck` reconnects even when connected.
   */
  async activateProfile(
    profile: RemotePaneConnectionProfile,
    options: { recheck?: boolean } = {},
  ): Promise<RemotePaneConnectionState> {
    const sameProfile = this.activeClient?.profile.id === profile.id && this.activeClient.adoptRoutes(this.routesFor(profile));
    // Latest wins (D-6): picking the machine the window shows while a switch to another one still
    // dials beside it stops that switch, so the older dial never lands (review 1781 R2-SF-1).
    const elsewhere = this.cancelPending;
    if (sameProfile && elsewhere && elsewhere.profileId !== profile.id) this.cancelActivation(elsewhere.profileId);
    if (sameProfile && this.state.status === 'connected' && !options.recheck) {
      // Choosing the connected host again closes a card left by a failed switch to another host.
      if (this.check && this.check.outcome !== 'running') {
        this.check = null;
        this.publishState();
      }
      return this.getConnectionState();
    }
    const generation = ++this.activationGeneration;
    const parked = this.parked;
    if (!sameProfile && !options.recheck && parked?.client.profile.id === profile.id && parked.client.adoptRoutes(this.routesFor(profile))) {
      this.unpark(parked);
      return this.getConnectionState();
    }
    const startedAt = performance.now();
    const recent = sameProfile || options.recheck ? null : this.recentAnswers?.(profile.id, RECENT_ANSWER_MS) ?? null;
    if (recent) {
      // The machine's own connection heard from it moments ago: no checklist, and an older one is closed.
      if (this.check) {
        this.check = null;
        this.publishState();
      }
    } else {
      await this.untilCancelled(this.runProbes(profile), profile);
    }
    const checksMs = Math.round(performance.now() - startedAt);
    // A cancel or a newer switch came in while this one checked: the window stays where it is.
    if (generation !== this.activationGeneration) throw switchCancelled(profile);
    const activeClient = this.activeClient;
    if (sameProfile && activeClient && !options.recheck) {
      const machine = tailnetMachineRef(profile);
      if (this.state.status === 'error' && machine) await this.reresolveTailnetMachine(profile, machine, activeClient);
      await this.activeClient?.retryNow();
      return this.getConnectionState();
    }
    // While the switch dials, config still names the old machine; a config write then must not
    // close or redial the switch's connection (#1767's rig: the landing never armed). The switch
    // syncs to config itself when it fails; its caller holds syncs until it commits config.
    const releaseSync = this.holdConfigSync();
    // The dial can be cancelled too (T-132): a 1 s rest dials a machine heard from moments ago
    // with no checklist, and an arrow press meanwhile leaves the window where it is (D-6).
    // From a window on another machine its connection stays until the new one is ready, and a
    // cancel drops only the new one (review SF-1).
    const keepCurrentUntilReady = this.activeClient !== null;
    let stopDial: (error: Error) => void = () => undefined;
    const stopped = new Promise<never>((_resolve, reject) => { stopDial = reject; });
    stopped.catch(() => undefined);
    const dialing = { profileId: profile.id, cancel: () => {
      this.dropStagedClient();
      stopDial(switchCancelled(profile));
    } };
    this.cancelPending = dialing;
    const dial = (options: RemotePaneClientConnectOptions): Promise<void> => {
      const connecting = this.connectProfile(profile, { ...options, keepCurrentUntilReady });
      connecting.catch(() => undefined);
      return Promise.race([connecting, stopped]);
    };
    try {
      try {
        await dial({ retryOnInitialFailure: false, resolveOnReady: true, firstRoute: recent, quietInitialFailure: Boolean(recent) });
      } catch (error) {
        // The live connection's address stopped answering since its heartbeat: look the route up and dial once more.
        if (!recent || generation !== this.activationGeneration) throw error;
        await dial({ retryOnInitialFailure: false, resolveOnReady: true });
      }
      if (generation !== this.activationGeneration) throw switchCancelled(profile);
      this.committing = profile.id;
      if (this.cancelPending === dialing) {
        // Ready, but not shown until the caller commits it (its config written): an arrow until then
        // still stops it, so the window stays where the person is (QA 1781 F-3).
        this.cancelPending = this.activationCommitted ? { profileId: profile.id, beforeCommit: true, cancel: () => {
          this.dropStagedClient();
          this.cancelledBeforeCommit = profile.id;
        } } : null;
      }
      console.info(`[Pane remote daemon] ${profile.label}: switch reached the host in ${Math.round(performance.now() - startedAt)} ms (${recent ? 'checks skipped: heard from it moments ago' : `checks ${checksMs} ms`})`);
      releaseSync();
      return this.getConnectionState();
    } catch (error) {
      if (this.cancelPending === dialing) this.cancelPending = null;
      releaseSync(false);
      await this.syncToConfig().catch((syncError) => {
        console.error('[Pane remote daemon] Failed to restore saved client state after activation error', syncError);
      });
      throw error;
    }
  }

  /** Called only after the selected host's config is committed. */
  commitActivation(): void {
    if (this.committing) this.lastCommit = { profileId: this.committing, at: Date.now() };
    this.settleActivation();
  }

  /**
   * What a cancel of the switch to `profileId` found (review 1781 R4-SF-1): `cancelled` it stopped
   * it; `committed` it came too late, the switch committed moments ago; `nothing` there was no such
   * switch to stop (the press never reached one). Only `committed` means the window is going there.
   */
  cancelSwitch(profileId: string): 'cancelled' | 'committed' | 'nothing' {
    if (this.cancelActivation(profileId)) return 'cancelled';
    const committed = this.lastCommit;
    if (committed?.profileId === profileId && Date.now() - committed.at < RECENT_COMMIT_MS) return 'committed';
    return 'nothing';
  }

  /**
   * The caller could not commit the switch to `profileId` (its config write failed): its staged
   * connection closes and the window stays on the machine it shows; a sync to config follows.
   */
  abandonActivation(profileId: string): void {
    if (this.committing !== profileId) return;
    this.committing = null;
    if (this.cancelPending?.profileId === profileId) this.cancelPending = null;
    if (this.cancelledBeforeCommit === profileId) this.cancelledBeforeCommit = null;
    this.dropStagedClient();
  }

  /** Ends the wait for a commit: a commit, or a newer connection or a disconnect taking over. */
  private settleActivation(): void {
    this.committing = null;
    // Committed: a cancel can no longer stop it (review 1781 R2-SF-2).
    if (this.cancelPending?.beforeCommit) this.cancelPending = null;
    const promote = this.stagedPromotion;
    this.stagedPromotion = null;
    promote?.();
    this.activationCommitted?.();
    this.activationCommitted = null;
  }

  /**
   * Whether the switch to `profileId` was cancelled after its dial was ready and before it was
   * committed (QA 1781 F-3). Its caller then writes the old machine back instead of committing; the
   * window never showed the new one. Answers once.
   */
  takeCancelBeforeCommit(profileId: string): boolean {
    if (this.cancelledBeforeCommit !== profileId) return false;
    this.cancelledBeforeCommit = null;
    return true;
  }

  acknowledgeRestore(rendererId: number, restoreId: number, error?: string, phases: readonly RestorePhase[] = []): void {
    const pending = this.pendingRestore;
    if (!pending || pending.id !== restoreId || !pending.waiting.has(rendererId)) return;
    if (phases.length) console.info(`[Pane remote daemon] ${this.state.activeProfileLabel ?? 'host'}: window restored (${phases.map(({ phase, ms }) => `${phase} ${ms} ms`).join(', ')})`);
    if (error) {
      this.pendingRestore = null;
      pending.reject(new Error('Workspace restoration failed. Pane will retry.'));
      return;
    }
    pending.waiting.delete(rendererId);
    if (!pending.waiting.size) { this.pendingRestore = null; pending.resolve(); }
  }

  /**
   * A renderer started listening for restorations. One sent while its page was
   * still loading went unheard, so it gets that one again.
   */
  rendererReady(rendererId: number): void {
    const pending = this.pendingRestore;
    if (!pending?.waiting.has(rendererId)) return;
    this.rendererEventSink.send('remote-daemon:resync-required', resyncPayload(pending));
  }

  private restoreRenderers(hostChanged: boolean, profileId: string): Promise<void> {
    this.pendingRestore?.reject(new Error('Restoration superseded'));
    // A host restore again for the host the windows were already told to clear for (one that did
    // not finish, then a reconnect) repeats it: what they hold is that host's, and clearing it
    // again would blank the Session on screen (D-658).
    const repeat = hostChanged && this.renderersResetFor === profileId;
    if (hostChanged) this.renderersResetFor = profileId;
    const id = ++this.restoreSequence;
    const waiting = new Set(this.rendererIds());
    const result = waiting.size ? new Promise<void>((resolve, reject) => {
      this.pendingRestore = { id, hostChanged, repeat, machineId: profileId, waiting, resolve, reject };
    }) : Promise.resolve();
    this.rendererEventSink.send('remote-daemon:resync-required', resyncPayload({ id, hostChanged, repeat, machineId: profileId }));
    return result;
  }

  /** Pauses the remote connection while the system sleeps. */
  suspend(): void {
    this.activeClient?.suspend();
  }

  /** Reconnects the remote host the user was on before the system slept. */
  resume(): void {
    this.activeClient?.resume();
  }

  /** Retries a reconnecting host at once, instead of waiting out the backoff, when `reason` suggests it is back. */
  retryIfReconnecting(reason: string): void {
    // A network change or the app coming back may bring a nearer route back.
    if (this.state.status === 'connected') { void this.activeClient?.recheckNearerRoutes(); return; }
    if (this.state.status !== 'reconnecting') return;
    console.info(`[Pane remote daemon] retrying now: ${reason}`);
    void this.activeClient?.retryNow();
  }

  /**
   * Runs a row's fixed command on the host over the user's SSH config, then waits for the host to
   * serve again. Returns the profile to reconnect to, or null when the command failed; the row then
   * offers the command to copy instead.
   */
  async runCheckFix(checkId: number, stage: RemoteConnectionCheckStage): Promise<RemotePaneConnectionProfile | null> {
    const target = this.hostFixes.get(stage);
    const profile = this.checkProfile;
    const row = this.check?.rows.find((candidate) => candidate.stage === stage);
    if (this.check?.id !== checkId || !target || !profile || !row) {
      throw new PaneError('ERR_REMOTE_CHECK_STALE', 'This connection check is out of date, so the fix did not run.', 'Retry the connection, then use the fix again.');
    }
    this.updateCheck(checkId, { rows: this.withRow({ ...row, status: 'running' }) });
    try {
      await this.checkDependencies.runSsh(target.alias, target.command);
    } catch (error) {
      this.hostFixes.delete(stage);
      this.updateCheck(checkId, { rows: this.withRow({
        ...row,
        ...copyCommandRow(profile, target.command, `ssh ${target.alias} failed: ${getErrorMessage(error, 'unknown error')}.`),
      }) });
      return null;
    }
    const deadline = Date.now() + HOST_FIX_SETTLE_MS;
    while (Date.now() < deadline && this.check?.id === checkId) {
      const outcome = await probeHost(profile, new RemotePaneClient(profile, { dnsLookup: this.dnsLookup }), this.checkDependencies, () => {});
      if (outcome.failedCheck !== 'pane_not_running' && outcome.failedCheck !== 'host_unreachable') break;
      await new Promise((resolve) => setTimeout(resolve, HOST_FIX_POLL_MS));
    }
    return this.check?.id === checkId ? profile : null;
  }

  /** `park` (a switch the person made) keeps the host's connection a while for a switch back (D-658). */
  async switchToLocalMode(options: { park?: boolean } = {}): Promise<RemotePaneConnectionState> {
    if (this.cancelPending) this.cancelActivation(this.cancelPending.profileId);
    this.check = null;
    this.connectionGeneration += 1;
    await this.disconnectActiveClient(options.park === true);
    this.setConnectionState(createDefaultRemotePaneConnectionState());
    return this.getConnectionState();
  }

  async syncToConfig(): Promise<void> {
    if (!this.configManager) {
      return;
    }

    const remoteConfig = normalizeRemoteDaemonConfig(this.configManager.getConfig().remoteDaemon);
    // Forgetting an inactive computer (including removing its last route) needs no runtime switch.
    const check = this.check;
    if (check?.outcome === 'failed' && !remoteConfig.client.computers.some(computer => computer.id === check.profileId)) {
      this.check = null;
    }
    const activeProfileId = remoteConfig.client.activeProfileId;
    if (remoteConfig.client.mode !== 'remote' || !activeProfileId) {
      await this.disconnectActiveClient();
      this.setConnectionState(createDefaultRemotePaneConnectionState());
      return;
    }

    const activeComputer = remoteConfig.client.computers.find((computer) => computer.id === activeProfileId);
    const activeProfile = activeComputer ? primaryProfile(activeComputer) : undefined;
    if (!activeProfile) {
      await this.disconnectActiveClient();
      this.setConnectionState({
        mode: 'remote',
        status: 'error',
        activeProfileId,
        activeProfileLabel: null,
        activeBaseUrl: null,
        lastError: `The saved connection "${activeProfileId}" does not exist. Pick a computer in Settings > Remote Access > Computers, or pair it again.`,
        lastSeenAt: null,
      });
      return;
    }

    if (this.activeClient?.profile.id === activeProfile.id && this.activeClient.adoptRoutes(this.routesFor(activeProfile))) {
      this.setConnectionState({
        ...this.state,
        mode: 'remote',
        activeProfileId: activeProfile.id,
        activeProfileLabel: activeProfile.label,
        activeBaseUrl: this.activeClient.profile.baseUrl,
      });
      return;
    }

    await this.connectProfile(activeProfile, { retryOnInitialFailure: true });
  }

  /**
   * A codeless connection that fails may have lost its machine to a tailnet switch: look it up
   * again, reconnect if it moved within its tailnet, or say why it is gone.
   */
  private async reresolveTailnetMachine(
    savedProfile: RemotePaneConnectionProfile,
    machine: TailnetMachineRef,
    client: RemotePaneClient,
  ): Promise<void> {
    if (!this.resolveTailnetMachineUrl) return;
    try {
      const baseUrl = await this.resolveTailnetMachineUrl(machine);
      if (this.activeClient !== client || baseUrl === client.profile.baseUrl) return;
      await this.connectProfile(savedProfile, { retryOnInitialFailure: true });
    } catch (error) {
      if (this.activeClient !== client) return;
      this.setConnectionState({ ...this.state, status: 'error', lastError: getErrorMessage(error, `Could not find ${machine.name}`) });
    }
  }

  /**
   * The routes to connect on. A computer saved with one route connects as `profile` (an imported
   * code may carry a new token). A computer left with one route after Same network routes elsewhere
   * are skipped connects on that route, never at the address `profile` names.
   */
  private routesToTry(profile: RemotePaneConnectionProfile): RemoteRouteCandidate[] {
    const routes = this.routesFor(profile);
    const saved = this.configManager
      ? normalizeRemoteDaemonConfig(this.configManager.getConfig().remoteDaemon).client.computers.find((computer) => computer.id === profile.id)?.routes.length ?? 0
      : 0;
    return routes.length === 1 && saved <= 1 ? [{ ...routes[0], profile }] : routes;
  }

  /** The saved computer's routes, nearest first; a profile that is no saved computer is its own one route. */
  routesFor(profile: RemotePaneConnectionProfile): RemoteRouteCandidate[] {
    const computers = this.configManager ? normalizeRemoteDaemonConfig(this.configManager.getConfig().remoteDaemon).client.computers : [];
    const computer = computers.find((candidate) => candidate.id === profile.id);
    const routes = computer ? usableRoutes(computer) : [];
    if (!computer || !routes.length) return [{ routeId: '', kind: profile.relay ? 'relay' : 'public', profile }];
    return routesReachableHere(routes, Object.values(networkInterfaces()).flatMap((entries) => entries ?? []))
      .map((route) => ({ routeId: route.id, kind: route.kind, profile: routeProfile(computer, route) }));
  }

  /** A Tailscale route's address is looked up again; an SSH route's tunnel is opened. */
  async prepareRoute(route: RemoteRouteCandidate): Promise<RemotePaneConnectionProfile> {
    const machine = tailnetMachineRef(route.profile);
    if (machine && this.resolveTailnetMachineUrl) return { ...route.profile, baseUrl: await this.resolveTailnetMachineUrl(machine) };
    if (route.kind === 'ssh') {
      const saved = this.configManager
        ? normalizeRemoteDaemonConfig(this.configManager.getConfig().remoteDaemon).client.computers
          .find((computer) => computer.id === route.profile.id)?.routes.find((candidate) => candidate.id === route.routeId)
        : undefined;
      if (saved && this.prepareSshRoute) return { ...route.profile, baseUrl: await this.prepareSshRoute(saved) };
    }
    return route.profile;
  }

  /** Saves what a host said about itself: its install id, OS and the routes it can be reached on. */
  async saveRoutesReport(computerId: string, routeId: string | undefined, report: ComputerRoutesReport): Promise<void> {
    if (!this.configManager) return;
    try {
      // A Tailscale name another record holds is checked over Tailscale before this report may take it back (review S-9).
      const before = normalizeRemoteDaemonConfig(this.configManager.getConfig().remoteDaemon).client.computers;
      const savedVia = before.find((candidate) => candidate.id === computerId)?.routes.find((route) => route.id === routeId);
      const tailnetRelayKey = this.tailnetRelayKey;
      const verifiedTailnet = savedVia && tailnetRelayKey ? await verifiedTailnetName(before, computerId, savedVia, report, tailnetRelayKey, { failures: this.tailnetNameFailures, now: Date.now() }) : false;
      await this.configManager.updateConfigWith((current) => {
        const remote = normalizeRemoteDaemonConfig(current.remoteDaemon);
        const computer = remote.client.computers.find((candidate) => candidate.id === computerId);
        const via = computer?.routes.find((route) => route.id === routeId) ?? computer?.routes[0];
        if (!computer || !via) return {};
        const { computers, id } = applyRoutesReport(remote.client.computers, computerId, via, report, { verifiedTailnet: verifiedTailnet && via.id === savedVia?.id });
        if (JSON.stringify(computers) === JSON.stringify(remote.client.computers)) return {};
        // A record that moved or folded away hands "active" to where its route went.
        const active = remote.client.activeProfileId;
        const activeProfileId = active !== null && !computers.some((saved) => saved.id === active) ? id : active;
        return { remoteDaemon: { ...remote, client: { ...remote.client, computers, activeProfileId } } };
      });
    } catch (error) {
      console.warn(`[Pane remote daemon] could not save the routes ${report.name} reported: ${getErrorMessage(error, 'unknown error')}`);
    }
  }

  /** Saves whether a saved computer's Tailscale owner is this computer's login (its `mine` mark, D-500). */
  async saveOwnership(computerId: string, mine: boolean, relay?: { computerId: string; fingerprint: string } | null): Promise<void> {
    if (!this.configManager) return;
    await this.configManager.updateConfigWith((current) => {
      const remote = normalizeRemoteDaemonConfig(current.remoteDaemon);
      const computer = remote.client.computers.find((candidate) => candidate.id === computerId);
      if (!computer) return {};
      const updated = { ...computer };
      delete updated.mine;
      delete updated.mineRelay;
      if (mine) updated.mine = 'tailscale';
      if (mine && relay) updated.mineRelay = relay;
      if (JSON.stringify(updated) === JSON.stringify(computer)) return {};
      const computers = remote.client.computers.map((candidate) => (candidate.id === computerId ? updated : candidate));
      return { remoteDaemon: { ...remote, client: { ...remote.client, computers } } };
    });
  }

  private async connectProfile(
    savedProfile: RemotePaneConnectionProfile,
    options: RemotePaneClientConnectOptions,
  ): Promise<void> {
    const generation = ++this.connectionGeneration;
    const staged = options.keepCurrentUntilReady === true && this.activeClient !== null;
    if (staged) {
      this.dropStagedClient();
      this.settleActivation();
    } else {
      await this.disconnectActiveClient();
    }
    const routes = firstRouteFirst(this.routesToTry(savedProfile), options.firstRoute?.routeId);
    // A Tailscale route the machine's live connection is on: its address is known, no `tailscale status`.
    const live = options.firstRoute && routes[0]?.routeId === options.firstRoute.routeId && tailnetMachineRef(routes[0].profile)
      ? { routeId: routes[0].routeId, baseUrl: options.firstRoute.baseUrl }
      : null;
    const lone = routes.length === 1 ? routes[0].profile : null;
    // With one route, a Tailscale machine that cannot be found is the error; with more, the next route is tried.
    const machine = lone ? tailnetMachineRef(lone) : null;
    let profile = lone ?? savedProfile;
    if (machine && live) {
      profile = { ...profile, baseUrl: live.baseUrl };
    } else if (machine && this.resolveTailnetMachineUrl) {
      try {
        profile = { ...profile, baseUrl: await this.resolveTailnetMachineUrl(machine) };
      } catch (error) {
        // Name the host, so the banner and machine list show which one Tailscale cannot find.
        if (generation === this.connectionGeneration && !staged) {
          this.setConnectionState({
            mode: 'remote',
            status: 'error',
            activeProfileId: savedProfile.id,
            activeProfileLabel: savedProfile.label,
            activeBaseUrl: savedProfile.baseUrl,
            lastError: getErrorMessage(error, `Could not find ${machine.name}`),
            lastSeenAt: null,
          });
        }
        throw error;
      }
    }
    if (generation !== this.connectionGeneration) return;
    const commit = options.resolveOnReady && this.rendererIds().length > 0
      ? new Promise<void>(resolve => { this.activationCommitted = resolve; })
      : Promise.resolve();
    trackRemotePaneEvent(this.analyticsManager, 'remote_pane_client_connect_started', {
      surface: 'desktop',
      role: 'client',
      flow: 'connect',
      result: 'started',
      connection_mode: 'remote',
      tunnel_kind: profile.tunnel?.kind ?? 'unknown',
      client_kind: 'desktop',
    });

    let hostChanged = options.resolveOnReady === true;
    let liveUsed = false;
    let quietFailure = options.quietInitialFailure === true;
    // The credential's own level: nothing the host says changes it.
    const access = [savedProfile, ...routes.map((route) => route.profile)].some((route) => tokenAccess(route.token) === 'read') ? 'read' as const : undefined;
    const stateFor = (status: RemotePaneConnectionStatus, errorMessage: string | null | undefined, metadata: RemoteConnectionStateMetadata | undefined, baseUrl: string): RemotePaneConnectionState => ({
      mode: 'remote',
      status,
      activeProfileId: profile.id,
      activeProfileLabel: profile.label,
      activeBaseUrl: baseUrl,
      activeRouteId: metadata?.routeId ?? null,
      updateIntent: status === 'connected' ? null : this.state.updateIntent,
      access,
      lastError: errorMessage ?? null,
      lastSeenAt: metadata?.lastSeenAt ?? this.getLastSeenAtForProfile(profile.id, status),
    });
    // While staged, the window shows its own connection; the new one's latest status waits to be shown.
    let stagedStatus: { status: RemotePaneConnectionStatus; errorMessage: string | null | undefined; metadata: RemoteConnectionStateMetadata | undefined } | null = null;
    let promoted: () => void = () => undefined;
    const promotion = staged ? new Promise<void>(resolve => { promoted = resolve; }) : Promise.resolve();
    const client = new RemotePaneClient(profile, {
      dnsLookup: this.dnsLookup,
      routes: routes.length === 1 ? [{ ...routes[0], profile }] : routes,
      // Each route is readied when tried (an SSH route's tunnel opens), except a lone Tailscale route, looked up above.
      prepareRoute: machine ? undefined : (route) => {
        // The live route's first dial reuses its known address; any later dial looks it up again.
        if (live && route.routeId === live.routeId && !liveUsed) {
          liveUsed = true;
          return Promise.resolve({ ...route.profile, baseUrl: live.baseUrl });
        }
        return this.prepareRoute(route);
      },
      eventSink: {
        send: (channel, ...args) => {
          if (this.activeClient !== client) return;
          if (channel === 'remote:update-intent') {
            const updateIntent = decodeUpdateIntent(args[0]);
            if (updateIntent) this.setConnectionState({ ...this.state, updateIntent });
          }
          if (channel === PORTS_CHANGED_CHANNEL) {
            void this.publishTunnelledPorts(client, args[0]);
            return;
          }
          // Notify merges the host's questions in this main process, beside this machine's own.
          if (channel === NOTIFY_SHARED_CHANNEL) {
            this.emit('notify-shared', args[0]);
            return;
          }
          this.rendererEventSink.send(channel, ...args);
        },
      },
      onConnectionStateChange: (status, errorMessage, metadata) => {
        if (this.parked?.client === client) {
          // A parked connection that drops is not kept: a switch back dials as before.
          if (status !== 'connected') this.dropParked();
          return;
        }
        if (staged && this.stagedClient === client) {
          stagedStatus = { status, errorMessage, metadata: { ...stagedStatus?.metadata, ...metadata } };
          if (status === 'connected') quietFailure = false;
          this.advanceCheck(savedProfile, status, errorMessage, metadata?.hostVersion, !quietFailure);
          if (metadata?.hostRoutes) void this.saveRoutesReport(savedProfile.id, metadata.routeId, metadata.hostRoutes);
          return;
        }
        if (this.activeClient !== client) return;
        if (status === 'connected') quietFailure = false;
        this.advanceCheck(savedProfile, status, errorMessage, metadata?.hostVersion, !quietFailure);
        if (status === 'error' || status === 'reconnecting') {
          this.pendingRestore?.reject(new Error('Connection interrupted'));
          this.pendingRestore = null;
        }
        if (status === 'connected') {
          trackRemotePaneEvent(this.analyticsManager, 'remote_pane_client_connected', {
            surface: 'desktop',
            role: 'client',
            flow: 'connect',
            result: 'succeeded',
            connection_mode: 'remote',
            tunnel_kind: profile.tunnel?.kind ?? 'unknown',
            client_kind: 'desktop',
          });
        }
        if (metadata?.hostRoutes) void this.saveRoutesReport(savedProfile.id, metadata.routeId, metadata.hostRoutes);
        this.setConnectionState(stateFor(status, errorMessage, metadata, client.profile.baseUrl));
      },
      onResyncRequired: async () => {
        await commit;
        await promotion;
        if (this.activeClient !== client) return;
        this.emit('resync');
        await this.restoreRenderers(hostChanged, client.profile.id);
        hostChanged = false;
        void this.refreshTunnelledPorts(client);
      },
    });

    if (staged) {
      this.stagedClient = client;
    } else {
      this.activeClient = client;
      this.portTunnel = createPortTunnel(port => client.openPortStream(port));
    }
    try {
      await client.connect({
        retryOnInitialFailure: options.retryOnInitialFailure,
        resolveOnReady: options.resolveOnReady,
      });
      const promote = async (): Promise<void> => {
        // Dropped meanwhile (a cancel, or a newer switch): the window stays as it is.
        if (this.stagedClient !== client) { promoted(); await client.disconnect(); return; }
        this.stagedClient = null;
        const previous = this.activeClient;
        const tunnel = this.portTunnel;
        this.pendingRestore?.reject(new Error('Connection changed'));
        this.pendingRestore = null;
        this.activeClient = client;
        this.portTunnel = createPortTunnel(port => client.openPortStream(port));
        this.tunnelledSnapshot = null;
        // The window is on the new machine now: a cancel can no longer stop this switch, which
        // would redial the old one while its link still closes (review 1781 R2-SF-2).
        if (this.cancelPending?.profileId === savedProfile.id) this.cancelPending = null;
        const previousState = this.state;
        const shown = stagedStatus ?? { status: 'restoring' as const, errorMessage: null, metadata: undefined };
        this.setConnectionState(stateFor(shown.status, shown.errorMessage, shown.metadata, client.profile.baseUrl));
        promoted();
        await tunnel?.close();
        if (previous) this.park(previous, previousState);
      };
      if (staged) {
        // A caller that commits the switch shows it then, so a cancel until then still leaves the
        // window where it is (QA 1781 F-3); with nobody to commit it, it shows now.
        // Dropped meanwhile: a newer switch may wait on that commit, and its promotion stays its own.
        if (this.stagedClient === client && this.activationCommitted) {
          this.stagedPromotion = () => { void promote().catch(error => console.warn('[Pane remote daemon] Could not close the old connection after a switch:', error)); };
          return;
        }
        await promote();
      }
    } catch (error) {
      if (staged) {
        promoted();
        if (this.stagedClient === client) this.stagedClient = null;
        await client.disconnect();
        trackRemotePaneEvent(this.analyticsManager, 'remote_pane_client_connection_failed', {
          surface: 'desktop',
          role: 'client',
          flow: 'connect',
          result: 'failed',
          failure_stage: 'initial_connect',
          failure_category: getRemoteFailureCategory(error instanceof Error ? error.message : String(error)),
          client_kind: 'desktop',
        });
        throw error;
      }
      if (options.retryOnInitialFailure && this.activeClient === client) {
        trackRemotePaneEvent(this.analyticsManager, 'remote_pane_client_connection_failed', {
          surface: 'desktop',
          role: 'client',
          flow: 'connect',
          result: 'failed',
          failure_stage: 'initial_connect_retrying',
          failure_category: getRemoteFailureCategory(error instanceof Error ? error.message : String(error)),
          client_kind: 'desktop',
        });
        this.setConnectionState({
          mode: 'remote',
          status: this.state.status === 'error' ? 'error' : 'reconnecting',
          activeProfileId: profile.id,
          activeProfileLabel: profile.label,
          activeBaseUrl: profile.baseUrl,
          access,
          lastError: getErrorMessage(error, `Failed to connect to "${profile.label}"`),
          lastSeenAt: null,
        });
        return;
      }

      if (!options.retryOnInitialFailure || this.activeClient !== client) {
        if (this.activeClient === client) {
          this.activeClient = null;
          // Its tunnel was made for this connection: without it, nothing would ever close it.
          const tunnel = this.portTunnel;
          this.portTunnel = null;
          this.tunnelledSnapshot = null;
          await tunnel?.close();
        }
        await client.disconnect();
      }
      trackRemotePaneEvent(this.analyticsManager, 'remote_pane_client_connection_failed', {
        surface: 'desktop',
        role: 'client',
        flow: 'connect',
        result: 'failed',
        failure_stage: 'initial_connect',
        failure_category: getRemoteFailureCategory(error instanceof Error ? error.message : String(error)),
        client_kind: 'desktop',
      });
      this.setConnectionState({
        mode: 'remote',
        status: 'error',
        activeProfileId: profile.id,
        activeProfileLabel: profile.label,
        activeBaseUrl: profile.baseUrl,
        access,
        lastError: getErrorMessage(error, `Failed to connect to "${profile.label}"`),
        lastSeenAt: null,
      });
      throw error;
    }
  }

  /**
   * Tunnels every port in a host's Ports list and returns the list with where each port is
   * reachable here. Null for a list of an unknown shape, or from a client that is no longer active.
   */
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Host port lists are decoded with decodeListeningPortsSnapshot before use.
  private async tunnelPorts(client: RemotePaneClient, value: unknown): Promise<ListeningPortsSnapshot | null> {
    const snapshot = decodeListeningPortsSnapshot(value);
    const tunnel = this.portTunnel;
    // A read-only host forwards no ports, whatever it lists.
    if (!snapshot || !tunnel || this.activeClient !== client || this.state.access === 'read') return null;
    // Hosts leave tunnel listeners out of the list (readTunnelListeners). An older host on this
    // machine still lists this desktop's own; tunnelling those would connect each one back to itself.
    const hostPorts = snapshot.ports
      .filter(port => !(snapshot.host === getOsHostname() && port.pid === process.pid))
      .map(port => port.port);
    const localPorts = await tunnel.sync(hostPorts);
    const tunnelled: ListeningPortsSnapshot = {
      ...snapshot,
      ports: snapshot.ports.map(port => {
        const localPort = localPorts.get(port.port);
        return localPort === undefined ? port : { ...port, localPort };
      }),
    };
    if (this.activeClient === client) this.tunnelledSnapshot = tunnelled;
    return tunnelled;
  }

  /**
   * The host's Ports list with local ports. A host older than port detection gets an empty list
   * marked `unsupportedHost`, so its tabs load as before. When a current host fails to read its
   * ports, tabs keep the last list, or an empty one until a retry succeeds; the tunnel is untouched.
   */
  private async listTunnelledPorts(client: RemotePaneClient, args: Parameters<RemotePaneClient['invoke']>[1] = []): Promise<JsonValue | ListeningPortsSnapshot | undefined> {
    // A read-only host lists no ports and forwards none.
    if (this.state.access === 'read') return { host: client.profile.label, ports: [] };
    let listed: JsonValue | undefined;
    try {
      listed = await client.invoke(PORTS_LIST_CHANNEL, args);
    } catch (error) {
      if (error instanceof Error && error.message.includes(UNKNOWN_COMMAND_MESSAGE)) {
        const unsupported: ListeningPortsSnapshot = { host: client.profile.label, ports: [], unsupportedHost: true };
        if (this.activeClient === client) this.tunnelledSnapshot = unsupported;
        return unsupported;
      }
      console.warn('[Pane port tunnel] list_failed:', error);
      this.portsListRetry ??= setTimeout(() => {
        this.portsListRetry = null;
        if (this.activeClient === client) void this.refreshTunnelledPorts(client);
      }, PORTS_LIST_RETRY_MS);
      this.portsListRetry.unref?.();
      return this.tunnelledSnapshot ?? { host: client.profile.label, ports: [] };
    }
    return await this.tunnelPorts(client, listed) ?? listed;
  }

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Host port events pass through tunnelPorts, which decodes them before use.
  private async publishTunnelledPorts(client: RemotePaneClient, value: unknown): Promise<void> {
    try {
      const snapshot = await this.tunnelPorts(client, value);
      if (snapshot && this.activeClient === client) this.rendererEventSink.send(PORTS_CHANGED_CHANNEL, snapshot);
    } catch (error) {
      console.warn('[Pane port tunnel] publish_failed:', error);
    }
  }

  /** Tunnels the host's ports on every (re)connect, before any tab asks for them. */
  private async refreshTunnelledPorts(client: RemotePaneClient): Promise<void> {
    try {
      const snapshot = decodeListeningPortsSnapshot(await this.listTunnelledPorts(client));
      if (snapshot && this.activeClient === client) this.rendererEventSink.send(PORTS_CHANGED_CHANNEL, snapshot);
    } catch (error) {
      console.warn('[Pane port tunnel] list_failed:', error);
    }
  }

  /** Keeps a connection the window left, while it is up, for a switch back; the one kept before closes. */
  private park(client: RemotePaneClient, state: RemotePaneConnectionState): void {
    this.dropParked();
    if (state.status !== 'connected') {
      void client.disconnect();
      return;
    }
    const timer = setTimeout(() => { if (this.parked?.client === client) this.dropParked(); }, PARKED_CONNECTION_MS);
    timer.unref?.();
    this.parked = { client, state, timer };
  }

  private dropParked(): void {
    const parked = this.parked;
    this.parked = null;
    if (!parked) return;
    clearTimeout(parked.timer);
    void parked.client.disconnect();
  }

  /**
   * A switch back to the machine whose connection is parked takes it: no checks and no dial. Like a
   * dialled switch it is staged until its caller commits it, then the windows restore that host.
   */
  private unpark(parked: NonNullable<RemotePaneClientController['parked']>): void {
    const { client } = parked;
    const profileId = client.profile.id;
    clearTimeout(parked.timer);
    this.parked = null;
    // A dial still finding its route to another machine is superseded, like any newer switch.
    this.connectionGeneration += 1;
    this.dropStagedClient();
    this.settleActivation();
    this.stagedClient = client;
    const promote = async (): Promise<void> => {
      // Cancelled or replaced before its commit: the window stays where it is.
      if (this.stagedClient !== client) { await client.disconnect(); return; }
      this.stagedClient = null;
      const previous = this.activeClient;
      const previousState = this.state;
      const tunnel = this.portTunnel;
      this.pendingRestore?.reject(new Error('Connection changed'));
      this.pendingRestore = null;
      this.activeClient = client;
      this.portTunnel = createPortTunnel(port => client.openPortStream(port));
      this.tunnelledSnapshot = null;
      if (this.cancelPending?.profileId === profileId) this.cancelPending = null;
      this.check = null;
      this.setConnectionState({ ...parked.state, status: 'connected', lastError: null });
      await tunnel?.close();
      if (previous) this.park(previous, previousState);
      this.emit('resync');
      await this.restoreRenderers(true, profileId).catch(() => undefined);
      if (this.activeClient === client) void this.refreshTunnelledPorts(client);
    };
    if (this.rendererIds().length === 0) {
      void promote();
      return;
    }
    // Shown once its caller commits it (its config written); a cancel until then leaves the window where it is (QA 1781 F-3).
    this.committing = profileId;
    this.cancelPending = { profileId, beforeCommit: true, cancel: () => {
      this.dropStagedClient();
      this.cancelledBeforeCommit = profileId;
    } };
    this.stagedPromotion = () => { void promote().catch(error => console.warn('[Pane remote daemon] Could not switch back onto the kept connection:', error)); };
  }

  /** Closes the connection a switch was dialing beside the window's own; the window stays as it is. */
  private dropStagedClient(): void {
    const staged = this.stagedClient;
    const promote = this.stagedPromotion;
    this.stagedClient = null;
    this.stagedPromotion = null;
    if (!staged) return;
    // Its restore waits for a commit and a promotion that will not come: end both waits.
    this.activationCommitted?.();
    this.activationCommitted = null;
    // A promotion of a dropped connection only closes it.
    if (promote) promote();
    else void staged.disconnect();
  }

  private async disconnectActiveClient(park = false): Promise<void> {
    this.dropStagedClient();
    this.settleActivation();
    this.pendingRestore?.reject(new Error('Connection changed'));
    this.pendingRestore = null;
    this.renderersResetFor = null;
    const client = this.activeClient;
    const state = this.state;
    this.activeClient = null;
    const tunnel = this.portTunnel;
    this.portTunnel = null;
    this.tunnelledSnapshot = null;
    await tunnel?.close();
    if (client && park) {
      this.park(client, state);
    } else if (client) {
      await client.disconnect();
      trackRemotePaneEvent(this.analyticsManager, 'remote_pane_client_disconnected', {
        surface: 'desktop',
        role: 'client',
        flow: 'connect',
        result: 'succeeded',
        connection_mode: 'local',
        client_kind: 'desktop',
      });
    }
  }

  private getLastSeenAtForProfile(profileId: string, status: RemotePaneConnectionStatus): string | null {
    if (this.state.activeProfileId !== profileId) {
      return null;
    }

    if (status === 'connecting') {
      return null;
    }

    return this.state.lastSeenAt;
  }

  private setConnectionState(nextState: RemotePaneConnectionState): void {
    this.state = nextState;
    if (nextState.activeProfileId && nextState.lastSeenAt) {
      const sighting = this.sightings.get(nextState.activeProfileId);
      this.sightings.set(nextState.activeProfileId, { at: nextState.lastSeenAt, version: sighting?.version ?? null });
    }
    this.publishState();
  }

  private publishState(): void {
    this.emit('state-changed', this.getConnectionState());
    this.rendererEventSink.send('remote-daemon:connection-state-changed', this.getConnectionState());
  }

  /**
   * Starts a checklist for `profile` and runs its probe stages on each of its computer's routes,
   * nearest first, stopping at the first that passes. When none passes it throws, naming the
   * nearest route's failed stage, so the connect stops before it touches the current connection.
   */
  private async runProbes(profile: RemotePaneConnectionProfile): Promise<void> {
    const id = ++this.checkSequence;
    const sighting = this.sightings.get(profile.id);
    this.hostFixes = new Map();
    this.check = {
      id,
      profileId: profile.id,
      hostLabel: profile.label,
      route: routeOf(profile),
      address: addressOf(profile),
      outcome: 'running',
      rows: initialRows(profile),
      lastConnectedAt: sighting?.at ?? null,
      hostVersion: sighting?.version ?? null,
    };
    this.publishState();
    const routes = this.routesToTry(profile);
    let nearest: RouteProbe | null = null;
    for (const route of routes) {
      const several = routes.length > 1;
      // A route left alone after skipping other routes is still one of the computer's routes: name it as such.
      const named = several || route.profile !== profile;
      const probe = await this.probeRoute(id, route, named ? COMPUTER_ROUTE_LABELS[route.kind] : routeOf(route.profile), several);
      if (this.check?.id !== id) {
        throw new PaneError('ERR_REMOTE_CHECK_SUPERSEDED', `The connection to ${profile.label} was replaced by a newer one.`, 'Wait for the newer connection to finish.');
      }
      if (!probe.outcome.failedCheck) {
        this.checkProfile = probe.profile;
        this.hostFixes = probe.outcome.hostFixes;
        if (probe.outcome.hostVersion) this.recordHostVersion(profile.id, probe.outcome.hostVersion);
        this.updateCheck(id, {
          address: probe.outcome.address,
          rows: probe.outcome.rows.map((row) => (row.stage === 'version' ? { ...row, status: 'running' } : row)),
        });
        return;
      }
      nearest ??= probe;
    }
    // SAFETY: `routes` is never empty and every route either returned or set `nearest`.
    const { profile: failedProfile, route: failedRoute, outcome } = nearest as RouteProbe;
    const failed = outcome.rows.find((row) => row.status === 'failed');
    this.checkProfile = failedProfile;
    this.hostFixes = outcome.hostFixes;
    this.updateCheck(id, { route: failedRoute, rows: outcome.rows, address: outcome.address, outcome: 'failed' });
    if (outcome.failedCheck) this.trackCheckFailure(outcome.failedCheck);
    throw new PaneError('ERR_REMOTE_CHECK_FAILED', `${failed?.label ?? `Can't reach ${profile.label}`}.`, failed?.detail ?? 'Use the fix on the connection checklist, then retry.');
  }

  /**
   * Probes one route, showing it on the checklist. An SSH route's tunnel is opened first; a route
   * that cannot be readied fails at "Host reachable".
   */
  private async probeRoute(id: number, route: RemoteRouteCandidate, label: RemoteConnectionCheck['route'], several: boolean): Promise<RouteProbe> {
    let profile = route.profile;
    this.updateCheck(id, { route: label, address: addressOf(profile), rows: initialRows(profile) });
    // A Tailscale route's probe looks the machine up itself.
    if (!tailnetMachineRef(profile)) {
      try {
        profile = await this.prepareRoute(route);
      } catch (error) {
        const rows = initialRows(profile).map((row): RemoteConnectionCheckRow => (row.stage === 'reachable'
          ? { ...row, status: 'failed', label: `Can't reach ${profile.label}`, detail: getErrorMessage(error, 'The route could not be opened.') }
          : row));
        return { profile, route: label, outcome: { rows, failedCheck: 'host_unreachable', hostVersion: null, address: addressOf(profile), hostFixes: new Map() } };
      }
    }
    const client = new RemotePaneClient(profile, { dnsLookup: this.dnsLookup });
    // With another route to try, a Same network address gets its short limit here too.
    const healthTimeoutMs = several && route.kind === 'lan' ? LAN_ROUTE_ATTEMPT_TIMEOUT_MS : undefined;
    const startedAt = performance.now();
    let healthMs = 0;
    const probes = {
      checkHealth: async () => {
        const health = await client.checkHealth(healthTimeoutMs);
        healthMs = Math.round(performance.now() - startedAt);
        return health;
      },
      checkSignIn: () => client.checkSignIn(),
    };
    const outcome = await probeHost(profile, probes, this.checkDependencies, (rows) => this.updateCheck(id, { rows }));
    const totalMs = Math.round(performance.now() - startedAt);
    console.info(`[Pane remote daemon] ${profile.label}: checked ${label} in ${totalMs} ms (reachable and running ${healthMs} ms, signed in ${Math.max(0, totalMs - healthMs)} ms)${outcome.failedCheck ? `; failed at ${outcome.failedCheck}` : ''}`);
    return { profile, route: label, outcome };
  }

  /**
   * Moves the active checklist along with the real connect: the ready event fills the version row
   * and a restored workspace closes it, whatever the versions are (D-2). A connection that fails
   * with no checklist running gets one, so the card names the failed stage.
   */
  private advanceCheck(
    profile: RemotePaneConnectionProfile,
    status: RemotePaneConnectionStatus,
    errorMessage: string | null | undefined,
    hostVersion: string | undefined,
    diagnose = true,
  ): void {
    const check = this.check;
    // A codeless host already described its version to the probe; older hosts omit it on ready.
    const version = hostVersion ?? (profile.tailnetMachine && check?.profileId === profile.id ? check.hostVersion : null);
    if (status === 'restoring') {
      this.recordHostVersion(profile.id, version);
      // Without this app's version there is nothing to compare.
      const notice = this.appVersion ? versionNotice(version, this.appVersion) : null;
      this.versionDifference = notice ? { profileId: profile.id, notice } : null;
    }
    // The host came back on its own, so a failed card about it would only show a stale failure.
    if (status === 'connected' && check?.profileId === profile.id && check.outcome === 'failed') {
      this.check = null;
      return;
    }
    if (!check || check.profileId !== profile.id || check.outcome !== 'running') {
      if (status === 'error' && diagnose) void this.diagnoseFailure(profile, errorMessage);
      return;
    }
    const id = check.id;
    if (status === 'restoring') {
      const row = versionRow(profile, this.versionDifference?.notice ?? null, this.appVersion ?? version ?? '');
      this.updateCheck(id, { rows: this.withRow(row) });
      this.updateCheck(id, { rows: this.withRow({ stage: 'workspace', status: 'running', label: 'Workspace loaded' }) });
      return;
    }
    if (status === 'connected') {
      this.updateCheck(id, { rows: this.withRow({ stage: 'workspace', status: 'passed', label: 'Workspace loaded' }), outcome: 'passed' });
      return;
    }
    // A reconnecting state with no error is a new attempt starting, not a failure.
    if (status === 'error' || (status === 'reconnecting' && errorMessage)) {
      this.updateCheck(id, {
        rows: this.withRow({ stage: 'workspace', status: 'failed', label: 'Workspace did not load', detail: errorMessage ?? 'The host stopped answering.' }),
        outcome: 'failed',
      });
      this.trackCheckFailure('workspace_restore');
    }
  }

  /** Runs the probe stages once after a connection fails on its own, to name the stage. */
  private async diagnoseFailure(profile: RemotePaneConnectionProfile, errorMessage: string | null | undefined): Promise<void> {
    try {
      await this.runProbes(profile);
    } catch {
      return;
    }
    const id = this.check?.id;
    if (id === undefined) return;
    this.updateCheck(id, {
      rows: this.withRow({ stage: 'workspace', status: 'failed', label: 'Workspace did not load', detail: errorMessage ?? 'The host stopped answering.' })
        .map((row) => (row.stage === 'version' ? { ...row, status: 'waiting' } : row)),
      outcome: 'failed',
    });
    this.trackCheckFailure('workspace_restore');
  }

  private recordHostVersion(profileId: string, version: string | null): void {
    const sighting = this.sightings.get(profileId);
    this.sightings.set(profileId, { at: sighting?.at ?? null, version });
    if (this.check?.profileId === profileId && version) this.check = { ...this.check, hostVersion: version };
  }

  /** The current check's rows with `row` in its stage's place. */
  private withRow(row: RemoteConnectionCheckRow): RemoteConnectionCheckRow[] {
    return (this.check?.rows ?? []).map((candidate) => (candidate.stage === row.stage ? row : candidate));
  }

  private updateCheck(id: number, update: Partial<Pick<RemoteConnectionCheck, 'rows' | 'outcome' | 'address' | 'route'>>): void {
    if (this.check?.id !== id) return;
    this.check = { ...this.check, ...update };
    this.publishState();
  }

  private trackCheckFailure(failedCheck: RemotePaneFailedCheck): void {
    trackRemotePaneEvent(this.analyticsManager, 'remote_pane_client_connection_failed', {
      surface: 'desktop',
      role: 'client',
      flow: 'connect',
      result: 'failed',
      failure_stage: 'connection_check',
      failed_check: failedCheck,
      client_kind: 'desktop',
    });
  }
}

export const remotePaneClientController = new RemotePaneClientController();

/** A codeless profile's machine: its Tailscale name on the tailnet it was saved on. */
export interface TailnetMachineRef {
  name: string;
  domain: string;
}

function tailnetMachineRef(profile: RemotePaneConnectionProfile): TailnetMachineRef | null {
  return profile.tailnetMachine && profile.tailnetDomain
    ? { name: profile.tailnetMachine, domain: profile.tailnetDomain }
    : null;
}

function normalizeBaseUrl(baseUrl: string): URL {
  const normalized = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return new URL(normalized);
}

function buildRemoteEndpoint(baseUrl: URL, path: 'invoke' | 'events'): URL {
  return new URL(path, baseUrl);
}

function createTailscaleFallbackLookup(
  profile: RemotePaneConnectionProfile,
  endpoint: URL,
  dnsLookup: LookupFunction,
): LookupFunction | undefined {
  const hostname = normalizeLookupHostname(endpoint.hostname);
  if (isIP(hostname) !== 0) {
    return undefined;
  }

  const staticTailscaleIp = profile.tunnel?.kind === 'tailscale'
    ? normalizeFallbackIp(profile.tunnel.tailscaleIp)
    : null;
  const isTailscaleHostname = hostname.toLowerCase().endsWith('.ts.net');
  if (!staticTailscaleIp && !isTailscaleHostname) {
    return undefined;
  }

  return (lookupHostname, options, callback) => {
    dnsLookup(lookupHostname, options, (error, address, family) => {
      if (!error) {
        callback(null, address, family);
        return;
      }

      void resolveTailscaleFallbackAddress(
        normalizeLookupHostname(lookupHostname),
        staticTailscaleIp,
        isTailscaleHostname,
      ).then((fallbackAddress) => {
        if (!fallbackAddress) {
          callback(error, '', 0);
          return;
        }

        const fallbackFamily = isIP(fallbackAddress);
        if (options.all === true) {
          callback(null, [{ address: fallbackAddress, family: fallbackFamily }]);
          return;
        }

        callback(null, fallbackAddress, fallbackFamily);
      }).catch(() => {
        callback(error, '', 0);
      });
    });
  };
}

async function resolveTailscaleFallbackAddress(
  hostname: string,
  staticTailscaleIp: string | null,
  isTailscaleHostname: boolean,
): Promise<string | null> {
  if (staticTailscaleIp) {
    return staticTailscaleIp;
  }

  if (!isTailscaleHostname) {
    return null;
  }

  return resolveTailscaleMagicDnsIpv4(hostname);
}

async function resolveTailscaleMagicDnsIpv4(hostname: string): Promise<string | null> {
  const resolver = new Resolver();
  resolver.setServers([TAILSCALE_MAGIC_DNS_SERVER]);

  const addresses = await new Promise<string[]>((resolve, reject) => {
    resolver.resolve4(hostname, (error, result) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(result);
    });
  });

  return addresses.find((address) => isIP(address) === 4) ?? null;
}

function normalizeFallbackIp(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  const normalizedValue = value.trim();
  return isIP(normalizedValue) !== 0 ? normalizedValue : null;
}

function normalizeLookupHostname(hostname: string): string {
  return hostname.replace(/^\[(.*)]$/, '$1');
}

function createRequest(
  url: URL,
  options: RemoteRequestOptions,
  onResponse: (response: IncomingMessage) => void,
): http.ClientRequest {
  const transport = url.protocol === 'https:' ? https : http;
  return transport.request(url, options, onResponse);
}

/**
 * `afterDeadConnection`: options for one more try on a new connection, used when the request went
 * out on a kept-alive connection that was reset before any answer (Node's documented keep-alive
 * retry), and `allowed` still says yes then. The host may have run the first try, so this is only
 * for requests that are safe to send twice.
 */
async function requestJson(
  url: URL,
  options: RemoteRequestOptions,
  body: string,
  timeoutMs: number,
  afterDeadConnection?: { options: RemoteRequestOptions; allowed: () => boolean },
): Promise<JsonResponse> {
  return await new Promise<JsonResponse>((resolve, reject) => {
    let answered = false;
    const request = createRequest(url, {
      ...options,
      headers: {
        ...options.headers,
        // The host compresses answers of 256 B or more when asked: zstd/br/gzip cut slow-link wire bytes sharply.
        'Accept-Encoding': 'zstd, br, gzip',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (response) => {
      answered = true;
      void readResponseBody(response).then((responseBody) => {
        resolve({
          statusCode: response.statusCode ?? 500,
          body: responseBody,
        });
      }).catch(reject);
    });

    request.setTimeout(timeoutMs, () => request.destroy(new Error(`Remote response timed out after ${timeoutMs}ms`)));
    request.on('error', (error: NodeJS.ErrnoException) => {
      const deadConnection = request.reusedSocket && !answered && (error.code === 'ECONNRESET' || error.code === 'EPIPE');
      if (deadConnection && afterDeadConnection?.allowed()) resolve(requestJson(url, afterDeadConnection.options, body, timeoutMs));
      else reject(error);
    });
    request.write(body);
    request.end();
  });
}

/** The answer's text, decompressed when the host compressed it. */
async function readResponseBody(response: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  const encoding = String(response.headers['content-encoding'] ?? '').trim().toLowerCase();
  const body = encoding === 'zstd'
    ? response.pipe(createZstdDecompress())
    : encoding === 'br'
      ? response.pipe(createBrotliDecompress())
      : encoding === 'gzip'
        ? response.pipe(createGunzip())
        : response;
  if (body !== response) response.on('error', error => body.destroy(error));
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }

  return Buffer.concat(chunks).toString('utf8');
}

/** The host's own refusal says to update "Pane", which reads as this desktop; name the host instead. */
function hostOutdatedError(hostLabel: string, channel: string): PaneError {
  return new PaneError(
    'ERR_HOST_OUTDATED',
    `${hostLabel} runs an older Pane that does not have this command (${channel}). Nothing was changed.`,
    `Update Pane on ${hostLabel} (run \`runpane update\` there), then try again.`,
  );
}

/** Whether `body` parses as JSON at all. */
function isJson(body: string): boolean {
  try {
    JSON.parse(body);
    return true;
  } catch {
    return false;
  }
}

function parseJsonResponse<Value>(
  response: JsonResponse,
  fallbackMessage: string,
  schema: BoundarySchema<Value>,
): Value {
  let value: unknown;
  try { value = JSON.parse(response.body); }
  catch (error) {
    if (!response.body.trim() || (error instanceof SyntaxError && /end of JSON|Unterminated/i.test(error.message)) || response.statusCode >= 500) {
      throw new Error(fallbackMessage);
    }
    throw new PaneError('ERR_REMOTE_PROTOCOL', 'The host returned an invalid response. The result cannot be confirmed.', 'Check host and client version compatibility.');
  }
  try { return decodeBoundary(value, schema); }
  catch {
    throw new PaneError('ERR_REMOTE_PROTOCOL', 'The host returned an incompatible response. The result cannot be confirmed.', 'Check host and client version compatibility.');
  }
}

function extractRemoteErrorMessage(body: string): string | null {
  if (body.trim().length === 0) {
    return null;
  }

  try {
    const parsed = decodeBoundary(JSON.parse(body), remoteInvokeResponseSchema);
    return parsed.ok ? null : parsed.error.message;
  } catch {
    try {
      return decodeBoundary(JSON.parse(body), remoteErrorResponseSchema).error.message;
    } catch {
      return body;
    }
  }
}

function getRemoteClientDeviceLabel(hostname: () => string): string {
  const localHostname = hostname().trim();
  if (localHostname) {
    return localHostname.slice(0, 80);
  }

  switch (process.platform) {
    case 'darwin':
      return 'macOS device';
    case 'win32':
      return 'Windows device';
    case 'linux':
      return 'Linux device';
    default:
      return 'remote client';
  }
}

function createRemoteRuntimeId(): string {
  return globalThis.crypto?.randomUUID?.()
    ?? `remote-runtime-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function parseRemoteReadyEventPayload(data: string): RemoteReadyEventPayload | null {
  if (data.length === 0) {
    return null;
  }

  try {
    return decodeBoundary(JSON.parse(data), remoteReadyEventSchema);
  } catch {
    return null;
  }
}

function parseRemoteHeartbeatPayload(data: string): RemoteDaemonHeartbeatPayload | null {
  if (data.length === 0) {
    return null;
  }

  try {
    return decodeBoundary(JSON.parse(data), remoteHeartbeatSchema);
  } catch {
    return null;
  }
}

function getErrorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

/** Reads and mutations the host de-duplicates retry with backoff after an interruption. */
function retriesRequest(channel: string): boolean {
  return REMOTE_READ_CHANNELS.has(channel) || REMOTE_DEDUPLICATED_CHANNELS.has(channel);
}

/** How long after a commit a cancel of that switch is answered `committed` (it raced the commit). */
const RECENT_COMMIT_MS = 10_000;

function switchCancelled(profile: RemotePaneConnectionProfile): PaneError {
  return new PaneError('ERR_REMOTE_SWITCH_CANCELLED', `The switch to ${profile.label} was cancelled.`, 'Choose the computer again to retry.');
}

/** `routes` with the route named `routeId` moved to the front, when it is one of them. */
function firstRouteFirst(routes: RemoteRouteCandidate[], routeId: string | null | undefined): RemoteRouteCandidate[] {
  const first = routeId ? routes.findIndex((route) => route.routeId === routeId) : -1;
  return first > 0 ? [routes[first], ...routes.slice(0, first), ...routes.slice(first + 1)] : routes;
}
