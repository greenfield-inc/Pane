import { readOnlyMarkSchema, type ReadOnlyMark } from './accessLevel';
import type { PaneChatAgent } from './paneChat';
import type { ComputerRouteLabel } from './remoteComputers';
import type { VoiceTranscriptionMode } from './voiceTranscription';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../validation/boundaryDecoder';
import type { BoundarySchema, JsonObject, JsonValue } from '../validation/boundaryDecoder';
import { convertProfiles, decodeComputers, type RemoteComputer } from './remoteComputers';

export type RemoteDaemonTransport = 'http+sse';
export type RemoteDaemonClientMode = 'local' | 'remote';
export type RemotePaneConnectionStatus = 'local' | 'connecting' | 'connected' | 'restoring' | 'reconnecting' | 'error';
export type RemoteSetupChannel = 'stable' | 'nightly';
export type RemoteSetupTunnelPreference = 'auto' | 'tailscale' | 'ssh' | 'manual';
export type RemoteSetupDataDirectoryMode = 'current' | 'isolated';

export interface RemoteDaemonHostConfig {
  enabled: boolean;
  listenHost: string;
  listenPort: number;
  pairingRequired: boolean;
  allowInsecureHttpOnLoopback: boolean;
}

export type RemoteDaemonHostRuntimeStatus = 'inactive' | 'live' | 'error';
export type RemoteDaemonProcessImageStatus = 'current' | 'replaced' | 'deleted' | 'unknown';
export type RemoteDaemonRestartStatus = 'ready' | 'broken' | 'unknown';

export interface RemoteDaemonExecutableHealth {
  processImage: {
    status: RemoteDaemonProcessImageStatus;
    runtimePath: string | null;
    installedPath: string | null;
    evidence: string;
  };
  restart: {
    status: RemoteDaemonRestartStatus;
    launcherPath?: string;
    resolvedPath?: string;
    evidence: string;
  };
  diagnosticCode?:
    | 'PANE_REMOTE_DAEMON_EXECUTABLE_DELETED'
    | 'PANE_REMOTE_DAEMON_UPDATE_PENDING'
    | 'PANE_REMOTE_DAEMON_LAUNCHER_STALE';
  recoveryCommand?: string;
  checkedAt: string;
}

export interface RemoteDaemonConnectedClient {
  id: string;
  clientId: string | null;
  label: string | null;
  deviceLabel: string | null;
  remoteAddress: string | null;
  connectedAt: string;
}

/** What Settings shows about this host's tailnet: a problem and its fix, or that the host moved. */
export interface RemoteHostTailnetNotice {
  tone: 'warning' | 'info';
  title: string;
  message: string;
  /** A command the message asks for, shown on its own so it can be copied. */
  command?: string;
}

export interface RemoteDaemonHostRuntimeState {
  enabled: boolean;
  status: RemoteDaemonHostRuntimeStatus;
  listenHost: string | null;
  listenPort: number | null;
  lastError: string | null;
  connectedClients: RemoteDaemonConnectedClient[];
  executableHealth: RemoteDaemonExecutableHealth;
  tailnetNotice: RemoteHostTailnetNotice | null;
  updatedAt: string;
}

export interface RemoteDaemonClientRecord {
  id: string;
  label: string;
  createdAt: string;
  tokenHash: string;
  lastUsedAt?: string;
  /**
   * "glasses": a Pane glasses app token, admitted only on the workspace listener with its narrow scope.
   * "computer": a linked computer (QR pairing). Absent: a paired phone or client.
   */
  kind?: 'glasses' | 'computer';
  /** "read" for a device paired Read only; absent for full access. */
  access?: ReadOnlyMark;
  /** The install id of the phone: for glasses, the phone that paired them; for a QR-paired phone, the phone itself. */
  phoneId?: string;
  /** Linked computers only: the computer's relay id. */
  computerId?: string;
  /** Shown as "Linked by <name>": the phone whose scan linked this computer, or the computer that handed this phone its token. */
  linkedBy?: string;
  /** A phone token handed out by a linked computer, and glasses paired with that token: that computer's relay id, so unlinking it revokes them. */
  grantedBy?: string;
  /**
   * The client id of the device that made this record, so removing that device revokes it: for a linked computer, the
   * phone or computer that linked it; for glasses, the one whose code paired them, or `GLASSES_PAIRED_BY_OWNER`.
   * Absent on glasses: added by another of your computers, or paired before Pane saved it.
   */
  mintedBy?: string;
  /** Linked computers only. "key": the computer asked for this token itself, signed with its key. Absent: the token may have passed through another device. */
  proof?: 'key';
  /**
   * The computers this access came through, nearest first: for a phone, the computers that handed it its token
   * here, each on the next one's word; for a computer, the device that brought it in and that device's own. A phone
   * goes when any of them is unlinked, and Unlink offers to unlink the computers that came through it.
   */
  through?: string[];
}

export interface RemotePaneConnectionProfile {
  id: string;
  label: string;
  baseUrl: string;
  /** The pairing token, or for a codeless profile the machine's password; empty when it has none. */
  token: string;
  transport: RemoteDaemonTransport;
  tunnel?: PaneRemoteConnectionImportPayload['tunnel'];
  /**
   * Set for a codeless connection over Tailscale: the machine's Tailscale name, looked up at each
   * connect. Names are unique only within a tailnet, so `tailnetDomain` (its MagicDNS domain,
   * such as `tail1234.ts.net`) pins the profile, and its password, to the tailnet it was saved on.
   */
  tailnetMachine?: string;
  tailnetDomain?: string;
  /** A computer reached through a relay (QR pairing): its id and key fingerprint. */
  relay?: RemoteRelayProfile;
  /** The phone's pairing choice. Existing profiles share keys by default. */
  isPersonal?: boolean;
}

