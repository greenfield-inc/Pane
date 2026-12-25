import { createHash, randomBytes } from 'crypto';
import fs from 'fs';
import type { IncomingHttpHeaders } from 'http';
import path from 'path';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import type { SessionTrigger } from '../../../../shared/types/sessionTrigger';
import {
  WEBHOOK_PATH,
  type SessionWebhook, type SessionWebhookEvent, type SessionWebhookLink, type SessionWebhookStatus, type WebhookAddress, type WebhookCall, type WebhookOutcome,
} from '../../../../shared/types/sessionWebhook';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { KeychainItemMissing } from '../keychain';
import type { SecretValueBackend } from '../paneSecrets';
import { WEBHOOK_REMEMBER_MS, isSignedCall, readWebhookCall, secretProblem } from './webhookCall';

/** Accepted calls one trigger takes in an hour. They share runs, so this only bounds what a sender gone wrong can write. */
const CALLS_PER_HOUR = 60;
const HOUR_MS = 60 * 60_000;
/** Accepted calls listed; every other kind is one counted line per reason. */
const ACCEPTED_LISTED = 20;
/** Calls that start nothing are written down at most this often, so a flood costs no more than this. */
const SAVE_DELAY_MS = 5_000;
/** How soon a secret that could not be read, such as from a locked keychain, is tried again. */
const READ_AGAIN_MS = 60_000;

/** The Sessions a call can reach, as the Session manager keeps them. */
interface WebhookSessions {
  /** One trigger, with its Session; null for an archived or moving one. Called before a caller has signed anything, so it must cost little. */
  webhookTrigger(id: string): { sessionId: string; trigger: SessionTrigger } | null;
  /** The ids of every webhook trigger here, live or not: what may keep a secret. */
  webhookTriggerIds(): Set<string>;
  /** False when Sessions could not all be read, so a trigger that seems gone may not be. */
  knowsEverySession(): boolean;
  /** Adds a call to the trigger's next run. False when it was turned off, deleted or changed since `checked`. */
  addWebhookCall(sessionId: string, triggerId: string, checked: SessionWebhook, call: SessionWebhookEvent): Promise<boolean>;
}

/** The answer to a caller. Only one that signed its call is told more than "Not found". */
export interface WebhookAnswer {
  status: number;
  body: { ok: boolean; result: string; detail?: string };
}

/** What every caller without the secret gets, for a wrong address, a wrong signature, and a trigger that is off or gone. */
export const WEBHOOK_NOT_FOUND: WebhookAnswer = { status: 404, body: { ok: false, result: 'Not found' } };

interface Link { from: SessionWebhook['from']; address: string; secret: string }
const linkSchema = boundary.object({ from: boundary.enumeration('github', 'signed'), address: boundary.nonEmptyString, secret: boundary.nonEmptyString });

/** What Pane remembers of a trigger's calls. No part of a call but the id it reports, and never the secret. */
interface CallLog { accepted: Array<{ key: string; at: number }>; calls: WebhookCall[] }
const logSchema = boundary.object({
  version: boundary.literal(1),
  triggers: boundary.record(boundary.object({
    accepted: boundary.array(boundary.object({ key: boundary.string, at: boundary.number })),
    calls: boundary.array(boundary.object({
      at: boundary.string, outcome: boundary.enumeration('accepted', 'filtered', 'repeated', 'test', 'refused'), detail: boundary.string, count: boundary.optional(boundary.number),
    })),
  })),
});

const secretKey = (triggerId: string) => `webhook:${triggerId}`;
const fingerprint = (address: string) => createHash('sha256').update(address).digest('hex');

export interface SessionWebhooksDeps {
  sessions: WebhookSessions;
  /** Where secrets live: the keychain, or the encrypted file. Values here are in no list and never shared with other computers. */
  values: SecretValueBackend;
  /** `<paneDir>/webhook-calls.json`. */
  file: string;
  /** How a caller reaches this computer, up to the path. */
  origin(): WebhookAddress;
  now?: () => number;
  log?(message: string, error?: Error): void;
}

/**
 * Webhook triggers on the computer that runs their Session: their addresses and secrets, which calls count, and
 * a short record of recent ones. A call only ever adds to a trigger's next run (sessionTriggers.ts sends it).
 */
