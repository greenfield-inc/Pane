import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3-multiple-ciphers';
import { UsageRepository } from './usageRepository';
import { UsageAggregator } from './usageAggregator';
import { ensureUsageRollup } from './usageRollup';
import type { UsageEvent, UsageRateLimitSample } from '../../../../shared/types/usage';

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 7, 26, 12, 0, 0);

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_rate_limits (
      provider TEXT NOT NULL,
      limit_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      used_percent REAL NOT NULL,
      window_minutes INTEGER,
      resets_at_ms INTEGER,
      plan_type TEXT,
      captured_at_ms INTEGER NOT NULL,
      credits_has INTEGER,
      credits_balance TEXT,
      credits_unlimited INTEGER,
      rate_limit_reached_type TEXT,
      spend_control_reached INTEGER,
      limit_name TEXT,
      PRIMARY KEY (provider, limit_id, scope)
    );
    CREATE TABLE IF NOT EXISTS usage_files (
      path TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      mtime_ms INTEGER NOT NULL,
      offset_bytes INTEGER NOT NULL DEFAULT 0,
      last_scanned_ms INTEGER NOT NULL,
      parser_version INTEGER,
      parse_context TEXT
    );
    CREATE TABLE IF NOT EXISTS usage_events (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
      agent_session_id TEXT,
      cwd TEXT,
      source_path TEXT NOT NULL
    );
  `);
  return db;
}

let db: ReturnType<typeof createDb>;
let repo: UsageRepository;

function seedRateLimit(sample: UsageRateLimitSample) {
  repo.recordRateLimits([sample]);
}

beforeEach(() => {
  db = createDb();
  repo = new UsageRepository(db);
});

describe('UsageRepository.getRateLimits', () => {
  it('returns one row per provider+scope, newest wins', () => {
    seedRateLimit({
      provider: 'codex', limitId: 'old', scope: 'primary',
      usedPercent: 10, windowMinutes: 300, resetsAtMs: NOW + HOUR_MS,
      planType: 'plus', capturedAtMs: NOW - 2 * HOUR_MS,
    });
    seedRateLimit({
      provider: 'codex', limitId: 'new', scope: 'primary',
      usedPercent: 20, windowMinutes: 300, resetsAtMs: NOW + HOUR_MS,
      planType: 'plus', capturedAtMs: NOW - HOUR_MS,
    });

    const limits = repo.getRateLimits(NOW);
    expect(limits).toHaveLength(1);
    expect(limits[0].usedPercent).toBe(20);
  });

  /**
   * Regression (#526 review): a parser-version rescan re-reads the same newest
   * event with the same capturedAtMs. Equal timestamps must overwrite, or the
   * columns added in v4 (credits, limit_name) stay null on upgraded installs.
   */
  it('backfills new columns when the same capture is re-recorded', () => {
    seedRateLimit({
      provider: 'codex', limitId: 'same', scope: 'primary',
      usedPercent: 20, windowMinutes: 300, resetsAtMs: NOW + HOUR_MS,
      planType: 'plus', capturedAtMs: NOW - HOUR_MS,
      creditsHas: null, creditsBalance: null, creditsUnlimited: null,
      rateLimitReachedType: null, spendControlReached: null, limitName: null,
    });
    seedRateLimit({
      provider: 'codex', limitId: 'same', scope: 'primary',
      usedPercent: 20, windowMinutes: 300, resetsAtMs: NOW + HOUR_MS,
      planType: 'plus', capturedAtMs: NOW - HOUR_MS,
      creditsHas: true, creditsBalance: '12.50', creditsUnlimited: false,
      rateLimitReachedType: null, spendControlReached: false, limitName: 'codex_plus',
    });

    const limits = repo.getRateLimits(NOW);
    expect(limits).toHaveLength(1);
    expect(limits[0].limitName).toBe('codex_plus');
    expect(limits[0].creditsBalance).toBe('12.50');
  });

  it('drops expired windows', () => {
    seedRateLimit({
      provider: 'codex', limitId: 'x', scope: 'primary',
      usedPercent: 50, windowMinutes: 300,
      resetsAtMs: NOW - 1000,
      planType: null, capturedAtMs: NOW - 6 * HOUR_MS,
    });

    expect(repo.getRateLimits(NOW)).toHaveLength(0);
  });

  /**
   * Regression: OpenAI plan change drops the 5h window and promotes 7d into
   * the primary slot. Pre-change records had primary=300 + secondary=10080.
   * Post-change records have primary=10080 + no secondary. The old secondary
   * lingered because nothing displaced it and its 7d window hadn't expired.
   * Result: two "7d window" rows instead of one.
   */
  it('retires a scope when a newer capture for the same provider omits it', () => {
    // Pre-Aug-24 regime: primary=5h, secondary=7d
    seedRateLimit({
      provider: 'codex', limitId: 'old-plan', scope: 'primary',
      usedPercent: 20, windowMinutes: 300, resetsAtMs: NOW + HOUR_MS,
      planType: 'pro', capturedAtMs: NOW - 48 * HOUR_MS,
    });
    seedRateLimit({
      provider: 'codex', limitId: 'old-plan', scope: 'secondary',
      usedPercent: 0, windowMinutes: 10080, resetsAtMs: NOW + 5 * 24 * HOUR_MS,
      planType: 'pro', capturedAtMs: NOW - 48 * HOUR_MS,
    });

    // Post-Aug-24 regime: primary=7d only, secondary=null (no record emitted)
    seedRateLimit({
      provider: 'codex', limitId: 'new-plan', scope: 'primary',
      usedPercent: 20, windowMinutes: 10080, resetsAtMs: NOW + 6 * 24 * HOUR_MS,
      planType: 'pro', capturedAtMs: NOW - HOUR_MS,
    });

    const limits = repo.getRateLimits(NOW);
    expect(limits).toHaveLength(1);
    expect(limits[0].scope).toBe('primary');
    expect(limits[0].windowMinutes).toBe(10080);
    expect(limits[0].planType).toBe('pro');
  });

  it('keeps both scopes when they share the same capture time', () => {
    const capturedAt = NOW - HOUR_MS;
    seedRateLimit({
      provider: 'codex', limitId: 'plan', scope: 'primary',
      usedPercent: 30, windowMinutes: 300, resetsAtMs: NOW + HOUR_MS,
      planType: 'plus', capturedAtMs: capturedAt,
    });
    seedRateLimit({
      provider: 'codex', limitId: 'plan', scope: 'secondary',
      usedPercent: 5, windowMinutes: 10080, resetsAtMs: NOW + 6 * 24 * HOUR_MS,
      planType: 'plus', capturedAtMs: capturedAt,
    });

    const limits = repo.getRateLimits(NOW);
    expect(limits).toHaveLength(2);
  });

  it('does not cross-retire between providers', () => {
    seedRateLimit({
      provider: 'codex', limitId: 'a', scope: 'primary',
      usedPercent: 10, windowMinutes: 10080, resetsAtMs: NOW + 6 * 24 * HOUR_MS,
      planType: null, capturedAtMs: NOW - HOUR_MS,
    });
    seedRateLimit({
      provider: 'claude', limitId: 'b', scope: 'primary',
      usedPercent: 20, windowMinutes: 300, resetsAtMs: NOW + HOUR_MS,
      planType: null, capturedAtMs: NOW - 4 * HOUR_MS,
    });

    const limits = repo.getRateLimits(NOW);
    expect(limits).toHaveLength(2);
  });
});

describe('UsageRepository.commitFile', () => {
  const cursor = {
    path: '/t.jsonl', provider: 'claude' as const, sizeBytes: 1, mtimeMs: 1, offsetBytes: 1,
    lastScannedMs: NOW, parserVersion: 5, parseContext: null,
  };
  const event = (overrides: Partial<UsageEvent>): UsageEvent => ({
    provider: 'claude', timestampMs: NOW, model: 'claude-opus-5-5', inputTokens: 10, outputTokens: 1,
    cacheReadTokens: 0, cacheCreationTokens: 100, cacheCreation1hTokens: 40,
    agentSessionId: null, messageId: 'msg', cwd: '/w', ...overrides,
  });
  const commit = (...events: UsageEvent[]) =>
    repo.commitFile(cursor, events.map((item, index) => ({ event: item, byteOffset: index })), NOW);
  const totals = () => new UsageAggregator(db).getTotals(NOW - HOUR_MS, NOW + 2 * HOUR_MS);

  beforeEach(() => ensureUsageRollup(db));

  it('keeps the largest reading of a streamed message, in the events and the hourly totals', () => {
    expect(commit(event({ outputTokens: 1 }), event({ outputTokens: 50, timestampMs: NOW + HOUR_MS }))).toBe(1);
    expect(commit(event({ outputTokens: 20 }))).toBe(0);
    expect(commit(event({ outputTokens: 80 }))).toBe(0);

    expect(repo.countEvents()).toBe(1);
    expect(totals()).toMatchObject({ outputTokens: 80, inputTokens: 10, cacheCreationTokens: 100, messageCount: 1 });
  });

  it('reads a Codex context stored before repeats were tracked', () => {
    db.prepare(`INSERT INTO usage_files (path, provider, size_bytes, mtime_ms, offset_bytes, last_scanned_ms, parser_version, parse_context)
      VALUES ('/c.jsonl', 'codex', 1, 1, 1, 1, 4, '{"model":"gpt-5","sessionId":"s","cwd":"/w"}')`).run();
    expect(repo.getFileCursor('/c.jsonl')?.parseContext).toEqual({ model: 'gpt-5', sessionId: 's', cwd: '/w', lastTotalUsageKey: null });
  });

  it('adds the 1-hour cache column to an older database without losing its events', () => {
    const old = createDb();
    old.exec(`
      CREATE TABLE usage_hourly (
        hour_ms INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, cwd TEXT NOT NULL,
        input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL,
        cache_creation_tokens INTEGER NOT NULL, message_count INTEGER NOT NULL,
        first_ms INTEGER NOT NULL, last_ms INTEGER NOT NULL,
        PRIMARY KEY (hour_ms, provider, model, cwd)
      ) WITHOUT ROWID;
      CREATE TRIGGER usage_hourly_insert AFTER INSERT ON usage_events BEGIN
        INSERT INTO usage_hourly VALUES (NEW.timestamp_ms / 3600000 * 3600000, NEW.provider, NEW.model, '', NEW.input_tokens,
          NEW.output_tokens, NEW.cache_read_tokens, NEW.cache_creation_tokens, 1, NEW.timestamp_ms, NEW.timestamp_ms);
      END;
      INSERT INTO usage_events (id, provider, timestamp_ms, model, output_tokens, cache_creation_tokens, source_path)
      VALUES ('claude:old', 'claude', ${NOW}, 'claude-opus-5-5', 7, 1000000, '/old.jsonl');
    `);
    db = old;
    repo = new UsageRepository(db);
    ensureUsageRollup(db);
    // Every launch runs it again.
    ensureUsageRollup(db);

    expect(totals()).toMatchObject({ outputTokens: 7, cacheCreationTokens: 1_000_000, messageCount: 1 });
    // The old write is priced at the 5-minute rate (5), the new one at the 1-hour rate (8).
    commit(event({ inputTokens: 0, outputTokens: 0, cacheCreationTokens: 1_000_000, cacheCreation1hTokens: 1_000_000 }));
    expect(totals().messageCount).toBe(2);
    expect(totals().estimatedCostUsd).toBeCloseTo(5 + 8 + 7 * 20 / 1_000_000, 6);
  });
});