export interface RemoteRelayProfile {
  computerId: string;
  /** base64url SHA-256 of the computer's public key; connections to any other key are refused. */
  fingerprint: string;
  /** Shown as "Linked by <name>" when a phone's scan linked it. */
  linkedBy?: string;
  /** A read-only token handed out through another computer: that computer's relay id, whatever it is called now. */
  sharedBy?: string;
}

export interface RemoteDaemonHostAccess {
  baseUrl: string;
  tunnel?: PaneRemoteConnectionImportPayload['tunnel'];
  updatedAt: string;
}

export interface PaneRemoteConnectionImportPayload {
  v: 1;
  label: string;
  baseUrl: string;
  token: string;
  transport: RemoteDaemonTransport;
  tunnel?: {
    kind: 'ssh' | 'tailscale' | 'manual';
    command?: string;
    note?: string;
    selected: boolean;
    tailscaleIp?: string;
  };
}

export interface RemoteHostSetupRequest {
  dataDirectoryMode?: RemoteSetupDataDirectoryMode;
  paneDir?: string;
  label?: string;
  listenPort?: number;
  channel?: RemoteSetupChannel;
  repoRef?: string;
  installService?: boolean;
  exposeTailscale?: boolean;
  preferTunnel?: RemoteSetupTunnelPreference;
  baseUrl?: string;
}

export type RemoteHostSetupServiceStrategy =
  | 'systemd-user'
  | 'launch-agent'
  | 'scheduled-task'
  | 'manual'
  | 'skipped';

export interface RemoteHostSetupServiceResult {
  strategy: RemoteHostSetupServiceStrategy;
  installed: boolean;
  started: boolean;
  message: string;
}

export interface RemoteDaemonServiceInspection {
  launcherPath: string;
  launcherExists: boolean;
  launcherCurrent: boolean;
  savedExecutablePath: string | null;
  savedExecutableExists: boolean | null;
  resolvedExecutablePath: string | null;
  restartStatus: RemoteDaemonRestartStatus;
}

export interface RemoteDaemonServiceRepairResult {
  ok: boolean;
  changed: boolean;
  paneDir: string;
  strategy: RemoteHostSetupServiceStrategy;
  launcherPath: string;
  before: RemoteDaemonServiceInspection;
  after: RemoteDaemonServiceInspection;
  message: string;
}

export interface RemoteHostSetupResult {
  dataDirectoryMode: RemoteSetupDataDirectoryMode;
  paneDir: string;
  configPath: string;
  label: string;
  listenPort: number;
  channel: RemoteSetupChannel;
  repoRef?: string;
  connectionCode: string;
  tunnel: PaneRemoteConnectionImportPayload['tunnel'];
  fallbackTunnelCommands: string[];
  service: RemoteHostSetupServiceResult;
  manualDaemonCommand: string;
  wroteConfig: boolean;
}

export interface RemoteHostSetupTerminalCommandResult {
  command: string;
}

export interface RemoteHostConnectionCodeResult {
  connectionCode: string;
  client: RemoteDaemonClientRecord;
  access: RemoteDaemonHostAccess;
}

export interface RemoteDaemonImportResult {
  profile: RemotePaneConnectionProfile;
  connected: boolean;
  connectionError?: string;
}

export interface RemoteDaemonHostSettings {
  config: RemoteDaemonHostConfig;
  clients: RemoteDaemonClientRecord[];
  mobilePush: RemoteMobilePushSettings;
  access?: RemoteDaemonHostAccess;
  /** This computer's own HTTPS address (a reverse proxy in front of Pane); linked computers reach it there. */
  publicUrl?: string;
}

export type RemoteMobilePlatform = 'ios' | 'android';

export interface RemoteMobilePushRegistration {
  id: string;
  /** A paired client's id, or `tailnet:<login>` for the owner's phone registered over Tailscale with no code. */
  clientId: string;
  platform: RemoteMobilePlatform;
  token: string;
  installationId: string;
  /** Client-local profile id used only to route a notification tap after launch. */
  hostProfileId: string;
  needsInputEnabled: boolean;
  completedEnabled: boolean;
  /** False: alert this phone even while the person is at a computer ("Only when I'm away from my computer" is off). */
  onlyWhenAway?: false;
  /** The app build draws Notify's answer buttons from a data-only Android message (Pane app 1.1+). */
  notifyButtons?: boolean;
  /** The phone has a Pane widget placed, or Pane on its Apple Watch, so it is told, silently, when this computer's agents change state. */
  widgets?: boolean;
  /** The APNs endpoint that accepted this token after the key's own environment refused it. */
  apnsEnvironment?: 'sandbox' | 'production';
  /** The relay's grant for this computer and token, which the phone received as a push and handed back (relay/PROTOCOL.md, Alerts). */
  relayGrant?: string;
  createdAt: string;
  updatedAt: string;
  revokedAt?: string;
  /** Bounded persistent deduplication window; no notification content is stored. */
  recentEventIds: string[];
}

