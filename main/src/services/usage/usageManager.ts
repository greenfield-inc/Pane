import { existsSync } from 'fs';
import { createPausableInterval, type PausableInterval } from '../../utils/pausableInterval';
import { mapWithConcurrency } from '../../utils/concurrency';
import { stat } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';
import { glob } from 'glob';
import { databaseService } from '../database';
import { UsageRepository, type UsageFileCursor } from './usageRepository';
import { UsageAggregator, resolveReportRange } from './usageAggregator';
import { isFileUnchanged, resolveStartOffset, scanJsonlFile } from './jsonlScanner';
import type { CodexContextSnapshot } from './usageParser';
import { getPricingSource } from './modelPricing';
import { OpenRouterPriceProvider } from './openRouterPriceProvider';
import { getAppDirectory } from '../../utils/appDirectory';
import { agentLogsDirectory } from '../archiveRetention';
import { readUsageAccounts } from './usageAccounts';
import { getUsageMachineIdentity } from './usageMachineId';
import type { LeaderboardSnapshot } from '../../../../shared/types/leaderboard';
import {
  DEFAULT_USAGE_RANGE_DAYS,
  USAGE_PARSER_VERSION,
  USAGE_RETENTION_DAYS,
  type UsageEvent,
  type UsageIndexStatus,
  type UsageByPaneReport,
  type UsageProvider,
  type UsageRateLimitSample,
  type UsageReport,
  type UsageReportRequest,
  type UsageTotals,
} from '../../../../shared/types/usage';

interface TranscriptRoot {
  provider: UsageProvider;
  path: string;
}

interface PaneCostsReport {
  fromMs: number;
  toMs: number;
  pricingAsOf: string;
  byPane: UsageByPaneReport;
  totals: UsageTotals;
}

/** Yield to the event loop every N files so a first scan never blocks the UI. */
const YIELD_EVERY_FILES = 25;
/** Bounded concurrency for parallel file stat checks and transcript JSONL scans. */
const STAT_CONCURRENCY = 16;
const SCAN_CONCURRENCY = 6;
/** Complete discovery runs even when CLI transcript roots do not exist yet. */
const USAGE_POLL_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

interface PendingFileCommit {
  cursor: UsageFileCursor;
  events: Array<{ event: UsageEvent; byteOffset: number }>;
  nowMs: number;
  replaceExisting: boolean;
  rateLimits: UsageRateLimitSample[];
}

interface PendingFileScan {
  path: string;
  provider: UsageProvider;
  sizeBytes: number;
  mtimeMs: number;
  startOffset: number;
  seedContext: CodexContextSnapshot | null;
  replaceExisting: boolean;
}

function transcriptRoots(): TranscriptRoot[] {
  const home = homedir();
  const homeRoots: TranscriptRoot[] = [
    { provider: 'claude', path: join(home, '.claude', 'projects') },
    { provider: 'codex', path: join(home, '.codex', 'sessions') },
  ];
  // Logs Pane kept from folders it deleted (archiveRetention.ts); moved, never copied, so nothing counts twice.
  return [...homeRoots, ...homeRoots.map(root => ({ provider: root.provider, path: join(agentLogsDirectory(), root.provider) }))];
}

/**
 * Indexes agent CLI transcripts so the usage page can report tokens, cost and
 * rolling-window utilisation.
 *
 * Read-only by construction: it never writes to, creates or deletes anything
 * under `~/.claude` or `~/.codex`.
 *
 * Known limitation: only the Electron host's home directory is scanned. On
 * Windows with WSL-based projects the agents write inside the distro's home,
 * which this does not reach.
 */
export class UsageManager {
  constructor(private readonly dependencies: {
    roots?: () => TranscriptRoot[];
    repository?: UsageRepository;
    scanFile?: typeof scanJsonlFile;
    createPriceProvider?: () => Pick<OpenRouterPriceProvider, 'start' | 'stop' | 'setPaused'>;
  } = {}) {}

