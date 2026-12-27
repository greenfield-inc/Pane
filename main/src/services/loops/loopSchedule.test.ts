import { describe, expect, it, vi } from 'vitest';
import { nextLoopRun, previewLoopSchedule } from './loopSchedule';

// The expected instants below are worked by hand for New York, where 2026's
// clocks go forward on March 8 and back on November 1.
vi.stubEnv('TZ', 'America/New_York');

const utc = (iso: string) => Date.parse(iso);

describe('previewLoopSchedule', () => {
  it('describes the preset shapes as sentences', () => {
    const now = utc('2026-10-24T12:00:00Z');
    const text = (cron: string) => {
      const preview = previewLoopSchedule(cron, now);
      return preview.ok ? preview.scheduleText : preview.error;
    };
    // The picker's words, as the trigger sheet and `runpane sessions get` show them.
    expect(text('0 3 * * *')).toBe('Daily at 3:00 AM');
    expect(text('30 9 * * 1')).toBe('Weekly on Monday at 9:30 AM');
    expect(text('0 8 * * 0,6')).toBe('Weekly on Sat, Sun at 8:00 AM');
    expect(text('30 9 * * 1-5')).toBe('Every weekday (Monday to Friday) at 9:30 AM');
    expect(text('15 16 1 * *')).toBe('Monthly on day 1 at 4:15 PM');
    expect(text('0 * * * *')).toBe('Hourly, on the hour');
    expect(text('0 */6 * * *')).toBe('Every 6 hours');
    expect(text('0 17,9 * * 1-5')).toBe('Every weekday (Monday to Friday) at 9:00 AM and 5:00 PM');
    expect(text('30 8,12,18 * * *')).toBe('Daily at 8:30 AM, 12:30 PM and 6:30 PM');
    expect(text('0 9 1 * 1')).toBe('Cron 0 9 1 * 1');
  });

  it('gives the next run in local time', () => {
    // 08:00 EDT on Oct 24; the next 03:00 EDT is Oct 25 at 07:00 UTC.
    const preview = previewLoopSchedule('0 3 * * *', utc('2026-10-24T12:00:00Z'));
    expect(preview).toMatchObject({ ok: true, nextRunAtMs: utc('2026-10-25T07:00:00Z') });
  });

  it('rejects schedules that run more than once an hour', () => {
    const now = utc('2026-10-24T12:00:00Z');
    expect(previewLoopSchedule('*/30 * * * *', now)).toMatchObject({ ok: false, error: expect.stringContaining('60 minutes') });
    // Hourly most of the week, but 09:00 and 09:30 on Mondays are 30 minutes apart.
    expect(previewLoopSchedule('0,30 9 * * 1', now)).toMatchObject({ ok: false, error: expect.stringContaining('60 minutes') });
    expect(previewLoopSchedule('0 * * * *', now)).toMatchObject({ ok: true });
  });

  it('accepts an hourly loop across the night the clocks go forward', () => {
    // March 8 00:30 EST: 01:00 EST is 06:00 UTC, 02:00 does not exist, and 03:00 EDT is 07:00 UTC.
    const preview = previewLoopSchedule('0 * * * *', utc('2026-03-08T05:30:00Z'));
    expect(preview).toEqual({
      ok: true,
      scheduleText: 'Hourly, on the hour',
      nextRunAtMs: utc('2026-03-08T06:00:00Z'),
      nextRunsAtMs: [utc('2026-03-08T06:00:00Z'), utc('2026-03-08T07:00:00Z'), utc('2026-03-08T07:00:00Z')],
    });
  });

  it('rejects text that is not a five-field cron', () => {
    const now = utc('2026-10-24T12:00:00Z');
    expect(previewLoopSchedule('nope', now)).toMatchObject({ ok: false });
    expect(previewLoopSchedule('0 0 3 * * *', now)).toMatchObject({ ok: false });
  });
});

describe('nextLoopRun across daylight saving', () => {
  it('keeps the wall-clock time when the clocks go back', () => {
    // Oct 31 09:00 EDT is 13:00 UTC; Nov 1 09:00 EST is 14:00 UTC, 25 hours later.
    expect(nextLoopRun('0 9 * * *', utc('2026-10-31T13:00:00Z'))).toBe(utc('2026-11-01T14:00:00Z'));
  });

  it('runs a slot that falls in the skipped hour at the first valid time', () => {
    // 02:30 does not exist on March 8: clocks jump from 02:00 EST to 03:00 EDT.
    // The run happens at 03:30 EDT (07:30 UTC), then 02:30 EDT on March 9.
    expect(nextLoopRun('30 2 * * *', utc('2026-03-07T17:00:00Z'))).toBe(utc('2026-03-08T07:30:00Z'));
    expect(nextLoopRun('30 2 * * *', utc('2026-03-08T07:30:00Z'))).toBe(utc('2026-03-09T06:30:00Z'));
  });
});
