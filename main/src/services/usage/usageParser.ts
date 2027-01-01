import type { UsageEvent, UsageProvider, UsageRateLimitSample } from '../../../../shared/types/usage';
import {
  boundary,
  decodeBoundary,
  decodeOptionalBoundary,
  type JsonObject,
  type JsonValue,
} from '../../../../shared/validation/boundaryDecoder';

/**
 * Transcript line -> {@link UsageEvent}. Pure: no filesystem, no clock.
 *
 * Transcript shapes drift between CLI releases, so JSON crosses the shared
 * boundary decoder before fields are read, and unrecognised lines yield null.
 * A malformed line must never abort a scan.
 */

// Absent fields are common and return early: a failed decode costs a throw.
function asObject(value: JsonValue | undefined): JsonObject | null {
  if (value === undefined) return null;
  return decodeOptionalBoundary(value, boundary.jsonObject) ?? null;
}

function asNumber(value: JsonValue | undefined): number {
  if (value === undefined) return 0;
  const number = decodeOptionalBoundary(value, boundary.number);
  return number !== undefined && Number.isFinite(number) ? number : 0;
}

function asString(value: JsonValue | undefined): string | null {
  if (value === undefined) return null;
  const string = decodeOptionalBoundary(value, boundary.string);
  return string && string.length > 0 ? string : null;
}

function toEpochMs(value: JsonValue | undefined): number | null {
  const raw = asString(value);
  if (raw) {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? null : parsed;
  }
  const number = decodeOptionalBoundary(value, boundary.number);
  if (number === undefined || !Number.isFinite(number)) return null;
  // Codex has used both seconds and milliseconds over time.
  return number > 1e12 ? number : number * 1000;
}

/**
 * Cache-creation tokens are reported either as a flat count or, in newer
 * Claude builds, as a breakdown object keyed by TTL. Sum whatever is there.
 */
function readCacheCreation(usage: JsonObject): number {
  const flat = asNumber(usage.cache_creation_input_tokens);
  if (flat > 0) return flat;

  const breakdown = usage.cache_creation;
  const breakdownObject = asObject(breakdown);
  if (breakdownObject) {
    return Object.values(breakdownObject).reduce<number>((sum, entry) => sum + asNumber(entry), 0);
  }
  return 0;
}

/** The 1-hour part of the cache writes; only the breakdown object states it. */
function readCacheCreation1h(usage: JsonObject, cacheCreationTokens: number): number {
  return Math.min(asNumber(asObject(usage.cache_creation)?.ephemeral_1h_input_tokens), cacheCreationTokens);
}

function buildEvent(
  provider: UsageProvider,
  usage: JsonObject,
  meta: { model: string; timestampMs: number; messageId: string | null; agentSessionId: string | null; cwd: string | null }
): UsageEvent | null {
  const inputTokens = asNumber(usage.input_tokens);
  const outputTokens = asNumber(usage.output_tokens);
  const cacheReadTokens = asNumber(usage.cache_read_input_tokens);
  const cacheCreationTokens = readCacheCreation(usage);

  // A usage object with no tokens at all carries no information.
  if (inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens === 0) return null;

  return {
    provider,
    timestampMs: meta.timestampMs,
    model: meta.model,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    cacheCreation1hTokens: readCacheCreation1h(usage, cacheCreationTokens),
    agentSessionId: meta.agentSessionId,
    messageId: meta.messageId,
    cwd: meta.cwd,
  };
}

/** The fields read from an assistant message. Its content, often most of the line, is not copied. */
const claudeMessageSchema = boundary.object({
  id: boundary.optional(boundary.json),
  model: boundary.optional(boundary.json),
  usage: boundary.optional(boundary.json),
});

/**
 * Claude Code transcript line.
 *
 * Assistant entries carry `message.usage`; the timestamp, `sessionId` and
 * `cwd` live at the top level.
 */
export function parseClaudeLine(record: JsonObject, fallbackTimestampMs: number): UsageEvent | null {
  if (record.type !== 'assistant') return null;

  const message = decodeOptionalBoundary(record.message, claudeMessageSchema);
  if (!message) return null;
  // Claude Code writes its own error notices as assistant turns; no model ran.
  if (message.model === '<synthetic>') return null;

  const usage = asObject(message.usage);
  if (!usage) return null;

  return buildEvent('claude', usage, {
    model: asString(message.model) ?? 'unknown',
    timestampMs: toEpochMs(record.timestamp) ?? fallbackTimestampMs,
    messageId: asString(message.id),
    agentSessionId: asString(record.sessionId),
    cwd: asString(record.cwd),
  });
}

