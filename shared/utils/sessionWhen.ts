/**
 * The time reader behind Snooze and one-time triggers, on the desktop, the phone and in
 * `runpane sessions snooze|add-trigger --at`. It reads what the person typed in a time zone (the device
 * they snooze from) and returns readings, best guess first, each an exact instant. Pure: tests pass
 * `now` and the zone.
 *
 * The rules (docs/SESSIONS.md, "Snooze"):
 * - 4h, in 4 hours, 30m: that long from now, rounded up to the next 5 minutes.
 * - tomorrow, 2d, in 2 days, next week, fri: that day at the morning time (9:00 AM unless set);
 *   next week is Monday, weekend is Saturday. Days also offer "at this time" as a second reading.
 * - fri 2pm, tomorrow 6pm, dec 24 10am: that day at that time.
 * - 2pm, 6:30: today if still ahead, otherwise tomorrow.
 * - wed, typed on a Wednesday: next Wednesday, unless a time still ahead today is given.
 * - tomorrow, typed before 5 AM: this morning at the morning time ("This morning").
 * - anything else: no reading.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ROUND_TO = 5 * MINUTE;
/** Before this hour, "tomorrow" means after you sleep: this morning. */
const EARLY_MORNING_END_HOUR = 5;
/** The longest anything can be put off: a year. */
export const SESSION_WHEN_MAX_MS = 366 * DAY;
export const DEFAULT_MORNING_MINUTES = 9 * 60;
export const SESSION_WHEN_HINT = 'Try 4h, 3d or fri 2pm';

export interface SessionWhenReading {
  /** What Pane understood: "Tomorrow", "In 3 days, at this time", "Fri 2:00 PM". */
  label: string;
  at: number;
}

export interface SessionWhenOptions {
  now: number;
  /** IANA zone the words are read in; the host's when absent. */
  zone?: string;
  /** The morning time, in minutes after midnight (9:00 AM = 540). */
  morningMinutes?: number;
}

interface Wall { year: number; month: number; day: number; hour: number; minute: number }
interface Parts extends Wall { weekday: number }

const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsOf(at: number, zone: string | undefined): Parts {
  const key = zone ?? '';
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short',
    });
    formatters.set(key, formatter);
  }
  const parts = new Map(formatter.formatToParts(new Date(at)).map(part => [part.type, part.value]));
  const number = (type: Intl.DateTimeFormatPartTypes) => Number(parts.get(type) ?? 0);
  return {
    year: number('year'), month: number('month'), day: number('day'), hour: number('hour') % 24, minute: number('minute'),
    weekday: Math.max(0, WEEKDAY_SHORT.indexOf(parts.get('weekday') ?? '')),
  };
}

function offsetAt(at: number, zone: string | undefined): number {
  const parts = partsOf(at, zone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - Math.floor(at / MINUTE) * MINUTE;
}

/** The instant a wall time in `zone` names; a time a clock change skips resolves to the hour after. */
function instantOf(wall: Wall, zone: string | undefined): number {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const guess = asUtc - offsetAt(asUtc, zone);
  const instant = asUtc - offsetAt(guess, zone);
  return partsOf(instant, zone).hour === wall.hour ? instant : Math.max(guess, instant);
}

/** The calendar date `days` after today's in the zone (noon UTC, so no clock change moves it). */
function dateAfter(today: Parts, days: number): Omit<Parts, 'hour' | 'minute'> {
  const date = new Date(Date.UTC(today.year, today.month - 1, today.day, 12) + days * DAY);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), weekday: date.getUTCDay() };
}

function at(date: { year: number; month: number; day: number }, minutes: number, zone: string | undefined): number {
  return instantOf({ ...date, hour: Math.floor(minutes / 60), minute: minutes % 60 }, zone);
}

/** A time of day typed as 2pm, 2:30 pm, 14:30 or 6:30: minutes after midnight, and whether am/pm was given. */
function readClock(text: string): { minutes: number; meridiem: boolean } | null {
  const match = /^(?:at )?(\d{1,2})(?::(\d{2}))? ?(am|pm|a|p)?$/.exec(text);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3];
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem.startsWith('p') ? 12 : 0);
  } else {
    // A bare number is an hour only with minutes ("6:30") or a meridiem; "6" alone is too vague.
    if (match[2] === undefined || hour > 23) return null;
  }
  return { minutes: hour * 60 + minute, meridiem: Boolean(meridiem) };
}

const WEEKDAY_ALIASES = new Map([['tues', 2], ['weds', 3], ['thur', 4], ['thurs', 4]]);

/** The day a word such as `fri` or `tuesday` names, 0 for Sunday, or null. */
export function weekdayOf(word: string): number | null {
  if (word.length < 2) return null;
  const alias = WEEKDAY_ALIASES.get(word);
  if (alias !== undefined) return alias;
  const index = WEEKDAY_NAMES.findIndex(name => name.startsWith(word) && word.length >= 3);
  return index < 0 ? null : index;
}

/** The month a word such as `dec` names, 1 for January, or null. */
export function monthOf(word: string): number | null {
  if (word.length < 3) return null;
  const index = MONTH_NAMES.findIndex(name => name.startsWith(word));
  return index < 0 ? null : index + 1;
}

