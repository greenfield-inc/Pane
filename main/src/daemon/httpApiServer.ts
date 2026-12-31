import { randomUUID } from 'crypto';
import { isDeviceHubPort } from '../services/devices/deviceHubPorts';
import http, { type IncomingMessage, type ServerResponse } from 'http';
import { pipeline as pipelineCallback, Readable, type Duplex, type Writable } from 'stream';
import type { ReadableStream as NodeReadableStream } from 'stream/web';
import { pipeline } from 'stream/promises';
import {
  brotliCompress,
  constants as zlibConstants,
  createGzip,
  gzip,
  zstdCompress,
} from 'zlib';
import net, { type AddressInfo } from 'net';
import WebSocket, { createWebSocketStream, WebSocketServer } from 'ws';
import { createFanoutEventSink, noopPaneEventSink, type PaneEventSink } from '../core/eventSink';
import type { ConfigManager } from '../services/configManager';
import {
  getConnectedClientCountBucket,
  type RemotePaneAnalyticsSink,
} from '../services/remoteAnalytics';
import { terminalPanelManager } from '../services/terminalPanelManager';
import type { PaneCommandRegistry } from './commandRegistry';
import { buildRoutesReport } from './computerCommands';
import { callerOwner, type CallerOwner, type ComputerRoutesReport } from '../../../shared/types/remoteComputers';
import { authenticateRemoteDaemonBearerToken, authenticateWorkspaceRequest, isWorkspaceRequestAdmitted, type WorkspaceAccessPolicy } from './auth';

export type { WorkspaceAccessPolicy } from './auth';
import { isPaneDaemonEventChannel } from './server';
import { readingMachines } from './readingMachines';
import { remoteEventStreams } from './remoteEventStreams';
import { connectedComputers, personPresence, PHONE_LASTS_MS } from './personPresence';
import { getRemoteScreenHost } from '../services/remoteScreen/remoteScreenHost';
import { fromComputerSchema, REMOTE_SCREEN_COMMANDS, REMOTE_SCREEN_PATH } from '../../../shared/types/remoteScreen';
import { mayInvoke, mayReceive, readableEvent, readableResult, readOnlyAnswer, readOnlyRefusal, type CallerAccess } from './accessLevel';
import {
  glassesKeyInput, glassesSubmitInput,
  glassesSessionInput,
  glassesSource,
  type GlassesAccess,
  type GlassesFailureReason,
} from './glassesAccess';
import { GLASSES_COMMANDS, GLASSES_TOKEN_PREFIX, GLASSES_WEBSOCKET_PROTOCOL } from '../../../shared/types/glasses';
import type { ReadOnlyMark } from '../../../shared/types/accessLevel';
import type { RelayComputer, RelayComputerGrant } from '../../../shared/types/relay';
import {
  createDefaultRemoteDaemonConfig,
  getRemoteDaemonHostConfigValidationError,
  NATIVE_APP_WEBSOCKET_ORIGIN,
  type RemoteDaemonConnectedClient,
  type RemoteDaemonConfig,
  type RemoteDaemonHeartbeatPayload,
  type RemoteInvokeRequest,
} from '../../../shared/types/remoteDaemon';
import { remoteHostRuntimeStateStore } from './remoteHostRuntimeState';
import { getRemotePwaAssetResponse } from './pwaStaticAssets';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import type { BoundarySchema, JsonValue } from '../../../shared/validation/boundaryDecoder';
import { serializeJsonTransport, stringifyJsonTransport } from './jsonTransport';
import { PaneError, toPaneDaemonError } from '../../../shared/paneError';
import { DEEPGRAM_LISTEN_ENDPOINT } from '../../../shared/voice/deepgramLive';
import { relayDeepgramLive, savedDeepgramKey } from '../services/voiceStreamRelay';
import { dictationLanguageOf } from '../../../shared/voice/deepgramLive';
import { streamWorktreePreview } from '../services/mediaStream';
import { SESSION_MOVE_CHANNELS, SESSION_MOVE_TARGET_CHANNELS } from '../../../shared/types/sessionMove';
import { confirmedSharers } from './relay/confirmedSharers';
import { RecentWrites, type InvokeAnswer } from './recentWrites';
import type { ForwardedClient } from './relay/computerTlsServer';
import { RENEWAL_PATH, type RenewalAnswer } from './relay/linkRenewal';
import { trackPairingCompleted, type PairingRouteKind } from '../services/pairingAnalytics';
import { PERSON_ACTIVE_CHANNEL, REMOTE_DEDUPLICATED_CHANNELS, REMOTE_RESTORE_CHANNELS, REMOTE_WRITES_BUSY_CODE } from '../../../shared/remoteClient/readChannels';

interface RemoteHttpAddress {
  host: string;
  port: number;
}

const remoteInvokeRequestSchema: BoundarySchema<RemoteInvokeRequest> = boundary.object({
  channel: boundary.nonEmptyString,
  args: boundary.array(boundary.json),
  token: boundary.optional(boundary.string),
  runtimeId: boundary.optional(boundary.string),
  clientLabel: boundary.optional(boundary.string),
  requestId: boundary.optional(boundary.refine(boundary.string, (id) => id.length > 0 && id.length <= 128, 'expected a request id of 1 to 128 characters')),
  caller: boundary.optional(boundary.object({ paneId: boundary.optional(boundary.string), panelId: boundary.optional(boundary.string) })),
});

interface ConnectedRemoteEventClient {
  id: string;
  // The response itself, or a gzip stream piped into it when the client accepts gzip.
  stream: Writable;
  remoteClientId: string | null;
  remoteClientTokenHash: string | null;
  label: string | null;
  deviceLabel: string | null;
  remoteRuntimeId: string | null;
  /** The Pane install reading this computer's cards on this stream (`readingMachines`); null for anything else. */
  readerMachineId: string | null;
  /** Precomputed visibility prefix matching `terminal:setVisibility` invokes from this client/runtime. */
  visibilityPrefix: string;
  /**
   * Whether the stream shows this computer to a person (`remoteEventStreams`). A saved machine's
   * stream, which names its install (`X-Pane-Machine-Id`), only follows Notify and does not.
   */
  shown: boolean;
  /** The person's own computer (`isPersonsDevice`), by its name in `personPresence`; null for anything else. */
  presenceKey: string | null;
  /** Ends what this stream says about the person, when it closes. */
  leavePresence: Array<() => void>;
  remoteAddress: string | null;
  connectedAt: string;
  heartbeatTimer: NodeJS.Timeout;
  /** What the stream carries: everything, the read-only events, or the glasses ones. */
  access: CallerAccess;
  /** What a workspace client signed in with, checked again before each event it receives. */
  workspaceCredentials: WorkspaceCredentials | null;
  /**
   * Set for the Pane glasses app to the origin it came in with: its stream ends when that origin
   * is no longer allowed.
   */
  glassesOrigin: string | null;
}

/** The names the phone app gives itself (native/src/daemon/createClient.ts). */
const PHONE_APP_LABELS: ReadonlySet<string> = new Set(['Pane for iOS', 'Pane for Android']);

/** A phone keeps its runtime id for as long as it is installed, over every address it reaches this computer by. */
const phonePresenceKey = (runtimeId: string): string => `phone:${runtimeId}`;

/**
 * What the phone app sends only from a screen someone has open: it announces the terminal it shows
 * every 20 seconds. Its widgets, alert buttons and push registration send other commands, from the background too.
 */
const PHONE_IN_FRONT_CHANNELS: ReadonlySet<string> = new Set([...REMOTE_RESTORE_CHANNELS, ...REMOTE_DEDUPLICATED_CHANNELS, 'terminal:input']);

/** Who signed in, kept so access can be checked again after the request was admitted. */
type AdmittedIdentity = Pick<ConnectedRemoteEventClient, 'remoteClientId' | 'remoteClientTokenHash' | 'access' | 'workspaceCredentials' | 'glassesOrigin'>;

interface WorkspaceRefusal {
  statusCode: number;
  error: { message: string; code: string; next?: string };
}

/**
 * A request the glasses path admitted: owner identity, an allowed origin, no Funnel, and the
 * source not locked out. `client` is the device its token names, or null for a pairing call.
 */
interface GlassesAdmission {
  client: { id: string; tokenHash: string; label: string; origin: string } | null;
  source: string;
}

function glassesIdentity(client: NonNullable<GlassesAdmission['client']>): AdmittedIdentity {
  return { remoteClientId: client.id, remoteClientTokenHash: client.tokenHash, access: 'glasses', workspaceCredentials: null, glassesOrigin: client.origin };
}

/** The level an authenticated request runs at. Glasses take their own path and never reach this. */
function accessOf(auth: RemoteRequestAuthResult): CallerAccess {
  return auth.ok && auth.client?.access === 'read' ? 'read' : 'full';
}

interface WorkspaceCredentials {
  login: string | string[] | undefined;
  authorization: string | string[] | undefined;
}

interface RemoteInvokeSuccessPayload {
  ok: true;
  result: unknown;
}

interface RemoteInvokeErrorPayload {
  ok: false;
  error: {
    message: string;
    code: string;
    next?: string;
  };
}

interface RemoteReadyEventPayload {
  replay: 'none';
  resync: 'refetch-state-after-reconnect';
  timestamp: string;
  /** This host's Pane version, for the client's version check. Hosts before it omit it. */
  paneVersion?: string;
  /** A write repeated with the same `requestId` runs once and gets the first answer, so clients may resend. Hosts before it omit it. */
  deduplicatesRequestIds: true;
  /** This host's install id (`AppConfig.machineId`), which "Show cards on" names it by. Hosts before it omit it. */
  machineId?: string;
  /** This host's routes (D-51), saved by the client as found automatically. Hosts before it omit it. */
  computer?: ComputerRoutesReport;
  /** This host sends `workspace:entry` events, so a Session on another computer hears its members. Hosts before it omit it. */
  workspaceEntries: true;
  /**
   * Whether this caller may switch and reload a Session's profile here: true only for the owner's own
   * computer (`ownerOf`). Hosts before it omit it, and refuse both.
   */
  profileChanges: boolean;
  /** With `profileChanges` false: this is the owner's Tailscale login, refused because a saved computer here is turned off. */
  profileChangesLoginOff?: true;
}

interface RemoteHealthPayload {
  ok: true;
  status: 'ready';
  transport: 'http+sse';
}

type RemoteRequestAuthResult =
  | {
    ok: true;
    client: {
      id: string;
      tokenHash: string;
      label: string;
      /** "computer" for a computer linked through QR pairing. */
      kind?: 'glasses' | 'computer';
      phoneId?: string;
      /** Linked computers only: the computer's relay id. */
      computerId?: string;
      /** "read" for a device paired Read only; absent for full access. */
      access?: ReadOnlyMark;
      /** A read-only token another computer handed out: that computer's relay id, and its name. */
      grantedBy?: string;
      linkedBy?: string;
    } | null;
  }
  | {
    ok: false;
    statusCode: number;
    error: {
      message: string;
      code: string;
    };
  };

const MAX_UNAUTHENTICATED_REQUEST_BODY_BYTES = 1024 * 1024;
/** `/pair/preview` takes only a secret. */
const MAX_PAIRING_PREVIEW_BODY_BYTES = 4 * 1024;
const MAX_AUTHENTICATED_REQUEST_BODY_BYTES = 16 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_REMOTE_DAEMON_HEARTBEAT_INTERVAL_MS = 5_000;
/** How long stop() lets requests already running answer before it closes their connections. */
const DEFAULT_STOP_GRACE_MS = 1_000;
const REMOTE_VISIBILITY_VIEWER_STALE_MS = 15 * 60 * 1000;
const MIN_COMPRESS_BODY_BYTES = 256;
const GZIP_HEADERS = { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } as const;
const HAS_ZSTD = Boolean(zstdCompress);
const VOICE_DEEPGRAM_STREAM_PATH = '/voice/deepgram-stream';
/** `/ports/<port>`: a WebSocket that carries raw TCP bytes to that host loopback port. */
const PORT_STREAM_PATH = /^\/ports\/(\d{1,5})$/;
const REMOTE_DAEMON_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': [
    'Authorization',
    'Content-Type',
    'X-Pane-Remote-Runtime-Id',
    'X-Pane-Remote-Client-Label',
    'X-Pane-Client-Label',
    'X-Pane-Client-Device-Label',
  ].join(', '),
  'Access-Control-Max-Age': '86400',
};

interface PaneRemoteHttpApiServerOptions {
  heartbeatIntervalMs?: number;
  /** How long stop() waits for running requests before closing their connections; 1 s by default. */
  stopGraceMs?: number;
  analyticsSink?: RemotePaneAnalyticsSink;
  /** Serve workspaces on loopback behind Tailscale Serve, trusting the Tailscale logins `access` allows. */
  workspace?: WorkspaceIdentityOptions;
  /** Whether a port is in the host's forwarded list; port streams reach only those. Without it, none. */
  isForwardedPort?(port: number): boolean | Promise<boolean>;
  /** Where the voice proxy reaches Deepgram's streaming API; Deepgram's own by default. */
  deepgramListenEndpoint?: string;
  /** Sent to signed-in clients on the ready event. */
  paneVersion?: string;
  /** QR pairing's `POST /pair/exchange`: trades a one-time secret for a client token. */
  pairing?: PairingRoute;
  /**
   * Admits the Pane glasses app on this paired listener, which phones reach through the relay, with
   * a per-device token. Paired phones and linked computers pair, list and revoke glasses here.
   * Without it, glasses tokens are refused here. A workspace listener takes `workspace.glasses`.
   */
  glasses?: GlassesAccess;
}

interface PairingRequest {
  secret: string;
  label: string;
  phoneId?: string;
  /** Computer ids the phone already has a token for. */
  known?: string[];
  /** A computer redeeming the code: who it is, its routes and a token for this computer (`RelayComputerOffer`), decoded by the route. */
  computer?: JsonValue;
  /** The caller's IP address; wrong secrets lock out only this source. */
  source: string;
}

type PairingRefusal = { ok: false; status: number; code: string; message: string };

/** The new token, what the caller stores about this computer, and the computers it may now reach. */
type PairingRouteResult =
  | { ok: true; token: string; client: { id: string }; computer?: RelayComputer; linked?: RelayComputerGrant[]; routes?: ComputerRoutesReport }
  | PairingRefusal;

/** Whose code it is, without spending it: this computer, then every computer linked with it. */
type PairingPreviewResult = { ok: true; group: Array<{ id: string; name: string }>; expiresAt: string; access?: ReadOnlyMark } | PairingRefusal;