/**
 * Rolling per-file state for the Codex parser.
 *
 * Codex's `token_count` events carry no model, session id or cwd — those
 * arrive earlier in the file on `session_meta` / `turn_context` lines. The
 * scanner threads one context per transcript so each usage event can be
 * attributed correctly.
 */
export interface CodexParseContext {
  model: string | null;
  sessionId: string | null;
  cwd: string | null;
  /** The session's running total at the last counted event, to recognise a repeat of it. */
  lastTotalUsageKey: string | null;
  /** Newest quota state seen in this file, keyed by `${limitId}:${scope}`. */
  rateLimits: Map<string, UsageRateLimitSample>;
}

/**
 * The part of a Codex context that has to outlive a single scan.
 *
 * A transcript is read in pieces as the agent appends to it, and the lines that
 * carry the attribution are at the top — `session_meta` is the file's first
 * line. A pass that resumes at a byte offset never sees them again, so what
 * they said is stored with the file's cursor and handed back in.
 *
 * Quota samples are deliberately not part of this: they live in their own
 * table, and replaying an old sample would move a rolling window backwards.
 */
export interface CodexContextSnapshot {
  model: string | null;
  sessionId: string | null;
  cwd: string | null;
  lastTotalUsageKey: string | null;
}

export function createCodexContext(seed?: CodexContextSnapshot | null): CodexParseContext {
  return {
    model: seed?.model ?? null,
    sessionId: seed?.sessionId ?? null,
    cwd: seed?.cwd ?? null,
    lastTotalUsageKey: seed?.lastTotalUsageKey ?? null,
    rateLimits: new Map(),
  };
}

/** What a later pass needs to attribute usage the same way this one did. */
export function snapshotCodexContext(context: CodexParseContext): CodexContextSnapshot {
  return {
    model: context.model,
    sessionId: context.sessionId,
    cwd: context.cwd,
    lastTotalUsageKey: context.lastTotalUsageKey,
  };
}

/**
 * Pull Codex's self-reported quota state out of a `token_count` event.
 *
 * This is the accurate answer to "how much have I used": the provider states
 * it directly, rather than us inferring it from token sums.
 */
function collectCodexRateLimits(
  payload: JsonObject,
  capturedAtMs: number,
  context: CodexParseContext
): void {
  const rateLimits = payload.rate_limits;
  const rateLimitObject = asObject(rateLimits);
  if (!rateLimitObject) return;

  const limitId = asString(rateLimitObject.limit_id) ?? 'codex';
  const planType = asString(rateLimitObject.plan_type);
  const limitName = asString(rateLimitObject.limit_name);
  const rateLimitReachedType = asString(rateLimitObject.rate_limit_reached_type);
  const spendControlReached = rateLimitObject.spend_control_reached === true ? true
    : rateLimitObject.spend_control_reached === false ? false
    : null;

  const credits = asObject(rateLimitObject.credits);
  const creditsHas = credits?.has_credits === true ? true
    : credits?.has_credits === false ? false
    : null;
  const creditsBalance = credits ? asString(credits.balance) : null;
  const creditsUnlimited = credits?.unlimited === true ? true
    : credits?.unlimited === false ? false
    : null;

  for (const scope of ['primary', 'secondary'] as const) {
    const entry = asObject(rateLimitObject[scope]);
    if (!entry) continue;

    const usedPercent = asNumber(entry.used_percent);
    const windowMinutes = asNumber(entry.window_minutes);
    // `resets_at` is epoch seconds.
    const resetsAt = asNumber(entry.resets_at);

    const sample: UsageRateLimitSample = {
      provider: 'codex',
      limitId,
      scope,
      usedPercent,
      windowMinutes: windowMinutes > 0 ? windowMinutes : null,
      resetsAtMs: resetsAt > 0 ? resetsAt * 1000 : null,
      planType,
      capturedAtMs,
      creditsHas,
      creditsBalance,
      creditsUnlimited,
      rateLimitReachedType,
      spendControlReached,
      limitName,
    };

    const key = `${limitId}:${scope}`;
    const existing = context.rateLimits.get(key);
    if (!existing || existing.capturedAtMs <= capturedAtMs) {
      context.rateLimits.set(key, sample);
    }
  }
}