export interface RemoteMobilePushSettings {
  registrations: RemoteMobilePushRegistration[];
  /** Monotonic host-owned sequence used to make repeated attention transitions distinct. */
  attentionSequence: number;
  /** Last observed agent state per panel, retained across daemon restarts. */
  panelStates: Record<string, 'blocked' | 'working' | 'idle' | 'unknown'>;
  /** Tabs that finished while the person was active, waiting for them to leave: panel id to Pane id. */
  heldFinished?: Record<string, string>;
}

export interface RemoteMobilePushStatus {
  platform: RemoteMobilePlatform;
  registration: 'registered' | 'not-registered' | 'revoked';
  provider: 'ready' | 'missing-config' | 'invalid-config' | 'unavailable';
  code: string;
  message: string;
  needsInputEnabled?: boolean;
  completedEnabled?: boolean;
  /** Absent from a computer too old to hold alerts while the person is active. */
  onlyWhenAway?: boolean;
}

export interface RemoteDaemonClientSettings {
  /**
   * Every computer this one can reach, one record each with its routes (D-51). `activeProfileId`
   * names one of them.
   */
  computers: RemoteComputer[];
  /**
   * The entries saved before computers, one per route. Kept as read, so an older Pane still finds
   * the pairings made before the upgrade; nothing reads or writes them except the conversion.
   */
  profiles: RemotePaneConnectionProfile[];
  activeProfileId: string | null;
  mode: RemoteDaemonClientMode;
}

export interface RemoteDaemonConfig {
  host: RemoteDaemonHostSettings;
  client: RemoteDaemonClientSettings;
  /** Phone access through Pane's relays (QR pairing). Absent: off. */
  relay?: RemoteRelaySettings;
}

export interface RemoteRelaySettings {
  enabled: boolean;
  /** "Relay address": a self-hosted relay's `host[:port]`. Absent: Pane's relays. */
  relayAddress?: string;
}

export interface RemoteDaemonConnectionPair {
  client: RemoteDaemonClientRecord;
  profile: RemotePaneConnectionProfile;
  token: string;
}

export interface RemotePwaTerminalShortcut {
  id: string;
  label: string;
  key: string;
  text: string;
  enabled: boolean;
}

/** What `remote:settings:update` accepts from a paired phone; the host refuses any other field. */
export interface RemoteSettingsPatch {
  /** Replaces the whole list. */
  terminalShortcuts?: RemotePwaTerminalShortcut[];
  deepgramApiKey?: string;
  openRouterApiKey?: string;
  falApiKey?: string;
}

export interface RemotePwaCustomCommand {
  name: string;
  command: string;
}

export interface RemotePwaVoiceModePresentation {
  label: string;
  priceLabel: string;
  latencyLabel: string;
  recommended: boolean;
}

export interface RemotePwaVoiceTranscriptionAffordance {
  availableModes: VoiceTranscriptionMode[];
  defaultMode: VoiceTranscriptionMode;
  configured: {
    cleanup: boolean;
    recorded: boolean;
    streaming: boolean;
    fal: boolean;
    deepgram: boolean;
    openRouter: boolean;
  };
  modes: Record<VoiceTranscriptionMode, RemotePwaVoiceModePresentation>;
}

export interface RemotePwaSessionAgents {
  /** Agents a new Session can run on this host, in picker order. */
  agents: PaneChatAgent[];
  defaultAgent: PaneChatAgent;
}

export interface RemotePwaAffordances {
  terminalShortcuts: RemotePwaTerminalShortcut[];
  customCommands: RemotePwaCustomCommand[];
  voiceTranscription: RemotePwaVoiceTranscriptionAffordance;
  /** Hosts older than the PWA's Sessions support omit this. */
  sessionAgents?: RemotePwaSessionAgents;
  /** The host offers chat tabs (Claude and Codex over ACP) in its + menu. */
  chatTabsEnabled?: boolean;
  /** The host's operating system, for its OS logo on the glasses. Older hosts omit this. */
  os?: 'macOS' | 'Windows' | 'Linux';
  /** Opening a paused Pane or tab resumes it (Settings). Older hosts omit this: opening starts nothing. */
  resumePausedOnOpen?: boolean;
  /** Profiles pinned in the Profiles tab (`plugin/profile`), first in New Session. Older hosts omit this, as does a host answering glasses or a read-only device. */
  pinnedProfiles?: string[];
  /** New Sessions start pinned unless the person says otherwise (Settings). Omitted as `pinnedProfiles` is. */
  defaultSessionPinned?: boolean;
  /** Present, and true, only when a phone may show this Mac's screen (Settings › Advanced, off by default). */
  remoteScreen?: true;
}

export interface RemotePaneConnectionState {
  updateIntent?: import('../remoteClient/updateIntent').RemoteUpdateIntent | null;
  mode: RemoteDaemonClientMode;
  status: RemotePaneConnectionStatus;
  activeProfileId: string | null;
  activeProfileLabel: string | null;
  activeBaseUrl: string | null;
  /** The route the active computer is on (`ComputerRoute.id`): the dot on its pill. */
  activeRouteId?: string | null;
  /** "read" while the active computer gives this one read-only access; absent for full access. */
  access?: ReadOnlyMark;
  lastError: string | null;
  lastSeenAt: string | null;
  /** The latest connection checklist, while a connect the user started runs or failed. */
  check?: RemoteConnectionCheck | null;
  /** Set while the active host runs another Pane version than this app. */
  versionNotice?: RemoteVersionNotice | null;
}

/** One part of a window's restoration after a connect, and how long it took; main logs them so a slow switch can be traced. */
export interface RestorePhase {
  phase: string;
  ms: number;
}

