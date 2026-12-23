import type { UsageByModel, UsageProvider, UsageTotals } from './usage';

// The wire types below are shared with the server in the runpane-website repository.

/** The spans the board can rank by. */
export type LeaderboardWindow = '7d' | '30d';

export interface LeaderboardDailyModelEntry {
  model: string;
  provider: UsageProvider;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** All cache writes, the 1-hour ones included. */
  cacheCreationTokens: number;
  cacheCreation1hTokens: number;
  messageCount: number;
}

export interface LeaderboardDailyBucket {
  /** UTC date, `YYYY-MM-DD`. */
  date: string;
  models: LeaderboardDailyModelEntry[];
}

/** One machine's usage over the leaderboard window; days without usage are left out. */
export interface LeaderboardUsage {
  totals: UsageTotals & { cacheCreation1hTokens: number };
  byModel: UsageByModel[];
  /** Ascending by date. */
  daily: LeaderboardDailyBucket[];
}

export interface LeaderboardSnapshot extends LeaderboardUsage {
  /** Which machine and home folder the transcripts are in; see `usageMachineId.ts`. */
  machineId: string;
  /** The secret every Pane that reads this machine's usage sends for its entry; see `usageMachineId.ts`. */
  submitSecret: string;
}

export interface LeaderboardSubmission {
  schemaVersion: 2;
  machineId: string;
  /** Proves later changes to this machine's entry come from the same install. The server keeps only its hash. */
  submitSecret: string;
  daily: LeaderboardDailyBucket[];
  installId: string;
  githubUsername?: string;
  gitEmailHash?: string;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheCreation1hTokens: number;
  messageCount: number;
  estimatedCostUsd: number;
  costIncomplete: boolean;
  cacheSavingsUsd: number;
  byModel: LeaderboardModelEntry[];
  windowDays: 30;
  submittedAtMs: number;
  paneVersion: string;
}

export interface LeaderboardModelEntry {
  model: string;
  provider: UsageProvider;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  costIncomplete: boolean;
}

export interface LeaderboardSubmitResult {
  rank: number;
  displayName: string;
  verified: boolean;
  total: number;
  installs: number;
  estimatedCostUsd?: number;
  costIncomplete?: boolean;
  suspect?: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  displayName: string;
  verified: boolean;
  /** Set when the name is a GitHub handle, whether or not it is verified. */
  githubUsername?: string;
  estimatedCostUsd: number;
  costIncomplete: boolean;
  /** The server found the figures implausible. */
  suspect?: boolean;
  outputTokens: number;
  messageCount: number;
  topModel: string | null;
  installs: number;
  updatedAtMs: number;
}

export interface LeaderboardResponse {
  windowDays: 7 | 30;
  total: number;
  entries: LeaderboardEntry[];
  generatedAtMs: number;
}

export interface LeaderboardRemoval {
  installId: string;
  machineId?: string;
  submitSecret?: string;
}

export interface LeaderboardConfig {
  optIn: boolean;
  joinedAtMs?: number;
  lastSubmittedAtMs?: number;
  lastRank?: number;
  lastDisplayName?: string;
  /** The machine last submitted and its secret, so leaving works while that machine is disconnected. */
  lastMachineId?: string;
  lastSubmitSecret?: string;
  /** An entry whose removal the server has not confirmed yet; retried after each usage scan. */
  pendingLeave?: LeaderboardRemoval;
}

/** Automatic submissions (after a usage scan, on opening the tab) keep this far apart. */
export const LEADERBOARD_AUTO_SUBMIT_INTERVAL_MS = 15 * 60_000;

export function leaderboardAutoSubmitDue(lastSubmittedAtMs: number | null | undefined, nowMs: number): boolean {
  return !lastSubmittedAtMs || nowMs - lastSubmittedAtMs >= LEADERBOARD_AUTO_SUBMIT_INTERVAL_MS;
}

export interface LeaderboardStatus {
  optIn: boolean;
  lastRank: number | null;
  lastDisplayName: string | null;
  lastSubmittedAtMs: number | null;
  doNotTrack: boolean;
}