export class SessionWebhooks {
  private readonly links = new Map<string, Link>();
  private readonly byAddress = new Map<string, string>();
  private readonly logs = new Map<string, CallLog>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private loading: Promise<void> | null = null;
  /** Triggers whose saved secret could not be read, with why, and when that was. */
  private readonly unread = new Map<string, string>();
  private readAt = 0;
  private saveTimer: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: SessionWebhooksDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Reads the saved addresses, secrets and calls, once; secrets that could not be read, again after a minute. */
  private ready(): Promise<void> {
    if (this.unread.size > 0 && this.now() - this.readAt >= READ_AGAIN_MS) this.loading = null;
    this.loading ??= this.load().catch(error => {
      this.loading = null;
      throw error;
    });
    return this.loading;
  }

  private async load(): Promise<void> {
    this.readAt = this.now();
    if (this.logs.size === 0) this.readLogs();
    for (const id of this.logs.keys()) {
      if (this.links.has(id)) continue;
      try {
        const link = decodeBoundary(JSON.parse(await this.deps.values.read(secretKey(id))), linkSchema);
        // A new secret may have been made during the read.
        if (!this.links.has(id)) this.keep(id, link);
      } catch (error) {
        // None was ever made here, such as for a trigger an agent proposed: turning it on makes one.
        if (error instanceof KeychainItemMissing) continue;
        this.unread.set(id, reasonOf(error));
        this.deps.log?.(`[Webhooks] Could not read the secret of trigger ${id}, so its calls are refused: ${reasonOf(error)}`);
      }
    }
  }

