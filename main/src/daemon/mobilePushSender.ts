import { RelayRequestError, type RelayAlert, type RelayAlertPayload, type RelayGrantRequest } from './relay/relayAgent';
import { createHash, createPrivateKey, createSign, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { connect as connectHttp2 } from 'http2';
import { boundary, decodeBoundary, decodeOptionalBoundary, type JsonObject } from '../../../shared/validation/boundaryDecoder';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import {
  createDefaultRemoteDaemonConfig,
  normalizeRemoteDaemonConfig,
  type RemoteDaemonConfig,
  type RemoteMobilePlatform,
  type RemoteMobilePushRegistration,
  type RemoteMobilePushStatus,
} from '../../../shared/types/remoteDaemon';
import type { ApnsCredentialConfig } from '../../../shared/types/sharedCredentials';
import type { NotifyItem } from '../../../shared/types/notify';
import { isProgramStatusReason } from '../../../shared/utils/agentStatus';
import { compactText } from '../../../shared/approvalCompact';
import type { PersonPresence } from './personPresence';

interface MobilePushConfigManager {
  getConfig(): { remoteDaemon?: RemoteDaemonConfig; apns?: ApnsCredentialConfig };
  updateConfigWith(update: (current: { remoteDaemon?: RemoteDaemonConfig }) => { remoteDaemon: RemoteDaemonConfig }): Promise<{ remoteDaemon?: RemoteDaemonConfig }>;
}

export interface MobilePushRegistrationRequest {
  platform: RemoteMobilePlatform;
  token: string;
  installationId: string;
  hostProfileId: string;
  needsInputEnabled?: boolean;
  completedEnabled?: boolean;
  onlyWhenAway?: boolean;
  /** The app build draws Notify's answer buttons itself from a data-only Android message. */
  notifyButtons?: boolean;
  /** The phone has a Pane widget placed, or Pane on its Apple Watch. Sent on every registration, so the nudges stop when the phone registers again (it does when Pane is next opened) after its last widget is removed. */
  widgets?: boolean;
}

interface ProviderResponse { status: number; body: string; }
export interface MobilePushTransport {
  /** `background`: a silent update the app handles (a Notify clear), at low priority and with no alert. */
  apns(request: { token: string; jwt: string; topic: string; collapseId: string; payload: JsonObject; pushType?: 'alert' | 'background'; environment: ApnsEnvironment }): Promise<ProviderResponse>;
  fcm(request: { token: string; accessToken: string; projectId: string; payload: JsonObject }): Promise<ProviderResponse>;
}
interface FcmServiceAccountKey { project_id: string; client_email: string; private_key: string; token_uri?: string; }
interface GcloudUserCredentials { client_id: string; client_secret: string; refresh_token: string; }
/** A service-account key file, or keyless impersonation of a sender account through the operator's gcloud login. */
type FcmCredentials =
  | { kind: 'key'; projectId: string; key: FcmServiceAccountKey }
  | { kind: 'impersonation'; projectId: string; serviceAccount: string; user: GcloudUserCredentials };
type ApnsCredentials = ApnsCredentialConfig;
type ApnsEnvironment = ApnsCredentialConfig['environment'];
class ProviderDeliveryError extends Error {
  constructor(readonly status: number, readonly body: string, message: string) { super(message); }
}
/** The relay no longer accepts this registration's grant: the phone confirms again when it next registers. */
class UnboundGrantError extends ProviderDeliveryError {}
/** The relay refused an alert's fields (`bad-request`): an older relay that doesn't know one of them. */
class RelayBadRequestError extends ProviderDeliveryError {}

const MAX_RECENT_EVENTS = 64;
/** A relay grant after this computer's id: `.<issue day since the Unix epoch>.<signature>`. */
const GRANT_AFTER_ID = /^\.(\d{1,7})\.[A-Za-z0-9_-]{1,64}$/;
/** The relay accepts a grant for 30 days; past half that, the computer asks for a fresh one. */
const GRANT_RENEW_AFTER_DAYS = 15;
/**
 * The phone registers on every connect, so a registration that needs a grant asks again only 20 to
 * 30 minutes after it last asked: two computers waiting on one phone send it at most six silent
 * pushes an hour, and the jitter keeps them from asking together.
 */
const GRANT_RETRY_MS = 20 * 60_000;
const GRANT_RETRY_JITTER_MS = 10 * 60_000;
/** Phones one owner login keeps registered on a host; registering one more drops the oldest. */
const MAX_OWNER_REGISTRATIONS = 10;
/**
 * How long an agent must stay idle after visible work before the phone hears
 * it finished. Measured on Claude Code 2.1.289: the longest idle inside one
 * turn was 3.5 s, on top of the monitor's 10 s settle.
 */
export const STABLE_IDLE_MS = 10_000;
/** A program reporting its own blocked state (OSC 7501) alerts a phone at most once per this long per tab. */
export const PROGRAM_ALERT_COOLDOWN_MS = 60_000;
/**
 * A phone with a Pane widget is woken silently at most once per this long, so its widgets follow
 * this computer's agents without the app open. Apple asks for no more than two or three
 * background pushes an hour and drops the excess. An alert wakes the app too and counts as one.
 */
export const WIDGET_NUDGE_MS = 20 * 60_000;
/**
 * A finished tab still on a screen this long after its finish was seen: being active then means a key
 * or the mouse was used since (30 seconds, plus how long another computer's report lasts).
 */
export const SEEN_ON_SCREEN_MS = 55_000;
/** When held alerts that could not be sent are tried again, while the person is still away. */
export const HELD_RETRY_MS = [30_000, 60_000, 120_000];
/** How many of the held alerts the one alert for them names. */
const HELD_ALERT_LINES = 3;
const PROVIDER_TIMEOUT_MS = 15_000;
/** Apple refuses a key that signs new tokens more than once per 20 minutes, and any token over an hour old. */
const APNS_JWT_TTL_MS = 50 * 60_000;
const senderByConfigManager = new WeakMap<MobilePushConfigManager, MobilePushSender>();

type AttentionKind = 'needs-input' | 'completed';

/** iPhone notification categories the Pane app registers for Notify's answer buttons. */
const NOTIFY_CATEGORIES = { approve: 'pane.notify.approve', ask: 'pane.notify.ask', options: 'pane.notify.options' } as const;
/** Android shows at most three action buttons; an options question with more gets none. */
const NOTIFY_MAX_CHOICE_BUTTONS = 3;

/** A Notify alert's buttons: the iPhone category, plus the button words for an options question. */
interface NotifyAlertButtons {
  category?: string;
  choices?: string[];
}

/** What a Notify alert reads (S-6): the headline, who asked on the line beneath, then the subhead. */
interface NotifyAlertText {
  title: string;
  /** Who asked: the iPhone's subtitle line; Android builds that know it draw it in the header. */
  subtitle: string;
  /** The subhead, then the Open label when the alert has no buttons; empty when there is neither. */
  body: string;
}

/** The name a Pane's alert is titled with, and the Pane whose alerts it stacks under. */
export interface MobileAlertSubject {
  title: string;
  groupPaneId: string;
}

export interface MobilePushSenderOptions {
  resolveSubject?: (paneId: string) => MobileAlertSubject;
  /** Whether the person is at one of their devices. Without it, every alert goes at once. */
  presence?: Pick<PersonPresence, 'isActive' | 'onAway'>;
  /** Whether a tab still exists in a Pane that isn't archived. */
  tabAlive?: (paneId: string, panelId: string) => boolean;
  /** Whether a tab is open on someone's screen now. */
  tabOnScreen?: (panelId: string) => boolean;
}

/** A Notify question that started or stopped waiting. */
export interface QuestionEvent {
  item: NotifyItem;
  open: boolean;
  /** The question as it is now; undefined once it no longer needs the person. */
  current?: () => NotifyItem | undefined;
  /** Its alert went out, or there is no phone to send it to. */
  sent?: () => void;
}

/** An alert waiting for the person to go away, and the phones that already have it (their switch is off). */
type HeldAlert = { done: Set<string> } & (
  | { kind: 'question'; question: QuestionEvent }
  | { kind: AttentionKind; event: PanelAgentStatusEvent; since: number }
);

/** An alert's words and where a tap on it goes. */
interface PlainAlert { routing: JsonObject; title: string; body: string; collapseId: string; threadId: string; }

/**
 * Host-owned sender. Its credentials are read only from operator environment
 * variables, never from a pairing payload, remote config, or the mobile app.
 */
export class MobilePushSender {
  private mutationQueue: Promise<void> = Promise.resolve();
  /** Panels whose agent visibly worked and has not been reported finished yet. */
  private readonly unreportedWork = new Set<string>();
  /** Panels a person sent a prompt to whose turn has not been reported finished yet. */
  private readonly armed = new Set<string>();
  private readonly finishTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Tabs whose program alerted from its own report within the cooldown. */
  private readonly programAlertCooldown = new Set<string>();
  /** Each Notify question's waits so far, and whether it waits now: Undo makes it wait, and alert, again. */
  private readonly questionRounds = new Map<string, { round: number; open: boolean }>();
  /** The relay refused an alert's "who asked" line once (an older relay): later alerts go without it until Pane restarts. */
  private relayRefusesSubtitle = false;
  /** The APNs token in use, and the credentials it was signed with. */
  private apnsJwt: { value: string; signedAt: number; credentials: string } | null = null;
  /** When each registration may next ask the relay for a grant, by `<registration id> <token>`. */
  private readonly grantRetryAt = new Map<string, number>();
  /** When each phone was last woken (a silent push was tried, or an alert reached it), by registration id. */
  private readonly nudgedAt = new Map<string, number>();
  /** Phones a change is waiting for: nothing has woken them since it happened. Only these are ever sent a silent push. */
  private readonly nudgeWaiting = new Set<string>();
  /** Fires when the first waiting phone's quiet time ends. */
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  private nudgeSequence = 0;
  /** Alerts held while the person is active, oldest first, by `notify:<question id>` or `tab:<panel id>`. */
  private readonly held = new Map<string, HeldAlert>();
  private heldRetry: ReturnType<typeof setTimeout> | undefined;
  /** Tabs' own prompts that wait as questions, by question id: such an alert, with buttons, stands for "is blocked". */
  private readonly prompts = new Map<string, QuestionEvent>();

  constructor(
    private readonly configManager: MobilePushConfigManager,
    private readonly transport: MobilePushTransport = createProviderTransport(),
    private readonly options: MobilePushSenderOptions = {},
  ) {
    if (!options.presence) return;
    // Approvals and blocked tabs come back by themselves after a restart; a finished turn is only known from here.
    for (const [panelId, sessionId] of Object.entries(this.config().host.mobilePush.heldFinished ?? {})) {
      this.held.set(tabKey(panelId), { kind: 'completed', event: { sessionId, panelId, state: 'idle', reason: null }, since: Date.now(), done: new Set() });
    }
    options.presence.onAway(() => this.startSendingHeld(0));
  }

  getStatus(clientId: string, platform: RemoteMobilePlatform, installationId: string): RemoteMobilePushStatus {
    const registration = this.config().host.mobilePush.registrations.find(item => (
      item.clientId === clientId && item.platform === platform && item.installationId === installationId && !item.revokedAt
    ));
    const status: RemoteMobilePushStatus = { platform, registration: registration ? 'registered' : 'not-registered', ...providerReadiness(platform, this.configManager.getConfig().apns) };
    if (registration) {
      status.needsInputEnabled = registration.needsInputEnabled;
      status.completedEnabled = registration.completedEnabled;
      status.onlyWhenAway = registration.onlyWhenAway !== false;
      // Alerts through the relay wait for the phone to hand back its grant (relay/PROTOCOL.md, Alerts).
      if (!registration.relayGrant && relayFor(platform, this.configManager.getConfig().apns)) {
        status.code = 'PUSH_AWAITING_PHONE';
        status.message = 'Waiting for this phone to confirm this computer. Open Pane on this phone while it is connected.';
      }
    }
    return status;
  }

  async register(clientId: string, request: MobilePushRegistrationRequest): Promise<RemoteMobilePushStatus> {
    return this.mutate(() => this.registerUnsafe(clientId, request));
  }
  private async registerUnsafe(clientId: string, request: MobilePushRegistrationRequest): Promise<RemoteMobilePushStatus> {
    if (!isSafeIdentifier(request.installationId) || !isSafeProfileId(request.hostProfileId) || !isSafeToken(request.token)) {
      throw new Error('Invalid mobile notification registration');
    }
    const readiness = providerReadiness(request.platform, this.configManager.getConfig().apns);
    if (readiness.provider !== 'ready') return { platform: request.platform, registration: 'not-registered', ...readiness };
    const config = this.config();
    const now = new Date().toISOString();
    const matchesInstallation = (existing: RemoteMobilePushRegistration) => (
      existing.clientId === clientId && existing.platform === request.platform && existing.installationId === request.installationId
    );
    const previous = config.host.mobilePush.registrations.find(existing => matchesInstallation(existing) && !existing.revokedAt);
    const registrations = config.host.mobilePush.registrations.filter(existing => (
      !matchesInstallation(existing)
    ));
    const registration: RemoteMobilePushRegistration = {
      id: previous?.id ?? randomUUID(), clientId, platform: request.platform, token: request.token, installationId: request.installationId,
      hostProfileId: request.hostProfileId, needsInputEnabled: request.needsInputEnabled ?? previous?.needsInputEnabled ?? true,
      completedEnabled: request.completedEnabled ?? previous?.completedEnabled ?? true,
      createdAt: previous?.createdAt ?? now, updatedAt: now, recentEventIds: previous?.recentEventIds ?? [],
    };
    if ((request.onlyWhenAway ?? previous?.onlyWhenAway) === false) registration.onlyWhenAway = false;
    if (request.notifyButtons) registration.notifyButtons = true;
    if (request.widgets) registration.widgets = true;
    if (previous?.apnsEnvironment) registration.apnsEnvironment = previous.apnsEnvironment;
    if (previous?.relayGrant && previous.token === request.token) registration.relayGrant = previous.relayGrant;
    registrations.push(registration);
    await this.save(configWithRegistrations(config, withinOwnerLimit(registrations, clientId)));
    this.askForGrant(registration);
    return this.getStatus(clientId, request.platform, request.installationId);
  }

  /**
   * Keeps the grant the phone received from the relay for this computer and its token. A grant
   * naming another computer is refused: that computer asked the relay, not this one.
   */
  async confirmGrant(clientId: string, request: { platform: RemoteMobilePlatform; installationId: string; grant: string }): Promise<{ ok: boolean }> {
    return this.mutate(async () => {
      const id = relayPush?.id();
      if (!id || !request.grant.startsWith(id) || !GRANT_AFTER_ID.test(request.grant.slice(id.length))) return { ok: false };
      const config = this.config();
      const live = config.host.mobilePush.registrations.find(item => (
        item.clientId === clientId && item.platform === request.platform && item.installationId === request.installationId && !item.revokedAt
      ));
      if (!live) return { ok: false };
      await this.save(configWithRegistrations(config, config.host.mobilePush.registrations.map(item => (
        item.id === live.id ? { ...item, relayGrant: request.grant } : item
      ))));
      return { ok: true };
    });
  }

  async updateControls(
    clientId: string,
    platform: RemoteMobilePlatform,
    installationId: string,
    controls: { needsInputEnabled?: boolean; completedEnabled?: boolean },
  ): Promise<RemoteMobilePushStatus> {
    return this.mutate(() => this.updateControlsUnsafe(clientId, platform, installationId, controls));
  }
  private async updateControlsUnsafe(
    clientId: string, platform: RemoteMobilePlatform, installationId: string,
    controls: { needsInputEnabled?: boolean; completedEnabled?: boolean },
  ): Promise<RemoteMobilePushStatus> {
    const config = this.config();
    const now = new Date().toISOString();
    const registrations = config.host.mobilePush.registrations.map(registration => {
      if (registration.clientId !== clientId || registration.platform !== platform || registration.installationId !== installationId || registration.revokedAt) return registration;
      const updated: RemoteMobilePushRegistration = { ...registration, updatedAt: now };
      if (controls.needsInputEnabled !== undefined) updated.needsInputEnabled = controls.needsInputEnabled;
      if (controls.completedEnabled !== undefined) updated.completedEnabled = controls.completedEnabled;
      return updated;
    });
    await this.save(configWithRegistrations(config, registrations));
    return this.getStatus(clientId, platform, installationId);
  }

  async revoke(clientId: string, platform: RemoteMobilePlatform, installationId: string): Promise<void> {
    await this.mutate(() => this.revokeUnsafe(clientId, platform, installationId));
  }
  private async revokeUnsafe(clientId: string, platform: RemoteMobilePlatform, installationId: string): Promise<void> {
    const config = this.config();
    const now = new Date().toISOString();
    const registrations = config.host.mobilePush.registrations.map(registration => (
      registration.clientId === clientId && registration.platform === platform && registration.installationId === installationId && !registration.revokedAt
        ? { ...registration, revokedAt: now, updatedAt: now }
        : registration
    ));
    await this.save(configWithRegistrations(config, registrations));
  }

  /**
   * A person submitted input to this panel, so its next finished turn tells the phone. A finish
   * still settling from the turn before is theirs to see already, so it is dropped.
   */
  arm(panelId: string): void {
    clearTimeout(this.finishTimers.get(panelId));
    this.finishTimers.delete(panelId);
    this.unreportedWork.delete(panelId);
    this.armed.add(panelId);
    this.seen(event => event.panelId === panelId);
  }

  /** The person opened these tabs, so a finish held for them needs no alert. A blocked tab still does. */
  seen(isSeen: (event: PanelAgentStatusEvent) => boolean): void {
    let dropped = false;
    for (const [key, alert] of this.held) {
      if (alert.kind === 'completed' && isSeen(alert.event)) dropped = this.held.delete(key);
    }
    if (dropped) void this.mutate(() => this.saveHeldFinished()).catch(() => undefined);
  }

  /** Terminal input a person typed. Enter submits; ESC CR is a newline inside a pasted prompt. */
  observeInput(panelId: string, data: string): void {
    if (data.endsWith('\r') && !data.endsWith('\x1b\r')) this.arm(panelId);
  }

  observeStatus(event: PanelAgentStatusEvent): Promise<void> {
    // Plain shells go quiet all the time; only agents, and programs that
    // report their own status (OSC 7501), tell the phone anything. A shell
    // whose program's blocked report ended unreported still records that the
    // tab moved on, so its next blocked report alerts.
    if (!event.agentType && !isProgramStatusReason(event.reason)) {
      if (event.state === 'blocked' || (!this.held.has(tabKey(event.panelId)) && this.config().host.mobilePush.panelStates[event.panelId] !== 'blocked')) return Promise.resolve();
      return this.mutate(() => this.processStatus(event));
    }
    this.scheduleFinished(event);
    return this.mutate(() => this.processStatus(event));
  }

  /**
   * "Finished" waits for visible work followed by a stable idle: output alone
   * (typing, a redraw) never arms it, and a pause inside a turn re-arms it.
   */
  private scheduleFinished(event: PanelAgentStatusEvent): void {
    clearTimeout(this.finishTimers.get(event.panelId));
    this.finishTimers.delete(event.panelId);
    const ended = event.reason === 'exit' || event.reason === 'destroyed';
    if (ended) this.armed.delete(event.panelId);
    if (ended || event.state === 'blocked') {
      this.unreportedWork.delete(event.panelId);
      return;
    }
    if (event.state !== 'idle') return;
    if (event.workedVisibly) this.unreportedWork.add(event.panelId);
    if (!this.unreportedWork.has(event.panelId)) return;
    this.finishTimers.set(event.panelId, setTimeout(() => {
      this.finishTimers.delete(event.panelId);
      this.unreportedWork.delete(event.panelId);
      // Self-wakes, timers and agent-sent prompts finish silently.
      if (!this.armed.delete(event.panelId)) return;
      void this.mutate(() => this.notify(event, 'completed')).catch(() => {
        console.warn('[Pane mobile push] Could not send a finished alert');
      });
    }, STABLE_IDLE_MS));
  }

  /**
   * A Notify question started waiting (`open`), or stopped: answered, expired, withdrawn. Each
   * phone with Needs Input on gets one alert per wait, reading the card's small text (headline, who
   * asked, subhead; D-28) with its button words; when it stops, a silent update lets the app remove
   * that alert.
   */
  observeQuestion(event: QuestionEvent): Promise<void> {
    if (event.item.ui === 'info') return Promise.resolve();
    return this.mutate(() => this.processQuestion(event));
  }

  private async processQuestion(event: QuestionEvent): Promise<void> {
    const { item, open } = event;
    const config = this.config();
    if (!open) this.prompts.delete(item.id);
    else if (item.agentPrompt) this.prompts.set(item.id, event);
    if (!hasLiveRegistration(config)) {
      if (open) {
        console.log('[Pane mobile push] No phone is registered for alerts on this computer', { kind: 'question' });
        event.sent?.();
      }
      return;
    }
    const previous = this.questionRounds.get(item.id) ?? { round: 0, open: false };
    if (previous.open === open) return;
    const round = previous.round + (open ? 1 : 0);
    this.questionRounds.set(item.id, { round, open });
    const eventId = `notify:${item.id}:${open ? `ask:${round}` : 'clear'}`;
    const woken = new Set<string>();
    const key = `notify:${item.id}`;
    const unsent = open ? undefined : this.held.get(key);
    this.held.delete(key);
    const done = new Set<string>();
    let holds = false;
    for (const registration of config.host.mobilePush.registrations) {
      if (!isLive(config, registration) || !registration.needsInputEnabled) continue;
      if (registration.recentEventIds.includes(eventId)) continue;
      if (open && this.holdsFor(registration)) {
        holds = true;
        continue;
      }
      // Still held for this phone: there is no alert to take back.
      if (unsent && !unsent.done.has(registration.id)) continue;
      done.add(registration.id);
      // An Android build that can't draw buttons can't remove its alert either; the system one stays.
      if (!open && registration.platform === 'android' && !registration.notifyButtons) continue;
      try {
        await this.deliverQuestion(registration, eventId, item, open);
        // Both platforms' apps run for this message (an iPhone alert wakes the app, Android's is data-only).
        if (registration.platform === 'ios' || registration.notifyButtons) woken.add(registration.id);
        if (open) await this.markDelivered(registration.id, eventId);
        console.log('[Pane mobile push] Delivered', { platform: registration.platform, kind: open ? 'question' : 'question-clear' });
      } catch (error) {
        await this.deliveryFailed(registration, open ? 'question' : 'question-clear', error instanceof ProviderDeliveryError ? error : null);
      }
    }
    if (holds) this.held.set(key, { kind: 'question', question: event, done });
    else if (open) event.sent?.();
    await this.widgetsChanged(woken);
  }

  /** Whether this phone's alerts wait now: the person is active, and its "Only when I'm away" switch is on. */
  private holdsFor(registration: RemoteMobilePushRegistration): boolean {
    return registration.onlyWhenAway !== false && (this.options.presence?.isActive() ?? false);
  }

  private startSendingHeld(tries: number): void {
    clearTimeout(this.heldRetry);
    void this.mutate(() => this.sendHeld(tries)).catch(() => console.warn('[Pane mobile push] Could not send the held alerts'));
  }

  /** The person went away: each phone gets what still needs them, as one alert however many there are. */
  private async sendHeld(tries: number): Promise<void> {
    if (this.options.presence?.isActive()) return;
    for (const [key, alert] of this.held) if (!this.stillNeeded(alert)) this.held.delete(key);
    const due = [...this.held];
    const failed = new Set<HeldAlert>();
    const woken = new Set<string>();
    for (const registration of this.config().host.mobilePush.registrations) {
      if (!isLive(this.config(), registration)) continue;
      const alerts = due.map(([, alert]) => alert)
        .filter(alert => !alert.done.has(registration.id) && (alert.kind === 'completed' ? registration.completedEnabled : registration.needsInputEnabled));
      if (alerts.length === 0) continue;
      this.askForGrant(registration);
      try {
        await this.deliverHeld(registration, alerts);
        for (const alert of alerts) alert.done.add(registration.id);
        if (registration.platform === 'ios') woken.add(registration.id);
        console.log('[Pane mobile push] Delivered', { platform: registration.platform, kind: 'held', count: alerts.length });
      } catch (error) {
        // They stay held, and are tried again below, then the next time the person leaves.
        for (const alert of alerts) failed.add(alert);
        await this.deliveryFailed(registration, 'held', error instanceof ProviderDeliveryError ? error : null);
      }
    }
    for (const [key, alert] of due) {
      if (failed.has(alert) || this.held.get(key) !== alert) continue;
      this.held.delete(key);
      if (alert.kind === 'question') alert.question.sent?.();
      else if (alert.kind === 'needs-input') await this.save(withPanelState(this.config(), alert.event));
    }
    if (failed.size > 0 && tries < HELD_RETRY_MS.length) {
      this.heldRetry = setTimeout(() => this.startSendingHeld(tries + 1), HELD_RETRY_MS[tries]);
      this.heldRetry.unref?.();
    }
    await this.saveHeldFinished();
    if (woken.size > 0) await this.widgetsChanged(woken);
  }

  private asksAsQuestion(panelId: string): boolean {
    return [...this.prompts.values()].some(({ item, current }) => item.source.panelId === panelId && (!current || current() !== undefined));
  }

  private stillNeeded(alert: HeldAlert): boolean {
    if (alert.kind === 'question') return !alert.question.current || alert.question.current() !== undefined;
    const { sessionId, panelId } = alert.event;
    if (this.options.tabAlive?.(sessionId, panelId) === false) return false;
    if (alert.kind === 'needs-input') return !this.asksAsQuestion(panelId);
    return !(Date.now() - alert.since >= SEEN_ON_SCREEN_MS && this.options.tabOnScreen?.(panelId));
  }

  private async deliverHeld(registration: RemoteMobilePushRegistration, alerts: HeldAlert[]): Promise<void> {
    const [only] = alerts;
    if (alerts.length === 1 && only.kind === 'question') {
      const item = only.question.current?.() ?? only.question.item;
      const eventId = `notify:${item.id}:ask:${this.questionRounds.get(item.id)?.round ?? 1}`;
      await this.deliverQuestion(registration, eventId, item, true);
      await this.markDelivered(registration.id, eventId);
      return;
    }
    const sequence = await this.nextSequence();
    if (alerts.length === 1 && only.kind !== 'question') {
      await this.deliver(registration, `pane:${only.event.sessionId}:${only.event.panelId}:${only.kind}:${sequence}`, only.event, only.kind);
      return;
    }
    const lines = alerts.slice(0, HELD_ALERT_LINES).map(alert => (alert.kind === 'question'
      ? compactText(alert.question.current?.() ?? alert.question.item).headline.text
      : this.agentAlertText(alert.event, alert.kind).body));
    if (alerts.length > lines.length) lines.push(`and ${alerts.length - lines.length} more`);
    // It names only the computer, so a tap opens that computer's list. The next one replaces it.
    await this.deliverPlain(registration, {
      routing: { eventId: `held:${sequence}`, hostProfileId: registration.hostProfileId },
      title: `${alerts.length} things need you`, body: lines.join('\n'),
      collapseId: createHash('sha256').update(`held:${registration.hostProfileId}`).digest('hex'), threadId: 'held',
    });
  }

  private async nextSequence(): Promise<number> {
    const config = this.config();
    const attentionSequence = config.host.mobilePush.attentionSequence + 1;
    await this.save({ ...config, host: { ...config.host, mobilePush: { ...config.host.mobilePush, attentionSequence } } });
    return attentionSequence;
  }

  private async saveHeldFinished(): Promise<void> {
    const config = this.config();
    const heldFinished = Object.fromEntries([...this.held.values()].flatMap(alert => (alert.kind === 'completed' ? [[alert.event.panelId, alert.event.sessionId]] : [])));
    if (JSON.stringify(heldFinished) === JSON.stringify(config.host.mobilePush.heldFinished ?? {})) return;
    await this.save({ ...config, host: { ...config.host, mobilePush: { ...config.host.mobilePush, heldFinished } } });
  }

  private async deliverQuestion(registration: RemoteMobilePushRegistration, eventId: string, item: NotifyItem, open: boolean): Promise<void> {
    const buttons = notifyButtons(item);
    const text = notifyAlertText(item, buttons);
    const collapseId = createHash('sha256').update(`notify:${item.id}`).digest('hex');
    // An alert's buttons answer the version it was raised for: the phone reads it from the end of
    // `eventId` and sends it back, so the queue refuses a press on an alert the asker has since
    // updated. It rides in `eventId` because the relay passes only the fields it knows.
    const routing: JsonObject = { eventId: open ? `${eventId}:v${item.version ?? 1}` : eventId, hostProfileId: registration.hostProfileId, notifyId: item.id };
    const threadId = item.source.paneId ? this.options.resolveSubject?.(item.source.paneId).groupPaneId ?? item.source.paneId : item.id;
    if (item.source.paneId) {
      routing.paneId = item.source.paneId;
      routing.sessionPaneId = threadId;
    }
    if (item.source.panelId) routing.panelId = item.source.panelId;
    const question: QuestionAlert = { routing, text, buttons, threadId, collapseId, ui: item.ui, open };
    if (registration.platform === 'ios') {
      const credentials = readApnsCredentials(this.configManager.getConfig().apns);
      const relay = credentials ? null : relayForPush();
      if (!credentials && !relay) throw new ProviderDeliveryError(503, '', 'APNs is not configured');
      const pushType = open ? 'alert' : 'background';
      const build = (subtitle: boolean): RelayAlertPayload => ({ platform: 'ios', token: registration.token, pushType, collapseId, payload: iosQuestionPayload(question, subtitle) });
      if (credentials) await this.sendApns(registration, credentials, { collapseId, payload: iosQuestionPayload(question, true), pushType });
      else if (relay) await this.sendAlertThroughRelay(relay, registration, build, open, 'APNs alert');
      return;
    }
    const credentials = readFcmCredentials();
    const relay = credentials ? null : relayForPush();
    if (!credentials && !relay) throw new ProviderDeliveryError(503, '', 'FCM is not configured');
    const drawsButtons = Boolean(registration.notifyButtons);
    if (!credentials) {
      const build = (subtitle: boolean): RelayAlertPayload => ({ platform: 'android', message: androidQuestionMessage(registration.token, drawsButtons, question, subtitle) });
      // Only a build that draws its own alert gets the "who asked" line.
      if (relay) await this.sendAlertThroughRelay(relay, registration, build, open && drawsButtons, 'FCM alert');
      return;
    }
    const response = await this.transport.fcm({
      token: registration.token, accessToken: await createFcmAccessToken(credentials), projectId: credentials.projectId, payload: { message: androidQuestionMessage(registration.token, drawsButtons, question, true) },
    });
    if (!isSuccess(response.status)) throw new ProviderDeliveryError(response.status, response.body, 'FCM rejected notification');
  }

  /**
   * A Notify alert through the relay. A relay older than the "who asked" line refuses it as a bad
   * request; the alert goes again without that line, and later ones skip it, so an older relay
   * never loses an alert (S-6). `withSubtitle` says whether this alert carries the line at all.
   */
  private async sendAlertThroughRelay(relay: RelayPushChannel, registration: RemoteMobilePushRegistration, build: (subtitle: boolean) => RelayAlertPayload, withSubtitle: boolean, what: string): Promise<void> {
    if (!withSubtitle || this.relayRefusesSubtitle) return sendThroughRelay(relay, registration, build(false), what);
    try {
      await sendThroughRelay(relay, registration, build(true), what);
    } catch (error) {
      if (!(error instanceof RelayBadRequestError)) throw error;
      await sendThroughRelay(relay, registration, build(false), what);
      this.relayRefusesSubtitle = true;
      console.warn('[Pane mobile push] The relay refused the alert\'s "who asked" line, so this alert and later ones go without it until Pane restarts (an older relay)');
    }
  }

  private async processStatus(event: PanelAgentStatusEvent): Promise<void> {
    const config = this.config();
    if (!hasLiveRegistration(config)) return;
    const previous = config.host.mobilePush.panelStates[event.panelId];
    const ended = event.reason === 'exit' || event.reason === 'destroyed';
    let movedOn = false;
    if (this.held.get(tabKey(event.panelId))?.kind === 'needs-input') {
      if (!ended && event.state === 'blocked') return;
      movedOn = this.held.delete(tabKey(event.panelId));
    }
    if (!ended && event.state === 'blocked' && previous !== 'blocked' && !this.inProgramAlertCooldown(event)) {
      await this.widgetsChanged(await this.notify(event, 'needs-input'));
      return;
    }
    if (previous === event.state && !movedOn) return;
    await this.save(withPanelState(config, event));
    await this.widgetsChanged();
  }

  /**
   * An agent's state or a question changed. Every phone with a Pane widget now has a change
   * waiting, except those in `woken`, which an alert for this change has just woken. A waiting
   * phone gets one silent push: at once when it has not been woken in the last `WIDGET_NUDGE_MS`,
   * otherwise when that time ends, however many changes came meanwhile. A phone nothing is waiting
   * for is never sent one.
   */
  private async widgetsChanged(woken: ReadonlySet<string> = new Set()): Promise<void> {
    const config = this.config();
    for (const registration of config.host.mobilePush.registrations) {
      if (woken.has(registration.id)) this.wokeUp(registration.id);
      else if (registration.widgets && isLive(config, registration)) this.nudgeWaiting.add(registration.id);
    }
    await this.sendWaitingNudges();
  }

  /** The phone's app ran, or will for a push just accepted: nothing waits for it, and its quiet time starts. */
  private wokeUp(registrationId: string): void {
    this.nudgedAt.set(registrationId, Date.now());
    this.nudgeWaiting.delete(registrationId);
  }

  private async sendWaitingNudges(): Promise<void> {
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    this.nudgeTimer = null;
    const now = Date.now();
    let next = Infinity;
    for (const id of [...this.nudgeWaiting]) {
      const config = this.config();
      const registration = config.host.mobilePush.registrations.find(item => item.id === id);
      if (!registration?.widgets || !isLive(config, registration)) {
        this.nudgeWaiting.delete(id);
        continue;
      }
      const due = (this.nudgedAt.get(id) ?? -Infinity) + WIDGET_NUDGE_MS;
      if (now < due) {
        next = Math.min(next, due);
        continue;
      }
      // Stamped before the send, so a push that fails is tried again in 20 minutes, not on every change.
      this.nudgedAt.set(id, now);
      this.askForGrant(registration);
      try {
        await this.deliverNudge(registration);
        this.nudgeWaiting.delete(id);
        console.log('[Pane mobile push] Delivered', { platform: registration.platform, kind: 'widgets' });
      } catch (error) {
        next = Math.min(next, now + WIDGET_NUDGE_MS);
        await this.deliveryFailed(registration, 'widgets', error instanceof ProviderDeliveryError ? error : null);
      }
    }
    if (next === Infinity) return;
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null;
      void this.mutate(() => this.sendWaitingNudges()).catch(() => console.warn('[Pane mobile push] Could not send a widget update'));
    }, Math.max(0, next - Date.now()));
    this.nudgeTimer.unref?.();
  }

  /** A silent push with no content: only the computer it is from, so the app knows to read it. */
  private async deliverNudge(registration: RemoteMobilePushRegistration): Promise<void> {
    this.nudgeSequence += 1;
    const routing: JsonObject = { eventId: `widgets:${this.nudgeSequence}`, hostProfileId: registration.hostProfileId };
    if (registration.platform === 'ios') {
      const credentials = readApnsCredentials(this.configManager.getConfig().apns);
      const relay = credentials ? null : relayForPush();
      const payload: JsonObject = { ...routing, aps: { 'content-available': 1 } };
      const collapseId = createHash('sha256').update('widgets').digest('hex');
      if (credentials) await this.sendApns(registration, credentials, { collapseId, payload, pushType: 'background' });
      else if (relay) await sendThroughRelay(relay, registration, { platform: 'ios', token: registration.token, pushType: 'background', collapseId, payload }, 'widget update');
      else throw new ProviderDeliveryError(503, '', 'APNs is not configured');
      return;
    }
    // Data only and at normal priority: Android delivers it when the phone is next awake.
    const message: JsonObject = { token: registration.token, data: routing };
    const credentials = readFcmCredentials();
    if (!credentials) {
      const relay = relayForPush();
      if (!relay) throw new ProviderDeliveryError(503, '', 'FCM is not configured');
      await sendThroughRelay(relay, registration, { platform: 'android', message }, 'widget update');
      return;
    }
    const response = await this.transport.fcm({
      token: registration.token, accessToken: await createFcmAccessToken(credentials), projectId: credentials.projectId, payload: { message },
    });
    if (!isSuccess(response.status)) throw new ProviderDeliveryError(response.status, response.body, 'FCM rejected the widget update');
  }

  /** True when a program's own blocked report should stay quiet; starts the cooldown otherwise. */
  private inProgramAlertCooldown(event: PanelAgentStatusEvent): boolean {
    if (!isProgramStatusReason(event.reason)) return false;
    if (this.programAlertCooldown.has(event.panelId)) return true;
    this.programAlertCooldown.add(event.panelId);
    setTimeout(() => this.programAlertCooldown.delete(event.panelId), PROGRAM_ALERT_COOLDOWN_MS).unref?.();
    return false;
  }

  /** Sends the alert, and returns the phones whose app it wakes (iPhones: the alert carries `content-available`). */
  private async notify(event: PanelAgentStatusEvent, kind: AttentionKind): Promise<Set<string>> {
    const woken = new Set<string>();
    const config = this.config();
    if (!hasLiveRegistration(config)) return woken;
    const sequence = config.host.mobilePush.attentionSequence + 1;
    const eventId = `pane:${event.sessionId}:${event.panelId}:${kind}:${sequence}`;
    const covered = kind === 'needs-input' && this.asksAsQuestion(event.panelId);
    const holds = !covered && config.host.mobilePush.registrations.some(item => isLive(config, item) && isEnabled(item, kind) && this.holdsFor(item));
    const done = new Set<string>();
    if (holds) {
      this.held.set(tabKey(event.panelId), { kind, event, since: Date.now(), done });
      await this.saveHeldFinished();
    }
    // A held "blocked" isn't recorded yet, so a tab found blocked after a restart alerts again.
    if (holds && kind === 'needs-input') await this.nextSequence();
    else await this.save(withPanelState(this.config(), event, sequence));
    if (covered) return woken;
    for (const registration of config.host.mobilePush.registrations) {
      if (!isLive(this.config(), registration) || !isEnabled(registration, kind) || (holds && registration.onlyWhenAway !== false)) continue;
      if (registration.recentEventIds.includes(eventId)) continue;
      done.add(registration.id);
      this.askForGrant(registration);
      try {
        await this.deliver(registration, eventId, event, kind);
        if (registration.platform === 'ios') {
          woken.add(registration.id);
          this.wokeUp(registration.id);
        }
        await this.markDelivered(registration.id, eventId);
        console.log('[Pane mobile push] Delivered', { platform: registration.platform, kind });
      } catch (error) {
        await this.deliveryFailed(registration, kind, error instanceof ProviderDeliveryError ? error : null);
      }
    }
    return woken;
  }

  private async deliver(registration: RemoteMobilePushRegistration, eventId: string, event: PanelAgentStatusEvent, kind: AttentionKind): Promise<void> {
    const { title, body, threadId } = this.agentAlertText(event, kind);
    // One alert per Pane: a newer one replaces the last. They stack under their Session, and the
    // phone clears a Session's alerts with its own.
    const collapseId = createHash('sha256').update(event.sessionId).digest('hex');
    const routing = { eventId, hostProfileId: registration.hostProfileId, paneId: event.sessionId, panelId: event.panelId, sessionPaneId: threadId };
    await this.deliverPlain(registration, { routing, title, body, collapseId, threadId });
  }

  private agentAlertText(event: PanelAgentStatusEvent, kind: AttentionKind): Pick<PlainAlert, 'title' | 'body' | 'threadId'> {
    const subject: MobileAlertSubject = this.options.resolveSubject?.(event.sessionId) ?? { title: '', groupPaneId: event.sessionId };
    const title = subject.title.trim() || 'Pane';
    return { title, body: kind === 'completed' ? `${title} needs your attention` : `${title} is blocked`, threadId: subject.groupPaneId };
  }

  /** An alert with words and no buttons, by this computer's keys or the relay. */
  private async deliverPlain(registration: RemoteMobilePushRegistration, { routing, title, body, collapseId, threadId }: PlainAlert): Promise<void> {
    // `content-available` wakes the app behind the alert, which refreshes the home-screen widgets.
    const payload: JsonObject = { ...routing, aps: { alert: { title, body }, sound: 'default', 'thread-id': threadId, 'content-available': 1 } };
    if (registration.platform === 'ios') {
      const credentials = readApnsCredentials(this.configManager.getConfig().apns);
      const relay = credentials ? null : relayForPush();
      if (credentials) await this.sendApns(registration, credentials, { collapseId, payload });
      else if (relay) await sendThroughRelay(relay, registration, { platform: 'ios', token: registration.token, pushType: 'alert', collapseId, payload }, 'APNs alert');
      else throw new ProviderDeliveryError(503, '', 'APNs is not configured');
      return;
    }
    const message: JsonObject = {
      token: registration.token, notification: { title, body },
      android: { notification: { tag: collapseId } },
      data: routing,
    };
    const credentials = readFcmCredentials();
    if (!credentials) {
      const relay = relayForPush();
      if (!relay) throw new ProviderDeliveryError(503, '', 'FCM is not configured');
      await sendThroughRelay(relay, registration, { platform: 'android', message }, 'FCM alert');
      return;
    }
    const response = await this.transport.fcm({
      token: registration.token, accessToken: await createFcmAccessToken(credentials), projectId: credentials.projectId,
      payload: { message },
    });
    if (!isSuccess(response.status)) throw new ProviderDeliveryError(response.status, response.body, 'FCM rejected notification');
  }

  private apnsJwtFor(credentials: ApnsCredentials): string {
    const signer = JSON.stringify([credentials.teamId, credentials.keyId, credentials.privateKey]);
    if (this.apnsJwt?.credentials !== signer || Date.now() - this.apnsJwt.signedAt >= APNS_JWT_TTL_MS) {
      this.apnsJwt = { value: createApnsJwt(credentials), signedAt: Date.now(), credentials: signer };
    }
    return this.apnsJwt.value;
  }

  /**
   * The phone's build picks its APNs endpoint (a dev client sandbox, TestFlight and the App Store
   * production), not the key. Start where this phone last worked, else at the key's environment;
   * on BadDeviceToken try the other endpoint once, and remember it when it accepts.
   */
  private async sendApns(
    registration: RemoteMobilePushRegistration,
    credentials: ApnsCredentials,
    request: { collapseId: string; payload: JsonObject; pushType?: 'alert' | 'background' },
  ): Promise<void> {
    const first = registration.apnsEnvironment ?? credentials.environment;
    const jwt = this.apnsJwtFor(credentials);
    const send = (environment: ApnsEnvironment) => this.transport.apns({
      ...request, token: registration.token, jwt, topic: credentials.topic, environment,
    });
    let response = await send(first);
    if (response.status === 400 && /BadDeviceToken/.test(response.body)) {
      const other: ApnsEnvironment = first === 'production' ? 'sandbox' : 'production';
      const retried = await send(other);
      if (isSuccess(retried.status)) await this.rememberApnsEnvironment(registration.id, other);
      // A second refusal is the one that decides whether the token is revoked.
      response = retried;
    }
    if (!isSuccess(response.status)) throw new ProviderDeliveryError(response.status, response.body, 'APNs rejected notification');
  }

  private async rememberApnsEnvironment(id: string, apnsEnvironment: ApnsEnvironment): Promise<void> {
    const config = this.config();
    await this.save(configWithRegistrations(config, config.host.mobilePush.registrations.map(item => (
      item.id === id ? { ...item, apnsEnvironment } : item
    ))));
  }

  private async markDelivered(id: string, eventId: string): Promise<void> {
    const config = this.config();
    const now = new Date().toISOString();
    const registrations = config.host.mobilePush.registrations.map(item => {
      if (item.id !== id) return item;
      const recentEventIds = [...item.recentEventIds.filter(existing => existing !== eventId), eventId].slice(-MAX_RECENT_EVENTS);
      return { ...item, recentEventIds, updatedAt: now };
    });
    await this.save(configWithRegistrations(config, registrations));
  }

  /** Drops a grant the relay refused, revokes a token the provider refused, and logs why. */
  private async deliveryFailed(registration: RemoteMobilePushRegistration, kind: string, error: ProviderDeliveryError | null): Promise<void> {
    if (error instanceof UnboundGrantError) await this.dropGrant(registration.id);
    else if (error && isInvalidTokenResponse(error)) await this.revokeRegistration(registration.id);
    const failure = error ? { status: error.status, reason: providerReason(error.body), message: error.message } : {};
    console.warn('[Pane mobile push] Delivery failed', { platform: registration.platform, kind, ...failure });
  }

  /**
   * Asks the relay to push the phone a grant for this computer when the registration goes through
   * the relay and has none, or one past half its 30 days (relay/PROTOCOL.md, Alerts). The old grant
   * keeps alerts going until the phone hands back the new one.
   */
  private askForGrant(registration: RemoteMobilePushRegistration): void {
    const relay = relayFor(registration.platform, this.configManager.getConfig().apns);
    if (!relay || !grantNeedsRenewal(registration.relayGrant)) return;
    const key = `${registration.id} ${registration.token}`;
    if (Date.now() < (this.grantRetryAt.get(key) ?? 0)) return;
    this.grantRetryAt.set(key, Date.now() + GRANT_RETRY_MS + Math.random() * GRANT_RETRY_JITTER_MS);
    requestGrant(relay, { platform: registration.platform, token: registration.token, hostProfileId: registration.hostProfileId });
  }

  private async dropGrant(id: string): Promise<void> {
    // The relay refused the grant, so the next registration asks for a new one at once.
    for (const key of this.grantRetryAt.keys()) if (key.startsWith(`${id} `)) this.grantRetryAt.delete(key);
    const config = this.config();
    await this.save(configWithRegistrations(config, config.host.mobilePush.registrations.map(item => {
      if (item.id !== id) return item;
      const dropped = { ...item };
      delete dropped.relayGrant;
      return dropped;
    })));
  }

  private async revokeRegistration(id: string): Promise<void> {
    const config = this.config();
    const now = new Date().toISOString();
    await this.save(configWithRegistrations(config, config.host.mobilePush.registrations.map(item => (
      item.id === id ? { ...item, revokedAt: now, updatedAt: now } : item
    ))));
  }

  private config(): RemoteDaemonConfig {
    return normalizeRemoteDaemonConfig(this.configManager.getConfig().remoteDaemon ?? createDefaultRemoteDaemonConfig());
  }
  private async save(config: RemoteDaemonConfig): Promise<void> {
    // Resolve the host at write time: an earlier queued access revocation must
    // never be overwritten by this sender's older configuration snapshot.
    await this.configManager.updateConfigWith(current => {
      const latest = normalizeRemoteDaemonConfig(current.remoteDaemon ?? createDefaultRemoteDaemonConfig());
      const mobilePush = {
        ...config.host.mobilePush,
        registrations: config.host.mobilePush.registrations.filter(item => isOwnerRegistration(item) || latest.host.clients.some(client => client.id === item.clientId)),
      };
      return { remoteDaemon: { ...latest, host: { ...latest.host, mobilePush } } };
    });
  }
  private async mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation, operation);
    this.mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  }
}

