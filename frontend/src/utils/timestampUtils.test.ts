import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatDistanceToNow,
  formatDuration,
  formatForDatabase,
  formatTimeAgo,
  getTimeDifference,
  isValidTimestamp,
} from '../../../shared/utils/timestampUtils';

const NOW = '2026-03-10T12:00:00.000Z';

describe('timestampUtils', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
  });
  afterEach(() => vi.useRealTimers());

  it('stores dates as UTC ISO strings, defaulting to now', () => {
    expect(formatForDatabase(new Date(Date.UTC(2026, 0, 2, 3, 4, 5)))).toBe('2026-01-02T03:04:05.000Z');
    expect(formatForDatabase()).toBe(NOW);
  });

  it('accepts ISO strings and Dates, and rejects empty or unparseable values', () => {
    expect(isValidTimestamp(NOW)).toBe(true);
    expect(isValidTimestamp(new Date(NOW))).toBe(true);
    expect(isValidTimestamp('not a date')).toBe(false);
    expect(isValidTimestamp('')).toBe(false);
    expect(isValidTimestamp(null)).toBe(false);
    expect(isValidTimestamp(undefined)).toBe(false);
  });

  it('measures from start to end, with end defaulting to now', () => {
    expect(getTimeDifference('2026-03-10T11:59:00.000Z', new Date('2026-03-10T11:59:30.000Z'))).toBe(30_000);
    expect(getTimeDifference('2026-03-10T11:00:00.000Z')).toBe(3_600_000);
  });

  it('formats a duration with its two largest units', () => {
    expect(formatDuration(12_000)).toBe('12s');
    expect(formatDuration(154_000)).toBe('2m 34s');
    expect(formatDuration(11_040_000)).toBe('3h 4m');
    expect(formatDuration(183_600_000)).toBe('2d 3h');
  });

  it('formats a short time ago, and nothing for absent, unparseable or future times', () => {
    expect(formatTimeAgo('2026-03-10T11:59:30.000Z')).toBe('just now');
    expect(formatTimeAgo('2026-03-10T11:55:00.000Z')).toBe('5m ago');
    expect(formatTimeAgo('2026-03-10T09:00:00.000Z')).toBe('3h ago');
    expect(formatTimeAgo('2026-03-08T12:00:00.000Z')).toBe('2d ago');
    expect(formatTimeAgo('2026-03-10T12:05:00.000Z')).toBe('');
    expect(formatTimeAgo('not a date')).toBe('');
    expect(formatTimeAgo(null)).toBe('');
  });

  it('formats a long time ago with singular and plural units', () => {
    expect(formatDistanceToNow('2026-03-10T11:59:30.000Z')).toBe('just now');
    expect(formatDistanceToNow('2026-03-10T11:59:00.000Z')).toBe('1 minute ago');
    expect(formatDistanceToNow(new Date('2026-03-10T11:55:00.000Z'))).toBe('5 minutes ago');
    expect(formatDistanceToNow('2026-03-10T11:00:00.000Z')).toBe('1 hour ago');
    expect(formatDistanceToNow('2026-03-08T12:00:00.000Z')).toBe('2 days ago');
  });
});