/**
 * Codex transcript line.
 *
 * Real shape, as written by the Codex CLI:
 *
 *   {"type":"event_msg","timestamp":"…","payload":{"type":"token_count",
 *     "info":{"last_token_usage":{input_tokens,cached_input_tokens,
 *       cache_write_input_tokens,output_tokens,reasoning_output_tokens,
 *       total_tokens}, "total_token_usage":{…}}}}
 *
 * **`total_token_usage` is cumulative for the session** — summing it would
 * multiply the real figure many times over. Only `last_token_usage`, the delta
 * for the turn that just finished, may be accumulated. Codex also writes the
 * event again when only the quota changed; the running total has not moved then,
 * so the repeat is not counted.
 *
 * OpenAI reports `input_tokens` inclusive of `cached_input_tokens`, so the
 * cached part is subtracted out to keep the two priced separately.
 */
export function parseCodexLine(
  record: JsonObject,
  fallbackTimestampMs: number,
  context?: CodexParseContext
): UsageEvent | null {
  const payload = asObject(record.payload);

  // Context-carrying lines: remember what later usage events will need.
  if (context) {
    if (record.type === 'session_meta' && payload) {
      context.sessionId = asString(payload.id) ?? context.sessionId;
      context.cwd = asString(payload.cwd) ?? context.cwd;
      context.model = asString(payload.model) ?? context.model;
    } else if ((record.type === 'turn_context' || record.type === 'world_state') && payload) {
      context.model = asString(payload.model) ?? context.model;
      context.cwd = asString(payload.cwd) ?? context.cwd;
    }
  }

  if (record.type !== 'event_msg' || !payload || payload.type !== 'token_count') return null;

  const timestampMs = toEpochMs(record.timestamp) ?? fallbackTimestampMs;
  if (context) collectCodexRateLimits(payload, timestampMs, context);

  const info = asObject(payload.info);
  const last = asObject(info?.last_token_usage);
  if (!last) return null;

  const total = asObject(info?.total_token_usage);
  if (context && total) {
    const totalUsageKey = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens',
      'reasoning_output_tokens', 'total_tokens'].map(field => asNumber(total[field])).join(':');
    if (totalUsageKey === context.lastTotalUsageKey) return null;
    context.lastTotalUsageKey = totalUsageKey;
  }

  const cachedInput = asNumber(last.cached_input_tokens);
  const totalInput = asNumber(last.input_tokens);

  const normalized = {
    // Fresh (uncached) input, so cache reads are not billed twice.
    input_tokens: Math.max(totalInput - cachedInput, 0),
    output_tokens: asNumber(last.output_tokens),
    cache_read_input_tokens: cachedInput,
    cache_creation_input_tokens: asNumber(last.cache_write_input_tokens),
  } satisfies JsonObject;

  return buildEvent('codex', normalized, {
    model: context?.model ?? asString(payload.model) ?? 'codex',
    timestampMs,
    // token_count events have no id; the scanner falls back to path:offset.
    messageId: null,
    agentSessionId: context?.sessionId ?? null,
    cwd: context?.cwd ?? null,
  });
}

/**
 * What a line must contain to matter: the name of an entry type the parser reads. JSON can
 * also spell a letter or underscore as an escape (`\u0061`), so a line with one is kept too.
 */
const RELEVANT_LINE = {
  claude: /"assistant"|\\u00[567]/,
  codex: /"(?:token_count|session_meta|turn_context|world_state)"|\\u00[567]/,
} satisfies Record<UsageProvider, RegExp>;

/**
 * Whether a raw line can matter to {@link parseUsageLine}. Most transcript bytes are tool
 * output that cannot, and this rules them out without decoding them. It may keep a line
 * that turns out to carry nothing, but never drops one that counts.
 */
export function mayCarryUsage(provider: UsageProvider, line: Buffer): boolean {
  // Latin-1 maps each byte to one character, so this is a plain copy and ASCII stays intact.
  return RELEVANT_LINE[provider].test(line.toString('latin1'));
}

/**
 * Parse one raw JSONL line for a provider. Returns `null` for blank lines,
 * malformed JSON, and lines that carry no token accounting.
 */
export function parseUsageLine(
  provider: UsageProvider,
  line: string,
  fallbackTimestampMs: number,
  context?: CodexParseContext
): UsageEvent | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed[0] !== '{') return null;

  let record: JsonObject;
  try {
    record = decodeBoundary(JSON.parse(trimmed), boundary.jsonObject);
  } catch {
    return null;
  }

  return provider === 'claude'
    ? parseClaudeLine(record, fallbackTimestampMs)
    : parseCodexLine(record, fallbackTimestampMs, context);
}

/**
 * Stable row id. Prefers the provider's message id; falls back to the file
 * offset so re-scanning the same bytes cannot double-count.
 */
export function usageEventId(event: UsageEvent, sourcePath: string, byteOffset: number): string {
  return event.messageId
    ? `${event.provider}:${event.messageId}`
    : `${sourcePath}:${byteOffset}`;
}