  // Resolved on first use, not in the constructor: this module is imported at
  // load time and the database handle is only guaranteed after initialisation.
  private repositoryRef: UsageRepository | null = null;
  private aggregatorRef: UsageAggregator | null = null;
  private priceProvider: Pick<OpenRouterPriceProvider, 'start' | 'stop' | 'setPaused'> | null = null;
  private polling: PausableInterval | undefined;
  private paused = false;
  private started = false;
  private generation = 0;
  private scanQueue: Promise<void> = Promise.resolve();
  private pendingScan: Promise<void> | null = null;
  private scanCompleteListener: (() => void) | undefined;

  private status: UsageIndexStatus = {
    lastScanStartedMs: null,
    lastScanFinishedMs: null,
    filesTracked: 0,
    eventsIndexed: 0,
    missingRoots: [],
    scanning: false,
    filesScanned: 0,
    filesTotal: 0,
    lastError: null,
  };

  private get repository(): UsageRepository {
    if (!this.repositoryRef) this.repositoryRef = this.dependencies.repository ?? new UsageRepository(databaseService.getDb());
    return this.repositoryRef;
  }

  private get aggregator(): UsageAggregator {
    if (!this.aggregatorRef) this.aggregatorRef = new UsageAggregator(databaseService.getDb());
    return this.aggregatorRef;
  }

  /** Call after `app.whenReady()` — never at module load. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    this.priceProvider = this.dependencies.createPriceProvider?.() ?? new OpenRouterPriceProvider(getAppDirectory());
    this.priceProvider.start();
    this.priceProvider.setPaused(this.paused);

    try {
      this.repository.pruneOlderThan(Date.now() - USAGE_RETENTION_DAYS * DAY_MS);
    } catch (error) {
      console.error('[Usage] Retention sweep failed:', error);
    }

    void this.requestScan();
    this.polling = createPausableInterval(() => void this.requestScan(), USAGE_POLL_INTERVAL_MS);
    this.polling.setPaused(this.paused);
  }

  /** While paused (nobody is looking), scheduled scans and price refreshes wait; one runs on resume if any was due. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    this.polling?.setPaused(paused);
    this.priceProvider?.setPaused(paused);
  }

  /** Called after every scan that read every file without an error. */
  onScanComplete(listener: () => void): void {
    this.scanCompleteListener = listener;
  }

  stop(): void {
    this.started = false;
    this.priceProvider?.stop();
    this.priceProvider = null;
    this.polling?.stop();
    this.polling = undefined;
    this.generation += 1;
    this.pendingScan = null;
    this.status = { ...this.status, scanning: false };
  }

  getStatus(): UsageIndexStatus {
    return {
      ...this.status,
      filesTracked: this.safeCount(() => this.repository.countFiles()),
      eventsIndexed: this.safeCount(() => this.repository.countEvents()),
    };
  }

  /** Force a full re-scan; used by the page's refresh action. */
  async rescan(): Promise<UsageIndexStatus> {
    await this.requestScan();
    return this.getStatus();
  }

  getReport(request?: UsageReportRequest): UsageReport {
    const nowMs = Date.now();
    const { fromMs, toMs, bucket } = resolveReportRange(request, nowMs, DEFAULT_USAGE_RANGE_DAYS);
    const providers = request?.providers;

    return {
      totals: this.aggregator.getTotals(fromMs, toMs, providers),
      series: this.aggregator.getSeries(fromMs, toMs, bucket, providers, request?.dayBoundariesMs),
      byModel: this.aggregator.getByModel(fromMs, toMs, providers),
      byProject: this.aggregator.getByProject(fromMs, toMs, providers),
      byPane: this.aggregator.getByPane(fromMs, toMs, providers),
      rateLimits: this.safeRateLimits(nowMs, providers),
      accounts: readUsageAccounts().filter(account => !providers?.length || providers.includes(account.provider)),
      index: this.getStatus(),
      pricingAsOf: getPricingSource(),
    };
  }

  /** This machine's last `windowDays` UTC days for the leaderboard, with the id that tells its transcripts apart. */
  async getLeaderboardSnapshot(windowDays = DEFAULT_USAGE_RANGE_DAYS): Promise<LeaderboardSnapshot> {
    return { ...await getUsageMachineIdentity(), ...this.aggregator.getLeaderboardUsage(Date.now(), windowDays) };
  }

