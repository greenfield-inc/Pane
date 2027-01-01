import { app } from 'electron';
import { usageManager } from './usage/usageManager';
import { getUsageMachineIdentity } from './usage/usageMachineId';
import { isDoNotTrackSet } from '../utils/environmentOptOut';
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

const LEADERBOARD_API_BASE =
  process.env.PANE_LEADERBOARD_URL || 'https://runpane.com';
const REQUEST_TIMEOUT_MS = 10_000;
/** The server's limits on one submission. */
const MAX_MODELS = 50;
const MAX_MODEL_NAME_LENGTH = 80;

/** There is nothing to send yet. Automatic submissions pass over it; the person sees the message. */
class UsageNotReadyError extends Error {}

/** Custom model ids can be long resource paths; the model's name is at the end. */
function modelName(model: string): string {
  return model.slice(-MAX_MODEL_NAME_LENGTH);
}

function buildSubmission(
  { machineId, submitSecret, totals, byModel, daily }: LeaderboardSnapshot,
  installId: string,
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

/**
 * Submits and removes this computer's usage, whatever host the window shows:
 * every other computer sends its own from its own Pane.
 */
export class LeaderboardService {
  /** Joining, leaving and submitting run one at a time, so a submission in flight cannot undo a leave. */
  private queue: Promise<unknown> = Promise.resolve();
  /** When this app last changed the board; its reads after that skip the copy the CDN holds. */
  private changedAtMs: number | null = null;

  constructor(private configManager: ConfigManager, private readonly dependencies: {
    getLeaderboardSnapshot: typeof usageManager.getLeaderboardSnapshot;
    getStatus: () => { scanning: boolean };
    getMachineIdentity: typeof getUsageMachineIdentity;
  } = {
    getLeaderboardSnapshot: () => usageManager.getLeaderboardSnapshot(),
    getStatus: () => usageManager.getStatus(),
    getMachineIdentity: getUsageMachineIdentity,
  }) {}

  private enqueue<Result>(operation: () => Promise<Result>): Promise<Result> {
    const run = this.queue.then(operation);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** This computer's usage, once its index is complete and holds any. */
  private async readUsage(): Promise<LeaderboardSnapshot> {
    if (this.dependencies.getStatus().scanning) {
      throw new UsageNotReadyError('Pane is still reading your agent usage. Try again when the scan finishes.');
    }
    const snapshot = await this.dependencies.getLeaderboardSnapshot();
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
    const doNotTrack = await isDoNotTrackSet();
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
   * when due. Says nothing to the person: the next scan tries again.
   */
  submitAfterScan(): Promise<void> {
    return this.enqueue(async () => {
      await this.sendPendingLeave();
      const config = this.configManager.getConfig().leaderboard;
      if (!config?.optIn || !leaderboardAutoSubmitDue(config.lastSubmittedAtMs, Date.now())) return;
      if (await isDoNotTrackSet()) return;
      try {
        await this.submitInternal();
        console.log('[Leaderboard] Submitted after a usage scan');
      } catch (error) {
        if (!(error instanceof UsageNotReadyError)) {
          console.warn('[Leaderboard] Submission after a usage scan failed:', error);
        }
      }
    });
  }

  /** Stops submitting at once; the entry stays queued for removal until the server confirms it. */
  leave(): Promise<void> {
    return this.enqueue(async () => {
      const installId = this.configManager.getConfig().analytics?.installId;
      await this.configManager.updateConfigWith(() => ({
        leaderboard: { optIn: false, pendingLeave: installId ? { installId } : undefined },
      }));
      await this.sendPendingLeave();
    });
  }

  private async sendPendingLeave(): Promise<void> {
    const removal = this.configManager.getConfig().leaderboard?.pendingLeave;
    if (!removal) return;
    try {
      // Never the ids in a saved removal: earlier versions could save another host's there.
      const { machineId, submitSecret } = await this.dependencies.getMachineIdentity();
      const response = await request('/submit', {
        method: 'DELETE', body: { installId: removal.installId, machineId, submitSecret },
      });
      if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      console.warn('[Leaderboard] Removal failed; it is retried after the next usage scan:', error);
      return;
    }
    this.changedAtMs = Date.now();
    await this.updateLeaderboard({ pendingLeave: undefined });
  }

  private async submitInternal({ allowUnopted = false } = {}): Promise<LeaderboardSubmitResult> {
    if (await isDoNotTrackSet()) {
      throw new Error('DO_NOT_TRACK is set — leaderboard submissions are blocked');
    }
    if (!allowUnopted && !this.configManager.getConfig().leaderboard?.optIn) {
      throw new Error('Not opted in to the leaderboard');
    }

    const snapshot = await this.readUsage();
    const installId = await this.configManager.getOrCreateAnalyticsInstallId();
    const { analytics } = this.configManager.getConfig();

    const response = await request('/submit', {
      method: 'POST',
      body: buildSubmission(snapshot, installId, analytics),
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
