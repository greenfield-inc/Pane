import { createHmac, timingSafeEqual } from 'crypto';
import type { IncomingHttpHeaders } from 'http';
import { WEBHOOK_SECRET_MIN_LENGTH, WEBHOOK_VALUE_MAX_LENGTH, type GitHubWebhook, type SessionWebhook, type SessionWebhookEvent, type SignedWebhook } from '../../../../shared/types/sessionWebhook';
import { boundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from '../../../../shared/validation/boundaryDecoder';

/** A call is refused this long after what it reports, or after it was signed for a sender that signs the time. */
const GITHUB_MAX_AGE_MS = 24 * 60 * 60_000;
const SIGNED_MAX_AGE_MS = 5 * 60_000;
/** How far ahead of this computer's clock a sender's may be. */
const MAX_AHEAD_MS = 60 * 60_000;
/** Remember an accepted call for longer than any copy of it could still pass the age checks. */
export const WEBHOOK_REMEMBER_MS = 2 * GITHUB_MAX_AGE_MS;

/** A Standard Webhooks secret, `whsec_` and base64. Some senders show it with the signature's version in front. */
const STANDARD_SECRET = /^(?:v1,)?whsec_(.*)$/s;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** What a call turned out to be, once its signature held. `key` names what it reports, however often it is sent. */
export type WebhookReading =
  | { outcome: 'accepted'; key: string; values: SessionWebhookEvent['values'] }
  | { outcome: 'filtered' | 'test' | 'refused'; detail: string };

/**
 * Whether `body`, exactly as it arrived, was signed with `secret`. The answer is all it gives: a caller
 * without the secret is told nothing about why.
 */
export function isSignedCall(from: SessionWebhook['from'], secret: string, headers: IncomingHttpHeaders, body: Buffer): boolean {
  if (from === 'github') {
    const sent = /^sha256=([0-9a-f]{64})$/i.exec(single(headers['x-hub-signature-256']))?.[1];
    return sent !== undefined && timingSafeEqual(Buffer.from(sent, 'hex'), createHmac('sha256', secret).update(body).digest());
  }
  const id = single(headers['webhook-id']);
  const time = single(headers['webhook-timestamp']);
  if (!/^[\x21-\x7e]{1,256}$/.test(id) || !/^\d{1,12}$/.test(time)) return false;
  const expected = standardKeys(secret).map(key => createHmac('sha256', key).update(`${id}.${time}.`).update(body).digest());
  // A sender that is changing its secret signs with both, so any one may match.
  return single(headers['webhook-signature']).split(' ').slice(0, 10).some(signature => {
    const sent = signature.startsWith('v1,') ? Buffer.from(signature.slice(3), 'base64') : null;
    return expected.some(right => sent?.length === right.length && timingSafeEqual(sent, right));
  });
}

/**
 * What a sender may have signed with: the bytes in a secret that starts with `whsec_`. Without that, senders
 * differ: some sign with the text itself, others show only the base64 of the bytes.
 */
function standardKeys(secret: string): Buffer[] {
  const encoded = STANDARD_SECRET.exec(secret)?.[1];
  if (encoded !== undefined) return [Buffer.from(encoded, 'base64')];
  const decoded = BASE64.test(secret) ? Buffer.from(secret, 'base64') : Buffer.alloc(0);
  return [Buffer.from(secret), ...(decoded.length >= WEBHOOK_SECRET_MIN_LENGTH ? [decoded] : [])];
}

/**
 * Why a secret the person pasted can't be used. A sender's page may show dots in place of it; saved like that, the
 * key would be one that anyone can guess.
 */
export function secretProblem(from: SessionWebhook['from'], secret: string): string | null {
  if (secret.length < WEBHOOK_SECRET_MIN_LENGTH) return `A webhook's secret needs at least ${WEBHOOK_SECRET_MIN_LENGTH} characters.`;
  const encoded = from === 'signed' ? STANDARD_SECRET.exec(secret)?.[1] : undefined;
  const whole = /^[\x20-\x7e]+$/.test(secret) && new Set(secret).size >= 6
    && (encoded === undefined || (BASE64.test(encoded) && Buffer.from(encoded, 'base64').length >= WEBHOOK_SECRET_MIN_LENGTH));
  return whole ? null : 'This is not a whole secret; part of it looks hidden.';
}

/** One header's value; '' when it is missing. Node joins a repeated one with commas, which then matches nothing. */
function single(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** What a signed call says, against what the trigger waits for. Reads only the body and the headers that were signed. */
export function readWebhookCall(webhook: SessionWebhook, headers: IncomingHttpHeaders, body: Buffer, now: number): WebhookReading {
  const call = parseObject(body);
  if (!call) return { outcome: 'refused', detail: webhook.from === 'github' ? 'Not JSON. On GitHub, set Content type to application/json' : 'Not a JSON object' };
  return webhook.from === 'github' ? readGithubCall(webhook, call, now) : readSignedCall(webhook, headers, call, now);
}

function parseObject(body: Buffer): JsonObject | undefined {
  try {
    return decodeOptionalBoundary(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)), boundary.jsonObject);
  } catch {
    return undefined;
  }
}

const githubTestSchema = boundary.object({
  zen: boundary.string,
  hook_id: boundary.number,
  hook: boundary.optional(boundary.object({ events: boundary.optional(boundary.array(boundary.string)) })),
});
const githubRunSchema = boundary.object({
  action: boundary.string,
  repository: boundary.object({ full_name: boundary.string, default_branch: boundary.string }),
  workflow_run: boundary.object({
    id: boundary.number,
    run_attempt: boundary.number,
    name: boundary.optional(boundary.nullable(boundary.string)),
    head_branch: boundary.nullable(boundary.string),
    head_sha: boundary.string,
    event: boundary.string,
    conclusion: boundary.optional(boundary.nullable(boundary.string)),
    updated_at: boundary.string,
    head_repository: boundary.optional(boundary.nullable(boundary.object({ full_name: boundary.string }))),
  }),
});