  async getPaneCosts(request?: UsageReportRequest): Promise<PaneCostsReport> {
    // A short-lived Pane can start and finish between two four-hour scans. Reconcile
    // its transcripts on demand, including when the last scan overlapped the archive.
    await this.scanQueue;
    const since = this.status.lastScanStartedMs;
    if (since === null || this.status.lastError || this.aggregator.hasArchiveSince(since)) {
      await this.requestScan();
    }
    const { fromMs, toMs } = resolveReportRange(request, Date.now(), DEFAULT_USAGE_RANGE_DAYS);
    const providers = request?.providers;
    return {
      fromMs,
      toMs,
      pricingAsOf: getPricingSource(),
      byPane: this.aggregator.getByPane(fromMs, toMs, providers),
      totals: this.aggregator.getTotals(fromMs, toMs, providers),
    };
  }

  /** Quota state, narrowed to the providers the page is showing. */
  private safeRateLimits(nowMs: number, providers?: UsageProvider[]): UsageRateLimitSample[] {
    try {
      const samples = this.repository.getRateLimits(nowMs);
      if (!providers || providers.length === 0) return samples;
      return samples.filter(sample => providers.includes(sample.provider));
    } catch {
      return [];
    }
  }

  private safeCount(read: () => number): number {
    try {
      return read();
    } catch {
      return 0;
    }
  }

  /** Coalesce queued refreshes, but always follow an active scan with a fresh pass. */
  private requestScan(): Promise<void> {
    if (this.pendingScan) return this.pendingScan;
    const generation = this.generation;
    const scan = this.scanQueue.then(async () => {
      if (generation !== this.generation) return;
      this.pendingScan = null;
      await this.runFullScan(generation);
    });
    this.pendingScan = scan;
    this.scanQueue = scan;
    return scan;
  }

  private async runFullScan(generation: number): Promise<void> {
    this.status = { ...this.status, scanning: true, lastScanStartedMs: Date.now(), filesScanned: 0, filesTotal: 0 };
    let scanError: string | null = null;
    const recordError = (filePath: string, message: string): void => {
      if (scanError === null) {
        scanError = message;
        console.warn(`[Usage] Skipped ${filePath}:`, scanError);
      }
    };

    try {
      const roots = this.dependencies.roots?.() ?? transcriptRoots();
      const existingRoots: TranscriptRoot[] = [];
      const missingRoots: string[] = [];
      for (const root of roots) {
        if (existsSync(root.path)) existingRoots.push(root);
        else missingRoots.push(root.path);
      }
      this.status.missingRoots = missingRoots;

      const rootMatches = await Promise.all(
        existingRoots.map(async (root) => {
          const matches = await glob('**/*.jsonl', { cwd: root.path, absolute: true, nodir: true });
          return matches.map(path => ({ path, provider: root.provider }));
        }),
      );
      if (generation !== this.generation) return;

      const files = rootMatches.flat();
      this.status.filesTotal = files.length;
      if (files.length === 0) return;

      const cursors = this.repository.getAllFileCursors();

      const statResults = await mapWithConcurrency(
        files,
        STAT_CONCURRENCY,
        async (file): Promise<PendingFileScan | null> => {
          if (generation !== this.generation) return null;
          try {
            const pending = await this.statForScan(file.path, file.provider, cursors, generation);
            if (generation !== this.generation) return null;
            if (pending !== null) return pending;
          } catch (error) {
            if (generation !== this.generation) return null;
            // Keep indexing readable files, but report the pass as incomplete.
            recordError(file.path, error instanceof Error ? error.message : String(error));
          }
          if (generation !== this.generation) return null;
          this.status.filesScanned += 1;
          if (this.status.filesScanned % YIELD_EVERY_FILES === 0) {
            await new Promise<void>(resolve => setImmediate(resolve));
          }
          return null;
        },
      );
      if (generation !== this.generation) return;

      const pendingScans = statResults.filter((item): item is PendingFileScan => item !== null);
      const pendingCommits: PendingFileCommit[] = [];
      const flushCommits = (): void => {
        if (pendingCommits.length === 0 || generation !== this.generation) return;
        const batch = pendingCommits.splice(0, pendingCommits.length);
        this.repository.commitFiles(batch);
        const rateLimits = batch.flatMap(entry => entry.rateLimits);
        if (rateLimits.length > 0) this.repository.recordRateLimits(rateLimits);
      };

      await mapWithConcurrency(pendingScans, SCAN_CONCURRENCY, async (pending) => {
        if (generation !== this.generation) return;
        try {
          const commit = await this.scanPending(pending, generation);
          if (generation !== this.generation) return;
          if (commit) {
            pendingCommits.push(commit);
            if (pendingCommits.length >= YIELD_EVERY_FILES) {
              flushCommits();
            }
          }
        } catch (error) {
          if (generation !== this.generation) return;
          // Keep indexing readable files, but report the pass as incomplete.
          recordError(pending.path, error instanceof Error ? error.message : String(error));
        }
        if (generation !== this.generation) return;
        this.status.filesScanned += 1;
        if (this.status.filesScanned % YIELD_EVERY_FILES === 0) {
          flushCommits();
          await new Promise<void>(resolve => setImmediate(resolve));
        }
      });
      flushCommits();
    } catch (error) {
      if (generation !== this.generation) return;
      scanError = error instanceof Error ? error.message : String(error);
      console.error('[Usage] Scan failed:', error);
    } finally {
      if (generation === this.generation) {
        this.status = {
          ...this.status,
          scanning: false,
          lastError: scanError,
          // Preserve the last successful reconciliation across errors and stop.
          lastScanFinishedMs: scanError === null ? Date.now() : this.status.lastScanFinishedMs,
        };
        if (scanError === null) this.scanCompleteListener?.();
      }
    }
  }

