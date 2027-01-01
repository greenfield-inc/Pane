import { createHash, createPublicKey, createSign, randomBytes, timingSafeEqual, verify, X509Certificate, type KeyObject } from 'crypto';
import { isIPv6 } from 'net';
import tls, { type PeerCertificate } from 'tls';
import { relayKeyMatchesId } from '../../../../shared/remoteClient/relay';
import { boundary, decodeOptionalBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';

/**
 * A linked computer's own request for its link token on another computer. It signs with the key its
 * relay id names, over a challenge the other computer just made, and the answer goes back over TLS
 * pinned to the other computer's key: only the computer that asks ever holds its token.
 *
 * Both steps are `POST /pair/renew` on the pairing listener: `{}` gets a challenge, and the signed
 * request gets the token. A Pane from before this answers 404.
 */
export const RENEWAL_PATH = '/pair/renew';

/** A signed request over a challenge that was used or isn't waiting any more: ask for a new one. Not counted. */
export const RENEWAL_CHALLENGE_GONE = 'ERR_RELAY_RENEW_CHALLENGE_GONE';

export interface RenewalRequest {
  from: string;
  to: string;
  /** The signer's public key, SubjectPublicKeyInfo DER in base64. Its SHA-256 must name `from`. */
  key: string;
  challenge: string;
  signature: string;
}

export const renewalRequestSchema = boundary.object({
  from: boundary.nonEmptyString,
  to: boundary.nonEmptyString,
  key: boundary.nonEmptyString,
  challenge: boundary.nonEmptyString,
  signature: boundary.nonEmptyString,
});

/** What the signature covers. Naming the receiver keeps another computer from using one it was sent. */
function signedText(from: string, to: string, challenge: string): string {
  return `pane-link-v1:${from}:${to}:${challenge}`;
}

export function signRenewal(key: { id: string; privateKey: KeyObject; spki: Buffer }, to: string, challenge: string): RenewalRequest {
  const signature = createSign('sha256').update(signedText(key.id, to, challenge)).sign(key.privateKey).toString('base64');
  return { from: key.id, to, key: key.spki.toString('base64'), challenge, signature };
}

/** The relay id that signed `request` for `self`, or null. The challenge is checked by the caller. */
export function verifyRenewal(request: RenewalRequest, self: string): string | null {
  if (request.to !== self || request.key.length > 400 || request.signature.length > 400) return null;
  const spki = Buffer.from(request.key, 'base64');
  if (!relayKeyMatchesId({ id: request.from, fingerprint: createHash('sha256').update(spki).digest('base64url') })) return null;
  try {
    const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return verify('sha256', Buffer.from(signedText(request.from, request.to, request.challenge)), key, Buffer.from(request.signature, 'base64')) ? request.from : null;
  } catch {
    return null;
  }
}

/**
 * A certificate check for a computer known only by its relay id: its key's fingerprint must be the one the
 * id names. Used while pairing, and to ask a computer with no saved route here whether it signs.
 */
export function pinnedComputerId(computerId: string, label: string): (host: string, certificate: PeerCertificate) => Error | undefined {
  return (host, certificate) => {
    const identity = tls.checkServerIdentity(host, certificate);
    if (identity) return identity;
    const key = new X509Certificate(certificate.raw).publicKey.export({ format: 'der', type: 'spki' });
    return relayKeyMatchesId({ id: computerId, fingerprint: createHash('sha256').update(key).digest('base64url') })
      ? undefined
      : new Error(`${label} presented a key its id does not name, so Pane did not connect.`);
  };
}

/** How long a challenge may be answered. Both steps run back to back, so a minute covers a slow relay. */
const CHALLENGE_MS = 60_000;
/** Challenges waiting at once; the oldest goes first. */
const MAX_CHALLENGES = 64;
/** Challenges waiting for one network: its own oldest goes first, so one network can't push out another's. */
const MAX_PER_SOURCE = 8;

/**
 * The network an address belongs to, for limits: an IPv6 address by its /64, which one home or host is
 * usually given whole; anything else as it is.
 */
export function networkOf(source: string): string {
  const address = source.startsWith('::ffff:') && source.includes('.') ? source.slice(7) : source;
  if (!isIPv6(address)) return address;
  const [head, tail = ''] = address.split('::');
  const front = head ? head.split(':') : [];
  const back = tail ? tail.split(':') : [];
  const groups = address.includes('::') ? [...front, ...Array<string>(8 - front.length - back.length).fill('0'), ...back] : front;
  return `${groups.slice(0, 4).map((group) => Number.parseInt(group || '0', 16).toString(16)).join(':')}::/64`;
}

/** One-use challenges, kept in memory: a signature can't be used twice, or after its minute. */
export class RenewalChallenges {
  private readonly waiting: Array<{ value: Buffer; expiresAt: number; network: string }> = [];

  constructor(private readonly now: () => number = Date.now) {}

  /** `source`: the address that asks, as the pairing lockout names it. */
  issue(source: string): string {
    const now = this.now();
    this.prune(now);
    const network = networkOf(source);
    const own = this.waiting.filter((entry) => entry.network === network);
    if (own.length >= MAX_PER_SOURCE) this.waiting.splice(this.waiting.indexOf(own[0]), 1);
    else if (this.waiting.length >= MAX_CHALLENGES) this.waiting.splice(this.waiting.indexOf(this.oldestOfBusiest()), 1);
    const value = randomBytes(32);
    this.waiting.push({ value, expiresAt: now + CHALLENGE_MS, network });
    return value.toString('base64url');
  }

  /** The oldest challenge of the network holding the most: a full list pushes out a flood's own first. */
  private oldestOfBusiest(): { value: Buffer; expiresAt: number; network: string } {
    const counts = new Map<string, number>();
    for (const entry of this.waiting) counts.set(entry.network, (counts.get(entry.network) ?? 0) + 1);
    const busiest = [...counts].reduce((most, next) => (next[1] > most[1] ? next : most))[0];
    return this.waiting.find((entry) => entry.network === busiest) ?? this.waiting[0];
  }

  /** Spends the challenge: true once, for one this computer made in the last minute. */
  take(challenge: string): boolean {
    this.prune(this.now());
    const presented = Buffer.from(challenge, 'base64url');
    const index = this.waiting.findIndex((entry) => entry.value.length === presented.length && timingSafeEqual(entry.value, presented));
    if (index < 0) return false;
    this.waiting.splice(index, 1);
    return true;
  }

  private prune(now: number): void {
    while (this.waiting.length && this.waiting[0].expiresAt < now) this.waiting.shift();
  }
}

/** Refusals of a correctly signed request that aren't counted toward the lockout, allowed per network. */
const UNCOUNTED_PER_NETWORK = 10;
const UNCOUNTED_WINDOW_MS = 15 * 60_000;
/** Networks remembered at once; the one heard from longest ago goes first. */
const MAX_NETWORKS = 1024;

/**
 * Limits the answers a correctly signed request gets without being counted: "not linked" and "that challenge
 * is gone". Any key signs correctly for its own id, so a stranger could ask without end; this turns its network
 * away for a while instead, without locking it out of pairing.
 */
export class UncountedRefusals {
  private readonly recent = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Records one; false once its network has had its share in the last 15 minutes. */
  allow(source: string): boolean {
    const now = this.now();
    const network = networkOf(source);
    const times = (this.recent.get(network) ?? []).filter((at) => at > now - UNCOUNTED_WINDOW_MS);
    this.recent.delete(network);
    if (times.length >= UNCOUNTED_PER_NETWORK) {
      this.recent.set(network, times);
      return false;
    }
    this.recent.set(network, [...times, now]);
    if (this.recent.size > MAX_NETWORKS) this.recent.delete(this.recent.keys().next().value ?? network);
    return true;
  }
}

/** The renewal route's answers, as the pairing listener writes them. */
export type RenewalAnswer =
  | { ok: true; challenge: string }
  | { ok: true; token: string }
  | { ok: false; status: number; code: string; message: string };

/**
 * Posts to a computer's renewal route. The computer must show the key `peer.fingerprint` names or, with none
 * saved, a key whose fingerprint names `peer.id`. Resolves with the status and parsed JSON.
 */
export type PostRenewal = (peer: { id: string; name: string; address: string; fingerprint?: string }, body: RenewalRequest | Record<string, never>) => Promise<{ status: number; json: JsonValue | undefined }>;

const challengeSchema = boundary.object({ ok: boundary.literal(true), challenge: boundary.nonEmptyString });
const tokenSchema = boundary.object({ ok: boundary.literal(true), token: boundary.nonEmptyString });
const refusalSchema = boundary.object({ ok: boundary.literal(false), error: boundary.object({ code: boundary.optional(boundary.string) }) });

/** A challenge, `old` for a Pane from before signed requests, or the refusal's code. Throws when the computer doesn't answer. */
export function readChallenge(answer: { status: number; json: JsonValue | undefined }): { challenge: string } | 'old' | { code: string } {
  const challenge = decodeOptionalBoundary(answer.json, challengeSchema)?.challenge;
  if (challenge) return { challenge };
  return answer.status === 404 ? 'old' : { code: decodeOptionalBoundary(answer.json, refusalSchema)?.error.code ?? `HTTP_${answer.status}` };
}

/** The token, or the refusal's code. */
export function readToken(answer: { status: number; json: JsonValue | undefined }): { token: string } | { code: string } {
  const token = decodeOptionalBoundary(answer.json, tokenSchema)?.token;
  if (token) return { token };
  return { code: decodeOptionalBoundary(answer.json, refusalSchema)?.error.code ?? `HTTP_${answer.status}` };
}