/** The active host and this app run different Pane versions. Shown as a quiet note on the machine's row; it never stops a connect. */
export interface RemoteVersionNotice {
  /** Which side runs the older Pane. */
  older: 'host' | 'app';
  /** The host's Pane version; null from a host too old to report one. */
  hostVersion: string | null;
  appVersion: string;
}

/** The stages of connecting to a remote Pane, in checklist order. `tailscale` runs only for codeless hosts. */
export type RemoteConnectionCheckStage = 'tailscale' | 'reachable' | 'running' | 'signed-in' | 'version' | 'workspace';

export type RemoteConnectionCheckRowStatus = 'waiting' | 'running' | 'passed' | 'failed';

/**
 * What a row's button does. `run-on-host` asks main to run the row's fixed command on the host over
 * the user's SSH config (Start it); `copy-command` copies `command` to run there by hand.
 */
export type RemoteConnectionCheckFixKind =
  | 'run-on-host'
  | 'copy-command'
  | 'open-tailscale'
  | 'download-tailscale'
  | 'paste-code'
  | 'enter-password';

export interface RemoteConnectionCheckFix {
  kind: RemoteConnectionCheckFixKind;
  label: string;
  /** The exact command a `run-on-host` or `copy-command` fix runs on the host. */
  command?: string;
}

export interface RemoteConnectionCheckRow {
  stage: RemoteConnectionCheckStage;
  status: RemoteConnectionCheckRowStatus;
  /** The row's text: the stage name once it passes or while it waits, the problem when it fails. */
  label: string;
  /** A short value on the right of a passed row, such as "38 ms" or a version. */
  metric?: string;
  /** One more line under a failed row. */
  detail?: string;
  fix?: RemoteConnectionCheckFix;
}

export interface RemoteConnectionCheck {
  /** Increases with each check run; a fix names the run it belongs to. */
  id: number;
  profileId: string;
  hostLabel: string;
  /** How this computer reaches the host, for the card's subtitle: the route's name when the computer has several. */
  route: 'Tailscale' | 'SSH tunnel' | 'URL' | ComputerRouteLabel;
  address: string;
  /** `passed` closes the card on its own; only `failed` keeps it open. */
  outcome: 'running' | 'failed' | 'passed';
  rows: RemoteConnectionCheckRow[];
  /** When this app last heard from the host since it launched; not saved. */
  lastConnectedAt: string | null;
  /** The host's Pane version, when this app saw it since it launched; not saved. */
  hostVersion: string | null;
}

/** The steps of setting up this computer as a host, in order. */
export type RemoteHostSetupStep = 'service' | 'port' | 'tailscale' | 'https' | 'code' | 'daemon';

/** Pushed on `remote-daemon:setup-progress` as Set Up Host moves through its steps. */
export interface RemoteHostSetupProgress {
  step: RemoteHostSetupStep;
  status: 'running' | 'passed' | 'failed';
  /** The error text, for a failed step. */
  detail?: string;
}

export interface RemoteInvokeRequest {
  channel: string;
  args: JsonValue[];
  token?: string;
  runtimeId?: string;
  clientLabel?: string;
  /**
   * Chosen by the client, unique per install. A host that sends `deduplicatesRequestIds` in its
   * ready event runs a write once per id and answers a repeat with the first answer.
   */
  requestId?: string;
  /**
   * The Pane and tab whose agent sent it, as runpane reads them from its environment. Used only
   * to refuse (closing another tab's approval), never to grant; Pane's own clients leave it out.
   */
  caller?: { paneId?: string; panelId?: string };
}

export interface RemoteDaemonHeartbeatPayload {
  timestamp: string;
}

export interface RemoteDaemonEventEnvelope {
  channel: string;
  args: Array<JsonValue | object>;
  timestamp: string;
}

const remoteHeartbeatPayloadSchema: BoundarySchema<RemoteDaemonHeartbeatPayload> = boundary.object({
  timestamp: boundary.nonEmptyString,
});

