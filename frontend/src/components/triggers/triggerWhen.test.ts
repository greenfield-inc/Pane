import { describe, expect, it } from 'vitest';
import { describeCron } from '../../../../shared/utils/loopSchedule';
import { readTriggerWhen, triggerWhenWords } from '../../../../shared/utils/triggerWhen';

const zone = 'America/Los_Angeles';
/** Wednesday Dec 16 2026, 4:12 PM in Los Angeles (PST, UTC-8). */
const wednesday = Date.parse('2026-12-17T00:12:00Z');

/** Each reading as its cron, or its wall time in the zone; or why there is none. */
function read(typed: string, now = wednesday, options = {}): string[] | string {
  const result = readTriggerWhen(typed, { now, zone, ...options });
  if ('problem' in result) return result.problem;
  return result.readings.map(({ cron, at }) => cron ?? new Date(at).toLocaleString('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }));
}

describe('readTriggerWhen: what repeats', () => {
  it.each<[string, string[]]>([
    ['hourly', ['0 * * * *']],
    ['every hour on the hour', ['0 * * * *']],
    ['hourly at :15', ['15 * * * *']],
    ['20 past every hour', ['20 * * * *']],
    ['every 60 minutes', ['0 * * * *']],
    ['every six hours', ['0 */6 * * *']],
    ['daily', ['0 9 * * *']],
    ['every day at 5pm', ['0 17 * * *']],
    ['9:30am daily', ['30 9 * * *']],
    ['at 17:45 each day', ['45 17 * * *']],
    ['every morning', ['0 9 * * *']],
    ['every evening at 6', ['0 18 * * *']],
    ['mornings at 7:30', ['30 7 * * *']],
    ['Weekdays at 5 p.m.', ['0 17 * * 1-5']],
    ['every weekday at 9am', ['0 9 * * 1-5']],
    ['mon-fri at 08:00', ['0 8 * * 1-5']],
    ['monday to friday 8am', ['0 8 * * 1-5']],
    ['weekends at 10am', ['0 10 * * 0,6']],
    ['mondays', ['0 9 * * 1']],
    ['every tues at 8am', ['0 8 * * 2']],
    ['weekly on Thursday at 8am', ['0 8 * * 4']],
    ['monday mornings at 8', ['0 8 * * 1']],
    ['mon, wed and fri at 5pm', ['0 17 * * 1,3,5']],
    ['fri to mon at 5pm', ['0 17 * * 0,1,5,6']],
    ['1st of the month', ['0 9 1 * *']],
    ['the 15th of every month at 2pm', ['0 14 15 * *']],
    ['monthly on the 31st at 8am', ['0 8 31 * *']],
    // Noon and midnight.
    ['daily at noon', ['0 12 * * *']],
    ['weekdays at midnight', ['0 0 * * 1-5']],
    ['daily at 12am', ['0 0 * * *']],
    ['daily at 00:30', ['30 0 * * *']],
    ['every night at 12', ['0 0 * * *']],
    // Friday night's small hours are Saturday's.
    ['every friday night at 12', ['0 0 * * 6']],
    ['saturday nights at 1am', ['0 1 * * 0']],
    ['weekday nights at midnight', ['0 0 * * 2,3,4,5,6']],
    ['every friday night at 8', ['0 20 * * 5']],
    ['weds and fridays at 3pm', ['0 15 * * 3,5']],
    // Brackets read like the same words without them.
    ['weekdays at 9 (pm)', ['0 21 * * 1-5']],
    // No am or pm: both, the likelier first.
    ['weekdays at 9', ['0 9 * * 1-5', '0 21 * * 1-5']],
    ['mondays at 5', ['0 17 * * 1', '0 5 * * 1']],
    ['daily at 12', ['0 12 * * *', '0 0 * * *']],
    ['daily at 6:30', ['30 6 * * *', '30 18 * * *']],
  ])('%s', (typed, expected) => {
    expect(read(typed)).toEqual(expected);
  });

  it('uses the morning time when none is given', () => {
    expect(read('weekdays', wednesday, { morningMinutes: 510 })).toEqual(['30 8 * * 1-5']);
  });
});

describe('readTriggerWhen: once, on Wednesday at 4:12 PM', () => {
  it.each<[string, string[]]>([
    ['tomorrow 2pm', ['2026-12-17 14:00']],
    ['2pm tomorrow', ['2026-12-17 14:00']],
    ['tomorrow', ['2026-12-17 09:00', '2026-12-17 16:12']],
    ['tomorrow at noon', ['2026-12-17 12:00']],
    ['tomorrow morning', ['2026-12-17 09:00']],
    ['tomorrow at 9', ['2026-12-17 09:00', '2026-12-17 21:00']],
    ['midnight', ['2026-12-17 00:00']],
    ['tonight at 8', ['2026-12-16 20:00']],
    ['tonight at midnight', ['2026-12-17 00:00']],
    ['tonight at 1am', ['2026-12-17 01:00']],
    ['tomorrow night at 1am', ['2026-12-18 01:00']],
    ['friday night at midnight', ['2026-12-19 00:00']],
    ['friday night at 12', ['2026-12-19 00:00']],
    ['wednesday night at 1am', ['2026-12-17 01:00']],
    ['friday december 25 at night at 1am', ['2026-12-26 01:00']],
    ['dec 31 at night at 1am', ['2027-01-01 01:00']],
    ['friday night at 8', ['2026-12-18 20:00']],
    ['at 5', ['2026-12-16 17:00', '2026-12-17 05:00']],
    ['4h', ['2026-12-16 20:15']],
    ['in an hour', ['2026-12-16 17:15']],
    ['in 2 days at 3pm', ['2026-12-18 15:00']],
    // One weekday is once; its plural repeats.
    ['monday', ['2026-12-21 09:00']],
    ['weds at 3pm', ['2026-12-23 15:00']],
    ['on friday at 2pm', ['2026-12-18 14:00']],
    ['dec 24 at 10am', ['2026-12-24 10:00']],
    ['friday, december 25 at 9am', ['2026-12-25 09:00']],
  ])('%s', (typed, expected) => {
    expect(read(typed)).toEqual(expected);
  });
});

describe('readTriggerWhen: what it refuses, and why', () => {
  it.each([
    ['every 10 minutes', 'often'], ['every minute', 'often'], ['every half hour', 'often'], ['every 30m', 'often'],
    ['every other monday', 'skips'], ['every other week on monday at 9am', 'skips'], ['every 2 weeks', 'skips'], ['every 3 days at 9am', 'skips'], ['biweekly', 'skips'], ['every 2 months', 'skips'],
    ['every 5 hours', 'hours'], ['every 90 minutes', 'hours'],
    ['weekly at 9am', 'day'], ['monthly', 'day'],
    ['every evening', 'time'], ['today', 'time'], ['tomorrow afternoon', 'time'],
    ['today at 8am', 'past'],
    // Nonsense, and words that would be lost if Pane took only the part it knows.
    ['when things are quiet', 'unread'], ['soon', 'unread'], ['', 'unread'], ['every', 'unread'], ['every blue moon', 'unread'],
    ['weekdays except friday at 9am', 'unread'], ['weekdays at 9am and 5pm', 'unread'], ['first monday of the month', 'unread'], ['last day of the month', 'unread'],
    ['hourly on weekdays', 'unread'], ['hourly at 9am', 'unread'], ['every 6 hours at 9am', 'unread'], ['every day at 9am EST', 'unread'], ['mondays until march', 'unread'],
    ['daily at 25:00', 'unread'], ['daily at 13pm', 'unread'], ['8pm in the morning', 'unread'], ['32nd of the month', 'unread'], ['feb 30', 'unread'],
    ['mondays at 9am (every other week)', 'skips'], ['weekdays at 9 (except friday)', 'unread'], ['every day at 9am (EST)', 'unread'], ['tomorrow at 9am (maybe)', 'unread'],
    ['1st of the month at night at 1am', 'unread'],
    ['weekdays 9', 'unread'], ['friday december 24 at 9am', 'unread'], ['every december 24', 'unread'],
  ])('%s: %s', (typed, problem) => {
    expect(read(typed)).toBe(problem);
  });
});

describe('readTriggerWhen across daylight saving', () => {
  /** Saturday Mar 13 2027, noon PST: clocks go forward that night. */
  const beforeSpring = Date.parse('2027-03-13T20:00:00Z');
  /** Saturday Oct 31 2026, noon PDT: clocks go back that night. */
  const beforeAutumn = Date.parse('2026-10-31T19:00:00Z');
  const instant = (typed: string, now: number) => {
    const result = readTriggerWhen(typed, { now, zone });
    return 'readings' in result ? new Date(result.readings[0].at!).toISOString() : result.problem;
  };

  it('keeps the time of day, and takes the hour after for a time that is skipped', () => {
    expect(instant('tomorrow 9am', beforeSpring)).toBe('2027-03-14T16:00:00.000Z');
    expect(instant('tomorrow 9am', beforeAutumn)).toBe('2026-11-01T17:00:00.000Z');
    expect(instant('tomorrow 2:30am', beforeSpring)).toBe('2027-03-14T10:30:00.000Z');
  });
});

describe('the words a saved trigger opens with', () => {
  it.each([
    ['0 * * * *', 'hourly'], ['5 * * * *', 'hourly at :05'], ['30 9 * * *', 'daily at 9:30am'], ['0 0 * * *', 'daily at 12am'], ['0 12 * * 1-5', 'weekdays at 12pm'],
    ['0 8 * * 1', 'mondays at 8am'], ['0 17 * * 1,3,5', 'mon, wed and fri at 5pm'], ['0 9 * * 0,6', 'sat and sun at 9am'],
    ['0 9 1 * *', '1st of the month at 9am'], ['0 9 12 * *', '12th of the month at 9am'], ['0 9 31 * *', '31st of the month at 9am'], ['0 */6 * * *', 'every 6 hours'],
  ])('%s opens as "%s", which reads back as the same schedule, as do Pane\'s own words for it', (cron, words) => {
    expect(triggerWhenWords({ cron })).toBe(words);
    expect(read(words)).toEqual([cron]);
    expect(read(describeCron(cron))).toEqual([cron]);
  });

  it('opens a one-time trigger as its date and time, in the Session\'s zone', () => {
    const at = Date.parse('2026-12-24T18:30:00Z');
    expect(triggerWhenWords({ at }, zone)).toBe('dec 24 at 10:30am');
    expect(read('dec 24 at 10:30am')).toEqual(['2026-12-24 10:30']);
  });

  it('has none for a schedule only the command line can make', () => {
    expect(triggerWhenWords({ cron: '0 9 1 * 1' })).toBeNull();
    expect(triggerWhenWords({ cron: '0 9,17 * * 1-5' })).toBeNull();
  });
});