export interface PairingRoute {
  exchange(request: PairingRequest): Promise<PairingRouteResult>;
  preview(request: { secret: string; source: string }): Promise<PairingPreviewResult>;
  /** `POST /pair/renew`: a linked computer's signed request for its own token (`linkRenewal.ts`). `{}` gets a challenge. */
  renew(request: { body: JsonValue; source: string }): Promise<RenewalAnswer>;
  /** The client behind a connection the relay's TLS terminator forwarded here; null for any other connection. */
  forwardedClient(remoteAddress: string | undefined, remotePort: number | undefined): ForwardedClient | null;
}

const pairingBodySchema = boundary.object({
  secret: boundary.optional(boundary.json),
  label: boundary.optional(boundary.json),
  phoneId: boundary.optional(boundary.json),
  known: boundary.optional(boundary.json),
  computer: boundary.optional(boundary.json),
});

interface WorkspaceIdentityOptions {
  listenPort: number;
  /**
   * Tailscale Serve's target path, secret per launch. Serve prefixes every request with it, so
   * another OS user who finds the loopback port cannot call it directly.
   */
  pathSecret: string;
  /** Who may connect right now; null refuses every request. */
  access(): WorkspaceAccessPolicy | null;
  /** Admits the Pane glasses app with a per-device token; without it, every browser is refused. */
  glasses?: GlassesAccess;
}

const GLASSES_OWNER_REQUIRED = {
  message: 'Only this computer\'s owner can pair, list or revoke glasses, from their own Pane app or this computer.',
  code: 'ERR_GLASSES_OWNER_REQUIRED',
};

/**
 * Commands that act on the whole machine. On the paired listener, only a linked computer runs
 * machine commands, and only a paired phone or linked computer manages glasses.
 */
// A Session move (the target's `runpane:move:` and the source's `runpane:sessions:move*`) reaches a
// machine only from the owner's own machines or a computer linked with full access, never a paired phone or code.
const WORKSPACE_ONLY_CHANNEL_PREFIXES = ['runpane:machine:', 'runpane:glasses:', 'runpane:move:', 'runpane:sessions:move'];

/** The calls a Session move makes, on the machine it leaves and the one it goes to. */
const SESSION_MOVE_CALLS: ReadonlySet<string> = new Set([...Object.values(SESSION_MOVE_CHANNELS), ...Object.values(SESSION_MOVE_TARGET_CHANNELS)]);

const WORKSPACE_LISTEN_HOST = '127.0.0.1';

type RemoteHttpConfig = Pick<ReturnType<ConfigManager['getConfig']>, 'deepgramApiKey' | 'voiceDictationLanguage' | 'remoteDaemon' | 'machineId'>;

interface RemoteHttpConfigProvider {
  getConfig(): RemoteHttpConfig;
}

class RemoteDaemonBadRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number = 400,
    readonly next?: string,
  ) {
    super(message);
    this.name = 'RemoteDaemonBadRequestError';
  }
}

/**
 * "Require pairing" off lets callers in without a token, but never while phone access is on: the relay
 * and the same-network port forward the internet and the LAN to this listener.
 */
function pairingWaived(remoteConfig: RemoteDaemonConfig): boolean {
  return !remoteConfig.host.config.pairingRequired && remoteConfig.relay?.enabled !== true;
}

const LOOPBACK_HOST_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** A caller addressing this computer by a loopback name, and no web page from another origin (cross-site requests and DNS rebinding). */
function isLoopbackBrowserCaller(request: IncomingMessage): boolean {
  const host = request.headers.host ?? '';
  if (!LOOPBACK_HOST_NAMES.has(host.replace(/:\d+$/u, '').toLowerCase())) return false;
  const origin = request.headers.origin;
  return origin === undefined || origin === `http://${host}`;
}

export class PaneRemoteHttpApiServer {
  private server: http.Server | null = null;
  private voiceDeepgramWss: WebSocketServer | null = null;
  private portStreamWss: WebSocketServer | null = null;
  /** How to close each WebSocket or media response when its caller loses access. */
  private readonly admittedStreams = new Map<() => void, { remoteClientId: string | null; allowed: () => boolean }>();
  private admittedStreamCheckTimer: NodeJS.Timeout | null = null;
  private readonly eventClients = new Map<string, ConnectedRemoteEventClient>();
  /** Per remote client/runtime visibility map: clientPrefix -> viewerId -> visible panel IDs. */
  private readonly visiblePanelsByClientPrefix = new Map<string, Map<string, Set<string>>>();
  /** Responses not yet closed, so stop() can close each connection once its response ends. */
  private readonly openResponses = new Set<ServerResponse>();
  private readonly deviceLabelsByRuntime = new Map<string, string>();
  private readonly recentWrites = new RecentWrites();
  private readonly daemonEventSink: PaneEventSink;
  private address: RemoteHttpAddress | null = null;
  private nextClientConnectionId = 1;
  private readonly heartbeatIntervalMs: number;
  private readonly stopGraceMs: number;
  private readonly analyticsSink?: RemotePaneAnalyticsSink;
  private readonly workspace?: WorkspaceIdentityOptions;
  private readonly isForwardedPort: (port: number) => boolean | Promise<boolean>;
  private readonly deepgramListenEndpoint: string;
  private readonly glassesAdmissions = new WeakMap<IncomingMessage, GlassesAdmission>();
  private readonly glasses?: GlassesAccess;
  private stopWatchingGlassesRevokes: (() => void) | null = null;
  private readonly paneVersion?: string;
  private readonly pairing?: PairingRoute;

  constructor(
    private readonly commandRegistry: PaneCommandRegistry,
    private readonly configManager: RemoteHttpConfigProvider,
    options: PaneRemoteHttpApiServerOptions = {},
  ) {
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_REMOTE_DAEMON_HEARTBEAT_INTERVAL_MS;
    this.stopGraceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
    this.analyticsSink = options.analyticsSink;
    this.workspace = options.workspace;
    this.isForwardedPort = options.isForwardedPort ?? (() => false);
    this.deepgramListenEndpoint = options.deepgramListenEndpoint ?? DEEPGRAM_LISTEN_ENDPOINT;
    this.paneVersion = options.paneVersion;
    this.pairing = options.pairing;
    this.glasses = options.workspace?.glasses ?? options.glasses;
    this.daemonEventSink = createFanoutEventSink([
      {
        send: (channel, ...args) => {
          if (!isPaneDaemonEventChannel(channel) || this.eventClients.size === 0) {
            return;
          }

          const terminalOutputPanelId = channel === 'terminal:output'
            ? decodeOptionalBoundary(args[0], terminalOutputPanelIdSchema)?.panelId ?? null
            : null;
          // Serialized once per broadcast, and only when some client receives the event.
          let argsJson: string | undefined;
          let timestamp = '';
          let fullFrame: string | undefined;
          let readFrame: string | null | undefined;

          for (const [clientConnectionId, client] of this.eventClients) {
            if (!mayReceive(client.access, channel)) {
              continue;
            }
            if (terminalOutputPanelId !== null && !this.isPanelVisibleToClient(client.visibilityPrefix, terminalOutputPanelId)) {
              continue;
            }
            if (!this.isStillAdmitted(client)) {
              this.dropEventClient(clientConnectionId);
              continue;
            }
            if (argsJson === undefined) {
              argsJson = stringifyJsonTransport(args);
              timestamp = new Date().toISOString();
            }
            let frame: string | null;
            if (client.access === 'read') {
              if (readFrame === undefined) {
                const readArgs = readableEvent(channel, decodeBoundary(JSON.parse(argsJson), boundary.array(boundary.json)));
                readFrame = readArgs ? formatDaemonEvent(channel, JSON.stringify(readArgs), timestamp) : null;
              }
              frame = readFrame;
            } else {
              frame = fullFrame ??= formatDaemonEvent(channel, argsJson, timestamp);
            }
            if (!frame) continue;

            try {
              writeRawSseFrame(client.stream, frame);
            } catch {
              this.dropEventClient(clientConnectionId);
            }
          }
        },
      },
      noopPaneEventSink,
    ]);
  }

  getAddress(): RemoteHttpAddress | null {
    return this.address;
  }

  getEventSink(): PaneEventSink {
    return this.daemonEventSink;
  }

  /** Whether a connected event stream receives `channel`. */
  hasEventSubscriber(channel: string): boolean {
    return isPaneDaemonEventChannel(channel) && [...this.eventClients.values()].some(client => mayReceive(client.access, channel));
  }

  getConnectedClients(): RemoteDaemonConnectedClient[] {
    return this.getConnectedClientSnapshots();
  }

  disconnectClients(clientIds?: string[]): number {
    const clientIdSet = clientIds ? new Set(clientIds) : null;
    const clientConnectionIds = [...this.eventClients.entries()]
      .filter(([, client]) => !clientIdSet || (client.remoteClientId !== null && clientIdSet.has(client.remoteClientId)))
      .map(([clientConnectionId]) => clientConnectionId);

    for (const clientConnectionId of clientConnectionIds) {
      this.dropEventClient(clientConnectionId);
    }

    let disconnected = clientConnectionIds.length;
    for (const [close, { remoteClientId }] of this.admittedStreams) {
      if (clientIdSet && (!remoteClientId || !clientIdSet.has(remoteClientId))) continue;
      close();
      disconnected++;
    }
    return disconnected;
  }

