import { app } from 'electron';
import { execFile } from 'child_process';
import * as os from 'os';
import { promisify } from 'util';
import { usageManager } from './usage/usageManager';
import { remotePaneClientController } from '../daemon/client/remotePaneClient';
import { ShellDetector } from '../utils/shellDetector';
import type { ConfigManager } from './configManager';
import type { AnalyticsIdentity } from '../../../shared/types/config';
import {
  leaderboardAutoSubmitDue,
  type LeaderboardConfig,
  type LeaderboardSnapshot,
  type LeaderboardSubmission,
  type LeaderboardSubmitResult,
  type LeaderboardResponse,
  type LeaderboardStatus,
  type LeaderboardWindow,
} from '../../../shared/types/leaderboard';
import { boundary, decodeBoundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';

const LEADERBOARD_API_BASE =
  process.env.PANE_LEADERBOARD_URL || 'https://runpane.com';
const REQUEST_TIMEOUT_MS = 10_000;
/** The server's limits on one submission. */
const MAX_MODELS = 50;
const MAX_MODEL_NAME_LENGTH = 80;
const SCAN_RETRY_MS = 15_000;
const SCAN_RETRY_ATTEMPTS = 20;

const usageTotalsFields = {
  totalTokens: boundary.number,
  inputTokens: boundary.number,
  outputTokens: boundary.number,
  cacheReadTokens: boundary.number,
  cacheCreationTokens: boundary.number,
  messageCount: boundary.number,
  estimatedCostUsd: boundary.number,
  costIncomplete: boundary.boolean,
  cacheSavingsUsd: boundary.number,
};
const modelFields = { model: boundary.string, provider: boundary.enumeration('claude', 'codex') };
// Decode only the aggregate fields used in the submission.
const snapshotSchema: BoundarySchema<LeaderboardSnapshot> = boundary.object({
  machineId: boundary.string,
  submitSecret: boundary.string,
  totals: boundary.object({ ...usageTotalsFields, cacheCreation1hTokens: boundary.number }),
  byModel: boundary.array(boundary.object({ ...usageTotalsFields, ...modelFields })),
  daily: boundary.array(boundary.object({
    date: boundary.string,
    models: boundary.array(boundary.object({
      ...modelFields,
      inputTokens: boundary.number,
      outputTokens: boundary.number,
      cacheReadTokens: boundary.number,
      cacheCreationTokens: boundary.number,
      cacheCreation1hTokens: boundary.number,
      messageCount: boundary.number,
    })),
  })),
});
const usageStatusSchema = boundary.object({ scanning: boundary.boolean });
const usageResponseSchema = boundary.object({
  success: boundary.boolean,
  data: boundary.optional(boundary.json),
  error: boundary.optional(boundary.string),
});

type UsageResponse = ReturnType<typeof usageResponseSchema.decode>;

function readUsageResponse<Value>(result: UsageResponse, schema: BoundarySchema<Value>): Value {
  if (!result.success || result.data === undefined) {
    throw new Error(result.error || 'Failed to read usage from the selected runtime');
  }
  return decodeBoundary(result.data, schema);
}

const execFileAsync = promisify(execFile);

async function resolveDoNotTrack(): Promise<boolean> {
  let value = process.env.DO_NOT_TRACK;

  if (value === undefined || value === '') {
    try {
      const shell = ShellDetector.getDefaultShell().path;
      const probe = execFileAsync(shell, ['-l', '-c', 'echo $DO_NOT_TRACK'], { timeout: 5000, cwd: os.homedir() });
      probe.child.stdin?.end();
      const output = (await probe).stdout.trim();
      if (output) value = output;
    } catch {
      // Shell probe failed — treat as unset
    }
  }

  if (value === undefined || value === '') return false;
  if (value === '0' || value.toLowerCase() === 'false') return false;
  return true;
}

/** There is nothing to send yet. Automatic submissions pass over it; the person sees the message. */
class UsageNotReadyError extends Error {}
class UsageScanningError extends UsageNotReadyError {}

/** Custom model ids can be long resource paths; the model's name is at the end. */
function modelName(model: string): string {
  return model.slice(-MAX_MODEL_NAME_LENGTH);
}

function buildSubmission(
  { machineId, totals, byModel, daily }: LeaderboardSnapshot,
  installId: string,
  submitSecret: string,
  analytics: Pick<AnalyticsIdentity, 'githubUsername' | 'gitEmailHash'> | undefined,
): LeaderboardSubmission {
  return {
    schemaVersion: 2,
    machineId,
    submitSecret,
    daily: daily.map(day => ({
      date: day.date,
      models: day.models.slice(0, MAX_MODELS).map(entry => ({ ...entry, model: modelName(entry.model) })),
    })),
    installId,
    githubUsername: analytics?.githubUsername || undefined,
    gitEmailHash: analytics?.gitEmailHash || undefined,
    ...totals,
    byModel: byModel.slice(0, MAX_MODELS).map(m => ({
      model: modelName(m.model),
      provider: m.provider,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      cacheReadTokens: m.cacheReadTokens,
      cacheCreationTokens: m.cacheCreationTokens,
      totalTokens: m.totalTokens,
      estimatedCostUsd: m.estimatedCostUsd,
      costIncomplete: m.costIncomplete,
    })),
    windowDays: 30,
    submittedAtMs: Date.now(),
    paneVersion: app.getVersion(),
  };
}

function request(path: string, init?: { method: 'POST' | 'DELETE'; body: object }): Promise<Response> {
  return fetch(`${LEADERBOARD_API_BASE}/api/runpane/leaderboard${path}`, {
    ...(init && {
      method: init.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(init.body),
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

export class LeaderboardService {
  private doNotTrack: Promise<boolean> | null = null;
  /** Joining, leaving and submitting run one at a time, so a submission in flight cannot undo a leave. */
  private queue: Promise<unknown> = Promise.resolve();
  /** When this app last changed the board; its reads after that skip the copy the CDN holds. */
  private changedAtMs: number | null = null;
  /** Checks again while the selected runtime, maybe a remote one, is still scanning. */
  private scanRetry: ReturnType<typeof setTimeout> | null = null;

  constructor(private configManager: ConfigManager, private readonly dependencies: {
    usage?: Pick<typeof usageManager, 'getLeaderboardSnapshot' | 'getStatus'>;
    runtime?: Pick<typeof remotePaneClientController, 'invoke'>;
  } = {}) {}

  /** Reads the login shell once, on first use, so it never delays opening the window. */
  private isDoNotTrack(): Promise<boolean> {
    this.doNotTrack ??= resolveDoNotTrack();
    return this.doNotTrack;
  }

  private enqueue<Result>(operation: () => Promise<Result>): Promise<Result> {
    const run = this.queue.then(operation);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The selected runtime's usage, once its index is complete and holds any. */
  private async readUsage(): Promise<LeaderboardSnapshot> {
    const runtime = this.dependencies.runtime ?? remotePaneClientController;
    const usage = this.dependencies.usage ?? usageManager;

    const status = await runtime.invoke('usage:get-status', [], async () => ({ success: true, data: usage.getStatus() }));
    if (readUsageResponse(decodeBoundary(status, usageResponseSchema), usageStatusSchema).scanning) {
      throw new UsageScanningError('Pane is still reading your agent usage. Try again when the scan finishes.');
    }

    const response = await runtime.invoke('usage:get-leaderboard-snapshot', [], async () => ({
      success: true, data: await usage.getLeaderboardSnapshot(),
    }));
    const snapshot = readUsageResponse(decodeBoundary(response, usageResponseSchema), snapshotSchema);
    if (snapshot.totals.totalTokens === 0 && snapshot.totals.messageCount === 0) {
      throw new UsageNotReadyError('No agent usage in the last 30 days to send yet. Run Claude Code or Codex, then try again.');
    }
    return snapshot;
  }

  private async updateLeaderboard(changes: Partial<LeaderboardConfig>): Promise<void> {
    await this.configManager.updateConfigWith(({ leaderboard }) => ({
      leaderboard: { ...leaderboard, optIn: leaderboard?.optIn ?? false, ...changes },
    }));
  }

  async getStatus(): Promise<LeaderboardStatus> {
    const doNotTrack = await this.isDoNotTrack();
    const config = this.configManager.getConfig().leaderboard;
    return {
      optIn: config?.optIn ?? false,
      lastRank: config?.lastRank ?? null,
      lastDisplayName: config?.lastDisplayName ?? null,
      lastSubmittedAtMs: config?.lastSubmittedAtMs ?? null,
      doNotTrack,
    };
  }

  /** Opts in only once the server has accepted the first submission. */
  join(): Promise<LeaderboardSubmitResult> {
    return this.enqueue(() => this.submitInternal({ allowUnopted: true }));
  }

  submit(): Promise<LeaderboardSubmitResult> {
    return this.enqueue(() => this.submitInternal());
  }

  /**
   * Runs after every usage scan: retries an unconfirmed removal, then submits
   * when due. Says nothing to the person: the next scan tries again. While the
   * selected runtime is still scanning, it checks again every 15 seconds for
   * up to 5 minutes.
   */
  submitAfterScan(attempt = 0): Promise<void> {
    if (this.scanRetry) clearTimeout(this.scanRetry);
    this.scanRetry = null;
    return this.enqueue(async () => {
      await this.sendPendingLeave();
      const config = this.configManager.getConfig().leaderboard;
      if (!config?.optIn || !leaderboardAutoSubmitDue(config.lastSubmittedAtMs, Date.now())) return;
      if (await this.isDoNotTrack()) return;
      try {
        await this.submitInternal();
        console.log('[Leaderboard] Submitted after a usage scan');
      } catch (error) {
        if (error instanceof UsageScanningError) {
          if (attempt < SCAN_RETRY_ATTEMPTS) {
            this.scanRetry = setTimeout(() => void this.submitAfterScan(attempt + 1), SCAN_RETRY_MS);
            this.scanRetry.unref?.();
          }
        } else if (!(error instanceof UsageNotReadyError)) {
          console.warn('[Leaderboard] Submission after a usage scan failed:', error);
        }
      }
    });
  }

  /** Stops submitting at once; the entry stays queued for removal until the server confirms it. */
  leave(): Promise<void> {
    return this.enqueue(async () => {
      const { analytics, leaderboard } = this.configManager.getConfig();
      const removal = analytics?.installId
        ? { installId: analytics.installId, machineId: leaderboard?.lastMachineId, submitSecret: leaderboard?.lastSubmitSecret }
        : undefined;
      await this.configManager.updateConfigWith(() => ({ leaderboard: { optIn: false, pendingLeave: removal } }));
      await this.sendPendingLeave();
    });
  }

  private async sendPendingLeave(): Promise<void> {
    const removal = this.configManager.getConfig().leaderboard?.pendingLeave;
    if (!removal) return;
    try {
      const response = await request('/submit', { method: 'DELETE', body: { ...removal } });
      if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      console.warn('[Leaderboard] Removal failed; it is retried after the next usage scan:', error);
      return;
    }
    this.changedAtMs = Date.now();
    await this.updateLeaderboard({ pendingLeave: undefined });
  }

  private async submitInternal({ allowUnopted = false } = {}): Promise<LeaderboardSubmitResult> {
    if (await this.isDoNotTrack()) {
      throw new Error('DO_NOT_TRACK is set — leaderboard submissions are blocked');
    }
    if (!allowUnopted && !this.configManager.getConfig().leaderboard?.optIn) {
      throw new Error('Not opted in to the leaderboard');
    }

    const snapshot = await this.readUsage();
    const installId = await this.configManager.getOrCreateAnalyticsInstallId();
    const { analytics } = this.configManager.getConfig();
    const { submitSecret } = snapshot;

    const response = await request('/submit', {
      method: 'POST',
      body: buildSubmission(snapshot, installId, submitSecret, analytics),
    });
    if (response.status === 403) {
      throw new Error("This computer's leaderboard entry belongs to another Pane install, so this one cannot update it. An entry expires 35 days after its last update.");
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Leaderboard submit failed (${response.status}): ${text}`);
    }
    const result: LeaderboardSubmitResult = await response.json();

    const nowMs = Date.now();
    this.changedAtMs = nowMs;
    await this.updateLeaderboard({
      ...(allowUnopted && { optIn: true, joinedAtMs: nowMs, pendingLeave: undefined }),
      lastSubmittedAtMs: nowMs,
      lastRank: result.rank,
      lastDisplayName: result.displayName,
      lastMachineId: snapshot.machineId,
      lastSubmitSecret: submitSecret,
    });
    return result;
  }

  async fetchLeaderboard(window: LeaderboardWindow = '30d'): Promise<LeaderboardResponse> {
    const changed = this.changedAtMs === null ? '' : `&changed=${this.changedAtMs}`;
    const response = await request(`?window=${window}${changed}`);
    if (!response.ok) {
      throw new Error(`Failed to fetch leaderboard (${response.status})`);
    }
    return response.json();
  }
}
