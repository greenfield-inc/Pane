import { WEEKDAYS, cronFromSchedule, scheduleFromCron, type LoopSchedule } from './loopSchedule';
import { DEFAULT_MORNING_MINUTES, readSessionWhen, weekdayOf, type SessionWhenOptions } from './sessionWhen';

/**
 * The When box of a trigger: the Snooze time reader (sessionWhen.ts) for once, plus the words for a
 * repeating schedule. Pure: tests pass `now` and the zone, which is the Session's computer's.
 *
 * - Repeats: hourly, hourly at :15, every 6 hours, daily at 9, weekdays at 9, mondays at 8,
 *   mon, wed and fri at 5pm, weekends at 10, 1st of the month. "Monday" alone is once, "mondays" repeats.
 * - No time given: the morning time, as Snooze.
 * - An hour with no am or pm has two readings, the likelier first: 7 to 11 is morning, 12 to 6 is afternoon.
 * - "Friday night" at a time before 5 AM is Saturday's.
 * - Every word has to be understood. Anything left over is a problem, never a guess.
 */

/** Exactly one of the two: a cron that repeats, or an instant. */
export type TriggerWhen = { cron: string; at?: undefined } | { at: number; cron?: undefined };

/**
 * Why nothing could be read. `often`: more than once an hour. `skips`: every other week or day.
 * `hours`: an hour step that doesn't divide a day. `day`, `time`: it needs that too. `past`: already gone.
 */
export type TriggerWhenProblem = 'unread' | 'often' | 'skips' | 'hours' | 'day' | 'time' | 'past';

export type TriggerWhenResult = { readings: [TriggerWhen, ...TriggerWhen[]] } | { problem: TriggerWhenProblem };

const PARTS = ['morning', 'afternoon', 'evening', 'night'] as const;
type Part = typeof PARTS[number];
/** The days a schedule repeats on, before its time is known. */
type Days = Partial<LoopSchedule> & Pick<LoopSchedule, 'repeat'>;

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const HOUR_MS = 60 * 60_000;
/** Before this, a time at "night" is after midnight. */
const SMALL_HOURS_END = 5 * 60;
const HOUR_STEPS = [2, 3, 4, 6, 8, 12];
const CLOCK = /(?:\bat )?\b(\d{1,2})(?::(\d{2}))? ?(am|pm|a|p)\b|(?:\bat )?\b(\d{1,2}):(\d{2})\b|\bat (\d{1,2})\b/;