const DURATION = /^(?:in )?(\d{1,4}) ?(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks)$/;

/** Every reading of `typed`, best guess first; empty when Pane can't read it. */
export function readSessionWhen(typed: string, options: SessionWhenOptions): SessionWhenReading[] {
  const { now, zone } = options;
  const morning = options.morningMinutes ?? DEFAULT_MORNING_MINUTES;
  const text = typed.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.,]$/, '');
  if (!text) return [];
  const today = partsOf(now, zone);
  const nowMinutes = today.hour * 60 + today.minute;
  const readings = read();
  return readings.filter(reading => reading.at > now && reading.at - now <= SESSION_WHEN_MAX_MS);

  function read(): SessionWhenReading[] {
    const duration = DURATION.exec(text);
    if (duration) {
      const count = Number(duration[1]);
      const unit = duration[2].charAt(0);
      if (count === 0) return [];
      if (unit === 'm' || unit === 'h') {
        const ms = count * (unit === 'm' ? MINUTE : HOUR);
        const label = `In ${count} ${unit === 'm' ? (count === 1 ? 'minute' : 'minutes') : (count === 1 ? 'hour' : 'hours')}`;
        return [{ label, at: Math.ceil((now + ms) / ROUND_TO) * ROUND_TO }];
      }
      const days = unit === 'w' ? count * 7 : count;
      const word = unit === 'w' ? (count === 1 ? 'week' : 'weeks') : (count === 1 ? 'day' : 'days');
      const date = dateAfter(today, days);
      return [
        { label: `In ${count} ${word}`, at: at(date, morning, zone) },
        { label: `In ${count} ${word}, at this time`, at: at(date, nowMinutes, zone) },
      ];
    }

    // A day word, then an optional time: "tomorrow", "fri 2pm", "dec 24 10am", "next week".
    const day = readDay();
    if (day) {
      if (day.clock === null) return [];
      if (day.clock === undefined) {
        const readings = [{ label: day.label, at: at(day.date, morning, zone) }];
        if (day.allowsThisTime) readings.push({ label: `${day.label}, at this time`, at: at(day.date, nowMinutes, zone) });
        return readings;
      }
      return [{ label: `${day.label} ${clockLabel(day.clock.minutes)}`, at: at(day.date, day.clock.minutes, zone) }];
    }

    // A time alone: today if still ahead, otherwise tomorrow. "6:30" with no am/pm is the next 6:30.
    const clock = readClock(text);
    if (!clock) return [];
    const candidates = clock.meridiem || clock.minutes >= 12 * 60 ? [clock.minutes] : [clock.minutes, clock.minutes + 12 * 60];
    const ahead = candidates.find(minutes => minutes > nowMinutes);
    if (ahead !== undefined) return [{ label: `Today ${clockLabel(ahead)}`, at: at(dateAfter(today, 0), ahead, zone) }];
    return [{ label: `Tomorrow ${clockLabel(candidates[0])}`, at: at(dateAfter(today, 1), candidates[0], zone) }];
  }

  function readDay(): { label: string; date: { year: number; month: number; day: number }; clock?: { minutes: number } | null; allowsThisTime?: boolean } | null {
    const timeAfter = (rest: string): { minutes: number } | null | undefined => {
      if (!rest) return undefined;
      const clock = readClock(rest);
      return clock ? { minutes: clock.minutes } : null;
    };
    let match = /^(tomorrow|tmrw|tmr|today|tonight)(?: (.*))?$/.exec(text);
    if (match) {
      const clock = timeAfter(match[2] ?? '');
      if (match[1] === 'today' || match[1] === 'tonight') {
        if (!clock) return clock === null ? { label: '', date: dateAfter(today, 0), clock: null } : null;
        return { label: 'Today', date: dateAfter(today, 0), clock };
      }
      // At 1 AM, "tomorrow" means after you sleep.
      if (today.hour < EARLY_MORNING_END_HOUR && clock === undefined && nowMinutes < morning) {
        return { label: 'This morning', date: dateAfter(today, 0) };
      }
      return { label: 'Tomorrow', date: dateAfter(today, 1), clock, allowsThisTime: true };
    }
    match = /^next week(?: (.*))?$/.exec(text);
    if (match) {
      const ahead = ((8 - today.weekday) % 7) || 7;
      return { label: 'Next week', date: dateAfter(today, ahead), clock: timeAfter(match[1] ?? '') };
    }
    match = /^(?:this )?weekend(?: (.*))?$/.exec(text);
    if (match) {
      const ahead = ((6 - today.weekday) + 7) % 7 || 7;
      return { label: 'This weekend', date: dateAfter(today, ahead), clock: timeAfter(match[1] ?? '') };
    }
    match = /^(?:next |on )?([a-z]+)(?: (.*))?$/.exec(text);
    if (match) {
      const weekday = weekdayOf(match[1]);
      if (weekday !== null) {
        const clock = timeAfter(match[2] ?? '');
        if (clock === null) return { label: '', date: dateAfter(today, 0), clock: null };
        let ahead = (weekday - today.weekday + 7) % 7;
        // "wed" on a Wednesday is next week's, unless a time still ahead today is given.
        if (ahead === 0 && !(clock && clock.minutes > nowMinutes)) ahead = 7;
        const date = dateAfter(today, ahead);
        return { label: ahead === 0 ? 'Today' : WEEKDAY_SHORT[weekday], date, clock };
      }
    }
    // "dec 24", "24 dec", "december 24 10am"
    match = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?(?: (.*))?$/.exec(text) ?? null;
    let month: number | null = null;
    let dayOfMonth = 0;
    let rest = '';
    if (match && monthOf(match[1]) !== null) {
      month = monthOf(match[1]);
      dayOfMonth = Number(match[2]);
      rest = match[3] ?? '';
    } else {
      const swapped = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)(?: (.*))?$/.exec(text);
      if (swapped && monthOf(swapped[2]) !== null) {
        month = monthOf(swapped[2]);
        dayOfMonth = Number(swapped[1]);
        rest = swapped[3] ?? '';
      }
    }
    if (month === null) return null;
    if (dayOfMonth < 1 || dayOfMonth > 31) return { label: '', date: dateAfter(today, 0), clock: null };
    const clock = timeAfter(rest);
    let year = today.year;
    const candidate = { year, month, day: dayOfMonth };
    // A date already past this year is next year's.
    if (at(candidate, clock?.minutes ?? morning, zone) <= now) year += 1;
    const date = { year, month, day: dayOfMonth };
    // Feb 30 and the like roll over in Date.UTC; refuse them.
    const check = new Date(Date.UTC(year, month - 1, dayOfMonth));
    if (check.getUTCDate() !== dayOfMonth) return { label: '', date, clock: null };
    return { label: `${MONTH_SHORT[month - 1]} ${dayOfMonth}`, date, clock };
  }
}