  private readLogs(): void {
    let text: string;
    try {
      text = fs.readFileSync(this.deps.file, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
      throw error;
    }
    try {
      for (const [id, log] of Object.entries(decodeBoundary(JSON.parse(text), logSchema).triggers)) this.logs.set(id, log);
    } catch (error) {
      // Set aside, not lost: the triggers still say whose secrets to read, and only the record of recent calls starts again.
      this.deps.log?.(`[Webhooks] ${this.deps.file} could not be read, so Pane set it aside: ${reasonOf(error)}`);
      fs.renameSync(this.deps.file, `${this.deps.file}.unreadable`);
      for (const id of this.deps.sessions.webhookTriggerIds()) this.logOf(id);
    }
  }

  private keep(triggerId: string, link: Link): void {
    const old = this.links.get(triggerId);
    if (old) this.byAddress.delete(fingerprint(old.address));
    this.links.set(triggerId, link);
    this.unread.delete(triggerId);
    this.byAddress.set(fingerprint(link.address), triggerId);
  }

  /** The trigger an address stands for, while it is on, with its Session live on this computer. */
  private find(address: string): { sessionId: string; trigger: SessionTrigger & { webhook: SessionWebhook }; link: Link } | null {
    const triggerId = this.byAddress.get(fingerprint(address));
    const link = triggerId === undefined ? undefined : this.links.get(triggerId);
    const found = triggerId === undefined || !link ? null : this.deps.sessions.webhookTrigger(triggerId);
    if (!found || !link || !found.trigger.enabled || found.trigger.webhook?.from !== link.from) return null;
    return { sessionId: found.sessionId, trigger: { ...found.trigger, webhook: found.trigger.webhook }, link };
  }

  /** Whether a call to `address` is worth reading at all. */
  async has(address: string): Promise<boolean> {
    if (!this.byAddress.has(fingerprint(address))) await this.ready();
    return this.find(address) !== null;
  }

  /** A call to a real address that was turned away before its signature could be checked. */
  refuse(address: string, detail: string): void {
    const triggerId = this.byAddress.get(fingerprint(address));
    if (triggerId !== undefined) this.note(triggerId, 'refused', detail);
  }

  /** One call, start to end. The answer comes once an accepted call is saved with its trigger, so a quit after it loses nothing. */
  async receive(address: string, headers: IncomingHttpHeaders, body: Buffer): Promise<WebhookAnswer> {
    const found = this.find(address);
    if (!found) return WEBHOOK_NOT_FOUND;
    if (!isSignedCall(found.link.from, found.link.secret, headers, body)) {
      this.note(found.trigger.id, 'refused', 'Not signed with this trigger’s secret');
      return WEBHOOK_NOT_FOUND;
    }
    // One at a time per trigger, so the same call sent twice at once can't count twice.
    const { id } = found.trigger;
    const work = (this.queues.get(id) ?? Promise.resolve()).then(() => this.accept(address, found.link, headers, body));
    const settled = work.catch(() => undefined);
    this.queues.set(id, settled);
    void settled.then(() => { if (this.queues.get(id) === settled) this.queues.delete(id); });
    return work;
  }

  private async accept(address: string, signedWith: Link, headers: IncomingHttpHeaders, body: Buffer): Promise<WebhookAnswer> {
    // Read again: it may have been turned off, changed or given a new secret while this call waited its turn.
    const found = this.find(address);
    if (!found || found.link !== signedWith) return WEBHOOK_NOT_FOUND;
    const { sessionId, trigger } = found;
    const now = this.now();
    const reading = readWebhookCall(trigger.webhook, headers, body, now);
    if (reading.outcome !== 'accepted') {
      this.note(trigger.id, reading.outcome, reading.detail);
      return { status: reading.outcome === 'refused' ? 400 : 202, body: { ok: reading.outcome !== 'refused', result: reading.outcome, detail: reading.detail } };
    }
    const log = this.logOf(trigger.id);
    log.accepted = log.accepted.filter(call => now - call.at < WEBHOOK_REMEMBER_MS);
    if (log.accepted.some(call => call.key === reading.key)) {
      this.note(trigger.id, 'repeated', 'Already came once');
      return { status: 202, body: { ok: true, result: 'repeated', detail: 'Already came once' } };
    }
    if (log.accepted.filter(call => now - call.at < HOUR_MS).length >= CALLS_PER_HOUR) {
      const detail = `More than ${CALLS_PER_HOUR} calls in an hour`;
      this.note(trigger.id, 'refused', detail);
      return { status: 429, body: { ok: false, result: 'refused', detail } };
    }
    if (!await this.deps.sessions.addWebhookCall(sessionId, trigger.id, trigger.webhook, { at: new Date(now).toISOString(), values: reading.values })) {
      return this.accept(address, signedWith, headers, body);
    }
    log.accepted.push({ key: reading.key, at: now });
    this.note(trigger.id, 'accepted', acceptedDetail(trigger.webhook, reading.values));
    // The call is safe with its trigger already; at worst a repeat after a restart counts once more.
    this.trySave();
    return { status: 202, body: { ok: true, result: 'accepted' } };
  }

  /** A new address and secret for a trigger; the old ones stop at once. `typed`: the secret a sender made itself. */
  async renew(triggerId: string, webhook: SessionWebhook, typed?: string): Promise<SessionWebhookLink> {
    await this.ready();
    const own = ownSecret(webhook, typed);
    const made = webhook.from === 'github' ? randomBytes(32).toString('hex') : `whsec_${randomBytes(32).toString('base64')}`;
    const link: Link = { from: webhook.from, address: randomBytes(32).toString('base64url'), secret: own ?? made };
    this.logOf(triggerId);
    try {
      // The record first: it is the only list of which triggers have a secret to clear away.
      this.save();
      await this.deps.values.write(secretKey(triggerId), JSON.stringify(link));
    } catch (error) {
      throw new PaneError('ERR_WEBHOOK_SECRET_STORE', `Pane could not save the webhook's secret on this computer: ${reasonOf(error)}. Nothing outside can call this trigger with it.`, 'Unlock this computer’s keychain if it asks, then try again.');
    }
    this.keep(triggerId, link);
    return { ...this.addressOf(link), ...(own === undefined && { secret: link.secret }) };
  }

  /** Whether the trigger has an address and secret here for the kind of sender it waits for. */
  async isReady(triggerId: string, webhook: SessionWebhook): Promise<boolean> {
    await this.ready();
    const unread = this.unread.get(triggerId);
    if (unread !== undefined) throw new PaneError('ERR_WEBHOOK_SECRET_STORE', `Pane can't read this webhook's secret on this computer: ${unread}. Its calls are refused until it can.`, 'Unlock this computer’s keychain, or make a new address and secret.');
    return this.links.get(triggerId)?.from === webhook.from;
  }

  async status(triggerId: string, webhook: SessionWebhook): Promise<SessionWebhookStatus> {
    await this.ready();
    const unread = this.unread.get(triggerId);
    const link = this.links.get(triggerId);
    const ready = unread !== undefined || link?.from === webhook.from;
    const calls = [...(this.logs.get(triggerId)?.calls ?? [])].sort((first, second) => Date.parse(second.at) - Date.parse(first.at));
    return { ready, calls, ...(ready && link ? this.addressOf(link) : { address: null, ...(unread !== undefined && { unreachable: `Pane can’t read this webhook’s secret, so its calls are refused: ${unread}` }) }) };
  }

  private addressOf({ address }: Link): WebhookAddress {
    const origin = this.deps.origin();
    return { ...origin, address: origin.address === null ? null : `${origin.address}${WEBHOOK_PATH}${address}` };
  }

  /** Clears what is kept for deleted triggers, now and a moment after Sessions change. */
  forgetDeleted(onChanged: (listener: () => void) => void): void {
    let queued = false;
    const clean = () => {
      if (queued) return;
      queued = true;
      setTimeout(() => {
        queued = false;
        void this.forgetGone().catch(error => this.deps.log?.('[Webhooks] Could not clear a deleted trigger’s secret:', error instanceof Error ? error : undefined));
      }, 1_000).unref();
    };
    onChanged(clean);
    clean();
  }

  /** Clears what is kept for triggers that no longer exist, no longer wait for a call, or moved away. */
  async forgetGone(): Promise<void> {
    await this.ready();
    if (this.logs.size === 0 || !this.deps.sessions.knowsEverySession()) return;
    const kept = this.deps.sessions.webhookTriggerIds();
    const gone = [...this.logs.keys()].filter(id => !kept.has(id));
    for (const id of gone) {
      const link = this.links.get(id);
      if (link) this.byAddress.delete(fingerprint(link.address));
      this.links.delete(id);
      this.unread.delete(id);
      await this.deps.values.remove(secretKey(id));
      this.logs.delete(id);
    }
    if (gone.length > 0) this.save();
  }

  private logOf(triggerId: string): CallLog {
    let log = this.logs.get(triggerId);
    if (!log) this.logs.set(triggerId, log = { accepted: [], calls: [] });
    return log;
  }

  private note(triggerId: string, outcome: WebhookOutcome, detail: string): void {
    const log = this.logOf(triggerId);
    const at = new Date(this.now()).toISOString();
    if (outcome === 'accepted') {
      const others = log.calls.filter(call => call.outcome !== 'accepted');
      log.calls = [{ at, outcome, detail }, ...log.calls.filter(call => call.outcome === 'accepted')].slice(0, ACCEPTED_LISTED).concat(others);
      return;
    }
    const same = log.calls.find(call => call.outcome === outcome && call.detail === detail);
    if (same) Object.assign(same, { at, count: (same.count ?? 1) + 1 });
    else log.calls.push({ at, outcome, detail });
    this.saveTimer ??= setTimeout(() => {
      this.saveTimer = null;
      this.trySave();
    }, SAVE_DELAY_MS);
    this.saveTimer.unref();
  }

  private trySave(): void {
    try {
      this.save();
    } catch (error) {
      this.deps.log?.('[Webhooks] Could not save recent calls:', error instanceof Error ? error : undefined);
    }
  }

  private save(): void {
    const temporary = `${this.deps.file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
    fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, triggers: Object.fromEntries(this.logs) })}\n`, { mode: 0o600 });
    fs.renameSync(temporary, this.deps.file);
  }
}

/** The secret a sender made itself, refused unless it is whole; undefined for none. */
export function ownSecret(webhook: SessionWebhook, typed: string | undefined): string | undefined {
  const own = typed?.trim() || undefined;
  const problem = own === undefined ? null : secretProblem(webhook.from, own);
  if (problem) throw new PaneError('ERR_WEBHOOK_SECRET', `${problem} The secret was not saved.`, 'Show it in full at the sender and copy it again, or leave it empty and Pane makes one.');
  return own;
}

/** The line under Recent calls: which workflow and run, or that a call came. */
function acceptedDetail(webhook: SessionWebhook, values: SessionWebhookEvent['values']): string {
  if (webhook.from === 'signed') return values.length > 0 ? `${values[0].name}: ${values[0].value}` : 'A call';
  const value = (name: string) => values.find(item => item.name === name)?.value ?? '';
  return `${value('workflow') || 'A workflow'} ${value('result').replace(/_/g, ' ')}, run ${value('run id')}`;
}