function normalize(typed: string): string {
  return typed.toLowerCase().replace(/[’]/g, "'").replace(/\b([ap])\.m\.?/g, '$1m')
    .replace(/[,&/()]/g, ' ').replace(/\band\b/g, ' ').replace(/[–—]/g, '-').replace(/@ ?/g, ' at ').replace(/o'clock/g, ' ')
    .replace(/\b(?:noon|midday)\b/g, '12pm').replace(/\bmidnight\b/g, '12am')
    .replace(new RegExp(`\\b(${NUMBER_WORDS.join('|')})\\b`, 'g'), word => String(NUMBER_WORDS.indexOf(word) + 1))
    .replace(/\bhalf (?:an )?hour\b/g, '30 minutes').replace(/\bin an? /g, 'in 1 ').replace(/\bfirst\b/g, '1st')
    .replace(/\s+/g, ' ').trim().replace(/\.$/, '')
    .replace(/^once an? hour\b/, 'hourly').replace(/^once (?:a|per) day\b/, 'daily').replace(/^once (?:a|per) week\b/, 'weekly').replace(/^once (?:a|per) month\b/, 'monthly')
    .replace(/^once /, '').replace(/\beach\b/g, 'every').replace(/\beveryday\b/g, 'every day');
}

/** Reads what was typed as a time to run once or a schedule to repeat, likeliest reading first. */
export function readTriggerWhen(typed: string, options: SessionWhenOptions): TriggerWhenResult {
  const text = normalize(typed);
  const hourly = readHourly(text);
  if (hourly) return hourly;

  const partMatch = /\b(?:in the |at )?(morning|afternoon|evening|night)(s?)\b/.exec(text);
  const part = /\btonight\b/.test(text) ? 'night' : PARTS.find(name => name === partMatch?.[1]);
  let rest = partMatch ? cut(text, partMatch) : text;
  const clock = CLOCK.exec(rest);
  if (clock) rest = cut(rest, clock);
  // "Monday mornings" repeats, as "every monday morning" does.
  if (partMatch?.[2] && !rest.startsWith('every')) rest = `every ${rest}`.trim();
  // "Every evening", "every 2pm".
  if (rest === 'every' && (part || clock)) rest = 'every day';
  const times = clock ? clockTimes(clock, part) : part === 'morning' ? [options.morningMinutes ?? DEFAULT_MORNING_MINUTES] : null;
  if (times?.length === 0) return { problem: 'unread' };

  const smallHours = part === 'night' && times !== null && times[0] < SMALL_HOURS_END;
  const read = readDays(rest, clock !== null);
  if (read && 'problem' in read) return read;
  const days = read && smallHours ? dayAfterEach(read) : read;
  if (days === undefined) return { problem: 'unread' };
  if (days) {
    if (!times && part) return { problem: 'time' };
    return found((times ?? [options.morningMinutes ?? DEFAULT_MORNING_MINUTES]).map(minutes => ({
      cron: cronFromSchedule({ weekdays: [1], dayOfMonth: 1, cron: '', ...days, hour: Math.floor(minutes / 60), minute: minutes % 60 }),
    })));
  }
  return readOnce(rest, times, part, smallHours, options);
}

function found(readings: TriggerWhen[]): TriggerWhenResult {
  const [first, ...others] = readings;
  return first ? { readings: [first, ...others] } : { problem: 'unread' };
}

function cut(text: string, match: RegExpExecArray): string {
  return `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.replace(/\s+/g, ' ').trim();
}

/** Schedules told by the hour, which have no time of day. */
function readHourly(text: string): TriggerWhenResult | null {
  const at = /^(?:hourly|every (?:1 )?hour)(?: on the hour| at :?(\d{1,2})(?: (?:minutes? )?past(?: the hour)?)?)?$/.exec(text)
    ?? /^(?:at )?(\d{1,2}) (?:minutes? )?past (?:every|the) hour$/.exec(text);
  if (at) {
    const minute = Number(at[1] ?? 0);
    return minute < 60 ? { readings: [{ cron: `${minute} * * * *` }] } : { problem: 'unread' };
  }
  const every = /^every (?:(\d{1,4}) ?)?(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)$/.exec(text);
  if (!every) return null;
  const count = Number(every[1] ?? 1);
  const minutes = every[2].startsWith('h') ? count * 60 : every[2].startsWith('m') ? count : count / 60;
  if (minutes < 60) return { problem: 'often' };
  if (minutes === 60) return { readings: [{ cron: '0 * * * *' }] };
  return HOUR_STEPS.includes(minutes / 60) ? { readings: [{ cron: `0 */${minutes / 60} * * *` }] } : { problem: 'hours' };
}

/** The times of day a typed clock can mean, likelier first; none when it isn't one, such as 25:00 or 13pm. */
function clockTimes(match: RegExpExecArray, part: Part | undefined): number[] {
  const typedHour = match[1] ?? match[4] ?? match[6];
  const hour = Number(typedHour);
  const minute = Number(match[2] ?? match[5] ?? 0);
  if (hour > 23 || minute > 59) return [];
  const am = (hour % 12) * 60 + minute;
  const pm = am + 12 * 60;
  const fromPart = part && (part === 'morning' || (part === 'night' && (hour === 12 || hour * 60 < SMALL_HOURS_END)) ? am : pm);
  if (match[3]) {
    const minutes = match[3].startsWith('a') ? am : pm;
    return hour < 1 || hour > 12 || (fromPart !== undefined && fromPart !== minutes) ? [] : [minutes];
  }
  if (hour === 0 || hour > 12 || typedHour.startsWith('0')) return [hour * 60 + minute];
  if (fromPart !== undefined) return [fromPart];
  // With minutes it is a clock's own time first, as Snooze reads it: 6:30 is the morning.
  const morningFirst = match[4] !== undefined ? hour < 12 : hour >= 7 && hour < 12;
  return morningFirst ? [am, pm] : [pm, am];
}

/** The days of a repeating schedule, why they can't be one, or null when the words aren't about repeating. */
function readDays(text: string, timed: boolean): Days | { problem: TriggerWhenProblem } | null {
  if (/^every (?:\d+ )?(?:s|secs?|seconds?|m|mins?|minutes?)$/.test(text) && timed) return { problem: 'unread' };
  if (/\b(?:every (?:other|second|third|[2-9]|\d\d+)\b(?! ?(?:h|hrs?|hours?|m|mins?|minutes?)\b)|alternat\w*|bi-?weekly|fortnight(?:ly)?)/.test(text)) return { problem: 'skips' };
  if (/^(?:daily|every (?:1 )?day)$/.test(text)) return { repeat: 'daily' };
  if (/^(?:weekly|every (?:1 )?week|monthly|every (?:1 )?month)$/.test(text)) return { problem: 'day' };
  const date = /^(?:monthly|every month)(?: on)?(?: the)?(?: day)? (\d{1,2})(?:st|nd|rd|th)?$/.exec(text)
    ?? /^(?:on )?(?:every )?(?:the )?(?:day )?(\d{1,2})(?:st|nd|rd|th)?(?: day)? (?:of )?(?:the|every) month$/.exec(text);
  if (date) {
    const dayOfMonth = Number(date[1]);
    return dayOfMonth >= 1 && dayOfMonth <= 31 ? { repeat: 'monthly', dayOfMonth } : { problem: 'unread' };
  }

  const lead = /^(?:every week on|every week|every|weekly on|weekly) /.exec(text);
  const words = text.slice(lead?.[0].length ?? 0).replace(/^on /, '').replace(/ ?(?:-|\bto\b|\bthrough\b|\bthru\b) ?/g, '-').split(' ');
  const weekdays = new Set<number>();
  let repeats = lead !== null;
  const add = (word: string): number | null => {
    let day = weekdayOf(word);
    if (day === null && word.endsWith('s')) {
      day = weekdayOf(word.slice(0, -1));
      repeats = true;
    }
    if (day !== null) weekdays.add(day);
    return day;
  };
  for (const word of words) {
    if (/^(?:weekdays?|workdays?)$/.test(word)) {
      [1, 2, 3, 4, 5].forEach(day => weekdays.add(day));
      repeats = true;
    } else if (word === 'weekends' || (word === 'weekend' && repeats)) {
      [0, 6].forEach(day => weekdays.add(day));
      repeats = true;
    } else {
      const ends = word.split('-').map(add);
      if (ends.length > 2 || ends.includes(null)) return null;
      if (ends.length === 2) for (let day = ends[0]!; day !== ends[1]; day = (day + 1) % 7) weekdays.add(day);
    }
  }
  if (!repeats && weekdays.size < 2) return null;
  const chosen = [...weekdays].sort((first, second) => first - second);
  if (chosen.length === 7) return { repeat: 'daily' };
  return chosen.join() === '1,2,3,4,5' ? { repeat: 'weekdays' } : { repeat: 'weekly', weekdays: chosen };
}

/** The same days, each one later: Friday night's 1 AM is Saturday's. None for a day of the month, which may be its last. */
function dayAfterEach(days: Days): Days | undefined {
  if (days.repeat === 'daily') return days;
  if (days.repeat === 'monthly') return undefined;
  return { repeat: 'weekly', weekdays: (days.weekdays ?? [1, 2, 3, 4, 5]).map(day => (day + 1) % 7).sort((first, second) => first - second) };
}

function readOnce(words: string, times: number[] | null, part: Part | undefined, smallHours: boolean, options: SessionWhenOptions): TriggerWhenResult {
  let day = words.replace(/^(?:on|this) /, '').replace(/^this$/, 'today');
  if (!times && (part || /^today$/.test(day))) return { problem: 'time' };
  // "Friday december 25": the date is read, and has to be that weekday.
  const named = /^([a-z]+) ([a-z]+ \d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th)? [a-z]+)$/.exec(day);
  const weekday = named ? weekdayOf(named[1]) : null;
  if (named && weekday !== null) day = named[2];
  // "In 2 days at 3pm" is that date at 3 PM.
  if (times && /^(?:in )?\d{1,4} ?(?:d|days?|w|wks?|weeks?)$/.test(day)) {
    const [on] = readSessionWhen(day, options);
    if (on) day = inZone(on.at, options.zone, { month: 'short', day: 'numeric' }).toLowerCase();
  }
  const readings = (times ?? [null]).flatMap(minutes => {
    if (minutes === null) return readSessionWhen(day, options);
    const date = day === 'tonight' ? 'today' : day;
    return readSessionWhen(`${smallHours ? dayAfter(date, options) : date} ${clockWords(minutes)}`, options);
  }).filter(reading => weekday === null || inZone(reading.at - (smallHours ? 12 * HOUR_MS : 0), options.zone, { weekday: 'long' }).toLowerCase().startsWith(named![1].slice(0, 3)));
  if (readings.length === 0) return { problem: times && /^(?:today|tonight)$/.test(day) ? 'past' : 'unread' };
  // A time with no day is the next one to come.
  if (!day) readings.sort((first, second) => first.at - second.at);
  return found(readings.map(({ at }) => ({ at })));
}

/** The date after the evening `day` names, as words to read: "friday" is "dec 19". No day, or none Pane can read, stays as it is. */
function dayAfter(day: string, options: SessionWhenOptions): string {
  if (day === 'today') return 'tomorrow';
  const [evening] = day ? readSessionWhen(`${day} 11:59pm`, options) : [];
  return evening ? inZone(evening.at + 12 * HOUR_MS, options.zone, { month: 'short', day: 'numeric' }).toLowerCase() : day;
}

function inZone(at: number, zone: string | undefined, format: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-US', { ...format, timeZone: zone }).format(at);
}

/** `8am`, `9:30pm`. */
function clockWords(minutes: number): string {
  const hour = Math.floor(minutes / 60);
  return `${hour % 12 || 12}${minutes % 60 ? `:${String(minutes % 60).padStart(2, '0')}` : ''}${hour < 12 ? 'am' : 'pm'}`;
}

/** What to type for a saved trigger's time or schedule, for its When box. Null for a cron the words can't say. */
export function triggerWhenWords(when: TriggerWhen, zone?: string): string | null {
  if (when.at !== undefined) {
    const [hour, minute] = inZone(when.at, zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':').map(Number);
    return `${inZone(when.at, zone, { month: 'short', day: 'numeric' }).toLowerCase()} at ${clockWords((hour % 24) * 60 + minute)}`;
  }
  const schedule = scheduleFromCron(when.cron);
  const at = `at ${clockWords(schedule.hour * 60 + schedule.minute)}`;
  switch (schedule.repeat) {
    case 'hourly': return schedule.minute === 0 ? 'hourly' : `hourly at :${String(schedule.minute).padStart(2, '0')}`;
    case 'daily': return `daily ${at}`;
    case 'weekdays': return `weekdays ${at}`;
    case 'weekly': {
      const chosen = WEEKDAYS.filter(({ day }) => schedule.weekdays.includes(day));
      if (chosen.length === 1) return `${chosen[0].name.toLowerCase()}s ${at}`;
      const names = chosen.map(({ short }) => short.toLowerCase());
      return `${names.slice(0, -1).join(', ')} and ${names.at(-1)} ${at}`;
    }
    case 'monthly': return `${ordinal(schedule.dayOfMonth)} of the month ${at}`;
    case 'custom': {
      const hours = /^0 \*\/(\d{1,2}) \* \* \*$/.exec(when.cron.trim());
      return hours && HOUR_STEPS.includes(Number(hours[1])) ? `every ${hours[1]} hours` : null;
    }
  }
}

function ordinal(day: number): string {
  const suffix = day > 10 && day < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][day % 10] ?? 'th';
  return `${day}${suffix}`;
}
