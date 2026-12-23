import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import type { AppConfig } from '../types/config';
import { PaneError } from '../../../shared/paneError';
import { normalizeRemoteDaemonConfig, type RemoteDaemonClientRecord, type RemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { RUNPANE_CONTRACT } from '../../../shared/types/generatedRunpaneContract';
import { boundary, decodeOptionalBoundary, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import {
  GLASSES_COMMANDS,
  GLASSES_PAIRING_SECRET_PREFIX,
  GLASSES_TOKEN_PREFIX,
  type GlassesAccessState,
  type GlassesDevice,
  type GlassesPairingSecretResult,
} from '../../../shared/types/glasses';

/**
 * The Origins the Even Realities app's WebView sends for the Pane glasses app. Exact values only:
 * no wildcard, and never "null". Record the real value on a device before a release adds it here.
 * The Even app serves the glasses app from http://127.0.0.1 on a new port each launch, and a
 * loopback origin matches on any port (see `originKey`). A page on that address still needs a
 * glasses token or pairing secret. The owner adds more on one machine from
 * Settings › Remote Access › Phones and glasses (`workspaces.glassesOrigins`), and `PANE_GLASSES_ORIGINS` (comma separated) adds them for a dev run, such as the Even simulator's.
 */
const EVEN_APP_ORIGINS: readonly string[] = ['http://127.0.0.1'];
const ORIGINS_ENV = 'PANE_GLASSES_ORIGINS';
/** Hosts whose origins match on any port: the Even app serves the glasses app from http://127.0.0.1 on a port it picks each launch. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The commands a glasses token reaches. Everything else is refused before it runs. */
export const GLASSES_CHANNELS: ReadonlySet<string> = new Set([
  'sessions:get-all-with-projects',
  'orchestration-sessions:list',
  'orchestration-sessions:get',
  'panels:list',
  'runpane:panels:screen',
  'runpane:panels:output',
  'runpane:panels:submit',
  // One key per request (`glassesKeyInput`): enough to answer a terminal menu, nothing more.
  'runpane:panels:input',
  // Opening a stopped tab starts its saved agent or command, as opening it in Pane does; the caller picks no command or folder.
  'runpane:panels:resume',
  // Opening and leaving a Pane mark it viewed, as selecting it on desktop does.
  'sessions:mark-viewed',
  'voice:transcribe',
  'voice:finalize-streaming',
  'notify:remote-snapshot',
  'notify:remote-command',
  'runpane:workspace:state',
  // Without the pinned profiles and Start pinned default, which a phone's New Session reads (`glassesPaneCaller`).
  'remote:pwa-affordances',
  // Asks your other computers for pairing secrets for these same glasses: the device comes from the
  // token's own record and the computers from this computer's discovery, never from the request.
  GLASSES_COMMANDS.vouch,
  // A name and a purpose only (`glassesSessionInput`): the Session runs this computer's default agent.
  'orchestration-sessions:create',
]);

/** The events a glasses stream carries: Notify, agent status and list changes, never terminal bytes. */
export const GLASSES_EVENT_CHANNELS: ReadonlySet<string> = new Set([
  'notify:shared-changed',
  'panel:agentStatus',
  'panel:activityStatus',
  'panel:created',
  'panel:deleted',
  'session:created',
  'session:deleted',
  'session:updated',
  'sessions:loaded',
  'orchestration-sessions:changed',
]);


const PAIRING_SECRET_TTL_MS = 10 * 60_000;
const MAX_PENDING_SECRETS = 32;
const LAST_USED_WRITE_INTERVAL_MS = 60_000;
const FAILURE_WINDOW_MS = 10 * 60_000;
const FAILURES_BEFORE_LOCKOUT = 5;
const FIRST_LOCKOUT_MS = 60_000;
const MAX_LOCKOUT_MS = 60 * 60_000;
const MAX_DEVICE_NAME_LENGTH = 60;
export const MAX_TRACKED_SOURCES = 1_000;
const MAX_SOURCE_ADDRESS_LENGTH = 128;
const MAX_REFUSED_ORIGINS = 10;
/**
 * How often one pair of glasses may run each rate-limited command here. Each vouch mints at most
 * one secret per computer, so a looping app can't push out the 32 pending secrets a phone minted,
 * or pile up failed trades toward another computer's lockout. Each Session create starts an agent.
 */
const GLASSES_RATE_LIMITS = { vouch: 5 * 60_000, session: 30_000 } as const;
type GlassesRateLimitedAction = keyof typeof GLASSES_RATE_LIMITS;
const COUNTED_FAILURES: ReadonlySet<GlassesFailureReason> = new Set(['token', 'pairing-secret', 'identity', 'credential-in-url']);

export type GlassesFailureReason = 'token' | 'pairing-secret' | 'origin' | 'identity' | 'funnel' | 'credential-in-url' | 'channel' | 'key' | 'submit' | 'vouch' | 'session';

const { up, down, enter, escape, tab } = RUNPANE_CONTRACT.terminalKeys;
/** The keys the glasses may send, one per request: ↑ ↓ Enter Esc Tab, and a menu choice's number. */
const GLASSES_KEYS: ReadonlySet<string> = new Set([up, down, enter, escape, tab, '1', '2', '3', '4', '5', '6', '7', '8', '9']);
const keyRequestSchema = boundary.object({ panelId: boundary.nonEmptyString, input: boundary.string });

/**
 * The `runpane:panels:input` request the glasses may run: one panel and exactly one of
 * `GLASSES_KEYS`, sent as the user. Null for anything else, which is refused before it runs.
 */
export function glassesKeyInput(request: JsonValue | undefined): { panelId: string; input: string; source: 'user' } | null {
  const key = decodeOptionalBoundary(request, keyRequestSchema);
  return key && GLASSES_KEYS.has(key.input) ? { panelId: key.panelId, input: key.input, source: 'user' } : null;
}

const submitRequestSchema = boundary.object({ panelId: boundary.nonEmptyString, input: boundary.nonEmptyString });

/**
 * The `runpane:panels:submit` request the glasses may run: one panel and the text they dictated, sent
 * as the user. Every other field (attachments, file pointers, interrupts) is dropped. Null when malformed.
 */
export function glassesSubmitInput(request: JsonValue | undefined): { panelId: string; input: string; source: 'user' } | null {
  const submit = decodeOptionalBoundary(request, submitRequestSchema);
  return submit ? { panelId: submit.panelId, input: submit.input, source: 'user' } : null;
}

const MAX_SESSION_NAME_LENGTH = 120;
const MAX_SESSION_GOAL_LENGTH = 2_000;
const SESSION_FIELDS: ReadonlySet<string> = new Set(['name', 'goal']);
const sessionRequestSchema = boundary.object({ name: boundary.string, goal: boundary.optional(boundary.string) });
/** Control and format characters (zero-width, bidi overrides) and line or paragraph separators. */
const HIDDEN_NAME_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** Bidi embeddings, overrides and isolates, which can make a purpose read differently than it runs. */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/u;

/**
 * The `orchestration-sessions:create` request the glasses may run: a name and, optionally, a
 * purpose. Anything else (agent, launch command, resume, runtime, opening prompt, profile) is
 * refused, so the Session starts with this computer's default agent and command. Null when refused.
 */
export function glassesSessionInput(request: JsonValue | undefined): { name: string; goal?: string } | null {
  const fields = decodeOptionalBoundary(request, boundary.jsonObject);
  if (!fields || Object.keys(fields).some((key) => !SESSION_FIELDS.has(key))) return null;
  const input = decodeOptionalBoundary(fields, sessionRequestSchema);
  if (!input) return null;
  const name = input.name.normalize('NFKC');
  if (!name.trim() || name.length > MAX_SESSION_NAME_LENGTH || HIDDEN_NAME_CHARACTERS.test(name)) return null;
  if (input.goal === undefined) return { name };
  if (input.goal.length > MAX_SESSION_GOAL_LENGTH || BIDI_CONTROLS.test(input.goal)) return null;
  return { name, goal: input.goal };
}

/** The maker of glasses paired over the owner's own Tailscale login, when no paired device asked for the code. */
const GLASSES_PAIRED_BY_OWNER = 'owner';

/** A phone with full access here, paired itself or handed its access by a linked computer. */
function isFullPhone(client: RemoteDaemonClientRecord): boolean {
  return client.kind === undefined && client.access !== 'read';
}

/**
 * The config with `remoteDaemon` in place. Glasses it no longer has are marked revoked, as their own
 * Revoke does, so their unused codes end and no other computer adds them back.
 */
export function savingClients(current: Pick<AppConfig, 'remoteDaemon' | 'workspaces'>, remoteDaemon: RemoteDaemonConfig): Pick<AppConfig, 'remoteDaemon' | 'workspaces'> {
  const ids = new Set(remoteDaemon.host.clients.map((client) => client.id));
  const gone = normalizeRemoteDaemonConfig(current.remoteDaemon).host.clients
    .flatMap((client) => (client.kind === 'glasses' && client.phoneId !== undefined && !ids.has(client.id) ? [client.phoneId] : []));
  if (!gone.length) return { remoteDaemon };
  return { remoteDaemon, workspaces: { ...current.workspaces, glassesRevokedPhoneIds: [...new Set([...(current.workspaces?.glassesRevokedPhoneIds ?? []), ...gone])] } };
}

interface GlassesConfigStore {
  getConfig(): Pick<AppConfig, 'remoteDaemon' | 'workspaces'>;
  updateConfigWith(update: (current: AppConfig) => Partial<AppConfig>): Promise<object>;
}

interface PendingSecret {
  hash: Buffer;
  label: string;
  phoneId: string;
  expiresAt: number;
  /** Who asked for it: a client id, `GLASSES_PAIRED_BY_OWNER`, or undefined for another of your computers. */
  mintedBy: string | undefined;
  /** The linked computer that handed that client its access, when it did. */
  grantedBy: string | undefined;
  /** These glasses were revoked here already when it was made, so using it lifts that revoke and no later one. */
  afterRevoke: boolean;
}

interface SourceFailures {
  failures: number[];
  lockouts: number;
  lockedUntil: number;
  lastFailureAt: number;
}

interface GlassesAccessOptions {
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
}

/**
 * Per-device access for the Pane glasses app, on the workspace listener and the paired listener
 * phones reach through the relay. Device tokens and
 * single-use pairing secrets are 256-bit, stored only as SHA-256 hashes and compared in constant
 * time. Device records live in `remoteDaemon.host.clients` with `kind: 'glasses'`. Pending pairing
 * secrets and the failure counters live in memory and end with the process.
 */
export class GlassesAccess {
  private readonly pending: PendingSecret[] = [];
  private readonly sources = new Map<string, SourceFailures>();
  private lastSourcePruneAt = 0;
  private readonly lastUsedWrites = new Map<string, number>();
  private readonly lastClaims = new Map<string, number>();
  /** Phone ids revoked since Pane started, so a revoke holds before its config write lands. */
  private readonly revokedThisRun = new Set<string>();
  private readonly revokeListeners = new Set<(id: string) => void>();
  private readonly envOrigins: ReadonlySet<string>;
  private readonly refusedOrigins: { origin: string; at: string }[] = [];
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private funnelOn = false;

  constructor(private readonly config: GlassesConfigStore, options: GlassesAccessOptions = {}) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.warn(line));
    this.envOrigins = readEnvOrigins(options.env ?? process.env, this.log);
  }

  allowsOrigin(origin: string | undefined): boolean {
    if (origin === undefined || !isExactOrigin(origin)) return false;
    const key = originKey(origin);
    return [...EVEN_APP_ORIGINS, ...this.envOrigins, ...this.ownerOrigins()].some((allowed) => originKey(allowed) === key);
  }

  /**
   * Remembers a refused browser origin with its latest refusal, newest first, so the owner can
   * allow the Even app's from Settings. Logged once per origin.
   */
  noteRefusedOrigin(origin: string): void {
    // Only an origin that could ever be allowed is worth offering; "null" never is.
    if (!isExactOrigin(origin)) return;
    const index = this.refusedOrigins.findIndex((entry) => entry.origin === origin);
    if (index !== -1) this.refusedOrigins.splice(index, 1);
    this.refusedOrigins.unshift({ origin, at: new Date(this.now()).toISOString() });
    this.refusedOrigins.splice(MAX_REFUSED_ORIGINS);
    if (index === -1) this.log(`[Pane glasses] refused browser origin ${origin}; if this is the Even app, allow it in Settings › Remote Access › Phones and glasses`);
  }

  state(): GlassesAccessState {
    return {
      devices: this.list(),
      allowedOrigins: [
        ...EVEN_APP_ORIGINS.map((origin) => ({ origin, source: 'pane' as const })),
        ...[...this.envOrigins].map((origin) => ({ origin, source: 'environment' as const })),
        ...this.ownerOrigins().map((origin) => ({ origin, source: 'owner' as const })),
      ],
      refusedOrigins: this.refusedOrigins.filter((entry) => !this.allowsOrigin(entry.origin)),
    };
  }

  /** Adds or removes one exact origin the owner allows on this machine; a loopback origin is kept without its port. */
  async setOwnerOrigin(origin: string, allowed: boolean): Promise<GlassesAccessState> {
    if (!isExactOrigin(origin)) {
      throw new PaneError(
        'ERR_GLASSES_ORIGIN_INVALID',
        `"${origin}" is not an exact origin, so it was not allowed; glasses origins are never null or a wildcard.`,
        'Use the origin exactly as Settings lists it under "Refused", such as https://app.example.com.',
      );
    }
    await this.config.updateConfigWith((current) => {
      const key = originKey(origin);
      const others = (current.workspaces?.glassesOrigins ?? []).filter((value) => !isExactOrigin(value) || originKey(value) !== key);
      return { workspaces: { ...current.workspaces, glassesOrigins: allowed ? [...others, key] : others } };
    });
    return this.state();
  }

  /** Set from `tailscale serve status` on each workspace sync. */
  setFunnelOn(on: boolean): void {
    this.funnelOn = on;
  }

  isFunnelOn(): boolean {
    return this.funnelOn;
  }

  /**
   * A single-use secret the glasses trade once, within 10 minutes, for their device token.
   * `unlessRevoked` refuses glasses revoked here: another computer vouching for them sets it, so
   * only a pairing from the phone undoes a revoke. `by`: the paired device that asks, or the owner (this
   * computer, or the owner's own login), whose glasses go with the phone `phoneId` names if it paired with this
   * computer itself, and otherwise stay the owner's.
   * Glasses from a code no one is named for go with no device and join no other computer.
   */
  createPairingSecret(deviceName: string, phoneId: string, options: { unlessRevoked?: boolean; by?: { clientId: string } | 'owner' } = {}): GlassesPairingSecretResult {
    const label = cleanDeviceName(deviceName);
    const afterRevoke = this.revokedPhoneIds().includes(phoneId);
    if (options.unlessRevoked && afterRevoke) {
      throw new PaneError(
        'ERR_GLASSES_REVOKED_HERE',
        'These glasses were revoked on this computer, so it made no pairing secret for them.',
        'Pair the glasses again from the Pane phone app: Settings › Glasses › Pair glasses.',
      );
    }
    const now = this.now();
    this.prunePending(now);
    if (this.pending.length >= MAX_PENDING_SECRETS) this.pending.shift();
    const secret = `${GLASSES_PAIRING_SECRET_PREFIX}${randomBytes(32).toString('base64url')}`;
    const expiresAt = now + PAIRING_SECRET_TTL_MS;
    // Only a phone paired with this computer itself: a record a linked computer gave could be unlinked with it.
    const phone = this.clients().find((client) => isFullPhone(client) && client.phoneId === phoneId && client.grantedBy === undefined);
    const { by } = options;
    const mintedBy = by === 'owner' ? phone?.id ?? GLASSES_PAIRED_BY_OWNER : by?.clientId;
    const grantedBy = by === 'owner' || by === undefined ? undefined : this.clients().find((client) => client.id === by.clientId)?.grantedBy;
    this.pending.push({ hash: sha256(secret), label, phoneId, expiresAt, mintedBy, grantedBy, afterRevoke });
    return { secret, expiresAt: new Date(expiresAt).toISOString() };
  }

  /**
   * Trades a pairing secret for a new device token. The secret is consumed. An earlier token
   * paired from the same phone is revoked, so pairing again replaces it, and a revoke of that
   * phone's glasses here is lifted. Null too when the device that asked for the secret, or the
   * glasses, were removed meanwhile.
   */
  async pair(secret: string): Promise<{ token: string; device: GlassesDevice } | null> {
    const now = this.now();
    this.prunePending(now);
    const presented = sha256(secret);
    const index = this.pending.findIndex((candidate) => timingSafeEqual(candidate.hash, presented));
    if (index === -1) return null;
    const [{ label, phoneId, mintedBy, grantedBy, afterRevoke }] = this.pending.splice(index, 1);
    const token = `${GLASSES_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const record: RemoteDaemonClientRecord = {
      id: `glasses-${randomUUID()}`,
      label,
      createdAt: new Date(now).toISOString(),
      tokenHash: tokenHash(token).toString('hex'),
      kind: 'glasses',
      phoneId,
    };
    if (mintedBy !== undefined) record.mintedBy = mintedBy;
    if (grantedBy !== undefined) record.grantedBy = grantedBy;
    const heldRevoke = this.revokedThisRun.delete(phoneId);
    let replaced: string[] = [];
    let refused = false;
    await this.write((clients, revoked) => {
      const makerGone = mintedBy !== undefined && mintedBy !== GLASSES_PAIRED_BY_OWNER && !clients.some((client) => client.id === mintedBy);
      refused = makerGone || (!afterRevoke && revoked.includes(phoneId));
      if (refused) return { clients, revoked };
      replaced = clients.filter((client) => client.kind === 'glasses' && client.phoneId === phoneId).map((client) => client.id);
      return { clients: [...clients.filter((client) => !replaced.includes(client.id)), record], revoked: revoked.filter((id) => id !== phoneId) };
    });
    if (refused) {
      if (heldRevoke) this.revokedThisRun.add(phoneId);
      return null;
    }
    for (const id of replaced) this.emitRevoked(id);
    return { token, device: toDevice(record) };
  }

  /** The device a token belongs to, or null. */
  verifyToken(token: string): RemoteDaemonClientRecord | null {
    const presented = tokenHash(token);
    let match: RemoteDaemonClientRecord | null = null;
    // Compare against every record so the time taken doesn't depend on which one matches.
    for (const client of this.records()) {
      const stored = Buffer.from(client.tokenHash, 'hex');
      if (stored.length === presented.length && timingSafeEqual(stored, presented)) match = client;
    }
    return match;
  }

  isCurrent(id: string, tokenHash: string): boolean {
    return this.records().some((client) => client.id === id && client.tokenHash === tokenHash);
  }

  /** The stored record of one pair of glasses, or null. */
  device(id: string): RemoteDaemonClientRecord | null {
    return this.records().find((client) => client.id === id) ?? null;
  }

  /**
   * Whether these glasses may be added to the owner's other computers: paired with the token of a phone that paired
   * with this computer itself, or over the owner's own Tailscale login. Any other maker could make glasses up.
   */
  mayJoinOthers(id: string): boolean {
    const record = this.device(id);
    if (!record?.phoneId || record.grantedBy !== undefined) return false;
    return record.mintedBy === GLASSES_PAIRED_BY_OWNER || this.clients().some((client) => client.id === record.mintedBy && isFullPhone(client));
  }

  list(): GlassesDevice[] {
    return this.records().map(toDevice);
  }

  /** Phone ids whose glasses were revoked here and not paired again since. */
  revokedPhoneIds(): string[] {
    return [...new Set([...(this.config.getConfig().workspaces?.glassesRevokedPhoneIds ?? []), ...this.revokedThisRun])];
  }

  /**
   * Removes the glasses and remembers their phone id, so no other computer can vouch them back
   * onto this one. Their pending pairing secrets end too. Pairing from the phone lifts the revoke.
   */
  async revoke(id: string): Promise<boolean> {
    const record = this.device(id);
    if (!record) return false;
    const { phoneId } = record;
    if (phoneId) {
      // Held in memory first: a vouched mint while the config write is queued is still refused.
      this.revokedThisRun.add(phoneId);
      for (let index = this.pending.length - 1; index >= 0; index -= 1) {
        if (this.pending[index].phoneId === phoneId) this.pending.splice(index, 1);
      }
    }
    await this.write((clients, revoked) => ({
      clients: clients.filter((client) => client.id !== id),
      revoked: phoneId && !revoked.includes(phoneId) ? [...revoked, phoneId] : revoked,
    }));
    this.emitRevoked(id);
    return true;
  }

  /** Claims one run of `action` for this device; returns 0, or the milliseconds until it may run again. */
  claim(action: GlassesRateLimitedAction, id: string): number {
    const now = this.now();
    const key = `${action}:${id}`;
    const wait = (this.lastClaims.get(key) ?? -Infinity) + GLASSES_RATE_LIMITS[action] - now;
    if (wait > 0) return wait;
    this.lastClaims.set(key, now);
    return 0;
  }

  onRevoked(listener: (id: string) => void): () => void {
    this.revokeListeners.add(listener);
    return () => this.revokeListeners.delete(listener);
  }

  /** Records a use, writing it to config at most once a minute per device. */
  touch(id: string): void {
    const now = this.now();
    if (now - (this.lastUsedWrites.get(id) ?? 0) < LAST_USED_WRITE_INTERVAL_MS) return;
    this.lastUsedWrites.set(id, now);
    const lastUsedAt = new Date(now).toISOString();
    void this.write((clients) => ({ clients: clients.map((client) => (client.id === id ? { ...client, lastUsedAt } : client)) }))
      .catch((error) => this.log(`[Pane devices] could not save when a device was last used: ${error instanceof Error ? error.message : String(error)}`));
  }

  /** Milliseconds left on this source's lockout, or 0. */
  lockedFor(source: string): number {
    const state = this.sources.get(source);
    return state ? Math.max(0, state.lockedUntil - this.now()) : 0;
  }

  /** Number of failure sources currently tracked in memory (bounded by MAX_TRACKED_SOURCES). */
  trackedSourceCount(): number {
    return this.sources.size;
  }

  /** Logs a refused glasses request. Never logs a credential. */
  logRefusal(source: string, reason: GlassesFailureReason, detail?: string): void {
    this.log(`[Pane glasses] refused ${reason} from ${source} at ${new Date(this.now()).toISOString()}${detail ? ` (${detail})` : ''}`);
  }

  /** Logs a refused glasses request and counts it toward the source's lockout. */
  recordFailure(source: string, reason: GlassesFailureReason, detail?: string): void {
    const now = this.now();
    this.logRefusal(source, reason, detail);
    // Only guesses at a credential count. A command outside the scope is a bug or an old app,
    // and any web page on the owner's phone can send a wrong origin or reach a Funnel, so
    // counting those would let a page lock the real glasses out.
    if (!COUNTED_FAILURES.has(reason)) return;
    let state = this.sources.get(source);
    if (state && now - state.lastFailureAt > MAX_LOCKOUT_MS && state.lockedUntil <= now) {
      this.sources.delete(source);
      state = undefined;
    }
    if (!state) {
      if (this.sources.size >= MAX_TRACKED_SOURCES) {
        if (now - this.lastSourcePruneAt >= 1_000) {
          this.pruneSources(now);
          this.lastSourcePruneAt = now;
        }
        // Hard LRU cap so a flood of unique sources cannot grow memory or CPU unboundedly.
        for (const oldest of this.sources.keys()) {
          if (this.sources.size < MAX_TRACKED_SOURCES) break;
          this.sources.delete(oldest);
        }
      }
      state = { failures: [], lockouts: 0, lockedUntil: 0, lastFailureAt: now };
    } else {
      // Re-insert so the map stays ordered from least to most recently failed.
      this.sources.delete(source);
    }
    this.sources.set(source, state);
    state.lastFailureAt = now;
    state.failures = [...state.failures.filter((at) => now - at < FAILURE_WINDOW_MS), now];
    if (state.failures.length >= FAILURES_BEFORE_LOCKOUT) {
      const duration = Math.min(FIRST_LOCKOUT_MS * 2 ** state.lockouts, MAX_LOCKOUT_MS);
      state.lockouts += 1;
      state.lockedUntil = now + duration;
      state.failures = [];
      this.log(`[Pane glasses] locked out ${source} for ${Math.round(duration / 1000)} s after ${FAILURES_BEFORE_LOCKOUT} refused requests`);
    }
  }

  private ownerOrigins(): string[] {
    return [...new Set((this.config.getConfig().workspaces?.glassesOrigins ?? []).filter(isExactOrigin).map(originKey))];
  }

  private clients(): RemoteDaemonClientRecord[] {
    return normalizeRemoteDaemonConfig(this.config.getConfig().remoteDaemon).host.clients;
  }

  private records(): RemoteDaemonClientRecord[] {
    return this.clients().filter((client) => client.kind === 'glasses');
  }

  /** Changes the device records and, in the same config write, the revoked phone ids. */
  private async write(
    update: (clients: RemoteDaemonClientRecord[], revoked: string[]) => { clients: RemoteDaemonClientRecord[]; revoked?: string[] },
  ): Promise<void> {
    await this.config.updateConfigWith((current) => {
      const remoteDaemon = normalizeRemoteDaemonConfig(current.remoteDaemon);
      const { clients, revoked } = update(remoteDaemon.host.clients, current.workspaces?.glassesRevokedPhoneIds ?? []);
      const next: Partial<AppConfig> = { remoteDaemon: { ...remoteDaemon, host: { ...remoteDaemon.host, clients } } };
      if (revoked) next.workspaces = { ...current.workspaces, glassesRevokedPhoneIds: revoked };
      return next;
    });
  }

  private emitRevoked(id: string): void {
    for (const listener of this.revokeListeners) listener(id);
  }

  private prunePending(now: number): void {
    for (let index = this.pending.length - 1; index >= 0; index -= 1) {
      if (this.pending[index].expiresAt <= now) this.pending.splice(index, 1);
    }
  }

  private pruneSources(now: number): void {
    for (const [source, state] of this.sources) {
      if (state.lockedUntil <= now && now - state.lastFailureAt > FAILURE_WINDOW_MS) this.sources.delete(source);
    }
  }
}

/** Who a refused request came from: the Tailscale login and rightmost tailnet address Serve appended. */
export function glassesSource(login: string | null, forwardedFor: string | null, socketAddress: string | undefined): string {
  const who = login?.trim().toLowerCase() || 'no-login';
  // Tailscale Serve appends the real tailnet peer IP on the right; the leftmost entry is caller-controlled.
  const forwarded = forwardedFor
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .at(-1);
  const address = (forwarded || socketAddress?.trim() || 'unknown').slice(0, MAX_SOURCE_ADDRESS_LENGTH);
  return `${who}@${address}`;
}

function readEnvOrigins(env: NodeJS.ProcessEnv, log: (line: string) => void): ReadonlySet<string> {
  const origins = new Set<string>();
  for (const value of (env[ORIGINS_ENV] ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)) {
    if (isExactOrigin(value)) origins.add(value);
    else log(`[Pane glasses] ignored ${ORIGINS_ENV} entry "${value}": use an exact origin such as https://app.example.com, never null or a wildcard`);
  }
  return origins;
}