  async start(): Promise<void> {
    if (this.server) {
      throw new Error('Remote daemon HTTP API server is already running');
    }

    const listen = this.workspace
      ? { host: WORKSPACE_LISTEN_HOST, port: this.workspace.listenPort }
      : this.getValidatedPairingListenAddress();

    const server = http.createServer((request, response) => {
      this.openResponses.add(response);
      response.once('close', () => this.openResponses.delete(response));
      void this.handleRequest(request, response).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        if (!response.headersSent) {
          this.writeJson(response, 500, {
            ok: false,
            error: {
              message,
              code: 'ERR_REMOTE_DAEMON_HTTP_INTERNAL',
            },
          });
          return;
        }

        response.destroy(error instanceof Error ? error : new Error(message));
      });
    });
    // Phones on slow links send uploads in chunks that can take minutes each;
    // Node's default 300 s per request would cut one off on a bad link.
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    // A client's connection stays open between calls for longer than Node's 5 s default, so opening
    // a Session after a pause doesn't pay a new connection first (D-658). Headers wait a little longer
    // than an idle connection does, as Node requires.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    const voiceDeepgramWss = new WebSocketServer({
      noServer: true,
      // The glasses app names its token in the subprotocol list; the handshake answers with the protocol only.
      handleProtocols: (protocols) => (protocols.has(GLASSES_WEBSOCKET_PROTOCOL) ? GLASSES_WEBSOCKET_PROTOCOL : false),
    });
    this.voiceDeepgramWss = voiceDeepgramWss;
    this.portStreamWss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (request, socket, head) => {
      void this.handleUpgrade(request, socket, head).catch((error) => {
        writeRawHttpError(socket, 500, error instanceof Error ? error.message : String(error));
      });
    });

    await new Promise<void>((resolve, reject) => {
      const handleError = (error: Error) => {
        server.removeListener('listening', handleListening);
        reject(error);
      };

      const handleListening = () => {
        server.removeListener('error', handleError);
        resolve();
      };

      server.once('error', handleError);
      server.once('listening', handleListening);
      server.listen(listen.port, listen.host);
    });

    server.on('error', (error) => {
      console.error('[Pane remote daemon] HTTP server error:', error);
    });

    const address = server.address();
    if (!isTcpAddress(address)) {
      throw new Error('Remote daemon HTTP API server did not expose a TCP address');
    }

    this.server = server;
    this.address = {
      host: listen.host,
      port: address.port,
    };
    this.stopWatchingGlassesRevokes = this.glasses?.onRevoked((id) => this.disconnectClients([id])) ?? null;
  }

  private getValidatedPairingListenAddress(): RemoteHttpAddress {
    const hostConfig = this.getRemoteConfig().host.config;
    if (!hostConfig.enabled) {
      throw new Error('Remote daemon HTTP API server is disabled in config');
    }

    const hostConfigError = getRemoteDaemonHostConfigValidationError(hostConfig);
    if (hostConfigError) {
      throw new Error(hostConfigError);
    }
    return { host: hostConfig.listenHost, port: hostConfig.listenPort };
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.address = null;
    this.stopWatchingGlassesRevokes?.();
    this.stopWatchingGlassesRevokes = null;
    if (this.admittedStreamCheckTimer) clearInterval(this.admittedStreamCheckTimer);
    this.admittedStreamCheckTimer = null;
    const webSocketServers = [this.voiceDeepgramWss, this.portStreamWss];
    this.voiceDeepgramWss = null;
    this.portStreamWss = null;
    for (const wss of webSocketServers) {
      if (!wss) continue;
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    }

    for (const clientConnectionId of [...this.eventClients.keys()]) {
      this.dropEventClient(clientConnectionId);
    }

    if (server) {
      const closed = new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      // close() only refuses new connections; a kept-alive one would stay open until its client drops
      // it, about 4 s for Node's global agent. One still answering (a file being streamed, an event stream
      // ended above) is closed as soon as its response ends, and any still open after the grace period
      // (a stuck command, a slow upload) is closed then.
      server.closeIdleConnections();
      for (const response of this.openResponses) {
        response.once('close', () => server.closeIdleConnections());
      }
      const grace = setTimeout(() => server.closeAllConnections(), this.stopGraceMs);
      try {
        await closed;
      } finally {
        clearTimeout(grace);
      }
    }
  }

  private async handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const refusal = this.workspace ? this.admitWorkspace(request, this.workspace.pathSecret) : this.admitPairedGlasses(request);
    if (refusal) {
      writeRawHttpError(socket, refusal.statusCode, refusal.error.message, refusal.error.code);
      return;
    }
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    const glasses = this.glassesAdmissions.get(request);
    if (glasses && (!glasses.client || url.pathname !== VOICE_DEEPGRAM_STREAM_PATH)) {
      writeRawHttpError(socket, 403, 'Glasses reach only the voice stream, with a device token.', 'ERR_GLASSES_ENDPOINT_REFUSED');
      return;
    }
    if (url.pathname === REMOTE_SCREEN_PATH && !glasses) {
      this.handleScreenUpgrade(request, socket, head, url);
      return;
    }
    const portMatch = PORT_STREAM_PATH.exec(url.pathname);
    if (portMatch) {
      void this.handlePortStreamUpgrade(request, socket, head, Number(portMatch[1]), url).catch(error => {
        console.error(`[Pane remote daemon] Port ${portMatch[1]} stream failed before it opened; closed the connection:`, error);
        socket.destroy();
      });
      return;
    }
    if (url.pathname !== VOICE_DEEPGRAM_STREAM_PATH) {
      socket.destroy();
      return;
    }

    const auth = glasses ? null : await this.authenticateUpgrade(request, socket, url);
    if (socket.destroyed) return;
    if (auth && !auth.ok) {
      writeRawHttpError(socket, auth.statusCode, auth.error.message);
      return;
    }
    if (auth && accessOf(auth) === 'read') {
      this.refuseReadOnlyUpgrade(socket, 'voice');
      return;
    }

    const config = this.configManager.getConfig();
    const deepgramApiKey = savedDeepgramKey(config);
    if (!deepgramApiKey) {
      writeRawHttpError(socket, 503, 'Deepgram API key is not configured');
      return;
    }

    const wss = this.voiceDeepgramWss;
    if (!wss) {
      writeRawHttpError(socket, 503, 'Voice streaming proxy is not available');
      return;
    }

    const glassesClient = glasses?.client;
    const identity = glassesClient ? glassesIdentity(glassesClient) : auth?.ok ? this.admittedIdentity(request, auth, url) : null;
    wss.handleUpgrade(request, socket, head, (client) => {
      if (identity) this.trackAdmittedStream(client, identity.remoteClientId, () => this.isStillAdmitted(identity));
      relayDeepgramLive(client, deepgramApiKey, { endpoint: this.deepgramListenEndpoint, language: dictationLanguageOf(config) });
    });
  }

  /**
   * The upgrade request's auth check, which can wait on a password hash. Node drops its own error
   * listener on upgrade, so a client that resets meanwhile would otherwise throw in main.
   */
  private async authenticateUpgrade(request: IncomingMessage, socket: Duplex, url: URL): Promise<RemoteRequestAuthResult> {
    const ignoreReset = () => socket.destroy();
    socket.on('error', ignoreReset);
    try {
      return await this.authenticateRequest(request, url.searchParams.get('access_token'));
    } finally {
      socket.removeListener('error', ignoreReset);
    }
  }

  /**
   * Connects an authenticated client to a host loopback port in the forwarded list and copies raw
   * bytes both ways, one WebSocket per TCP connection the client accepted.
   */
  private async handlePortStreamUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, port: number, url: URL): Promise<void> {
    const auth = await this.authenticateUpgrade(request, socket, url);
    if (socket.destroyed) return;
    if (!auth.ok) {
      writeRawHttpError(socket, auth.statusCode, auth.error.message, auth.error.code);
      return;
    }
    if (accessOf(auth) === 'read') {
      this.refuseReadOnlyUpgrade(socket, 'port forwarding');
      return;
    }
    // Node drops its own error listener on upgrade; a client that resets during the read would
    // otherwise throw in main.
    const ignoreReset = () => socket.destroy();
    socket.on('error', ignoreReset);
    let forwarded: boolean;
    try {
      // A linked computer (or the owner) may also reach this machine's device hub, to show its simulators.
      const ownDevice = auth.client ? auth.client.kind === 'computer' : Boolean(this.workspace && this.workspaceOwnerLogin(request));
      forwarded = (ownDevice && isDeviceHubPort(port)) || await this.isForwardedPort(port);
    } finally {
      socket.removeListener('error', ignoreReset);
    }
    if (socket.destroyed) return;
    if (!forwarded) {
      writeRawHttpError(socket, 403, `Port ${port} is not forwarded from this host`, 'ERR_PORT_NOT_FORWARDED');
      return;
    }
    const wss = this.portStreamWss;
    if (!wss) {
      writeRawHttpError(socket, 503, 'Port forwarding is not available');
      return;
    }
    const identity = this.admittedIdentity(request, auth, url);
    wss.handleUpgrade(request, socket, head, (client) => {
      this.trackAdmittedStream(client, identity.remoteClientId, () => this.isStillAdmitted(identity));
      // By name, so a service on either IPv4 or IPv6 loopback answers.
      const upstream = net.connect({ host: 'localhost', port });
      const stream = createWebSocketStream(client);
      pipelineCallback(stream, upstream, stream, () => {
        upstream.destroy();
        client.terminate();
      });
      client.once('close', () => upstream.destroy());
    });
  }

  /**
   * The screen stream. The WebSocket carries a single-use ticket from `remote-screen:open` instead
   * of the device's token, which a phone's web view can't put in a header.
   */
  private handleScreenUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, url: URL): void {
    const ticket = url.searchParams.get('ticket');
    const host = getRemoteScreenHost();
    const device = host?.redeem(ticket);
    const wss = this.portStreamWss;
    if (!host || !device || !wss) {
      writeRawHttpError(socket, 403, 'This screen link is used or too old. Open the screen again.', 'ERR_REMOTE_SCREEN_TICKET');
      return;
    }
    wss.handleUpgrade(request, socket, head, (client) => {
      this.trackAdmittedStream(client, device.id, device.allowed);
      host.attach(client, device);
    });
  }

  /**
   * `remote-screen:open`: a phone, or the person's own linked computer, with full access gets a ticket for
   * its screen stream. `remote-screen:check` has the same callers and gives none.
   */
  private async openRemoteScreen(request: IncomingMessage, response: ServerResponse, auth: Extract<RemoteRequestAuthResult, { ok: true }>, invoked: RemoteInvokeRequest): Promise<void> {
    const host = getRemoteScreenHost();
    // 409, not 403: clients take a 403 on /invoke to mean their sign-in was rejected.
    if (accessOf(auth) !== 'full') {
      this.writeJson(response, 409, { ok: false, error: readOnlyRefusal('this computer\'s screen') } satisfies RemoteInvokeErrorPayload);
      return;
    }
    // Only a device with its own token, a phone or a linked computer: not glasses, or a caller with no client record
    // (the Tailscale workspace listener admits other computers and, with tailnet visibility, other people).
    // Pane on a computer says so itself, since a link made with a connection code doesn't.
    const computer = auth.client?.kind === 'computer' || decodeOptionalBoundary(invoked.args[0], fromComputerSchema) !== undefined;
    if (!auth.client || auth.client.kind === 'glasses') {
      this.writeJson(response, 409, { ok: false, error: { code: 'ERR_REMOTE_SCREEN_PHONES_ONLY', message: 'Only your phone or your own linked computer shows this computer\'s screen.', next: 'Open it from Pane on one of them.' } } satisfies RemoteInvokeErrorPayload);
      return;
    }
    // A linked computer must be the person's own: someone else's, or one nobody marked, never sees the screen.
    if (computer && this.ownerOf(request, auth) !== 'own') {
      this.writeJson(response, 409, { ok: false, error: { code: 'ERR_REMOTE_SCREEN_NOT_YOURS', message: 'This computer doesn\'t know the one asking as its owner\'s, so its screen stays closed.', next: 'On this computer, open Settings › Remote Access › Computers, expand the one asking and turn on This is my computer. If it isn\'t listed, link the two computers again there.' } } satisfies RemoteInvokeErrorPayload);
      return;
    }
    // runpane and the MCP name the agent they call for; the screen is for the person.
    if (invoked.caller) {
      this.writeJson(response, 409, { ok: false, error: { code: 'ERR_REMOTE_SCREEN_AGENT', message: 'An agent can\'t open a computer\'s screen.', next: 'Ask the person to open it from the plus menu in Pane.' } } satisfies RemoteInvokeErrorPayload);
      return;
    }
    if (!host) {
      this.writeJson(response, 200, { ok: true, result: { ok: false, reason: 'unsupported', message: 'Showing this computer’s screen on another device works on a Mac for now.' } } satisfies RemoteInvokeSuccessPayload);
      return;
    }
    const kind = computer ? 'computer' : 'phone';
    if (!host.enabledFor(kind)) {
      this.writeJson(response, 409, { ok: false, error: { code: 'ERR_REMOTE_SCREEN_OFF', message: `Using this Mac from ${computer ? 'another computer' : 'a phone'} is turned off on it.`, next: `On the Mac, turn on Settings › Advanced › Use this Mac from your ${computer ? 'other computers' : 'phone'}.` } } satisfies RemoteInvokeErrorPayload);
      return;
    }
    if (invoked.channel === REMOTE_SCREEN_COMMANDS.check) {
      this.writeJson(response, 200, { ok: true, result: await host.check() } satisfies RemoteInvokeSuccessPayload);
      return;
    }
    const { id, tokenHash, label } = auth.client;
    const identity = this.admittedIdentity(request, auth, new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`));
    // Asked again when the ticket is used, when a setting changes and on each heartbeat.
    const allowed = () => this.isStillAdmitted(identity) && this.hasClient(id, tokenHash) && (!computer || this.ownerOf(request, auth) === 'own');
    const result = await host.open({ id, label: label ?? (computer ? 'Your computer' : 'Your phone'), kind, allowed });
    this.writeJson(response, 200, { ok: true, result } satisfies RemoteInvokeSuccessPayload);
  }

  private refuseReadOnlyUpgrade(socket: Duplex, what: string): void {
    const refusal = readOnlyRefusal(what);
    writeRawHttpError(socket, 403, `${refusal.message} ${refusal.next}`, refusal.code);
  }

  /** Pass the URL only on routes that accept a token from the query string. */
  private admittedIdentity(request: IncomingMessage, auth: Extract<RemoteRequestAuthResult, { ok: true }>, url?: URL): AdmittedIdentity {
    return {
      remoteClientId: auth.client?.id ?? null,
      remoteClientTokenHash: auth.client?.tokenHash ?? null,
      access: accessOf(auth),
      workspaceCredentials: this.workspace
        ? {
          login: request.headers['tailscale-user-login'],
          authorization: getAuthorizationHeaderForRequest(request, url?.searchParams.get('access_token')),
        }
        : null,
      glassesOrigin: null,
    };
  }

  /** Recheck idle or backpressured streams within one heartbeat. */
  private trackAdmittedStream(client: WebSocket | ServerResponse, remoteClientId: string | null, allowed: () => boolean): void {
    const close = () => {
      if (client instanceof WebSocket) client.terminate();
      else client.destroy();
    };
    this.admittedStreams.set(close, { remoteClientId, allowed });
    this.admittedStreamCheckTimer ??= setInterval(() => {
      for (const [disconnect, admitted] of this.admittedStreams) {
        if (!admitted.allowed()) disconnect();
      }
    }, this.heartbeatIntervalMs);
    this.admittedStreamCheckTimer.unref?.();
    client.once('close', () => {
      this.admittedStreams.delete(close);
      if (this.admittedStreams.size === 0 && this.admittedStreamCheckTimer) {
        clearInterval(this.admittedStreamCheckTimer);
        this.admittedStreamCheckTimer = null;
      }
    });
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.workspace) {
      const refusal = this.admitWorkspace(request, this.workspace.pathSecret);
      if (refusal) {
        this.writeJson(response, refusal.statusCode, { ok: false, error: refusal.error } satisfies RemoteInvokeErrorPayload);
        return;
      }
    }
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);

    if (request.method === 'OPTIONS') {
      response.writeHead(204, withCorsHeaders());
      response.end();
      return;
    }

    const pairedGlassesRefusal = this.workspace ? null : this.admitPairedGlasses(request);
    if (pairedGlassesRefusal) {
      this.writeJson(response, pairedGlassesRefusal.statusCode, { ok: false, error: pairedGlassesRefusal.error } satisfies RemoteInvokeErrorPayload);
      return;
    }
    const glasses = this.glassesAdmissions.get(request);
    if (glasses) {
      await this.handleGlassesRequest(request, response, url, glasses);
      return;
    }

    if (url.pathname === '/pair/exchange' && this.pairing && !this.workspace) {
      await this.handlePairingExchange(request, response, this.pairing);
      return;
    }

    if (url.pathname === '/pair/preview' && this.pairing && !this.workspace) {
      await this.handlePairingPreview(request, response, this.pairing);
      return;
    }

    if (url.pathname === RENEWAL_PATH && this.pairing && !this.workspace) {
      await this.handleRenewal(request, response, this.pairing);
      return;
    }

    if (url.pathname === '/invoke') {
      await this.handleInvokeRequest(request, response);
      return;
    }

    if (url.pathname === '/health') {
      this.handleHealthRequest(request, response);
      return;
    }

    if (url.pathname === '/events') {
      await this.handleEventStreamRequest(request, response, url);
      return;
    }

    if (url.pathname === '/media') {
      await this.handleMediaRequest(request, response, url);
      return;
    }

    const remotePwaResponse = await getRemotePwaAssetResponse(url.pathname, {
      acceptEncoding: getSingleHeaderValue(request.headers['accept-encoding']),
      ifNoneMatch: getSingleHeaderValue(request.headers['if-none-match']),
    });
    if (remotePwaResponse.handled) {
      response.writeHead(remotePwaResponse.statusCode ?? 200, withCorsHeaders(remotePwaResponse.headers ?? {}));
      response.end(remotePwaResponse.body ?? '');
      return;
    }

    this.writeJson(response, 404, {
      ok: false,
      error: {
        message: `Remote daemon endpoint "${url.pathname}" does not exist`,
        code: 'ERR_REMOTE_DAEMON_HTTP_NOT_FOUND',
      },
    });
  }

  /** The only unauthenticated route: a one-time QR secret for a client token, behind a lockout. */
  private async handlePairingExchange(request: IncomingMessage, response: ServerResponse, pairing: PairingRoute): Promise<void> {
    if (request.method !== 'POST') {
      this.writeMethodNotAllowed(response, 'POST');
      return;
    }
    let body: ReturnType<typeof pairingBodySchema.decode>;
    try {
      body = decodeBoundary(JSON.parse(await readRequestBody(request, MAX_UNAUTHENTICATED_REQUEST_BODY_BYTES)), pairingBodySchema);
    } catch {
      this.writeJson(response, 400, { ok: false, error: { code: 'ERR_PAIRING_BAD_REQUEST', message: 'Send {"secret","label"} as JSON.' } });
      return;
    }
    const secret = decodeOptionalBoundary(body.secret, boundary.string);
    if (!secret || secret.length > 200) {
      this.writeJson(response, 400, { ok: false, error: { code: 'ERR_PAIRING_BAD_REQUEST', message: 'The pairing code is missing.' } });
      return;
    }
    const exchangeRequest: PairingRequest = { secret, label: decodeOptionalBoundary(body.label, boundary.string) ?? '', source: this.sourceAddress(request) };
    const phoneId = decodeOptionalBoundary(body.phoneId, boundary.string);
    if (phoneId) exchangeRequest.phoneId = phoneId;
    const known = decodeOptionalBoundary(body.known, boundary.array(boundary.string));
    if (known) exchangeRequest.known = known.slice(0, 100);
    if (body.computer !== undefined) exchangeRequest.computer = body.computer;
    const result = await pairing.exchange(exchangeRequest);
    if (!result.ok) {
      this.writeJson(response, result.status, { ok: false, error: { code: result.code, message: result.message } });
      return;
    }
    const { client, ...rest } = result;
    trackPairingCompleted(exchangeRequest.computer === undefined ? 'phone' : 'computer', this.pairingRoute(request));
    this.writeJson(response, 200, { ...rest, clientId: client.id });
  }

  /** Unauthenticated like the exchange and behind the same lockout: a challenge, or a token for the computer that signed for it. */
  private async handleRenewal(request: IncomingMessage, response: ServerResponse, pairing: PairingRoute): Promise<void> {
    if (request.method !== 'POST') {
      this.writeMethodNotAllowed(response, 'POST');
      return;
    }
    let body: JsonValue;
    try {
      body = decodeBoundary(JSON.parse(await readRequestBody(request, MAX_PAIRING_PREVIEW_BODY_BYTES)), boundary.json);
    } catch {
      this.writeJson(response, 400, { ok: false, error: { code: 'ERR_PAIRING_BAD_REQUEST', message: 'Send {} or the signed request as JSON.' } });
      return;
    }
    const result = await pairing.renew({ body, source: this.sourceAddress(request) });
    if (!result.ok) {
      this.writeJson(response, result.status, { ok: false, error: { code: result.code, message: result.message } });
      return;
    }
    this.writeJson(response, 200, result);
  }

  /** Unauthenticated like the exchange and behind the same lockout: whose code it is, without spending it. */
  private async handlePairingPreview(request: IncomingMessage, response: ServerResponse, pairing: PairingRoute): Promise<void> {
    if (request.method !== 'POST') {
      this.writeMethodNotAllowed(response, 'POST');
      return;
    }
    let secret: string | undefined;
    try {
      secret = decodeOptionalBoundary(decodeBoundary(JSON.parse(await readRequestBody(request, MAX_PAIRING_PREVIEW_BODY_BYTES)), pairingBodySchema).secret, boundary.string);
    } catch {
      this.writeJson(response, 400, { ok: false, error: { code: 'ERR_PAIRING_BAD_REQUEST', message: 'Send {"secret"} as JSON.' } });
      return;
    }
    if (!secret || secret.length > 200) {
      this.writeJson(response, 400, { ok: false, error: { code: 'ERR_PAIRING_BAD_REQUEST', message: 'The pairing code is missing.' } });
      return;
    }
    const result = await pairing.preview({ secret, source: this.sourceAddress(request) });
    if (!result.ok) {
      this.writeJson(response, result.status, { ok: false, error: { code: result.code, message: result.message } });
      return;
    }
    this.writeJson(response, 200, result);
  }

  private async handleInvokeRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST') {
      this.writeMethodNotAllowed(response, 'POST');
      return;
    }

    const headerAuth = await this.authenticateRequest(request);
    const maxBodyBytes = headerAuth.ok
      ? MAX_AUTHENTICATED_REQUEST_BODY_BYTES
      : MAX_UNAUTHENTICATED_REQUEST_BODY_BYTES;
    let invokeRequest: RemoteInvokeRequest;
    try {
      invokeRequest = await this.readInvokeRequest(request, maxBodyBytes);
    } catch (error) {
      if (error instanceof RemoteDaemonBadRequestError) {
        this.writeJson(response, error.statusCode, {
          ok: false,
          error: {
            message: error.message,
            code: error.code,
          },
        });
        return;
      }

      throw error;
    }

    // The header check only sizes the upload; access can change while the body arrives.
    const auth = await this.authenticateRequest(request, headerAuth.ok ? undefined : invokeRequest.token);
    const access = accessOf(auth);
    if (auth.ok && access === 'read') {
      const answer = readOnlyAnswer(invokeRequest.channel);
      if (answer !== undefined) {
        this.writeJson(response, 200, { ok: true, result: answer } satisfies RemoteInvokeSuccessPayload);
        return;
      }
      if (!mayInvoke(access, invokeRequest.channel)) {
        // 409, not 403: clients take a 401 or 403 on /invoke to mean their sign-in was rejected, and stop the connection.
        this.writeJson(response, 409, { ok: false, error: readOnlyRefusal(invokeRequest.channel) } satisfies RemoteInvokeErrorPayload);
        return;
      }
    }

    // The glasses app pairs here with only its pairing secret, which the owner's paired phone minted.
    if (invokeRequest.channel === GLASSES_COMMANDS.pair && this.glasses && !this.workspace) {
      const refusal = this.admitGlasses(request, this.glasses, null, request.url ?? '/');
      const admission = this.glassesAdmissions.get(request);
      if (refusal || !admission) {
        this.writeJson(response, refusal?.statusCode ?? 403, { ok: false, error: refusal?.error ?? GLASSES_OWNER_REQUIRED } satisfies RemoteInvokeErrorPayload);
        return;
      }
      await this.pairGlasses(request, response, this.glasses, invokeRequest, admission);
      return;
    }

    if (!auth.ok) {
      this.writeJson(response, auth.statusCode, auth);
      return;
    }
    if (invokeRequest.channel === REMOTE_SCREEN_COMMANDS.open || invokeRequest.channel === REMOTE_SCREEN_COMMANDS.check) {
      await this.openRemoteScreen(request, response, auth, invokeRequest);
      return;
    }
    if (invokeRequest.channel === PERSON_ACTIVE_CHANNEL) {
      // Counts only for a computer whose stream is open here, so its connection closing ends it.
      const runtimeId = getRemoteRuntimeIdFromRequest(request, null);
      const stream = [...this.eventClients.values()].find(client => client.presenceKey
        && client.remoteRuntimeId === runtimeId && client.remoteClientId === (auth.client?.id ?? null));
      const active = decodeOptionalBoundary(invokeRequest.args[0], boundary.boolean);
      if (stream?.presenceKey && active !== undefined && this.isPersonsDevice(request, auth, stream.readerMachineId)) personPresence.report(stream.presenceKey, active);
      this.writeJson(response, 200, { ok: true, result: null } satisfies RemoteInvokeSuccessPayload);
      return;
    }
    this.notePhoneInFront(request, auth, invokeRequest);
    // A computer linked with full access (QR pairing) is the owner's own device, so it runs machine commands as
    // runpane workspace does, and moves Sessions.
    const linkedComputer = auth.client?.kind === 'computer' && access === 'full'
      && (invokeRequest.channel.startsWith('runpane:machine:') || SESSION_MOVE_CALLS.has(invokeRequest.channel));
    // A paired phone or linked computer holds a token only the owner's QR gave out, so it manages this computer's glasses.
    const pairedDeviceGlasses = Boolean(this.glasses && auth.client) && invokeRequest.channel.startsWith('runpane:glasses:');
    // A token on the Tailscale listener (D-51) gets what it gets on every other listener, not the owner's Tailscale identity.
    const ownerIdentity = this.workspace !== undefined && !auth.client;
    if (!ownerIdentity && !linkedComputer && !pairedDeviceGlasses && WORKSPACE_ONLY_CHANNEL_PREFIXES.some((prefix) => invokeRequest.channel.startsWith(prefix))) {
      this.writeJson(response, 403, {
        ok: false,
        error: {
          message: 'Machine commands are available only to the owner\'s own devices through runpane workspace.',
          code: 'ERR_WORKSPACE_ONLY_COMMAND',
        },
      } satisfies RemoteInvokeErrorPayload);
      return;
    }

    // Glasses are paired, listed and revoked by their owner; the glasses themselves pair and vouch
    // only through the glasses path, with a pairing secret or their own token.
    if (invokeRequest.channel === GLASSES_COMMANDS.vouch) {
      this.writeJson(response, 403, {
        ok: false,
        error: {
          message: 'Only paired glasses ask this computer to add them to your other computers; it was not run.',
          code: 'ERR_GLASSES_VOUCH_GLASSES_ONLY',
          next: 'Pair glasses from the Pane phone app: Settings › Glasses › Pair glasses.',
        },
      } satisfies RemoteInvokeErrorPayload);
      return;
    }
    if (invokeRequest.channel.startsWith('runpane:glasses:')) {
      if (invokeRequest.channel === GLASSES_COMMANDS.pair || (this.workspace && !this.workspaceOwnerLogin(request))) {
        this.writeJson(response, 403, { ok: false, error: GLASSES_OWNER_REQUIRED } satisfies RemoteInvokeErrorPayload);
        return;
      }
    }

    // Discovery probes peers as this computer's owner, so only that same identity may
    // request its view. A paired client or another tailnet user must use their own computer.
    if (invokeRequest.channel === 'runpane:workspaces:machines') {
      if (!this.workspaceOwnerLogin(request)) {
        this.writeJson(response, 403, {
          ok: false,
          error: {
            message: 'Find computers using an address on your own Tailscale login.',
            code: 'ERR_WORKSPACE_DISCOVERY_OWNER_REQUIRED',
          },
        } satisfies RemoteInvokeErrorPayload);
        return;
      }
    }

    const login = getSingleHeaderValue(request.headers['tailscale-user-login'])?.trim().toLowerCase();
    // A teammate the workspace lets in may use this computer, but never its Pane secrets.
    // A paired token is the owner's own device, whichever Tailscale login carried it.
    const teammate = ownerIdentity && !this.workspaceOwnerLogin(request) ? login || 'another tailnet user' : null;
    await this.respondToInvoke(request, response, invokeRequest.requestId, auth.client?.id ?? (login ? `login:${login}` : 'open'), async () => {
      const result = await this.commandRegistry.invokeRemote(
        invokeRequest.channel,
        this.getInvokeArgsForRequest(invokeRequest, auth, request),
        { teammate, readOnly: access === 'read', owner: this.ownerOf(request, auth), phone: Boolean(auth.client?.phoneId), caller: invokeRequest.caller },
      );
      const compacted = compactRemoteInvokeResult(invokeRequest.channel, result);
      return access === 'read' ? readableResult(invokeRequest.channel, serializeJsonTransport(compacted ?? null, boundary.json)) : compacted;
    });
  }

  /** Answers a write; one carrying a `requestId` runs once per client and id, and a repeat gets the first answer. */
  private async respondToInvoke(
    request: IncomingMessage,
    response: ServerResponse,
    requestId: string | undefined,
    client: string,
    run: () => ReturnType<PaneCommandRegistry['invokeRemote']>,
  ): Promise<void> {
    const remembered = requestId ? this.recentWrites.answer(client, requestId, () => answerInvoke(run)) : null;
    if (remembered === 'full') {
      this.writeJson(response, 503, {
        ok: false,
        error: {
          message: 'This computer is still holding answers to this device\'s recent actions, so it did not run this one yet.',
          code: REMOTE_WRITES_BUSY_CODE,
          next: 'Pane sends it again by itself in a moment.',
        },
      } satisfies RemoteInvokeErrorPayload);
      return;
    }
    const answer = remembered ? await remembered : (await answerInvoke(run)).answer;
    this.writeJson(response, answer.statusCode, answer.payload, request);
  }

  /** File previews for remote desktops; Range passes through so media can seek. */
  private async handleMediaRequest(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      this.writeMethodNotAllowed(response, 'GET');
      return;
    }
    const auth = await this.authenticateRequest(request);
    if (!auth.ok) {
      this.writeJson(response, auth.statusCode, auth);
      return;
    }
    if (accessOf(auth) === 'read') {
      this.writeJson(response, 403, { ok: false, error: readOnlyRefusal('file previews') } satisfies RemoteInvokeErrorPayload);
      return;
    }
    if (response.destroyed || request.socket.destroyed) return;
    const identity = this.admittedIdentity(request, auth);
    const stillAdmitted = () => this.isStillAdmitted(identity);
    const abort = new AbortController();
    response.once('close', () => abort.abort());
    const range = request.headers.range;
    const media = await streamWorktreePreview(this.commandRegistry, {
      sessionId: url.searchParams.get('sessionId') ?? '',
      filePath: url.searchParams.get('filePath') ?? '',
    }, new Request(url, { method: request.method, headers: range ? { Range: range } : {}, signal: abort.signal }));
    // Resolving the worktree path and opening the file can outlast the caller's access.
    if (response.destroyed || request.socket.destroyed) return abort.abort();
    if (!stillAdmitted()) {
      abort.abort();
      response.writeHead(403, withCorsHeaders());
      response.end();
      return;
    }
    const headers: http.OutgoingHttpHeaders = {};
    media.headers.forEach((value, name) => { headers[name] = value; });
    response.writeHead(media.status, withCorsHeaders(headers));
    if (!media.body) {
      response.end();
      return;
    }
    this.trackAdmittedStream(response, identity.remoteClientId, stillAdmitted);
    // SAFETY: the DOM and Node typings describe the same WHATWG ReadableStream.
    const source = Readable.fromWeb(media.body as NodeReadableStream<Uint8Array>);
    await pipeline(source, async function* (chunks) {
      for await (const chunk of chunks) {
        if (!stillAdmitted()) {
          response.destroy();
          return;
        }
        yield chunk;
      }
    }, response).catch(() => {});
  }

  private handleHealthRequest(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== 'GET') {
      this.writeMethodNotAllowed(response, 'GET');
      return;
    }

    this.writeJson(response, 200, {
      ok: true,
      status: 'ready',
      transport: 'http+sse',
    } satisfies RemoteHealthPayload);
  }

  private async handleEventStreamRequest(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    glassesClient?: NonNullable<GlassesAdmission['client']>,
  ): Promise<void> {
    if (request.method !== 'GET') {
      this.writeMethodNotAllowed(response, 'GET');
      return;
    }

    const auth: RemoteRequestAuthResult = glassesClient
      ? { ok: true, client: glassesClient }
      : await this.authenticateRequest(request, url.searchParams.get('access_token'));
    if (!auth.ok) {
      this.writeJson(response, auth.statusCode, auth);
      return;
    }
    // The password check can wait on a hash; a client that left meanwhile would never fire 'close' below.
    if (response.destroyed || request.socket.destroyed) return;

    if (url.searchParams.get('auth_check') === '1') {
      response.writeHead(204, withCorsHeaders({
        'Cache-Control': 'no-store',
      }));
      response.end();
      return;
    }

    const compress = acceptsGzip(request);
    const headers: http.OutgoingHttpHeaders = {
      ...REMOTE_DAEMON_CORS_HEADERS,
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    };
    if (compress) {
      Object.assign(headers, GZIP_HEADERS);
    }
    response.writeHead(200, headers);
    response.flushHeaders();
    const stream = compress ? createSseGzipStream(response) : response;
    stream.write('retry: 1000\n\n');
    const owner = this.ownerOf(request, auth);
    const ready: RemoteReadyEventPayload = {
      replay: 'none',
      resync: 'refetch-state-after-reconnect',
      timestamp: new Date().toISOString(),
      deduplicatesRequestIds: true,
      workspaceEntries: true,
      profileChanges: owner === 'own',
    };
    if (owner === 'login-off') ready.profileChangesLoginOff = true;
    const access: CallerAccess = glassesClient ? 'glasses' : accessOf(auth);
    if (this.paneVersion) ready.paneVersion = this.paneVersion;
    const hostMachineId = this.configManager.getConfig().machineId;
    if (hostMachineId) ready.machineId = hostMachineId;
    // Its routes, so the client saves every way to reach this computer (D-51).
    const routes = buildRoutesReport();
    if (routes) ready.computer = routes;
    writeSseEvent(stream, 'ready', ready);

    const clientConnectionId = String(this.nextClientConnectionId++);
    const connectedAt = new Date().toISOString();
    const heartbeatTimer = setInterval(() => {
      this.sendHeartbeat(clientConnectionId);
    }, this.heartbeatIntervalMs);
    const remoteRuntimeId = getRemoteRuntimeIdFromRequest(request, url.searchParams.get('runtime_id'));
    const connectedClient: ConnectedRemoteEventClient = {
      id: clientConnectionId,
      stream,
      remoteClientId: auth.client?.id ?? null,
      remoteClientTokenHash: auth.client?.tokenHash ?? null,
      access,
      label: auth.client?.label ?? getClientLabelFromRequest(request, url.searchParams.get('client_label')),
      deviceLabel: getClientDeviceLabelFromHeaders(request),
      remoteRuntimeId,
      readerMachineId: glassesClient ? null : this.readerMachineId(request, auth),
      visibilityPrefix: this.getRemoteVisibilityViewerPrefix(
        auth.client?.id ?? null,
        auth.client?.tokenHash ?? null,
        remoteRuntimeId,
      ),
      shown: access !== 'read' && !getSingleHeaderValue(request.headers['x-pane-machine-id'])?.trim(),
      presenceKey: null,
      leavePresence: [],
      remoteAddress: getRemoteAddress(request),
      connectedAt,
      heartbeatTimer,
      workspaceCredentials: this.workspace && !glassesClient
        ? {
          login: request.headers['tailscale-user-login'],
          authorization: getAuthorizationHeaderForRequest(request, url.searchParams.get('access_token')),
        }
        : null,
      glassesOrigin: glassesClient?.origin ?? null,
    };
    this.eventClients.set(clientConnectionId, connectedClient);
    if (connectedClient.readerMachineId) readingMachines.add(connectedClient.readerMachineId);
    if (connectedClient.shown) remoteEventStreams.add();
    if (!glassesClient) this.followPresence(request, auth, connectedClient);
    if (connectedClient.remoteRuntimeId && connectedClient.deviceLabel) {
      // A phone answers from an alert button with no stream open; it keeps the name it gave here.
      this.deviceLabelsByRuntime.set(connectedClient.remoteRuntimeId, connectedClient.deviceLabel);
    }
    this.publishConnectedClients();
    this.trackRemoteClientConnection(connectedClient, 'connected');
    this.sendHeartbeat(clientConnectionId);

    const cleanup = () => {
      this.dropEventClient(clientConnectionId);
    };

    request.on('close', cleanup);
    response.on('close', cleanup);
  }

  /**
   * Strips Serve's secret path prefix, or returns why the request is refused: direct loopback
   * callers and every browser request are.
   */
  private admitWorkspace(request: IncomingMessage, pathSecret: string): WorkspaceRefusal | null {
    const prefix = `/${pathSecret}`;
    const rawUrl = request.url ?? '/';
    if (rawUrl !== prefix && !rawUrl.startsWith(`${prefix}/`) && !rawUrl.startsWith(`${prefix}?`)) {
      return { statusCode: 404, error: { message: 'Not found', code: 'ERR_REMOTE_DAEMON_HTTP_NOT_FOUND' } };
    }
    const glasses = this.glasses;
    const origin = request.headers.origin;
    const glassesToken = readGlassesToken(request);
    if (glasses && (glassesToken !== null || glasses.allowsOrigin(origin))) {
      const refusal = this.admitGlasses(request, glasses, glassesToken, rawUrl);
      if (refusal) return refusal;
      request.url = rawUrl.slice(prefix.length) || '/';
      return null;
    }
    // Serve signs every request from the owner's devices, including ones a web page sends from
    // the owner's browser; only Pane and the runpane CLI, which send no Origin, and the native
    // app, whose WebSockets send an Origin no browser can, may use workspaces. The glasses app
    // is admitted above, with its own token.
    if ((origin !== undefined && origin !== NATIVE_APP_WEBSOCKET_ORIGIN) || request.method === 'OPTIONS') {
      if (origin && origin !== NATIVE_APP_WEBSOCKET_ORIGIN) glasses?.noteRefusedOrigin(origin);
      return {
        statusCode: 403,
        error: { message: 'Workspaces answer the runpane CLI, not browsers.', code: 'ERR_WORKSPACE_BROWSER_REFUSED' },
      };
    }
    request.url = rawUrl.slice(prefix.length) || '/';
    return null;
  }

  /**
   * On the paired listener, a request carrying a glasses token takes the glasses path; every other
   * request takes the paired transport's.
   */
  private admitPairedGlasses(request: IncomingMessage): WorkspaceRefusal | null {
    if (!this.glasses || request.method === 'OPTIONS') return null;
    const token = readGlassesToken(request);
    return token === null ? null : this.admitGlasses(request, this.glasses, token, request.url ?? '/');
  }

  /**
   * The glasses path: a request is admitted only with an Even app origin, no credential in the URL,
   * a source that is not locked out, and a valid device token (or, for pairing alone, no token).
   * On the workspace listener it also needs the owner's Tailscale identity and no Funnel. Every
   * refusal past the lockout is logged (see `glassesRefused`).
   */
  private admitGlasses(request: IncomingMessage, glasses: GlassesAccess, token: string | null, rawUrl: string): WorkspaceRefusal | null {
    const origin = getSingleHeaderValue(request.headers.origin);
    if (request.method === 'OPTIONS') {
      // A preflight carries no credentials: an allowed origin gets CORS headers and no data.
      if (glasses.allowsOrigin(origin ?? undefined)) return null;
      return { statusCode: 403, error: { message: 'Workspaces answer the runpane CLI, not browsers.', code: 'ERR_WORKSPACE_BROWSER_REFUSED' } };
    }
    // Serve's login and forwarded address name the source; on the paired listener, headers are the caller's own.
    const source = this.workspace
      ? glassesSource(
        getSingleHeaderValue(request.headers['tailscale-user-login']),
        getSingleHeaderValue(request.headers['x-forwarded-for']),
        request.socket.remoteAddress,
      )
      : glassesSource(null, null, this.sourceAddress(request));
    const lockedMs = glasses.lockedFor(source);
    if (lockedMs > 0) {
      const seconds = Math.ceil(lockedMs / 1000);
      return {
        statusCode: 429,
        error: {
          message: `This computer refused too many glasses requests from this device, so it is ignoring it for ${seconds} s.`,
          code: 'ERR_GLASSES_LOCKED_OUT',
          next: `Wait ${seconds} s. If you did not cause these, revoke the glasses in Pane's Settings › Remote Access.`,
        },
      };
    }
    const refuse = (reason: GlassesFailureReason, statusCode: number, code: string, message: string, next: string, detail?: string): WorkspaceRefusal => {
      this.glassesRefused(glasses, source, reason, detail);
      return { statusCode, error: { message, code, next } };
    };
    if (this.workspace && (request.headers['tailscale-funnel-request'] !== undefined || glasses.isFunnelOn())) {
      return refuse('funnel', 403, 'ERR_GLASSES_FUNNEL_REFUSED',
        'Tailscale Funnel is on for this computer\'s workspace port, so it is reachable from the internet; glasses work only inside your tailnet.',
        'Turn Funnel off for this port with "tailscale funnel reset" (or "tailscale funnel --https=8443 off"); glasses reconnect on their own.');
    }
    if (!glasses.allowsOrigin(origin ?? undefined)) {
      if (origin) glasses.noteRefusedOrigin(origin);
      return refuse('origin', 403, 'ERR_GLASSES_ORIGIN_REFUSED',
        `This computer accepts glasses tokens only from the Even app; this request came from ${origin ?? 'no origin'}.`,
        'Open Pane from the Even app. If this is the Even app, allow this origin on the computer in Settings › Remote Access › Phones and glasses.',
        `origin ${origin ?? 'none'}`);
    }
    if (new URL(rawUrl, 'http://localhost').searchParams.has('access_token')) {
      return refuse('credential-in-url', 400, 'ERR_GLASSES_CREDENTIAL_IN_URL',
        'Glasses credentials go only in the Authorization header or the WebSocket subprotocol, never in a URL; this request was refused.',
        'Update the Pane glasses app.');
    }
    // Serve sends exactly one login; a repeated header is not Serve's. On the paired listener the
    // owner's proof is the paired phone's token that minted the pairing secret.
    if (this.workspace && (Array.isArray(request.headers['tailscale-user-login']) || !this.workspaceOwnerLogin(request))) {
      return refuse('identity', 403, 'ERR_GLASSES_IDENTITY_REQUIRED',
        'Glasses work only through your own Tailscale login; this request came without it or from someone else.',
        'Sign the phone in to Tailscale with the same login as this computer.');
    }
    if (token === null) {
      this.glassesAdmissions.set(request, { client: null, source });
      return null;
    }
    const client = glasses.verifyToken(token);
    if (!client) {
      return refuse('token', 401, 'ERR_GLASSES_TOKEN_INVALID',
        'These glasses are not paired with this computer, or were revoked.',
        'Pair again from the Pane app: Settings › Glasses › Pair glasses.');
    }
    glasses.touch(client.id);
    this.glassesAdmissions.set(request, { client: { id: client.id, tokenHash: client.tokenHash, label: client.label, origin: origin ?? '' }, source });
    return null;
  }

  /** What an admitted glasses request may reach: pairing, its allowlisted commands, its scoped stream, and health. */
  private async handleGlassesRequest(request: IncomingMessage, response: ServerResponse, url: URL, admission: GlassesAdmission): Promise<void> {
    const glasses = this.glasses;
    if (url.pathname === '/health') {
      this.handleHealthRequest(request, response);
      return;
    }
    if (url.pathname === '/events' && admission.client) {
      await this.handleEventStreamRequest(request, response, url, admission.client);
      return;
    }
    if (url.pathname !== '/invoke' || !glasses) {
      this.writeJson(response, 403, {
        ok: false,
        error: { message: `Glasses can't use ${url.pathname} on this computer.`, code: 'ERR_GLASSES_ENDPOINT_REFUSED' },
      } satisfies RemoteInvokeErrorPayload);
      return;
    }
    if (request.method !== 'POST') {
      this.writeMethodNotAllowed(response, 'POST');
      return;
    }
    let invokeRequest: RemoteInvokeRequest;
    try {
      invokeRequest = await this.readInvokeRequest(request, admission.client ? MAX_AUTHENTICATED_REQUEST_BODY_BYTES : MAX_UNAUTHENTICATED_REQUEST_BODY_BYTES);
    } catch (error) {
      if (!(error instanceof RemoteDaemonBadRequestError)) throw error;
      this.writeJson(response, error.statusCode, { ok: false, error: { message: error.message, code: error.code } } satisfies RemoteInvokeErrorPayload);
      return;
    }
    const { channel } = invokeRequest;
    const refuse = (statusCode: number, code: string, message: string, next?: string) => {
      this.writeJson(response, statusCode, { ok: false, error: next ? { message, code, next } : { message, code } } satisfies RemoteInvokeErrorPayload);
    };
    // The body can arrive long after admission; a revoke, a removed origin or Funnel turned on meanwhile refuses it.
    const stillAdmitted = admission.client
      ? this.isStillAdmitted(glassesIdentity(admission.client))
      : glasses.allowsOrigin(getSingleHeaderValue(request.headers.origin) ?? undefined) && !this.funnelRefusesGlasses(glasses);
    if (!stillAdmitted) {
      refuse(403, 'ERR_GLASSES_ACCESS_WITHDRAWN', 'These glasses lost access to this computer while the request was arriving; it was not run.',
        'Check Settings › Remote Access › Phones and glasses on the computer, then pair again if the glasses were revoked.');
      return;
    }

    if (channel === GLASSES_COMMANDS.pair) {
      await this.pairGlasses(request, response, glasses, invokeRequest, admission);
      return;
    }
    if (!admission.client) {
      this.glassesRefused(glasses, admission.source, 'token');
      refuse(401, 'ERR_GLASSES_TOKEN_REQUIRED', 'Glasses need their device token for this.', 'Pair again from the Pane app: Settings › Glasses › Pair glasses.');
      return;
    }
    if (!mayInvoke('glasses', channel)) {
      this.glassesRefused(glasses, admission.source, 'channel', channel);
      refuse(403, 'ERR_GLASSES_CHANNEL_REFUSED', `Glasses can't run ${channel}; they can list Panes, read and type into terminals, dictate, answer Notify and start a Session.`);
      return;
    }
    const client = admission.client;
    let args = invokeRequest.args;
    // The Notify answer is stamped with the glasses' own name, never one from the request.
    if (channel === 'notify:remote-command') args = [invokeRequest.args[0] ?? null, { device: client.label }];
    if (channel === 'runpane:panels:input') {
      const key = invokeRequest.args.length === 1 ? glassesKeyInput(invokeRequest.args[0]) : null;
      if (!key) {
        // Logged without the input, which could be anything the request carried.
        this.glassesRefused(glasses, admission.source, 'key');
        refuse(400, 'ERR_GLASSES_KEY_REFUSED', 'Glasses can send only one key at a time: up, down, Enter, Esc, Tab or a digit from 1 to 9. Nothing was typed.',
          'Update the Pane glasses app, then try again.');
        return;
      }
      args = [key];
    }
    if (channel === 'runpane:panels:submit') {
      const submit = invokeRequest.args.length === 1 ? glassesSubmitInput(invokeRequest.args[0]) : null;
      if (!submit) {
        // Logged without the input, which could be anything the request carried.
        this.glassesRefused(glasses, admission.source, 'submit');
        refuse(400, 'ERR_GLASSES_SUBMIT_REFUSED', 'Glasses can send only a panel and the text they dictated. Nothing was sent.',
          'Update the Pane glasses app, then try again.');
        return;
      }
      args = [submit];
    }
    if (channel === 'orchestration-sessions:create') {
      const input = invokeRequest.args.length === 1 ? glassesSessionInput(invokeRequest.args[0]) : null;
      if (!input) {
        // Logged without the request, which could carry a command.
        this.glassesRefused(glasses, admission.source, 'session');
        refuse(400, 'ERR_GLASSES_SESSION_REFUSED', 'Glasses can start a Session with only a one-line name and a purpose, and it runs this computer\'s default agent. Nothing was created.',
          'Update the Pane glasses app, then try again.');
        return;
      }
      // Claimed only when the request runs, so a resend with the same requestId gets the first answer.
      await this.respondToInvoke(request, response, invokeRequest.requestId, client.id, () => {
        const waitMs = glasses.claim('session', client.id);
        if (waitMs > 0) {
          const seconds = Math.ceil(waitMs / 1000);
          this.glassesRefused(glasses, admission.source, 'session', `asked again within 30 s; ${seconds} s left`);
          throw new RemoteDaemonBadRequestError('ERR_GLASSES_SESSION_TOO_SOON',
            'These glasses started a Session on this computer less than 30 seconds ago, so this one was not created.', 429, `Try again in ${seconds} s.`);
        }
        // Glasses never show the orchestrator's tab, so the Session starts as the person's settings say.
        return this.commandRegistry.invokeRemote(channel, [input, { chatTabs: true, chatAgents: true }], { glasses: true });
      });
      return;
    }
    if (channel === GLASSES_COMMANDS.vouch) {
      // Only glasses a phone paired here itself, or the owner's own login, joins your other computers: any other maker could make them up.
      if (!glasses.mayJoinOthers(client.id)) {
        refuse(403, 'ERR_GLASSES_VOUCH_NOT_PAIRED', 'These glasses were not paired by a phone that paired with this computer itself, or were paired before an update, so it asked no other computer for them.',
          'Pair the glasses on each computer from the Pane phone app: Settings › Glasses › Pair glasses.');
        return;
      }
      const waitMs = glasses.claim('vouch', client.id);
      if (waitMs > 0) {
        const seconds = Math.ceil(waitMs / 1000);
        this.glassesRefused(glasses, admission.source, 'vouch', `asked again within 5 minutes; ${seconds} s left`);
        refuse(429, 'ERR_GLASSES_VOUCH_TOO_SOON', 'These glasses asked this computer to add them to your other computers less than 5 minutes ago, so it did not ask again.',
          `Ask again in ${seconds} s.`);
        return;
      }
      // Which glasses: the token's own record, never names, ids or computers from the request.
      const { answer } = await answerInvoke(() => this.commandRegistry.invokeRemote(channel, [{ deviceId: client.id }], { glasses: true }));
      // The vouch takes seconds; glasses revoked meanwhile get none of the secrets it minted.
      if (!this.isStillAdmitted(glassesIdentity(client))) {
        refuse(403, 'ERR_GLASSES_ACCESS_WITHDRAWN', 'These glasses lost access to this computer while it asked your other computers for them; no pairing code was sent.',
          'Check Settings › Remote Access › Phones and glasses on the computer, then pair again from the Pane phone app if the glasses were revoked.');
        return;
      }
      this.writeJson(response, answer.statusCode, answer.payload, request);
      return;
    }
    await this.respondToInvoke(request, response, invokeRequest.requestId, client.id, () => this.commandRegistry.invokeRemote(channel, args, { glasses: true }));
  }

  /** Trades the glasses' pairing secret for their device token. */
  private async pairGlasses(request: IncomingMessage, response: ServerResponse, glasses: GlassesAccess, invokeRequest: RemoteInvokeRequest, admission: GlassesAdmission): Promise<void> {
    const refuse = (statusCode: number, code: string, message: string, next?: string) => {
      this.writeJson(response, statusCode, { ok: false, error: next ? { message, code, next } : { message, code } } satisfies RemoteInvokeErrorPayload);
    };
    const secret = decodeOptionalBoundary(decodeOptionalBoundary(invokeRequest.args[0], boundary.jsonObject)?.secret, boundary.string);
    if (admission.client || !secret) {
      refuse(400, 'ERR_GLASSES_PAIR_BAD_REQUEST', 'Pairing takes one pairing secret and no device token.');
      return;
    }
    const paired = await glasses.pair(secret);
    if (!paired) {
      this.glassesRefused(glasses, admission.source, 'pairing-secret');
      refuse(403, 'ERR_GLASSES_PAIRING_SECRET_INVALID',
        'This pairing code was already used, is more than 10 minutes old, or came from a device since removed; these glasses were not paired with this computer.',
        'Make a new code in the Pane app: Settings › Glasses › Pair glasses, then paste it again.');
      return;
    }
    trackPairingCompleted('glasses', this.pairingRoute(request));
    this.writeJson(response, 200, { ok: true, result: paired } satisfies RemoteInvokeSuccessPayload);
  }

  /**
   * Logs a refused glasses request. The workspace listener also counts it toward the source's
   * lockout; the paired listener can't tell sources apart (relayed and same-network connections all
   * arrive from this computer's TLS listener), so counting there would let one stranger lock out
   * every pair of glasses.
   */
  private glassesRefused(glasses: GlassesAccess, source: string, reason: GlassesFailureReason, detail?: string): void {
    if (this.workspace) glasses.recordFailure(source, reason, detail);
    else glasses.logRefusal(source, reason, detail);
  }

  /** Funnel puts the workspace port on the internet; it says nothing about the paired listener. */
  private funnelRefusesGlasses(glasses: GlassesAccess): boolean {
    return Boolean(this.workspace) && glasses.isFunnelOn();
  }

  /** The caller's IP on the paired listener: the client behind the relay's TLS terminator, else the socket's own. */
  private sourceAddress(request: IncomingMessage): string {
    const { remoteAddress, remotePort } = request.socket;
    return this.pairing?.forwardedClient(remoteAddress, remotePort)?.address ?? remoteAddress ?? 'unknown';
  }

  /**
   * How a pairing request reached this computer. The workspace listener is Tailscale's. Otherwise a
   * request this computer's TLS server didn't forward came from Tailscale Serve (which names the
   * caller in its headers), straight from the network when the listener is bound beyond loopback,
   * or through a loopback tunnel such as SSH (`other`).
   */
  private pairingRoute(request: IncomingMessage): PairingRouteKind {
    if (this.workspace) return 'tailscale';
    const { remoteAddress, remotePort } = request.socket;
    const forwarded = this.pairing?.forwardedClient(remoteAddress, remotePort);
    if (forwarded) return forwarded.route;
    const address = (remoteAddress ?? '').replace(/^::ffff:/u, '');
    const forwardedFor = getSingleHeaderValue(request.headers['x-forwarded-for'])?.split(',')[0]?.trim() ?? '';
    if (isTailscaleAddress(address) || isTailscaleAddress(forwardedFor) || getSingleHeaderValue(request.headers['tailscale-user-login'])) return 'tailscale';
    return address === '127.0.0.1' || address === '::1' ? 'other' : 'lan';
  }

  private async authenticateRequest(request: IncomingMessage, token?: string | null): Promise<RemoteRequestAuthResult> {
    const auth = await this.identify(request, token);
    const sharer = auth.ok && auth.client?.access === 'read' ? auth.client.grantedBy : undefined;
    if (sharer === undefined || confirmedSharers.has(sharer)) return auth;
    const name = (auth.ok ? auth.client?.linkedBy : undefined) ?? 'The computer that shared this one';
    // 409, not 503: a client retries a 503 as an outage and never shows why.
    return {
      ok: false,
      statusCode: 409,
      error: {
        message: `${name} hasn't said, since this computer started or woke, that it still shares with this device, so nothing was read. Next: wait until ${name} is online, then reconnect.`,
        code: 'ERR_READ_ONLY_UNCONFIRMED',
      },
    };
  }

  /** Who a request is from, by its token or Tailscale login. */
  private async identify(request: IncomingMessage, token?: string | null): Promise<RemoteRequestAuthResult> {
    if (this.workspace) {
      // A linked computer's or paired phone's token is accepted on every listener, Tailscale's too (D-51).
      const paired = authenticateRemoteDaemonBearerToken(
        getAuthorizationHeaderForRequest(request, token),
        this.getRemoteConfig().host.clients.filter((client) => client.kind !== 'glasses'),
      );
      if (paired.ok && paired.client) return paired;
      return authenticateWorkspaceRequest(
        request.headers['tailscale-user-login'],
        getAuthorizationHeaderForRequest(request, token),
        this.workspace.access(),
      );
    }
    const remoteConfig = this.getRemoteConfig();
    if (!remoteConfig.host.config.enabled) {
      return {
        ok: false as const,
        statusCode: 503,
        error: {
          message: 'Remote daemon HTTP API is disabled',
          code: 'ERR_REMOTE_DAEMON_HTTP_DISABLED',
        },
      };
    }

    if (pairingWaived(remoteConfig) && isLoopbackBrowserCaller(request)) {
      return {
        ok: true,
        client: null,
      };
    }

    const auth = authenticateRemoteDaemonBearerToken(
      getAuthorizationHeaderForRequest(request, token),
      // Glasses tokens are admitted only on the workspace listener, with their narrow scope.
      remoteConfig.host.clients.filter((client) => client.kind !== 'glasses'),
    );
    // Settings › Phones and glasses shows when each phone last reached this computer; the same throttled write records glasses.
    if (auth.ok && auth.client) this.glasses?.touch(auth.client.id);
    return auth;
  }

  private async readInvokeRequest(
    request: IncomingMessage,
    maxBodyBytes: number,
  ): Promise<RemoteInvokeRequest> {
    const body = await readRequestBody(request, maxBodyBytes);
    if (body.length === 0) {
      throw new RemoteDaemonBadRequestError(
        'ERR_REMOTE_DAEMON_BAD_REQUEST',
        'Remote daemon invoke request body is required',
      );
    }

    try {
      return decodeBoundary(JSON.parse(body), remoteInvokeRequestSchema);
    } catch (error) {
      throw new RemoteDaemonBadRequestError(
        'ERR_REMOTE_DAEMON_BAD_REQUEST',
        `Failed to parse remote daemon invoke request: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

  }

  private writeJson(
    response: ServerResponse,
    statusCode: number,
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- This HTTP output boundary serializes heterogeneous command and protocol responses as JSON.
    payload: unknown,
    request?: IncomingMessage,
  ): void {
    const body = JSON.stringify(payload);
    const rawByteLength = Buffer.byteLength(body, 'utf8');
    const headers = withCorsHeaders({
      'Content-Type': 'application/json; charset=utf-8',
    });
    const encoding = request && rawByteLength >= MIN_COMPRESS_BODY_BYTES ? selectJsonEncoding(request) : null;
    if (!encoding) {
      response.writeHead(statusCode, headers);
      response.end(body);
      return;
    }

    const finish = (error: Error | null, compressed: Buffer) => {
      if (error || compressed.byteLength >= rawByteLength) {
        response.writeHead(statusCode, headers);
        response.end(body);
        return;
      }
      response.writeHead(statusCode, {
        ...headers,
        'Content-Encoding': encoding,
        'Content-Length': String(compressed.byteLength),
        Vary: 'Accept-Encoding',
      });
      response.end(compressed);
    };

    if (encoding === 'zstd' && HAS_ZSTD) {
      zstdCompress(body, finish);
    } else if (encoding === 'br') {
      brotliCompress(body, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
          [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        },
      }, finish);
    } else {
      gzip(body, finish);
    }
  }

  private writeMethodNotAllowed(response: ServerResponse, method: 'GET' | 'POST'): void {
    response.writeHead(405, withCorsHeaders({
      Allow: method,
      'Content-Type': 'application/json; charset=utf-8',
    }));
    response.end(JSON.stringify({
      ok: false,
      error: {
        message: `Remote daemon endpoint only supports ${method}`,
        code: 'ERR_REMOTE_DAEMON_METHOD_NOT_ALLOWED',
      },
    }));
  }

  private isStillAdmitted(client: AdmittedIdentity): boolean {
    const { remoteClientId, remoteClientTokenHash, workspaceCredentials } = client;
    if (client.glassesOrigin !== null) {
      // A revoked device, an origin the owner removed, or Funnel turned on ends the stream.
      const glasses = this.glasses;
      return Boolean(glasses && remoteClientId && remoteClientTokenHash && !this.funnelRefusesGlasses(glasses)
        && glasses.isCurrent(remoteClientId, remoteClientTokenHash) && glasses.allowsOrigin(client.glassesOrigin));
    }
    if (remoteClientId !== null && this.workspace) {
      // A paired device is admitted by its token alone, whichever Tailscale login carried it.
      return this.hasClient(remoteClientId, remoteClientTokenHash);
    }
    if (this.workspace) {
      // Narrower visibility or a new password applies to clients that are already connected.
      // Runs on every event and heartbeat, so it never hashes: a password counts once a check proved it.
      return workspaceCredentials !== null && isWorkspaceRequestAdmitted(
        workspaceCredentials.login,
        workspaceCredentials.authorization,
        this.workspace.access(),
      );
    }
    const remoteConfig = this.getRemoteConfig();
    if (!remoteConfig.host.config.enabled) {
      return false;
    }

    // Only a caller admitted without a token can keep using the loopback waiver.
    return remoteClientId === null
      ? pairingWaived(remoteConfig)
      : this.hasClient(remoteClientId, remoteClientTokenHash);
  }

  /** Whether the device is still paired with this computer, by the token it signed in with. */
  private hasClient(id: string | null, tokenHash: string | null): boolean {
    if (!id || !tokenHash) return false;
    return this.getRemoteConfig().host.clients.some((client) => client.id === id && client.tokenHash === tokenHash
      && (client.access !== 'read' || client.grantedBy === undefined || confirmedSharers.has(client.grantedBy)));
  }

  private dropEventClient(clientConnectionId: string): void {
    const client = this.eventClients.get(clientConnectionId);
    if (!client) {
      return;
    }

    clearInterval(client.heartbeatTimer);
    this.eventClients.delete(clientConnectionId);
    // A runtime that reconnected has a newer stream under the same prefix: the old one closing
    // must leave the terminals that runtime is still showing.
    const hasSiblingClient = [...this.eventClients.values()].some(
      (other) => other.visibilityPrefix === client.visibilityPrefix,
    );
    if (!hasSiblingClient) {
      terminalPanelManager.clearVisibilityViewersByPrefix(client.visibilityPrefix);
      this.visiblePanelsByClientPrefix.delete(client.visibilityPrefix);
    }
    if (client.readerMachineId) readingMachines.remove(client.readerMachineId);
    if (client.shown) remoteEventStreams.remove();
    for (const leave of client.leavePresence) leave();
    if (!client.stream.writableEnded) {
      client.stream.end();
    }
    this.publishConnectedClients();
    this.trackRemoteClientConnection(client, 'disconnected');
  }

  private sendHeartbeat(clientConnectionId: string): void {
    const client = this.eventClients.get(clientConnectionId);
    if (!client) {
      return;
    }
    // A revoked device loses its stream within one heartbeat, even when no event is sent.
    if (!this.isStillAdmitted(client)) {
      this.dropEventClient(clientConnectionId);
      return;
    }

    const timestamp = new Date().toISOString();
    try {
      writeSseEvent(client.stream, 'heartbeat', {
        timestamp,
      } satisfies RemoteDaemonHeartbeatPayload);
      terminalPanelManager.pruneVisibilityViewersByPrefix(
        this.getRemoteVisibilityViewerPrefix(client.remoteClientId, client.remoteClientTokenHash, client.remoteRuntimeId),
        REMOTE_VISIBILITY_VIEWER_STALE_MS,
      );
      // The published client list changes only on connect and disconnect, so a heartbeat doesn't republish it.
    } catch {
      this.dropEventClient(clientConnectionId);
    }
  }

  private publishConnectedClients(): void {
    // The host's connected-client list belongs to the paired transport; this one would replace it.
    if (this.workspace) return;
    remoteHostRuntimeStateStore.setConnectedClients(this.getConnectedClientSnapshots());
  }

  private getConnectedClientSnapshots(): RemoteDaemonConnectedClient[] {
    return [...this.eventClients.values()].map((client) => ({
      id: client.id,
      clientId: client.remoteClientId,
      label: client.label,
      deviceLabel: client.deviceLabel,
      remoteAddress: client.remoteAddress,
      connectedAt: client.connectedAt,
    }));
  }

  /**
   * The name other screens show for the device behind a request: the name its event stream gave,
   * else the name on the request, else one remembered from an earlier stream on this runtime,
   * else its pairing label or Tailscale login.
   */
  private senderDevice(auth: Extract<RemoteRequestAuthResult, { ok: true }>, request: IncomingMessage, runtimeIdFallback?: string | null): string {
    const runtimeId = getRemoteRuntimeIdFromRequest(request, runtimeIdFallback);
    const streams = [...this.eventClients.values()];
    const own = runtimeId ? streams.find(client => client.remoteRuntimeId === runtimeId) : undefined;
    const sameClient = auth.client ? streams.find(client => client.remoteClientId === auth.client?.id) : undefined;
    const known = runtimeId ? this.deviceLabelsByRuntime.get(runtimeId) : undefined;
    const login = decodeOptionalBoundary(request.headers['tailscale-user-login'], boundary.string)?.trim();
    // A phone answering from an alert button has no stream open; it names itself on the request.
    return own?.deviceLabel ?? getClientDeviceLabelFromHeaders(request) ?? known ?? sameClient?.deviceLabel
      ?? own?.label ?? sameClient?.label ?? auth.client?.label ?? (login || 'another device');
  }


  /**
   * The Pane install a desktop's stream names (`X-Pane-Machine-Id`), counted as reading this computer's
   * cards only for the callers that may change "Show cards on": the owner, or a paired device.
   */
  private readerMachineId(request: IncomingMessage, auth: Extract<RemoteRequestAuthResult, { ok: true }>): string | null {
    const machineId = getSingleHeaderValue(request.headers['x-pane-machine-id'])?.trim().slice(0, 128);
    if (!machineId) return null;
    return this.isOwnerOrPaired(request, auth) ? machineId : null;
  }

  private isOwnerOrPaired(request: IncomingMessage, auth: Extract<RemoteRequestAuthResult, { ok: true }>): boolean {
    if (accessOf(auth) === 'read') return false;
    return this.workspace ? this.workspaceOwnerLogin(request) !== null : Boolean(auth.client);
  }

  /**
   * Whether a device may hold this computer's phone alerts back: the owner's, or one paired with full access.
   * Never a computer turned off under "This is my computer": known by its link, or by the install id its stream names.
   * A Tailscale login alone doesn't say which computer calls, so one turned off before its id was learned rules out every computer that has no link.
   */
  private isPersonsDevice(request: IncomingMessage, auth: Extract<RemoteRequestAuthResult, { ok: true }>, machineId: string | null): boolean {
    if (!this.isOwnerOrPaired(request, auth)) return false;
    const linkedAs = auth.client?.computerId;
    return !this.getRemoteConfig().client.computers.some(computer => computer.mineOverride === false && (
      (linkedAs !== undefined && computer.routes.some(route => route.relay?.computerId === linkedAs))
      || (machineId !== null && (computer.machineId === machineId || (computer.machineId === undefined && linkedAs === undefined)))
    ));
  }

  /** What a new stream says about the person: the phone app holds one only while it is in front, and a computer tells and is told whether it is in use. */
  private followPresence(request: IncomingMessage, auth: Extract<RemoteRequestAuthResult, { ok: true }>, client: ConnectedRemoteEventClient): void {
    const machineId = client.readerMachineId;
    if (!this.isPersonsDevice(request, auth, machineId)) return;
    if (machineId) {
      client.presenceKey = `computer:${machineId}`;
      client.leavePresence.push(personPresence.connect(client.presenceKey), connectedComputers.add({
        id: `stream:${randomUUID()}`,
        tell: async active => {
          if (!this.isStillAdmitted(client) || !this.isPersonsDevice(request, auth, machineId)) return null;
          writeRawSseFrame(client.stream, formatDaemonEvent(PERSON_ACTIVE_CHANNEL, JSON.stringify([active]), new Date().toISOString()));
          return null;
        },
      }));
    } else if (client.remoteRuntimeId && PHONE_APP_LABELS.has(getClientLabelFromHeaders(request) ?? '')) {
      const key = phonePresenceKey(client.remoteRuntimeId);
      client.leavePresence.push(personPresence.connect(key));
      personPresence.set(key, PHONE_LASTS_MS);
    }
  }

  /** A phone with its stream open sent something only a screen in front sends, so it counts for another minute. */
  private notePhoneInFront(request: IncomingMessage, auth: Extract<RemoteRequestAuthResult, { ok: true }>, { channel, args }: RemoteInvokeRequest): void {
    // The app also says a terminal is no longer shown as it goes to the background.
    if (!PHONE_IN_FRONT_CHANNELS.has(channel) || (channel === 'terminal:setVisibility' && args[1] !== true)) return;
    const runtimeId = getRemoteRuntimeIdFromRequest(request, null);
    if (!runtimeId || !personPresence.isConnected(phonePresenceKey(runtimeId)) || !this.isPersonsDevice(request, auth, null)) return;
    personPresence.set(phonePresenceKey(runtimeId), PHONE_LASTS_MS);
  }

  /** The request's Tailscale login when it is this workspace's owner, else null. */
  private workspaceOwnerLogin(request: IncomingMessage): string | null {
    const login = decodeOptionalBoundary(request.headers['tailscale-user-login'], boundary.string)?.trim().toLowerCase();
    const owner = this.workspace?.access()?.ownerLogin;
    return owner && login === owner.toLowerCase() ? login : null;
  }

  /**
   * Whose device a request comes from: 'own' only when it is proved to come from the owner's own full-access device: their Tailscale login,
   * or the token of a linked computer they marked as theirs (`callerOwner`). Every other caller is not:
   * glasses; a Read only device; a paired phone or connection code, whose token doesn't say whose device
   * holds it (a teammate can scan a code too); a web page let in without pairing.
   */
  private ownerOf(request: IncomingMessage, auth: RemoteRequestAuthResult): CallerOwner {
    if (!auth.ok || accessOf(auth) !== 'full') return 'unknown';
    if (auth.client && (auth.client.kind !== 'computer' || auth.client.computerId === undefined)) return 'unknown';
    return callerOwner(this.getRemoteConfig().client.computers, auth.client, this.workspaceOwnerLogin(request) !== null);
  }

  /**
   * The Approvals and Experimental switches have the same callers as shared keys: its owner, or a paired device. Refused with
   * 409, not 403, because a client takes a 403 to mean its whole connection was rejected and stops it.
   */
  private notifySwitchArgs(
    args: JsonValue[],
    auth: Extract<RemoteRequestAuthResult, { ok: true }>,
    request: IncomingMessage,
  ): JsonValue[] {
    if (this.workspace) {
      const owner = this.workspaceOwnerLogin(request);
      if (owner) return [args[0] ?? null, { clientId: `tailnet:${owner}` }];
      throw new RemoteDaemonBadRequestError(
        'ERR_NOTIFY_SWITCH_OWNER_REQUIRED',
        'Only this computer\'s owner can read or change its Approvals and Experimental switches from another machine, so nothing changed.',
        409,
        'Sign in to Tailscale as this computer\'s owner, or change it on this computer.',
      );
    }
    if (auth.client) return [args[0] ?? null, { clientId: auth.client.id }];
    throw new RemoteDaemonBadRequestError(
      'ERR_NOTIFY_SWITCH_PAIRING_REQUIRED',
      'Only a paired device can read or change this computer\'s Approvals and Experimental switches, so nothing changed.',
      409,
      'Pair this device with the computer, or change it on that computer.',
    );
  }

  private getInvokeArgsForRequest(
    invokeRequest: RemoteInvokeRequest,
    auth: Extract<RemoteRequestAuthResult, { ok: true }>,
    request: IncomingMessage,
  ): JsonValue[] {
    const args = [...invokeRequest.args];
    if (invokeRequest.channel.startsWith('notes:') && this.workspace && !this.workspaceOwnerLogin(request)) {
      // Notes are the owner's: global notes go into the owner's agent instructions on this computer.
      throw new PaneError(
        'ERR_NOTES_OWNER_REQUIRED',
        'Only this computer\'s owner can read or change its notes, so nothing was read or changed.',
        'Sign in to Tailscale as this computer\'s owner, or keep your notes on your own computer.',
      );
    }
    if (invokeRequest.channel.startsWith('notify:switch:') || invokeRequest.channel.startsWith('experimental:switches:') || invokeRequest.channel.startsWith('accounts:names:')) return this.notifySwitchArgs(args, auth, request);
    // Secret leases take the same owner-only, paired-device gate as key sharing.
    if (invokeRequest.channel === GLASSES_COMMANDS.createPairingSecret) {
      // Server-owned: the paired device the glasses will go with, or none for the owner's own Tailscale login.
      return [args[0] ?? null, auth.client ? { clientId: auth.client.id } : null];
    }
    const sharesKeys = invokeRequest.channel.startsWith('credentials:shared:') || invokeRequest.channel.startsWith('secrets:lease:');
    if (sharesKeys && this.workspace) {
      // Keys belong to the owner: a teammate this workspace lets in may neither read nor replace them.
      const owner = this.workspaceOwnerLogin(request);
      if (!owner) {
        throw new RemoteDaemonBadRequestError(
          'ERR_SHARED_CREDENTIALS_OWNER_REQUIRED',
          'Only this computer\'s owner can share keys with it. Sign in to Tailscale as the owner, or set the key on this computer.',
          403,
        );
      }
      return [args[0] ?? null, { clientId: `tailnet:${owner}` }];
    }
    const registersPush = invokeRequest.channel.startsWith('mobile:push-');
    if (registersPush && !auth.client && this.workspace) {
      // A phone on the owner's Tailscale login registers without a code, as the owner: it can
      // already open terminals here. Teammates the workspace lets in get no alerts.
      const owner = this.workspaceOwnerLogin(request);
      if (!owner) {
        throw new RemoteDaemonBadRequestError(
          'ERR_MOBILE_PUSH_OWNER_REQUIRED',
          'Only this computer\'s owner can get its alerts on a phone. Sign in to Tailscale on the phone as the owner, or connect with a code.',
          403,
        );
      }
      return [args[0] ?? null, { clientId: `tailnet:${owner}` }];
    }
    if (registersPush || sharesKeys) {
      if (!auth.client) {
        throw new RemoteDaemonBadRequestError(
          sharesKeys ? 'ERR_SHARED_CREDENTIALS_PAIRING_REQUIRED' : 'ERR_MOBILE_PUSH_PAIRING_REQUIRED',
          sharesKeys ? 'Sharing keys requires a paired device.' : 'Mobile notifications require an authenticated paired host.',
          403,
        );
      }
      // The second argument is server-owned, even if the client supplied extra args.
      return [args[0] ?? null, { clientId: auth.client.id }];
    }
    if (invokeRequest.channel.startsWith('relay:client:')) {
      if (!auth.client) {
        throw new RemoteDaemonBadRequestError('ERR_RELAY_PAIRING_REQUIRED', 'This needs a phone or computer paired with a QR code.', 403);
      }
      // Server-owned, like push registration: the caller is the paired client its token names.
      return [args[0] ?? null, { clientId: auth.client.id }];
    }
    if (invokeRequest.channel === 'notify:remote-command') {
      // The second argument is server-owned: a sender can't answer in another device's name.
      return [args[0] ?? null, { device: this.senderDevice(auth, request, invokeRequest.runtimeId) }];
    }
    if (invokeRequest.channel === 'terminal:resize' || invokeRequest.channel === 'panels:resize-terminal') {
      // The fourth argument is server-owned: whose screen asks, and its device's name. A client from
      // before terminal sizes had owners names no viewer, so its connection stands for it and every
      // resize counts as using the terminal.
      const asked = decodeOptionalBoundary(args[3], resizeOptionsSchema);
      const prefix = this.getRemoteVisibilityViewerPrefix(
        auth.client?.id ?? null,
        auth.client?.tokenHash ?? null,
        getRemoteRuntimeIdFromRequest(request, invokeRequest.runtimeId),
      );
      return [args[0] ?? null, args[1] ?? null, args[2] ?? null, {
        force: asked?.force ?? false,
        viewerId: asked?.viewerId ? `${prefix}:viewer:${sanitizeVisibilityViewerPart(asked.viewerId)}` : prefix,
        claim: asked?.viewerId ? asked.claim ?? false : true,
        label: this.senderDevice(auth, request, invokeRequest.runtimeId),
      }];
    }
    if (invokeRequest.channel !== 'terminal:setVisibility' && invokeRequest.channel !== 'terminal:ack') {
      return args;
    }

    let rawViewerId = 'default';
    try {
      rawViewerId = decodeBoundary(args[2], boundary.nonEmptyString);
    } catch {
      // Missing viewer IDs share the existing default remote visibility scope.
    }
    const clientPrefix = this.getRemoteVisibilityViewerPrefix(
      auth.client?.id ?? null,
      auth.client?.tokenHash ?? null,
      getRemoteRuntimeIdFromRequest(request, invokeRequest.runtimeId),
    );
    const viewerKey = sanitizeVisibilityViewerPart(rawViewerId);
    if (invokeRequest.channel === 'terminal:setVisibility') {
      const panelId = decodeOptionalBoundary(args[0], boundary.nonEmptyString);
      const isVisible = decodeOptionalBoundary(args[1], boundary.boolean);
      if (panelId !== undefined && isVisible !== undefined) {
        this.recordClientTerminalVisibility(clientPrefix, viewerKey, panelId, isVisible);
      }
    }
    args[2] = `${clientPrefix}:viewer:${viewerKey}`;
    return args;
  }

  private recordClientTerminalVisibility(
    clientPrefix: string,
    viewerKey: string,
    panelId: string,
    isVisible: boolean,
  ): void {
    let viewers = this.visiblePanelsByClientPrefix.get(clientPrefix);
    if (!viewers) {
      viewers = new Map();
      this.visiblePanelsByClientPrefix.set(clientPrefix, viewers);
    }
    let panels = viewers.get(viewerKey);
    if (!panels) {
      panels = new Set();
      viewers.set(viewerKey, panels);
    }
    if (isVisible) {
      panels.add(panelId);
    } else {
      panels.delete(panelId);
    }
  }

  private isPanelVisibleToClient(clientPrefix: string, panelId: string): boolean {
    const viewers = this.visiblePanelsByClientPrefix.get(clientPrefix);
    // Clients that have never reported visibility receive all terminal output (backwards-compatible).
    if (!viewers) return true;
    for (const panels of viewers.values()) {
      if (panels.has(panelId)) return true;
    }
    return false;
  }

  private getRemoteVisibilityViewerPrefix(
    remoteClientId: string | null,
    remoteClientTokenHash: string | null,
    remoteRuntimeId: string | null,
  ): string {
    const clientPart = remoteClientId ?? remoteClientTokenHash ?? 'anonymous';
    const runtimePart = remoteRuntimeId ?? 'legacy-runtime';
    return `remote:${sanitizeVisibilityViewerPart(clientPart)}:${sanitizeVisibilityViewerPart(runtimePart)}`;
  }

  private getRemoteConfig(): RemoteDaemonConfig {
    return this.configManager.getConfig().remoteDaemon ?? createDefaultRemoteDaemonConfig();
  }

  private trackRemoteClientConnection(
    client: ConnectedRemoteEventClient,
    status: 'connected' | 'disconnected',
  ): void {
    const clientKind = getRemoteClientKind(client);
    let eventName: 'remote_pane_pwa_client_connected'
      | 'remote_pane_pwa_client_disconnected'
      | 'remote_pane_client_connected'
      | 'remote_pane_client_disconnected';
    if (clientKind === 'browser_pwa') {
      eventName = status === 'connected'
        ? 'remote_pane_pwa_client_connected'
        : 'remote_pane_pwa_client_disconnected';
    } else {
      eventName = status === 'connected'
        ? 'remote_pane_client_connected'
        : 'remote_pane_client_disconnected';
    }

    this.analyticsSink?.track(eventName, {
      surface: 'host_transport',
      role: 'host',
      flow: 'connect',
      result: 'succeeded',
      client_kind: clientKind,
      connected_client_count_bucket: getConnectedClientCountBucket(this.eventClients.size),
    });
  }
}

const resizeOptionsSchema = boundary.object({
  force: boundary.optional(boundary.boolean),
  viewerId: boundary.optional(boundary.nonEmptyString),
  claim: boundary.optional(boundary.boolean),
});

const terminalOutputPanelIdSchema = boundary.object({
  panelId: boundary.nonEmptyString,
});

const terminalStateCompactionSchema = boundary.object({
  isAlternateScreen: boundary.optional(boundary.boolean),
  serializedBuffer: boundary.optional(boundary.string),
  scrollbackBuffer: boundary.optional(boundary.union(boundary.string, boundary.array(boundary.string))),
  alternateScreenBuffer: boundary.optional(boundary.string),
});

/**
 * Strips unused duplicate buffers from remote `terminal:getState` responses:
 * - Alternate-screen restore uses `serializedBuffer` exclusively (`terminalSnapshotText` & `selectTerminalRestoreContent`),
 *   so sending the raw `scrollbackBuffer` and `alternateScreenBuffer` alongside it doubles/triples wire bytes.
 * - Normal-buffer restore never reads `alternateScreenBuffer`.
 */
type RemoteInvokeResult = Awaited<ReturnType<PaneCommandRegistry['invokeRemote']>>;

function compactRemoteInvokeResult(channel: string, result: RemoteInvokeResult): RemoteInvokeResult {
  if (channel !== 'terminal:getState') {
    return result;
  }
  const state = decodeOptionalBoundary(result, terminalStateCompactionSchema);
  if (!state) {
    return result;
  }
  // SAFETY: `terminalStateCompactionSchema` decoded `result` as a non-null plain object.
  const source = result as Record<string, RemoteInvokeResult>;
  const isAlternateScreen = state.isAlternateScreen === true;
  const hasSerialized = Boolean(state.serializedBuffer && state.serializedBuffer.length > 0);
  if (isAlternateScreen && hasSerialized) {
    if (!state.scrollbackBuffer && !state.alternateScreenBuffer) return result;
    return {
      ...source,
      scrollbackBuffer: '',
      alternateScreenBuffer: '',
    };
  }
  if (!isAlternateScreen && state.alternateScreenBuffer) {
    return {
      ...source,
      alternateScreenBuffer: '',
    };
  }
  return result;
}

function getRemoteClientKind(client: ConnectedRemoteEventClient): 'desktop' | 'browser_pwa' | 'unknown' {
  if (client.deviceLabel) {
    return 'desktop';
  }
  if (client.remoteRuntimeId || client.label) {
    return 'browser_pwa';
  }
  return 'unknown';
}

async function readRequestBody(request: IncomingMessage, maxBodyBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    totalBytes += buffer.length;

    if (totalBytes > maxBodyBytes) {
      throw new RemoteDaemonBadRequestError(
        'ERR_REMOTE_DAEMON_REQUEST_TOO_LARGE',
        `Remote daemon request body exceeds the ${Math.round(maxBodyBytes / (1024 * 1024))} MB limit`,
        413,
      );
    }

    chunks.push(buffer);
  }

  return Buffer.concat(chunks).toString('utf8');
}

function withCorsHeaders(headers: http.OutgoingHttpHeaders = {}): http.OutgoingHttpHeaders {
  return {
    ...REMOTE_DAEMON_CORS_HEADERS,
    ...headers,
  };
}

/** Runs one invoke. Refusals made before the command ran are not kept, so a resend after them runs. */
async function answerInvoke(run: () => ReturnType<PaneCommandRegistry['invokeRemote']>): Promise<{ answer: InvokeAnswer; keep: boolean }> {
  try {
    const result = await run();
    return { answer: { statusCode: 200, payload: { ok: true, result } satisfies RemoteInvokeSuccessPayload }, keep: true };
  } catch (error) {
    if (error instanceof RemoteDaemonBadRequestError) {
      return {
        answer: { statusCode: error.statusCode, payload: { ok: false, error: error.next ? { message: error.message, code: error.code, next: error.next } : { message: error.message, code: error.code } } satisfies RemoteInvokeErrorPayload },
        keep: false,
      };
    }
    const failure = toPaneDaemonError(error, 'ERR_REMOTE_DAEMON_REQUEST_FAILED');
    return {
      answer: { statusCode: invokeFailureStatus(failure.code), payload: { ok: false, error: failure } satisfies RemoteInvokeErrorPayload },
      keep: failure.code !== 'ERR_UNKNOWN_CHANNEL' && failure.code !== 'ERR_UPDATE_QUIESCING',
    };
  }
}

/** Notify refusals: the host checked the answer and ran nothing, so a client says "Not sent" instead of retrying. */
const NOTIFY_REFUSAL_CODES = new Set(['ERR_NOTIFY_INVALID', 'ERR_NOTIFY_GONE', 'ERR_NOTIFY_EXPIRED', 'ERR_NOTIFY_ANSWERED', 'ERR_NOTIFY_NOT_SENT']);

function invokeFailureStatus(code: string): number {
  if (code === 'ERR_UNKNOWN_CHANNEL') return 404;
  return NOTIFY_REFUSAL_CODES.has(code) ? 409 : 500;
}

interface FlushableSseStream extends Writable {
  scheduleSseFlush?: () => void;
}

function formatSseEvent(
  eventName: string,
  payload: RemoteReadyEventPayload | RemoteDaemonHeartbeatPayload,
): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/** The `daemon-event` SSE frame for a `RemoteDaemonEventEnvelope` whose args are already JSON. */
function formatDaemonEvent(channel: string, argsJson: string, timestamp: string): string {
  return `event: daemon-event\ndata: {"channel":${JSON.stringify(channel)},"args":${argsJson},"timestamp":"${timestamp}"}\n\n`;
}

function writeRawSseFrame(stream: FlushableSseStream, frame: string): void {
  stream.write(frame);
  stream.scheduleSseFlush?.();
}

function writeSseEvent(
  stream: FlushableSseStream,
  eventName: string,
  payload: RemoteReadyEventPayload | RemoteDaemonHeartbeatPayload,
): void {
  writeRawSseFrame(stream, formatSseEvent(eventName, payload));
}

function parseAcceptedEncodings(request: IncomingMessage): Map<string, number> {
  const acceptEncoding = getSingleHeaderValue(request.headers['accept-encoding']) ?? '';
  const weights = new Map<string, number>();
  for (const part of acceptEncoding.split(',')) {
    const segments = part.trim().toLowerCase().split(';');
    const coding = segments[0]?.trim();
    if (!coding) continue;
    let q = 1;
    for (let i = 1; i < segments.length; i += 1) {
      const match = /^q\s*=\s*(\d(?:\.\d{0,3})?)$/.exec(segments[i].trim());
      if (match) q = Number.parseFloat(match[1]);
    }
    if (q > 0) weights.set(coding, Math.max(weights.get(coding) ?? 0, q));
  }
  return weights;
}

function acceptsGzip(request: IncomingMessage): boolean {
  return (parseAcceptedEncodings(request).get('gzip') ?? 0) > 0;
}

function selectJsonEncoding(request: IncomingMessage): 'zstd' | 'br' | 'gzip' | null {
  const weights = parseAcceptedEncodings(request);
  const zstdQ = HAS_ZSTD ? (weights.get('zstd') ?? 0) : 0;
  const brQ = weights.get('br') ?? 0;
  const gzipQ = weights.get('gzip') ?? 0;
  const maxQ = Math.max(zstdQ, brQ, gzipQ);
  if (maxQ <= 0) return null;
  if (zstdQ === maxQ) return 'zstd';
  if (gzipQ === maxQ) return 'gzip';
  return 'br';
}

// One shared gzip context per stream keeps the ratio high; coalescing Z_SYNC_FLUSH
// to a microtask delivers single events immediately while packing same-tick bursts
// into one deflate block instead of flushing per write.
function createSseGzipStream(response: ServerResponse): FlushableSseStream {
  // SAFETY: We attach `scheduleSseFlush` immediately below before returning this gzip stream.
  const gzipStream = createGzip({ flush: zlibConstants.Z_NO_FLUSH, level: 6 }) as FlushableSseStream & ReturnType<typeof createGzip>;
  let flushScheduled = false;
  gzipStream.scheduleSseFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      if (!gzipStream.destroyed && !gzipStream.writableEnded) {
        gzipStream.flush(zlibConstants.Z_SYNC_FLUSH);
      }
    });
  };
  pipelineCallback(gzipStream, response, () => {});
  return gzipStream;
}

function writeRawHttpError(
  socket: Duplex,
  statusCode: number,
  message: string,
  code = 'ERR_REMOTE_DAEMON_WEBSOCKET_FAILED',
): void {
  if (!socket.writable) {
    socket.destroy();
    return;
  }

  const body = JSON.stringify({
    ok: false,
    error: {
      message,
      code,
    },
  });
  socket.write(
    `HTTP/1.1 ${statusCode} ${getHttpStatusText(statusCode)}\r\n` +
    'Content-Type: application/json; charset=utf-8\r\n' +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    'Connection: close\r\n' +
    '\r\n' +
    body,
  );
  socket.destroy();
}

function getHttpStatusText(statusCode: number): string {
  switch (statusCode) {
    case 401:
      return 'Unauthorized';
    case 403:
      return 'Forbidden';
    case 404:
      return 'Not Found';
    case 500:
      return 'Internal Server Error';
    case 503:
      return 'Service Unavailable';
    default:
      return 'Error';
  }
}

function getClientLabelFromHeaders(request: IncomingMessage): string | null {
  return getSingleHeaderValue(request.headers['x-pane-client-label']);
}

function getClientLabelFromRequest(request: IncomingMessage, fallback?: string | null): string | null {
  return getClientLabelFromHeaders(request) ?? getSingleString(fallback);
}

function getClientDeviceLabelFromHeaders(request: IncomingMessage): string | null {
  const value = getSingleHeaderValue(request.headers['x-pane-client-device-label']);
  if (!value) return value;
  // Clients percent-encode their name; an older desktop sends a plain hostname.
  try {
    return decodeURIComponent(value).slice(0, 80);
  } catch {
    return value;
  }
}

function getRemoteRuntimeIdFromHeaders(request: IncomingMessage): string | null {
  return getSingleHeaderValue(request.headers['x-pane-remote-runtime-id']);
}

function getRemoteRuntimeIdFromRequest(request: IncomingMessage, fallback?: string | null): string | null {
  return getRemoteRuntimeIdFromHeaders(request) ?? getSingleString(fallback);
}

/**
 * A glasses device token from the Authorization header, or from the WebSocket subprotocol list
 * (`pane-glasses, pgt_…`), where a browser WebSocket can carry it. Never from the URL or body.
 */
function readGlassesToken(request: IncomingMessage): string | null {
  const bearer = getSingleHeaderValue(request.headers.authorization)?.match(/^bearer\s+(\S+)$/i)?.[1];
  if (bearer?.startsWith(GLASSES_TOKEN_PREFIX)) return bearer;
  const protocols = (getSingleHeaderValue(request.headers['sec-websocket-protocol']) ?? '').split(',').map((value) => value.trim());
  if (!protocols.includes(GLASSES_WEBSOCKET_PROTOCOL)) return null;
  return protocols.find((value) => value.startsWith(GLASSES_TOKEN_PREFIX)) ?? null;
}

function getAuthorizationHeaderForRequest(
  request: IncomingMessage,
  token?: string | null,
): string | string[] | undefined {
  const bodyToken = getSingleString(token);
  return bodyToken ? `Bearer ${bodyToken}` : request.headers.authorization;
}

function sanitizeVisibilityViewerPart(value: string): string {
  const sanitized = value.trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return sanitized || 'unknown';
}

function getRemoteAddress(request: IncomingMessage): string | null {
  const forwardedFor = getSingleHeaderValue(request.headers['x-forwarded-for']);
  if (forwardedFor) {
    return forwardedFor.split(',')[0]?.trim() || null;
  }

  return request.socket.remoteAddress ?? null;
}

function getSingleHeaderValue(value: string | string[] | undefined): string | null {
  const headerValue = Array.isArray(value) ? value[0] : value;
  return getSingleString(headerValue);
}

function getSingleString(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isTcpAddress(address: string | AddressInfo | null): address is AddressInfo {
  return address !== null && 'port' in Object(address);
}

/** Tailscale's addresses: 100.64.0.0/10 and fd7a:115c:a1e0::/48. */
function isTailscaleAddress(address: string): boolean {
  const ip = address.replace(/^::ffff:/u, '');
  const [first, second] = ip.split('.').map(Number);
  return (first === 100 && second >= 64 && second < 128) || ip.toLowerCase().startsWith('fd7a:115c:a1e0:');
}
