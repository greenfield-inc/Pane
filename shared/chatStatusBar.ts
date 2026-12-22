import type { ChatTabContextUsage } from './types/chatTab';

/** At or below this share of the window left, the context ring turns amber. */
export const CONTEXT_LOW_PERCENT = 20;

export interface ContextLeft {
  /** Whole percent of the context window still free, 0 to 100. */
  percent: number;
  low: boolean;
  /** "118k of 200k tokens used". */
  detail: string;
}

function tokens(count: number): string {
  if (count >= 1_000_000) return `${Number((count / 1_000_000).toFixed(1))}M`;
  if (count >= 1000) return `${Math.round(count / 1000)}k`;
  return String(count);
}

/** How much of the context window is left, or undefined when the adapter reported none. */
export function contextLeft(usage: ChatTabContextUsage | undefined): ContextLeft | undefined {
  if (!usage || !(usage.size > 0) || !(usage.used >= 0)) return undefined;
  const used = Math.min(usage.used, usage.size);
  const percent = Math.max(0, Math.min(100, Math.floor(((usage.size - used) / usage.size) * 100)));
  return { percent, low: percent <= CONTEXT_LOW_PERCENT, detail: `${tokens(used)} of ${tokens(usage.size)} tokens used` };
}

/** How long a background task has run: "40s", "3m", "1h 5m". */
export function taskAge(startedAt: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`;
}

/** A pull request's state, as GitHub's gh reports it, in the status row's words. */
export function prStateName(state: string | undefined, draft: boolean | undefined): string | undefined {
  if (draft && (!state || state.toUpperCase() === 'OPEN')) return 'Draft';
  switch (state?.toUpperCase()) {
    case 'OPEN': return 'Open';
    case 'MERGED': return 'Merged';
    case 'CLOSED': return 'Closed';
    default: return undefined;
  }
}