/** What only people with write access start. A pull request, comment, star or fork can come from anyone. */
const TEAM_EVENTS: ReadonlySet<string> = new Set(['push', 'schedule', 'workflow_dispatch', 'repository_dispatch']);
const FAILED: ReadonlySet<string> = new Set(['failure', 'timed_out', 'startup_failure']);
const CONCLUSIONS: ReadonlySet<string> = new Set([...FAILED, 'success', 'neutral', 'cancelled', 'skipped', 'action_required', 'stale']);

function readGithubCall(webhook: GitHubWebhook, call: JsonObject, now: number): WebhookReading {
  const filtered = (detail: string) => ({ outcome: 'filtered' as const, detail });
  const test = decodeOptionalBoundary(call, githubTestSchema);
  if (test) {
    const events = test.hook?.events;
    const sendsRuns = !events || events.includes('*') || events.includes('workflow_run');
    return { outcome: 'test', detail: sendsRuns ? 'GitHub’s test call arrived' : 'GitHub’s test call arrived, but Workflow runs is not turned on there' };
  }
  const event = decodeOptionalBoundary(call, githubRunSchema);
  if (!event) return filtered('Not a workflow run');
  const { repository, workflow_run: run } = event;
  const same = (name: string | undefined) => name?.toLowerCase() === webhook.repository.toLowerCase();
  if (!same(repository.full_name)) return filtered('Another repository');
  if (event.action !== 'completed') return filtered('Not finished yet');
  // A stranger's fork can name its branch main too.
  if (!same(run.head_repository?.full_name)) return filtered('From a fork');
  if (!TEAM_EVENTS.has(run.event)) return filtered('Started by a pull request or something else anyone can cause');
  if (run.head_branch !== (webhook.branch ?? repository.default_branch)) return filtered('Another branch');
  const conclusion = run.conclusion ?? '';
  if (!CONCLUSIONS.has(conclusion)) return filtered('No result Pane knows');
  const wanted = webhook.result === 'any' ? conclusion !== 'skipped' : webhook.result === 'success' ? conclusion === 'success' : FAILED.has(conclusion);
  if (!wanted) return filtered(`Ended as ${conclusion.replace(/_/g, ' ')}`);
  if (!Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.run_attempt) || !/^[0-9a-f]{40,64}$/.test(run.head_sha)) return { outcome: 'refused', detail: 'A workflow run Pane can’t read' };
  const old = ageProblem(Date.parse(run.updated_at), now, GITHUB_MAX_AGE_MS);
  if (old) return { outcome: 'refused', detail: old };
  // Everything but the workflow's name is checked above or built here, so nobody outside the repository writes any of it.
  return {
    outcome: 'accepted',
    // The run itself, not GitHub's delivery id: that header isn't signed, so a copied call could change it.
    key: `run:${run.id}:${run.run_attempt}`,
    values: [
      { name: 'repository', value: webhook.repository },
      { name: 'workflow', value: outsideValue(run.name ?? '') },
      { name: 'branch', value: outsideValue(run.head_branch) },
      { name: 'commit', value: run.head_sha },
      { name: 'run id', value: String(run.id) },
      { name: 'attempt', value: String(run.run_attempt) },
      { name: 'result', value: conclusion },
      { name: 'link', value: `https://github.com/${webhook.repository}/actions/runs/${run.id}` },
    ],
  };
}

function readSignedCall(webhook: SignedWebhook, headers: IncomingHttpHeaders, call: JsonObject, now: number): WebhookReading {
  const old = ageProblem(Number(single(headers['webhook-timestamp'])) * 1000, now, SIGNED_MAX_AGE_MS, SIGNED_MAX_AGE_MS);
  if (old) return { outcome: 'refused', detail: old };
  return {
    outcome: 'accepted',
    key: `id:${single(headers['webhook-id'])}`,
    values: webhook.fields.map(name => ({ name, value: fieldValue(call, name) })),
  };
}

function ageProblem(at: number, now: number, maxAge: number, maxAhead = MAX_AHEAD_MS): string | null {
  if (!Number.isFinite(at)) return 'It says no time';
  if (now - at > maxAge) return 'Too old';
  return at - now > maxAhead ? 'Its time is ahead of this computer’s clock' : null;
}

/** The value at `path` (`data.status`), as text: only a field the call itself has, and only a single value. */
function fieldValue(call: JsonObject, path: string): string {
  let current: JsonValue | undefined = call;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return '(not in the call)';
    // SAFETY: the check above found `key` on this object or list.
    current = (current as JsonObject)[key];
  }
  if (typeof current === 'string') return outsideValue(current);
  // JSON.parse rounds a larger whole number, and a rounded id names something else.
  if (typeof current === 'number' && Number.isInteger(current) && !Number.isSafeInteger(current)) return '(a number too large to read)';
  return current !== null && typeof current === 'object' ? '(more than one value)' : String(current);
}

/**
 * One short line of someone else's text. Characters nobody can see (controls, right-to-left marks, zero-width,
 * tags, variation selectors, private use) go: they can carry words a person reading the chat would miss.
 */
export function outsideValue(text: string): string {
  const line = text.replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\u115F\u1160\u17B4\u17B5\u3164\uFFA0\u034F\u180B-\u180F\u2800\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]/gu, '').trim();
  const characters = [...line];
  return characters.length <= WEBHOOK_VALUE_MAX_LENGTH ? line : `${characters.slice(0, WEBHOOK_VALUE_MAX_LENGTH - 1).join('')}…`;
}
