/**
 * Timestamp helpers for the main process and the renderer.
 *
 * Every helper that takes a string calls `new Date()` on it, so pass ISO strings
 * with a `Z` (or `Date` objects), never raw SQLite `YYYY-MM-DD HH:MM:SS` values.
 */

function toDate(timestamp: string | Date): Date {
  return timestamp instanceof Date ? timestamp : new Date(timestamp);
}

/** ISO 8601 string (UTC) for database storage; `date` defaults to now. */
export function formatForDatabase(date: Date = new Date()): string {
  return date.toISOString();
}

/** Localized time string for a database timestamp or Date. */
export function formatForDisplay(timestamp: string | Date): string {
  return toDate(timestamp).toLocaleTimeString();
}

export function isValidTimestamp(timestamp: string | Date | null | undefined): boolean {
  if (!timestamp) return false;
  return !isNaN(toDate(timestamp).getTime());
}

/** Milliseconds from `start` to `end`; `end` defaults to now. */
export function getTimeDifference(start: string | Date, end: string | Date = new Date()): number {
  return toDate(end).getTime() - toDate(start).getTime();
}

/** A duration in milliseconds as `2d 3h`, `3h 4m`, `2m 34s` or `12s`. */
export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    return `${days}d ${hours % 24}h`;
  } else if (hours > 0) {
    return `${hours}h ${minutes % 60}m`;
  } else if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s`;
  } else {
    return `${seconds}s`;
  }
}

/**
 * Short "time ago" for dense surfaces: `just now`, `5m ago`, `3h ago`, `2d ago`.
 *
 * Returns an empty string for an absent, unparseable or future timestamp, so a
 * caller can render it unconditionally.
 */
export function formatTimeAgo(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Long "time ago": `just now`, `5 minutes ago`, `1 hour ago`, `2 days ago`. */
export function formatDistanceToNow(date: Date | string): string {
  const diffMs = Date.now() - toDate(date).getTime();
  const diffSeconds = Math.floor(diffMs / 1000);
  const diffMinutes = Math.floor(diffSeconds / 60);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffDays > 0) {
    return `${diffDays} day${diffDays > 1 ? 's' : ''} ago`;
  } else if (diffHours > 0) {
    return `${diffHours} hour${diffHours > 1 ? 's' : ''} ago`;
  } else if (diffMinutes > 0) {
    return `${diffMinutes} minute${diffMinutes > 1 ? 's' : ''} ago`;
  } else {
    return 'just now';
  }
}