const remoteDaemonEventEnvelopeSchema = boundary.object({
  channel: boundary.string,
  args: boundary.array(boundary.json),
  timestamp: boundary.string,
});

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This boundary validates external data with its named schema before use.
export function decodeRemoteHeartbeatPayload(value: unknown): RemoteDaemonHeartbeatPayload {
  return decodeBoundary(value, remoteHeartbeatPayloadSchema);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This boundary validates external data with its named schema before use.
export function decodeRemoteDaemonEventEnvelope(value: unknown): RemoteDaemonEventEnvelope {
  return decodeBoundary(value, remoteDaemonEventEnvelopeSchema);
}

/**
 * The Origin the native app sends on its WebSockets. React Native always sends an Origin on a
 * WebSocket and workspaces refuse browser origins, so the app names itself with a value no browser
 * can send: browsers send only "null" or scheme://host.
 */
export const NATIVE_APP_WEBSOCKET_ORIGIN = 'runpane-native-app';

export const DEFAULT_REMOTE_DAEMON_HOST_CONFIG: RemoteDaemonHostConfig = {
  enabled: false,
  listenHost: '127.0.0.1',
  listenPort: 42137,
  pairingRequired: true,
  allowInsecureHttpOnLoopback: true,
};

export function isLoopbackRemoteDaemonHost(host: string): boolean {
  const normalizedHost = host.trim().toLowerCase();
  return normalizedHost === '127.0.0.1' || normalizedHost === '::1' || normalizedHost === 'localhost';
}

export function getRemoteDaemonHostConfigValidationError(config: RemoteDaemonHostConfig): string | null {
  if (!config.enabled) {
    return null;
  }

  if (!isLoopbackRemoteDaemonHost(config.listenHost)) {
    return 'Remote daemon direct HTTP only supports loopback listen hosts; keep listenHost on 127.0.0.1, ::1, or localhost and expose it through an SSH tunnel, Tailscale/VPN, or a reverse proxy.';
  }

  if (!config.allowInsecureHttpOnLoopback) {
    return 'Remote daemon HTTP API loopback transport is disabled by config';
  }

  return null;
}

export function createDefaultRemoteDaemonConfig(): RemoteDaemonConfig {
  return {
      host: {
      config: { ...DEFAULT_REMOTE_DAEMON_HOST_CONFIG },
        clients: [],
        mobilePush: { registrations: [], attentionSequence: 0, panelStates: {} },
    },
    client: {
      computers: [],
      profiles: [],
      activeProfileId: null,
      mode: 'local',
    },
  };
}

export function createDefaultRemotePaneConnectionState(): RemotePaneConnectionState {
  return {
    mode: 'local',
    status: 'local',
    activeProfileId: null,
    activeProfileLabel: null,
    activeBaseUrl: null,
    lastError: null,
    lastSeenAt: null,
  };
}

export function createDefaultRemoteDaemonHostRuntimeState(): RemoteDaemonHostRuntimeState {
  return {
    enabled: false,
    status: 'inactive',
    listenHost: null,
    listenPort: null,
    lastError: null,
    connectedClients: [],
    executableHealth: createUnknownRemoteDaemonExecutableHealth(),
    tailnetNotice: null,
    updatedAt: '1970-01-01T00:00:00.000Z',
  };
}

export function createUnknownRemoteDaemonExecutableHealth(): RemoteDaemonExecutableHealth {
  return {
    processImage: {
      status: 'unknown',
      runtimePath: null,
      installedPath: null,
      evidence: 'Executable identity has not been checked yet.',
    },
    restart: {
      status: 'unknown',
      evidence: 'Remote daemon launcher readiness has not been checked yet.',
    },
    checkedAt: '1970-01-01T00:00:00.000Z',
  };
}

const remoteClientRecordSchema: BoundarySchema<RemoteDaemonClientRecord> = boundary.object({
  id: boundary.nonEmptyString,
  label: boundary.nonEmptyString,
  createdAt: boundary.nonEmptyString,
  tokenHash: boundary.nonEmptyString,
  lastUsedAt: boundary.optional(boundary.nonEmptyString),
  kind: boundary.optional(boundary.enumeration('glasses', 'computer')),
  access: boundary.optional(readOnlyMarkSchema),
  phoneId: boundary.optional(boundary.nonEmptyString),
  computerId: boundary.optional(boundary.nonEmptyString),
  linkedBy: boundary.optional(boundary.nonEmptyString),
  grantedBy: boundary.optional(boundary.nonEmptyString),
  mintedBy: boundary.optional(boundary.nonEmptyString),
  proof: boundary.optional(boundary.literal('key')),
  through: boundary.optional(boundary.array(boundary.nonEmptyString)),
});
const remoteTunnelSchema: BoundarySchema<NonNullable<PaneRemoteConnectionImportPayload['tunnel']>> = boundary.object({
  kind: boundary.enumeration('ssh', 'tailscale', 'manual'),
  command: boundary.optional(boundary.nonEmptyString),
  note: boundary.optional(boundary.nonEmptyString),
  selected: boundary.boolean,
  tailscaleIp: boundary.optional(boundary.nonEmptyString),
});
const remoteProfileFieldsSchema: BoundarySchema<RemotePaneConnectionProfile> = boundary.object({
  id: boundary.nonEmptyString,
  label: boundary.nonEmptyString,
  baseUrl: boundary.nonEmptyString,
  token: boundary.string,
  transport: boundary.literal('http+sse'),
  tunnel: boundary.optional(remoteTunnelSchema),
  tailnetMachine: boundary.optional(boundary.nonEmptyString),
  tailnetDomain: boundary.optional(boundary.nonEmptyString),
  isPersonal: boundary.optional(boundary.boolean),
  relay: boundary.optional(boundary.object({
    computerId: boundary.nonEmptyString,
    fingerprint: boundary.nonEmptyString,
    linkedBy: boundary.optional(boundary.nonEmptyString),
    sharedBy: boundary.optional(boundary.nonEmptyString),
  })),
});
/** Only a codeless profile may have no token; Tailscale identity stands in for it. */
const remoteProfileSchema: BoundarySchema<RemotePaneConnectionProfile> = {
  decode(cursor) {
    const profile = remoteProfileFieldsSchema.decode(cursor);
    if (!profile.token && !profile.tailnetMachine) {
      return cursor.child('token', profile.token).fail('expected a non-empty string');
    }
    if (profile.tailnetMachine && !profile.tailnetDomain) {
      return cursor.child('tailnetDomain', profile.tailnetDomain).fail('a codeless connection needs its tailnet');
    }
    return profile;
  },
};
const remoteImportSchema = boundary.object({
  v: boundary.literal(1),
  label: boundary.nonEmptyString,
  baseUrl: boundary.nonEmptyString,
  token: boundary.nonEmptyString,
  transport: boundary.literal('http+sse'),
  tunnel: boundary.optional(remoteTunnelSchema),
});

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This schema-backed type guard validates external records at their boundary.
export function isRemoteDaemonClientRecord(value: unknown): value is RemoteDaemonClientRecord {
  return matchesSchema(value, remoteClientRecordSchema);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This schema-backed type guard validates external records at their boundary.
export function isRemotePaneConnectionProfile(value: unknown): value is RemotePaneConnectionProfile {
  return matchesSchema(value, remoteProfileSchema);
}

export function encodePaneRemoteConnection(payload: PaneRemoteConnectionImportPayload): string {
  const normalizedPayload = normalizePaneRemoteConnectionImportPayload(payload);
  return `pane-remote://${base64UrlEncode(JSON.stringify(normalizedPayload))}`;
}

export function decodePaneRemoteConnection(input: string): PaneRemoteConnectionImportPayload {
  const trimmedInput = input.trim();
  if (!trimmedInput.startsWith('pane-remote://')) {
    throw new Error('Expected a pane-remote:// connection code');
  }

  const encodedPayload = trimmedInput.slice('pane-remote://'.length);
  if (encodedPayload.length === 0) {
    throw new Error('Remote connection code payload is empty');
  }

  let parsedPayload: JsonValue;
  try {
    parsedPayload = decodeBoundary(JSON.parse(base64UrlDecode(encodedPayload)), boundary.json);
  } catch (error) {
    throw new Error(`Remote connection code is not valid JSON: ${getErrorMessage(error)}`);
  }

  return normalizePaneRemoteConnectionImportPayload(parsedPayload);
}

export function remoteImportPayloadToProfile(
  payload: PaneRemoteConnectionImportPayload,
  profileId = createRemoteProfileId(),
): RemotePaneConnectionProfile {
  const normalizedPayload = normalizePaneRemoteConnectionImportPayload(payload);
  const profile: RemotePaneConnectionProfile = {
    id: profileId,
    label: normalizedPayload.label,
    baseUrl: normalizedPayload.baseUrl,
    token: normalizedPayload.token,
    transport: normalizedPayload.transport,
  };
  if (normalizedPayload.tunnel) {
    profile.tunnel = normalizedPayload.tunnel;
  }
  return profile;
}

export function normalizePaneRemoteConnectionImportPayload(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Connection imports are validated with the named import schema at this boundary.
  value: unknown,
): PaneRemoteConnectionImportPayload {
  const decoded = decodeBoundary(value, remoteImportSchema);
  const baseUrl = normalizeRemoteImportBaseUrl(decoded.baseUrl.trim());
  const tunnel = decoded.tunnel === undefined ? undefined : normalizeRemoteImportTunnel(decoded.tunnel);

  const payload: PaneRemoteConnectionImportPayload = {
    v: 1,
    label: decoded.label.trim(),
    baseUrl,
    token: decoded.token.trim(),
    transport: decoded.transport,
  };
  if (tunnel) {
    payload.tunnel = tunnel;
  }
  return payload;
}

const activeRemoteHostHintSchema = boundary.object({
  client: boundary.optional(boundary.object({
    mode: boundary.optional(boundary.string),
    activeProfileId: boundary.optional(boundary.nonEmptyString),
  })),
});

/**
 * Each config's answer. The sidebar's rows ask for it on every render and store change, tens of
 * thousands of times per Pane switch, and a config is replaced when it changes, never edited in place.
 */
const activeRemoteHostIds = new WeakMap<object, string | null>();

/**
 * Names the host whose runtime is active: a saved remote profile id, or null for
 * this computer. Per-host state keys off this on both sides of the IPC boundary.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This boundary normalizes external data with its named schema before use.
export function getActiveRemoteHostId(value: unknown): string | null {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Only an object can be a WeakMap key; the schemas below check what it holds.
  if (typeof value !== 'object' || value === null) return null;
  let id = activeRemoteHostIds.get(value);
  if (id === undefined) activeRemoteHostIds.set(value, id = readActiveRemoteHostId(value));
  return id;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This boundary normalizes external data with its named schema before use.
function readActiveRemoteHostId(value: unknown): string | null {
  // Fast path: local mode or missing activeProfileId always resolves to null without decoding host/push records.
  const hint = decodeOptionalBoundary(value, activeRemoteHostHintSchema);
  if (!hint?.client || hint.client.mode !== 'remote' || !hint.client.activeProfileId) {
    return null;
  }
  const { client } = normalizeRemoteDaemonConfig(value);
  return client.mode === 'remote' ? client.activeProfileId : null;
}

/** A saved config whose client entries have not been converted to computers yet. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Reads the raw saved config before it is normalized.
export function needsComputersConversion(value: unknown): boolean {
  const client = readJsonObject(readJsonObject(value)?.client);
  return client !== undefined && readJsonArray(client.profiles).length > 0 && !Array.isArray(client.computers);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This boundary validates external data with its named schema before use.
export function normalizeRemoteDaemonConfig(value: unknown): RemoteDaemonConfig {
  const defaults = createDefaultRemoteDaemonConfig();
  const config = readJsonObject(value);
  if (config === undefined) {
    return defaults;
  }

  const host = readJsonObject(config.host) ?? {};
  const hostConfig = readJsonObject(host.config) ?? {};
  const clients = readJsonArray(host.clients).flatMap((client) => {
    try {
      return [decodeBoundary(client, remoteClientRecordSchema)];
    } catch {
      return [];
    }
  });
  const access = normalizeRemoteDaemonHostAccess(host.access);
  const mobilePush = normalizeRemoteMobilePushSettings(host.mobilePush);

  const client = readJsonObject(config.client) ?? {};
  const profiles = readJsonArray(client.profiles).flatMap((profile) => {
    try {
      return [decodeBoundary(profile, remoteProfileSchema)];
    } catch {
      return [];
    }
  });

  // A config from before computers converts from its entries; the entries stay as they were.
  const converted = Array.isArray(client.computers)
    ? { computers: decodeComputers(client.computers), activeProfileId: readOptionalString(client.activeProfileId) ?? null }
    : convertProfiles(profiles, readOptionalString(client.activeProfileId) ?? null);
  const { computers } = converted;
  let { activeProfileId } = converted;
  if (activeProfileId && !computers.some((computer) => computer.id === activeProfileId)) {
    activeProfileId = null;
  }

  const hostSettings: RemoteDaemonHostSettings = {
    config: {
      enabled: readBoolean(hostConfig.enabled, defaults.host.config.enabled),
      listenHost: readString(hostConfig.listenHost, defaults.host.config.listenHost),
      listenPort: readPort(hostConfig.listenPort, defaults.host.config.listenPort),
      pairingRequired: readBoolean(hostConfig.pairingRequired, defaults.host.config.pairingRequired),
      allowInsecureHttpOnLoopback: readBoolean(
        hostConfig.allowInsecureHttpOnLoopback,
        defaults.host.config.allowInsecureHttpOnLoopback,
      ),
    },
    clients: [...clients],
    mobilePush,
  };
  if (access) {
    hostSettings.access = access;
  }
  const publicUrl = readOptionalString(host.publicUrl)?.trim();
  if (publicUrl) hostSettings.publicUrl = publicUrl;

  const normalized: RemoteDaemonConfig = {
    host: hostSettings,
    client: {
      computers,
      profiles: [...profiles],
      activeProfileId,
      mode: activeProfileId && client.mode === 'remote' ? 'remote' : 'local',
    },
  };
  const relay = readJsonObject(config.relay);
  if (relay) {
    const relaySettings: RemoteRelaySettings = { enabled: readBoolean(relay.enabled, false) };
    const relayAddress = readOptionalString(relay.relayAddress)?.trim();
    if (relayAddress) relaySettings.relayAddress = relayAddress;
    normalized.relay = relaySettings;
  }
  return normalized;
}

function normalizeRemoteMobilePushSettings(value: JsonValue | undefined): RemoteMobilePushSettings {
  const settings = readJsonObject(value) ?? {};
  const registrations = readJsonArray(settings.registrations).flatMap((registration) => {
    const raw = readJsonObject(registration);
    if (!raw) return [];
    const id = readOptionalString(raw.id);
    const clientId = readOptionalString(raw.clientId);
    const platform: RemoteMobilePlatform | undefined = raw.platform === 'ios' || raw.platform === 'android' ? raw.platform : undefined;
    const token = readOptionalString(raw.token);
    const installationId = readOptionalString(raw.installationId);
    const hostProfileId = readOptionalString(raw.hostProfileId);
    if (!id || !clientId || !platform || !token || !installationId || !hostProfileId || id.length > 200 || token.length > 8192) return [];
    const normalized: RemoteMobilePushRegistration = {
      id, clientId, platform, token, installationId,
      hostProfileId,
      needsInputEnabled: readBoolean(raw.needsInputEnabled, true),
      completedEnabled: readBoolean(raw.completedEnabled, true),
      createdAt: readOptionalString(raw.createdAt) ?? new Date(0).toISOString(),
      updatedAt: readOptionalString(raw.updatedAt) ?? new Date(0).toISOString(),
      recentEventIds: readJsonArray(raw.recentEventIds).flatMap(value => {
        const eventId = readOptionalString(value);
        return eventId ? [eventId] : [];
      }).slice(-64),
    };
    const revokedAt = readOptionalString(raw.revokedAt);
    if (revokedAt) normalized.revokedAt = revokedAt;
    if (raw.onlyWhenAway === false) normalized.onlyWhenAway = false;
    if (raw.notifyButtons === true) normalized.notifyButtons = true;
    if (raw.widgets === true) normalized.widgets = true;
    if (raw.apnsEnvironment === 'sandbox' || raw.apnsEnvironment === 'production') normalized.apnsEnvironment = raw.apnsEnvironment;
    const relayGrant = readOptionalString(raw.relayGrant);
    if (relayGrant) normalized.relayGrant = relayGrant;
    return [normalized];
  });
  const decodedAttentionSequence = decodeOptionalBoundary(settings.attentionSequence, boundary.number);
  const attentionSequence = decodedAttentionSequence !== undefined && Number.isSafeInteger(decodedAttentionSequence) && decodedAttentionSequence >= 0
    ? decodedAttentionSequence
    : 0;
  const panelStates = Object.fromEntries(Object.entries(readJsonObject(settings.panelStates) ?? {}).flatMap(([panelId, state]) => {
    const decoded = decodeOptionalBoundary(state, boundary.enumeration('blocked', 'working', 'idle', 'unknown'));
    return decoded ? [[panelId, decoded]] : [];
  }));
  const heldFinished = decodeOptionalBoundary(settings.heldFinished, boundary.record(boundary.string));
  return { registrations, attentionSequence, panelStates, ...(heldFinished && { heldFinished }) };
}

function normalizeRemoteDaemonHostAccess(value: JsonValue | undefined): RemoteDaemonHostAccess | undefined {
  const access = readJsonObject(value);
  if (access === undefined) {
    return undefined;
  }

  try {
    const baseUrl = normalizeRemoteImportBaseUrl(readRequiredString(access.baseUrl, 'Remote host access URL'));
    const tunnel = access.tunnel === undefined
      ? undefined
      : normalizeRemoteImportTunnel(access.tunnel);
    const updatedAt = readRequiredString(access.updatedAt, 'Remote host access timestamp');

    const normalizedAccess: RemoteDaemonHostAccess = {
      baseUrl,
      updatedAt,
    };
    if (tunnel) {
      normalizedAccess.tunnel = tunnel;
    }
    return normalizedAccess;
  } catch {
    return undefined;
  }
}

function normalizeRemoteImportTunnel(
  value: JsonValue | NonNullable<PaneRemoteConnectionImportPayload['tunnel']>,
): PaneRemoteConnectionImportPayload['tunnel'] {
  const decoded = decodeBoundary(value, remoteTunnelSchema);
  const tailscaleIp = decoded.tailscaleIp === undefined
    ? undefined
    : readRemoteTunnelIp(decoded.tailscaleIp);

  const tunnel: NonNullable<PaneRemoteConnectionImportPayload['tunnel']> = {
    kind: decoded.kind,
    selected: decoded.selected,
  };
  if (decoded.command) tunnel.command = decoded.command.trim();
  if (decoded.note) tunnel.note = decoded.note.trim();
  if (tailscaleIp) tunnel.tailscaleIp = tailscaleIp;
  return tunnel;
}

function readRemoteTunnelIp(value: JsonValue): string {
  const decoded = readOptionalString(value);
  if (decoded === undefined || !isRemoteTunnelIp(decoded)) {
    throw new Error('Remote tunnel Tailscale IP must be a valid IP address');
  }

  return decoded.trim();
}

function isRemoteTunnelIp(value: JsonValue): boolean {
  const decoded = readOptionalString(value);
  if (decoded === undefined) {
    return false;
  }

  const normalizedValue = decoded.trim();
  return isValidIpv4Address(normalizedValue) || isValidIpv6Address(normalizedValue);
}

function isValidIpv4Address(value: string): boolean {
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) {
      return false;
    }

    const numericPart = Number(part);
    return numericPart >= 0 && numericPart <= 255;
  });
}

function isValidIpv6Address(value: string): boolean {
  if (!value.includes(':')) {
    return false;
  }

  try {
    new URL(`http://[${value}]/`);
    return true;
  } catch {
    return false;
  }
}

function normalizeRemoteImportBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Remote base URL must be a valid URL');
  }

  if (url.username || url.password) {
    throw new Error('Remote base URL must not contain credentials');
  }

  if (url.search || url.hash) {
    throw new Error('Remote base URL must not contain query strings or fragments');
  }

  if (url.protocol === 'http:') {
    const normalizedHostname = url.hostname.replace(/^\[(.*)\]$/, '$1');
    if (!isLoopbackRemoteDaemonHost(normalizedHostname)) {
      throw new Error('HTTP remote base URLs must use a loopback host; use HTTPS for Tailscale or reverse-proxy endpoints');
    }
  } else if (url.protocol !== 'https:') {
    throw new Error('Remote base URL must use http or https');
  }

  return url.href.endsWith('/') ? url.href.slice(0, -1) : url.href;
}

function readRequiredString(value: JsonValue | undefined, fieldName: string): string {
  const decoded = readOptionalString(value);
  if (decoded === undefined) {
    throw new Error(`${fieldName} is required`);
  }

  return decoded.trim();
}

function readBoolean(value: JsonValue | undefined, fallback: boolean): boolean {
  return decodeOptionalBoundary(value, boundary.boolean) ?? fallback;
}

function readString(value: JsonValue | undefined, fallback: string): string {
  return readOptionalString(value) ?? fallback;
}

function readPort(value: JsonValue | undefined, fallback: number): number {
  const decoded = decodeOptionalBoundary(value, boundary.number);
  return decoded !== undefined && Number.isInteger(decoded) && decoded > 0 && decoded <= 65535
    ? decoded
    : fallback;
}

function readOptionalString(value: JsonValue | undefined): string | undefined {
  return decodeOptionalBoundary(value, boundary.nonEmptyString);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This boundary validates external data with its named schema before use.
function readJsonObject(value: unknown): JsonObject | undefined {
  return decodeOptionalBoundary(value, boundary.jsonObject);
}

function readJsonArray(value: JsonValue | undefined): JsonValue[] {
  return decodeOptionalBoundary(value, boundary.array(boundary.json)) ?? [];
}

function matchesSchema<Output>(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- The supplied schema establishes the input contract at this parsing boundary.
  value: unknown,
  schema: BoundarySchema<Output>,
): boolean {
  return decodeOptionalBoundary(value, schema) !== undefined;
}

export function base64UrlEncode(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function base64UrlDecode(input: string): string {
  const normalizedInput = input.replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (normalizedInput.length % 4)) % 4;
  const binary = atob(`${normalizedInput}${'='.repeat(paddingLength)}`);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return new TextDecoder().decode(bytes);
}

function createRemoteProfileId(): string {
  const generatedId = globalThis.crypto?.randomUUID?.();
  if (generatedId) return generatedId;

  return `remote-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getErrorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'Unknown error';
}