  /**
   * Stat one discovered transcript against the preloaded cursor map. Files
   * whose size and mtime are unchanged return null without being opened.
   */
  private async statForScan(
    path: string,
    provider: UsageProvider,
    cursors: ReadonlyMap<string, UsageFileCursor>,
    generation: number,
  ): Promise<PendingFileScan | null> {
    try {
      const stats = await stat(path);
      if (generation !== this.generation) return null;
      let recorded = cursors.get(path) ?? null;

      // A parser fix must reach transcripts that were already indexed, so a
      // version mismatch re-reads the file in full and replaces its rows.
      const replaceExisting = recorded !== null && recorded.parserVersion !== USAGE_PARSER_VERSION;
      if (replaceExisting) recorded = null;

      if (isFileUnchanged(recorded, stats)) return null;

      const startOffset = resolveStartOffset(recorded, stats.size);
      // A file being re-read from the top states its own attribution again, and
      // a stored context would describe bytes that are no longer there — this is
      // the rotation and truncation case.
      const seedContext = startOffset > 0 ? recorded?.parseContext ?? null : null;
      return {
        path,
        provider,
        sizeBytes: stats.size,
        mtimeMs: stats.mtimeMs,
        startOffset,
        seedContext,
        replaceExisting,
      };
    } catch (error) {
      if (generation !== this.generation) return null;
      // A disappeared transcript must not abort the pass.
      // SAFETY: Node filesystem failures may carry the optional errno code.
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        this.repository.forgetFile(path);
        return null;
      }
      throw error;
    }
  }

  /** Index one changed or new transcript and return its commit payload for batched persistence. */
  private async scanPending(pending: PendingFileScan, generation: number): Promise<PendingFileCommit | null> {
    try {
      const scanned = await (this.dependencies.scanFile ?? scanJsonlFile)(
        pending.path,
        pending.provider,
        pending.startOffset,
        pending.mtimeMs,
        pending.seedContext,
      );
      if (generation !== this.generation) return null;

      const nowMs = Date.now();
      return {
        cursor: {
          path: pending.path,
          provider: pending.provider,
          sizeBytes: pending.sizeBytes,
          mtimeMs: pending.mtimeMs,
          offsetBytes: scanned.nextOffsetBytes,
          lastScannedMs: nowMs,
          parserVersion: USAGE_PARSER_VERSION,
          parseContext: scanned.context,
        },
        events: scanned.events,
        nowMs,
        replaceExisting: pending.replaceExisting,
        rateLimits: scanned.rateLimits,
      };
    } catch (error) {
      if (generation !== this.generation) return null;
      // A disappeared transcript must not abort the pass.
      // SAFETY: Node filesystem failures may carry the optional errno code.
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        this.repository.forgetFile(pending.path);
        return null;
      }
      throw error;
    }
  }
}

export const usageManager = new UsageManager();