function isExactOrigin(value: string): boolean {
  if (value === 'null' || value.includes('*')) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  } catch {
    return false;
  }
}

/** What an allow matches on: the origin itself, or scheme and host alone for a loopback host. */
function originKey(origin: string): string {
  const url = new URL(origin);
  return LOOPBACK_HOSTS.has(url.hostname) ? `${url.protocol}//${url.hostname}` : origin;
}

function cleanDeviceName(name: string): string {
  // Control characters would let a name forge log lines or break layouts on other screens.
  const cleaned = name.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_DEVICE_NAME_LENGTH);
  if (!cleaned) {
    throw new PaneError(
      'ERR_GLASSES_DEVICE_NAME_REQUIRED',
      'Pairing glasses needs a device name, so this computer can list and revoke them; nothing was created.',
      'Send a device name such as "Even G2 · iPhone".',
    );
  }
  return cleaned;
}

/**
 * A glasses token's stored hash, in its own domain: a Pane that predates glasses keeps these
 * records as paired clients, and a plain SHA-256 would let the token in there with full access.
 */
function tokenHash(token: string): Buffer {
  return sha256(`pane-glasses-v1\0${token}`);
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function toDevice(record: RemoteDaemonClientRecord): GlassesDevice {
  const device: GlassesDevice = { id: record.id, label: record.label, createdAt: record.createdAt };
  if (record.phoneId) device.phoneId = record.phoneId;
  if (record.lastUsedAt) device.lastUsedAt = record.lastUsedAt;
  return device;
}
