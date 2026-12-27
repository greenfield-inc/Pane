import { describe, expect, it } from 'vitest';
import { readSessionWhen, sessionWhenExact, sessionWhenIn, sessionWhenPast, sessionWhenSuggestions } from '../../../../shared/utils/sessionWhen';

const zone = 'America/Los_Angeles';
/** Wednesday Dec 16 2026, 4:12 PM in Los Angeles (PST, UTC-8). */
const wednesday = Date.parse('2026-12-17T00:12:00Z');

function local(iso: string): string {
  // The reading's wall time in the zone, as "2026-12-17 09:00 Thu".
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })
    .formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')} ${part('weekday')}`;
}

function read(typed: string, now = wednesday): Array<[string, string]> {
  return readSessionWhen(typed, { now, zone }).map(reading => [reading.label, local(new Date(reading.at).toISOString())]);
}

describe('readSessionWhen: the timing table, on Wednesday at 4:12 PM', () => {
  it.each<[string, Array<[string, string]>]>([
    // That long from now, rounded up to the next 5 minutes.
    ['4h', [['In 4 hours', '2026-12-16 20:15 Wed']]],
    ['in 4 hours', [['In 4 hours', '2026-12-16 20:15 Wed']]],
    ['30m', [['In 30 minutes', '2026-12-16 16:45 Wed']]],
    // Days land at the morning time; the same time of day is the second reading.
    ['tomorrow', [['Tomorrow', '2026-12-17 09:00 Thu'], ['Tomorrow, at this time', '2026-12-17 16:12 Thu']]],
    ['2d', [['In 2 days', '2026-12-18 09:00 Fri'], ['In 2 days, at this time', '2026-12-18 16:12 Fri']]],
    ['in 3 d', [['In 3 days', '2026-12-19 09:00 Sat'], ['In 3 days, at this time', '2026-12-19 16:12 Sat']]],
    ['next week', [['Next week', '2026-12-21 09:00 Mon']]],
    ['weekend', [['This weekend', '2026-12-19 09:00 Sat']]],
    ['fri', [['Fri', '2026-12-18 09:00 Fri']]],
    // A typed time always wins.
    ['fri 2pm', [['Fri 2:00 PM', '2026-12-18 14:00 Fri']]],
    ['tomorrow 6pm', [['Tomorrow 6:00 PM', '2026-12-17 18:00 Thu']]],
    ['dec 24 10am', [['Dec 24 10:00 AM', '2026-12-24 10:00 Thu']]],
    // A time alone: today if still ahead, otherwise tomorrow.
    ['6:30', [['Today 6:30 PM', '2026-12-16 18:30 Wed']]],
    ['2pm', [['Tomorrow 2:00 PM', '2026-12-17 14:00 Thu']]],
    // "wed" on a Wednesday is next week's, unless a time still ahead today is given.
    ['wed', [['Wed', '2026-12-23 09:00 Wed']]],
    ['wed 5pm', [['Today 5:00 PM', '2026-12-16 17:00 Wed']]],
    ['wed 3pm', [['Wed 3:00 PM', '2026-12-23 15:00 Wed']]],
    // A past date is next year's.
    ['jan 2', [['Jan 2', '2027-01-02 09:00 Sat']]],
  ])('%s', (typed, expected) => {
    expect(read(typed)).toEqual(expected);
  });

  it.each(['soon', 'blah 3pm', '0h', 'feb 30', '25:00', '6', ''])('reads nothing from "%s"', typed => {
    expect(read(typed)).toEqual([]);
  });
});

describe('readSessionWhen at 1 AM', () => {
  /** Thursday Dec 17 2026, 1:00 AM in Los Angeles. */
  const oneAm = Date.parse('2026-12-17T09:00:00Z');

  it('reads tomorrow as this morning', () => {
    expect(read('tomorrow', oneAm)).toEqual([['This morning', '2026-12-17 09:00 Thu']]);
  });

  it('keeps tomorrow with a typed time as the next day', () => {
    expect(read('tomorrow 6pm', oneAm)).toEqual([['Tomorrow 6:00 PM', '2026-12-18 18:00 Fri']]);
  });
});

describe('readSessionWhen across a daylight-saving change', () => {
  /** Thursday Mar 11 2027, 4:12 PM PST; clocks spring forward on Sunday Mar 14. */
  const beforeSpring = Date.parse('2027-03-12T00:12:00Z');

  it('keeps 9:00 AM a week later, though the offset changed', () => {
    const [reading] = readSessionWhen('next week', { now: beforeSpring, zone });
    expect(local(new Date(reading.at).toISOString())).toBe('2027-03-15 09:00 Mon');
    expect(new Date(reading.at).toISOString()).toBe('2027-03-15T16:00:00.000Z');
  });

  it('keeps the time of day for "at this time" across the change', () => {
    const readings = readSessionWhen('in 7 days', { now: beforeSpring, zone });
    expect(local(new Date(readings[1].at).toISOString())).toBe('2027-03-18 16:12 Thu');
  });

  it('counts hours as real hours across the change', () => {
    /** Saturday Mar 13 2027, 11:00 PM PST: four hours later is 4:00 AM PDT. */
    const [reading] = readSessionWhen('4h', { now: Date.parse('2027-03-14T07:00:00Z'), zone });
    expect(local(new Date(reading.at).toISOString())).toBe('2027-03-14 04:00 Sun');
  });
});

describe('suggestions and the exact time beside them', () => {
  it('offers Tomorrow, In 4 hours and In 2 days with their times', () => {
    expect(sessionWhenSuggestions({ now: wednesday, zone }).map(reading => [reading.label, sessionWhenExact(reading.at, wednesday, zone)])).toEqual([
      ['Tomorrow', 'Thu 9:00 AM'],
      ['In 4 hours', 'Today 8:15 PM'],
      ['In 2 days', 'Fri 9:00 AM'],
    ]);
  });

  it('writes the date beyond the coming week', () => {
    expect(sessionWhenExact(Date.parse('2026-12-24T18:00:00Z'), wednesday, zone)).toBe('Thu, Dec 24 · 10:00 AM');
  });

  it('honours another morning time', () => {
    expect(readSessionWhen('tomorrow', { now: wednesday, zone, morningMinutes: 8 * 60 + 30 })[0].at).toBe(Date.parse('2026-12-17T16:30:00Z'));
  });
});

describe('sessionWhenIn: how far off a trigger is, on its card', () => {
  it('counts down to the time, then says how long ago it was', () => {
    expect(sessionWhenIn(Date.parse('2026-12-17T00:57:00Z'), wednesday)).toBe('in 45 min');
    expect(sessionWhenIn(Date.parse('2026-12-17T00:10:00Z'), wednesday)).toBe('2 min ago');
    expect(sessionWhenIn(Date.parse('2026-12-14T00:12:00Z'), wednesday)).toBe('3 d ago');
  });
});

describe('sessionWhenPast: when a trigger was set, for the line under its message', () => {
  it('says the time today, yesterday, the weekday this week, else the date', () => {
    expect(sessionWhenPast(Date.parse('2026-12-16T18:04:00Z'), wednesday, zone)).toBe('at 10:04 AM');
    expect(sessionWhenPast(Date.parse('2026-12-15T18:04:00Z'), wednesday, zone)).toBe('yesterday');
    expect(sessionWhenPast(Date.parse('2026-12-13T18:04:00Z'), wednesday, zone)).toBe('on Sunday');
    expect(sessionWhenPast(Date.parse('2026-12-02T18:04:00Z'), wednesday, zone)).toBe('on Dec 2');
  });
});