/** A relay that delivers alerts with the Pane app's keys, for a computer that has none (QR pairing). */
export interface RelayPushChannel {
  available(): boolean;
  /** This computer's relay id, which its grants start with. */
  id(): string | null;
  send(alert: RelayAlert): Promise<ProviderResponse>;
  grant(request: RelayGrantRequest): Promise<ProviderResponse>;
}
let relayPush: RelayPushChannel | null = null;
export function setRelayPushChannel(channel: RelayPushChannel | null): void {
  relayPush = channel;
}
function relayForPush(): RelayPushChannel | null {
  return relayPush?.available() ? relayPush : null;
}
/** The relay path for a platform this computer has no keys for. */
function relayFor(platform: RemoteMobilePlatform, apns: ApnsCredentialConfig | undefined): RelayPushChannel | null {
  return hasKeys(platform, apns) ? null : relayForPush();
}
function hasKeys(platform: RemoteMobilePlatform, apns: ApnsCredentialConfig | undefined): boolean {
  return platform === 'ios' ? readApnsCredentials(apns) !== null : readFcmCredentials() !== null;
}
/** Whether a registration has no grant, or one issued over 15 days ago. */
function grantNeedsRenewal(grant: string | undefined): boolean {
  const issued = Number(grant?.split('.')[1]);
  return !Number.isFinite(issued) || Math.floor(Date.now() / 86_400_000) - issued > GRANT_RENEW_AFTER_DAYS;
}
/** Has the relay push the phone a grant for this computer; the phone hands it back with `mobile:push-grant`. */
function requestGrant(relay: RelayPushChannel, request: RelayGrantRequest): void {
  void relay.grant(request).then(
    response => { if (!isSuccess(response.status)) console.warn('[Pane mobile push] Grant push failed', { platform: request.platform, status: response.status, reason: providerReason(response.body) }); },
  ).catch(error => console.warn('[Pane mobile push] Grant push failed', { platform: request.platform, reason: error instanceof Error ? error.message : String(error) }));
}
/** Sends an alert through the relay with the grant this phone handed back for this computer. */
async function sendThroughRelay(relay: RelayPushChannel, registration: RemoteMobilePushRegistration, alert: RelayAlertPayload, what: string): Promise<void> {
  const grant = registration.relayGrant;
  if (!grant) throw new ProviderDeliveryError(503, '', 'This phone has not confirmed this computer with Pane\'s servers yet; it does the next time it connects');
  let response: ProviderResponse;
  try {
    response = await relay.send({ ...alert, grant });
  } catch (error) {
    const code = error instanceof RelayRequestError ? error.code : 'provider';
    if (code === 'bad-request') throw new RelayBadRequestError(400, '', `Pane's servers refused the ${what} as a bad request: ${error instanceof Error ? error.message : String(error)}`);
    if (code === 'unbound') throw new UnboundGrantError(503, '', `Pane's servers did not send the ${what}: the phone's confirmation for this computer is no longer valid`);
    throw new ProviderDeliveryError(code === 'throttled' ? 429 : 503, '', `Pane's servers did not send the ${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isSuccess(response.status)) throw new ProviderDeliveryError(response.status, response.body, `${what} rejected`);
}

/** One host config has one serial mutation stream across IPC and SSE delivery. */
export function getMobilePushSender(configManager: MobilePushConfigManager, options?: MobilePushSenderOptions): MobilePushSender {
  const existing = senderByConfigManager.get(configManager);
  if (existing) return existing;
  const sender = new MobilePushSender(configManager, undefined, options);
  senderByConfigManager.set(configManager, sender);
  return sender;
}

function providerReadiness(platform: RemoteMobilePlatform, apns: ApnsCredentialConfig | undefined): Pick<RemoteMobilePushStatus, 'provider' | 'code' | 'message'> {
  if (relayFor(platform, apns)) return { provider: 'ready', code: 'PUSH_READY', message: 'Alerts go through Pane\'s servers.' };
  if (relayPush && !hasKeys(platform, apns)) {
    return { provider: 'unavailable', code: 'PUSH_RELAY_RECONNECTING', message: 'This computer is reconnecting to Pane\'s servers. Alerts start again when it is back.' };
  }
  if (platform === 'ios') return readApnsCredentials(apns)
    ? { provider: 'ready', code: 'PUSH_READY', message: 'APNs delivery is configured.' }
    : { provider: 'missing-config', code: 'ERR_APNS_NOT_CONFIGURED', message: 'This host has no valid APNs configuration.' };
  return readFcmCredentials()
    ? { provider: 'ready', code: 'PUSH_READY', message: 'FCM delivery is configured.' }
    : { provider: 'missing-config', code: 'ERR_FCM_NOT_CONFIGURED', message: 'This host has no valid FCM sender configuration.' };
}

/** Everything a question's alert is built from, on either platform. */
interface QuestionAlert {
  routing: JsonObject;
  text: NotifyAlertText;
  buttons: NotifyAlertButtons;
  threadId: string;
  collapseId: string;
  ui: NotifyItem['ui'];
  /** False for the silent clear sent when the question stops waiting. */
  open: boolean;
}

/** An iPhone alert's payload, with the "who asked" line when `subtitle` (an older relay refuses it). */
function iosQuestionPayload(question: QuestionAlert, subtitle: boolean): JsonObject {
  const payload: JsonObject = { ...question.routing };
  if (!question.open) {
    payload.notifyClear = true;
    payload.aps = { 'content-available': 1 };
    return payload;
  }
  const alert: JsonObject = { title: question.text.title };
  if (subtitle) alert.subtitle = question.text.subtitle;
  if (question.text.body) alert.body = question.text.body;
  const aps: JsonObject = { alert, sound: 'default', 'thread-id': question.threadId, 'content-available': 1 };
  payload.notifyUi = question.ui;
  if (question.buttons.category) aps.category = question.buttons.category;
  if (question.buttons.choices) {
    payload.notifyChoices = question.buttons.choices;
    // The app's notification service extension registers this question's choice buttons.
    aps['mutable-content'] = 1;
  }
  payload.aps = aps;
  return payload;
}

/**
 * An Android message. A build that draws buttons builds the alert itself, so it gets data only, with
 * who asked as `notifySubtitle` when `subtitle`; older builds get the system alert (title and text).
 */
function androidQuestionMessage(token: string, drawsButtons: boolean, question: QuestionAlert, subtitle: boolean): JsonObject {
  const { text } = question;
  if (!drawsButtons) {
    const notification: JsonObject = { title: text.title };
    if (text.body) notification.body = text.body;
    return { token, notification, android: { notification: { tag: question.collapseId } }, data: question.routing };
  }
  const data: JsonObject = { ...question.routing, notifyTag: question.collapseId };
  if (question.open) {
    data.notifyUi = question.ui;
    data.notifyTitle = text.title;
    if (subtitle) data.notifySubtitle = text.subtitle;
    if (text.body) data.notifyBody = text.body;
    if (question.buttons.choices) data.notifyChoices = JSON.stringify(question.buttons.choices);
  } else {
    data.notifyClear = '1';
  }
  return { token, android: { priority: 'high' }, data };
}

/**
 * What an alert reads (S-6, D-28): the card's headline as the title, who asked beneath it, then the
 * subhead. An alert without buttons that the phone can't answer from ends with the Open label (S-7).
 * Every card's headline travels, a secret's included: D-28 has no "sensitive" switch.
 */
function notifyAlertText(item: NotifyItem, buttons: NotifyAlertButtons): NotifyAlertText {
  const compact = compactText(item);
  const lines = [compact.subhead?.text];
  if (compact.open && !buttons.category) lines.push(compact.open);
  return {
    title: compact.headline.text,
    subtitle: item.source.name.trim() || 'Pane',
    body: lines.filter(Boolean).join('\n'),
  };
}

/**
 * The buttons an alert offers: Approve and Deny, Reply, or up to three choices by their button
 * words (D-28), recommended first. A word answers for its choice (S-4: `choiceForButton`), so an
 * installed phone that sends back the text on its button answers correctly. A choice that needs the
 * person's words gets no button, and the alert then ends with the Open label. Anything else opens the
 * sheet. A secret gets none: the system's reply field isn't a secure field, so a tap opens the app's sheet.
 */
function notifyButtons(item: NotifyItem): NotifyAlertButtons {
  if (item.ui === 'secret') return {};
  if (item.ui === 'approve') return { category: NOTIFY_CATEGORIES.approve };
  if (item.ui === 'ask') return { category: NOTIFY_CATEGORIES.ask };
  // An agent's prompt offers the phone list's Yes and No; the rest of its choices need the card.
  if (item.agentPrompt) return { category: NOTIFY_CATEGORIES.options, choices: [item.agentPrompt.yes, item.agentPrompt.no] };
  const choices = item.choices ?? [];
  if (item.ui !== 'options' || item.questions?.length || choices.length === 0 || choices.length > NOTIFY_MAX_CHOICE_BUTTONS) return {};
  const words = compactText(item).words.map(word => word.text);
  const buttons = choices.map((choice, index) => ({ word: words[index] ?? choice.label, recommended: choice.recommended }));
  const ordered = [...buttons.filter(button => button.recommended), ...buttons.filter(button => !button.recommended)];
  return { category: NOTIFY_CATEGORIES.options, choices: ordered.map(button => button.word) };
}

/**
 * A paired phone's registration lives as long as its client does. One from the owner's Tailscale
 * login was checked when it registered and stays until it is revoked or its token goes dead.
 */
function isLive(config: RemoteDaemonConfig, registration: RemoteMobilePushRegistration): boolean {
  return !registration.revokedAt && (isOwnerRegistration(registration) || config.host.clients.some(client => client.id === registration.clientId));
}
function isOwnerRegistration(registration: RemoteMobilePushRegistration): boolean {
  return registration.clientId.startsWith('tailnet:');
}
function hasLiveRegistration(config: RemoteDaemonConfig): boolean {
  return config.host.mobilePush.registrations.some(item => isLive(config, item));
}
/** Drops the oldest live registrations past the owner limit, so one login cannot grow config without bound. */
function withinOwnerLimit(registrations: RemoteMobilePushRegistration[], clientId: string): RemoteMobilePushRegistration[] {
  if (!clientId.startsWith('tailnet:')) return registrations;
  const live = registrations.filter(item => item.clientId === clientId && !item.revokedAt);
  const dropped = new Set(live.slice(0, Math.max(0, live.length - MAX_OWNER_REGISTRATIONS)).map(item => item.id));
  return registrations.filter(item => !dropped.has(item.id));
}
/** How a tab is named among the held alerts: one alert per tab. */
function tabKey(panelId: string): string { return `tab:${panelId}`; }
function withPanelState(config: RemoteDaemonConfig, event: PanelAgentStatusEvent, attentionSequence = config.host.mobilePush.attentionSequence): RemoteDaemonConfig {
  const mobilePush = { ...config.host.mobilePush, attentionSequence, panelStates: { ...config.host.mobilePush.panelStates, [event.panelId]: event.state } };
  return { ...config, host: { ...config.host, mobilePush } };
}
/** APNs `reason` or FCM `status` from an error body, never the token. */
function providerReason(body: string): string | undefined {
  return /"(?:reason|status)"\s*:\s*"([A-Za-z_]+)"/.exec(body)?.[1];
}
function configWithRegistrations(config: RemoteDaemonConfig, registrations: RemoteMobilePushRegistration[]): RemoteDaemonConfig {
  return { ...config, host: { ...config.host, mobilePush: { ...config.host.mobilePush, registrations } } };
}
function isEnabled(registration: RemoteMobilePushRegistration, kind: AttentionKind): boolean {
  return kind === 'needs-input' ? registration.needsInputEnabled : registration.completedEnabled;
}
function isSuccess(status: number): boolean { return status >= 200 && status < 300; }
function isSafeIdentifier(value: string): boolean { return value.length > 0 && value.length <= 200 && /^[a-zA-Z0-9._:-]+$/.test(value); }
// Imported IDs include a user label and a normalized URL, including spaces and slashes.
function isSafeProfileId(value: string): boolean { return value.length > 0 && Buffer.byteLength(value, 'utf8') <= 1024 && !/\p{Cc}/u.test(value); }
function isSafeToken(value: string): boolean { return value.length > 0 && value.length <= 8192; }
function isInvalidTokenResponse(error: ProviderDeliveryError): boolean {
  return error.status === 410 || ((error.status === 400 || error.status === 404) && /BadDeviceToken|Unregistered|registration-token-not-registered/i.test(error.body));
}
/** The host environment wins; otherwise the credentials saved in host config, which paired devices share. */
function readApnsCredentials(saved: ApnsCredentialConfig | undefined): ApnsCredentials | null {
  const { PANE_APNS_TEAM_ID: teamId, PANE_APNS_KEY_ID: keyId, PANE_APNS_KEY_PATH: keyPath, PANE_APNS_TOPIC: topic, PANE_APNS_ENVIRONMENT: environment } = process.env;
  if (!teamId && !keyId && !keyPath && !topic) return saved ?? null;
  if (!teamId || !keyId || !keyPath || !topic || (environment !== undefined && environment !== 'sandbox' && environment !== 'production')) return null;
  try { return { teamId, keyId, privateKey: readFileSync(keyPath, 'utf8'), topic, environment: environment ?? 'sandbox' }; } catch { return null; }
}
function createApnsJwt(credentials: ApnsCredentials): string {
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: credentials.keyId }));
  const claims = base64url(JSON.stringify({ iss: credentials.teamId, iat: Math.floor(Date.now() / 1000) }));
  const signer = createSign('SHA256'); signer.update(`${header}.${claims}`); signer.end();
  const signature = signer.sign({ key: createPrivateKey(credentials.privateKey), dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${signature.toString('base64url')}`;
}
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const fcmServiceAccountKeySchema = boundary.object({ project_id: boundary.nonEmptyString, client_email: boundary.nonEmptyString, private_key: boundary.nonEmptyString, token_uri: boundary.optional(boundary.nonEmptyString) });
const gcloudUserCredentialsSchema = boundary.object({ type: boundary.literal('authorized_user'), client_id: boundary.nonEmptyString, client_secret: boundary.nonEmptyString, refresh_token: boundary.nonEmptyString });
function readFcmCredentials(): FcmCredentials | null {
  const { PANE_FCM_SERVICE_ACCOUNT_PATH: keyPath, PANE_FCM_IMPERSONATE_SERVICE_ACCOUNT: serviceAccount, PANE_FCM_PROJECT_ID: projectId } = process.env;
  try {
    if (keyPath) {
      const key = decodeBoundary(JSON.parse(readFileSync(keyPath, 'utf8')), fcmServiceAccountKeySchema);
      return { kind: 'key', projectId: key.project_id, key };
    }
    if (serviceAccount && projectId) {
      const user = decodeBoundary(JSON.parse(readFileSync(gcloudApplicationDefaultCredentialsPath(), 'utf8')), gcloudUserCredentialsSchema);
      return { kind: 'impersonation', projectId, serviceAccount, user };
    }
  } catch { return null; }
  return null;
}
/** Where `gcloud auth application-default login` writes the operator's user credentials. */
function gcloudApplicationDefaultCredentialsPath(): string {
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) return process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const configDirectory = process.platform === 'win32' ? path.join(process.env.APPDATA ?? '', 'gcloud') : path.join(os.homedir(), '.config', 'gcloud');
  return path.join(configDirectory, 'application_default_credentials.json');
}
async function createFcmAccessToken(credentials: FcmCredentials): Promise<string> {
  if (credentials.kind === 'key') return createServiceAccountKeyAccessToken(credentials.key);
  const userToken = await postOAuthToken('https://oauth2.googleapis.com/token', {
    grant_type: 'refresh_token', client_id: credentials.user.client_id, client_secret: credentials.user.client_secret, refresh_token: credentials.user.refresh_token,
  });
  const response = await fetch(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(credentials.serviceAccount)}:generateAccessToken`, {
    method: 'POST', signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: [FCM_SCOPE] }),
  });
  const payload = decodeOptionalBoundary(await response.json(), boundary.object({ accessToken: boundary.optional(boundary.nonEmptyString) }));
  if (!response.ok || !payload?.accessToken) throw new ProviderDeliveryError(response.status, '', 'FCM sender impersonation failed');
  return payload.accessToken;
}
function createServiceAccountKeyAccessToken(key: FcmServiceAccountKey): Promise<string> {
  const tokenUri = key.token_uri ?? 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({ iss: key.client_email, scope: FCM_SCOPE, aud: tokenUri, iat: now, exp: now + 3600 }));
  const signer = createSign('RSA-SHA256'); signer.update(`${header}.${claims}`); signer.end();
  const assertion = `${header}.${claims}.${signer.sign(key.private_key).toString('base64url')}`;
  return postOAuthToken(tokenUri, { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion });
}
async function postOAuthToken(tokenUri: string, form: Record<string, string>): Promise<string> {
  const response = await fetch(tokenUri, { method: 'POST', signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  const payload = decodeOptionalBoundary(await response.json(), boundary.object({ access_token: boundary.optional(boundary.nonEmptyString) }));
  if (!response.ok || !payload?.access_token) throw new ProviderDeliveryError(response.status, '', 'FCM OAuth exchange failed');
  return payload.access_token;
}
function createProviderTransport(): MobilePushTransport {
  return {
    apns: ({ token, jwt, topic, collapseId, payload, pushType = 'alert', environment }) => new Promise((resolve, reject) => {
      const host = environment === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com';
      const client = connectHttp2(host);
      let settled = false;
      const finish = (response: ProviderResponse | Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        client.destroy();
        if (response instanceof Error) reject(response);
        else resolve(response);
      };
      const timeout = setTimeout(() => finish(new Error('APNs delivery timed out')), PROVIDER_TIMEOUT_MS);
      client.on('error', finish);
      client.on('close', () => finish(new Error('APNs connection closed before delivery completed')));
      // APNs requires priority 5 for a background update.
      const request = client.request({
        ':method': 'POST', ':path': `/3/device/${encodeURIComponent(token)}`, authorization: `bearer ${jwt}`, 'apns-topic': topic,
        'apns-push-type': pushType, ...(pushType === 'background' ? { 'apns-priority': '5' } : { 'apns-collapse-id': collapseId }),
      });
      let body = '';
      request.setEncoding('utf8');
      request.on('response', headers => {
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => finish({ status: Number(headers[':status'] ?? 500), body }));
      });
      request.on('error', finish);
      request.end(JSON.stringify(payload));
    }),
    fcm: async ({ accessToken, projectId, payload }) => {
      const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`, { method: 'POST', signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS), headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      return { status: response.status, body: await response.text() };
    },
  };
}
function base64url(value: string): string { return Buffer.from(value).toString('base64url'); }