function clockLabel(minutes: number): string {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** The three suggestions under an empty box: Tomorrow, In 4 hours, In 2 days. */
export function sessionWhenSuggestions(options: SessionWhenOptions): SessionWhenReading[] {
  return ['tomorrow', 'in 4 hours', 'in 2 days'].map(text => readSessionWhen(text, options)[0]).filter((reading): reading is SessionWhenReading => reading !== undefined);
}

/** The exact time beside a reading: "Today 8:15 PM", "Thu 9:00 AM" this week, "Sat, Dec 19 · 9:00 AM" beyond. */
export function sessionWhenExact(instant: number, now: number, zone?: string): string {
  const day = partsOf(instant, zone);
  const today = partsOf(now, zone);
  const clock = clockLabel(day.hour * 60 + day.minute);
  if (day.year === today.year && day.month === today.month && day.day === today.day) return `Today ${clock}`;
  if (instant - now < 6 * DAY) return `${WEEKDAY_SHORT[day.weekday]} ${clock}`;
  return `${WEEKDAY_SHORT[day.weekday]}, ${MONTH_SHORT[day.month - 1]} ${day.day} · ${clock}`;
}

/** A row's short form of a time: "4:15 PM" today, "Sat 4:15 PM" this week, "Dec 24" beyond. */
export function sessionWhenShort(instant: number, now: number, zone?: string): string {
  const day = partsOf(instant, zone);
  const today = partsOf(now, zone);
  const clock = clockLabel(day.hour * 60 + day.minute);
  if (day.year === today.year && day.month === today.month && day.day === today.day) return clock;
  if (instant - now < 6 * DAY && instant > now) return `${WEEKDAY_SHORT[day.weekday]} ${clock}`;
  return `${MONTH_SHORT[day.month - 1]} ${day.day}`;
}

/** "in 17 h", "in 45 min", "in 3 d", or "2 min ago" once it has passed: how far off, for hover cards. */
export function sessionWhenIn(instant: number, now: number): string {
  const minutes = Math.max(1, Math.round(Math.abs(instant - now) / MINUTE));
  const hours = Math.round(minutes / 60);
  const far = minutes < 60 ? `${minutes} min` : hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} d`;
  return instant < now ? `${far} ago` : `in ${far}`;
}

/** The first reading, or null: what Enter (or `runpane --until`) takes. */
export function bestSessionWhen(typed: string, options: SessionWhenOptions): SessionWhenReading | null {
  return readSessionWhen(typed, options)[0] ?? null;
}

const WEEKDAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** When something earlier happened, to follow a verb: "at 10:04 AM" today, "yesterday", "on Wednesday" this week, "on Dec 14" before. */
export function sessionWhenPast(instant: number, now: number, zone?: string): string {
  const day = partsOf(instant, zone);
  const today = partsOf(now, zone);
  if (day.year === today.year && day.month === today.month && day.day === today.day) return `at ${clockLabel(day.hour * 60 + day.minute)}`;
  const yesterday = dateAfter(today, -1);
  if (day.year === yesterday.year && day.month === yesterday.month && day.day === yesterday.day) return 'yesterday';
  if (now - instant < 6 * DAY) return `on ${WEEKDAY_FULL[day.weekday]}`;
  return `on ${MONTH_SHORT[day.month - 1]} ${day.day}`;
}
