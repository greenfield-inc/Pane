import { monthOf, weekdayOf } from './sessionWhen';

/**
 * When a repeating trigger stops by itself (docs/SESSIONS.md, "Triggers"), typed after its time:
 * "every day at 9, 4 times, until the file is here". The words after "until" are kept as written, and the
 * Session's agent says when they are so. A date there is refused: Pane can't stop at one.
 */
export interface TriggerStops {
  /** Stops once this many scheduled runs were sent. */
  limit?: number;
  /** What the agent waits for: `TRIGGER_DONE`, or the person's own words. */
  until?: string;
}

export const TRIGGER_DONE = "it's done";
export const TRIGGER_LIMIT_MAX = 999;

/** `until`: nothing after the word. `date`: a date after it. `limit`: a count Pane can't take. */
type TriggerStopsProblem = 'until' | 'date' | 'limit';

export const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

const LIMITING = 'at most|no more than|up to|max(?:imum)?';
const COUNT = new RegExp(`(?:^|[\\s,;(]+)(?:(?:and|or|but|for|only|after|${LIMITING}) )*(\\d+|${NUMBER_WORDS.join('|')}) ?(?:times?|runs?|x)(?: (?:at most|max(?:imum)?|only|in total))?[\\s.)]*$`, 'i');
/** "max 4", with no "times". After "is" or "has" it is about something else: "until the queue is at most 4". */
const BARE_COUNT = new RegExp(`(?:^|[\\s,;(]+)(?<!\\b(?:is|are|was|were|has|have|had|to|['’]s)\\s+)(?:(?:and|or|but) )?(?:${LIMITING}) (\\d+|${NUMBER_WORDS.join('|')})[\\s.)]*$`, 'i');
/** After "until", a count is the limit only in a part of its own or with a limiting word. */
const LIMITS = new RegExp(`^\\s*[,;(]|^\\s+(?:or|but)\\b|\\b(?:only|${LIMITING})\\b`, 'i');
const readCount = (text: string) => COUNT.exec(text) ?? BARE_COUNT.exec(text);
const UNTIL = /(?:^|[\s,;]+)(?:(?:and|or) )?until\b/i;

/** Splits what was typed into the time and when it stops. */
export function readTriggerStops(typed: string): TriggerStops & { when: string; problem?: TriggerStopsProblem } {
  const split = UNTIL.exec(typed);
  let when = split ? typed.slice(0, split.index) : typed;
  let words = split ? typed.slice(split.index + split[0].length) : undefined;
  let count = readCount(when);
  if (count) when = when.slice(0, count.index);
  else if (words !== undefined) {
    // "until it's done at most 4 times"; but "until it failed 3 times" is all what it waits for.
    count = readCount(words);
    if (count && !LIMITS.test(count[0])) count = null;
    if (count) words = words.slice(0, count.index);
  }
  when = when.trim();
  const limit = count ? NUMBER_WORDS.indexOf(count[1].toLowerCase()) + 1 || Number(count[1]) : undefined;
  if (limit !== undefined && !isTriggerLimit(limit)) return { when, problem: 'limit' };
  if (words === undefined) return { when, limit };
  const until = triggerUntil(words);
  if (!until) return { when, limit, problem: 'until' };
  return untilIsDate(until) ? { when, limit, problem: 'date' } : { when, limit, until };
}

export function isTriggerLimit(limit: number): boolean {
  return Number.isInteger(limit) && limit >= 1 && limit <= TRIGGER_LIMIT_MAX;
}

/** The words after "until" on one line, with every way of saying "done" as `TRIGGER_DONE`. */
export function triggerUntil(words: string): string {
  const text = words.replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  return /^(?:it(?:['’]?s| is) )?(?:done|finished)$/i.test(text) ? TRIGGER_DONE : text;
}

const DATE_WORD = /^(?:\d{1,4}(?:st|nd|rd|th)?|\d{1,2}(?::\d{2})?(?:am|pm)|\d{1,2}:\d{2}|\d+[-/.]\d+(?:[-/.]\d+)?|today|tonight|tomorrow|noon|midday|midnight|mornings?|afternoon|evening|night|minutes?|hours?|days?|weeks?|weekend|months?|years?|christmas|easter)$/;
const DATE_FILLER = new Set(['the', 'a', 'an', 'end', 'start', 'middle', 'of', 'on', 'in', 'at', 'by', 'next', 'this', 'last', 'after', 'before', 'around', 'about', 'and', 'new', 'from', 'now', 'later', 'am', 'pm', 'first', ...NUMBER_WORDS]);

/** Whether the words name a date or a time, such as "Friday" or "the end of the month", and not something to wait for. */
export function untilIsDate(until: string): boolean {
  return until.toLowerCase().split(/[,;]| or /).some(part => {
    const words = part.replace(/['’]s\b/g, '').replace(/\.(?=\s|$)/g, '').split(/\s+/).filter(Boolean);
    const dated = words.map(word => DATE_WORD.test(word) || weekdayOf(word) !== null || monthOf(word) !== null);
    return dated.includes(true) && words.every((word, index) => dated[index] || DATE_FILLER.has(word));
  });
}

/** What to type after the time for these stops: ", 4 times, until the file is here"; '' for none. */
export function triggerStopsWords({ limit, until }: TriggerStops): string {
  return `${limit === undefined ? '' : `, ${limit} ${limit === 1 ? 'time' : 'times'}`}${until === undefined ? '' : `${limit === undefined ? '' : ','} until ${until}`}`;
}

/** "Claude says it’s done", "Claude says “the file is here”". */
const says = (until: string, agent: string) => `${agent} says ${until === TRIGGER_DONE ? 'it’s done' : `“${until}”`}`;
const runs = (count: number) => `${count} ${count === 1 ? 'run' : 'runs'}`;

/** "Stops when Claude says “the file is here”, or after 4 runs". */
export function triggerStopsText({ limit, until }: TriggerStops, agent: string): string {
  if (until === undefined) return limit === undefined ? 'Never stops' : `Stops after ${runs(limit)}`;
  return `Stops when ${says(until, agent)}${limit === undefined ? '' : `, or after ${runs(limit)}`}`;
}

/** After the time in the list: "2 of 4 done, may stop sooner"; '' for one that never stops. */
export function triggerProgressText({ limit, until, sentRuns = 0 }: TriggerStops & { sentRuns?: number }, agent: string): string {
  if (limit === undefined) return until === undefined ? '' : `stops when ${says(until, agent)}`;
  return `${sentRuns} of ${limit} done${until === undefined ? '' : ', may stop sooner'}`;
}

/** Why a trigger stopped, after when: "after 3 runs. Claude said it’s done: the chart is live." */
export function triggerStoppedText({ limit, until, sentRuns = 0, stopped }: TriggerStops & { sentRuns?: number; stopped: { by: string; agent?: string; said?: string } }, agent: string): string {
  if (stopped.by === 'limit') return `after ${sentRuns} of ${runs(limit ?? sentRuns)}.${until === undefined ? '' : ` ${agent} didn’t say it was done.`}`;
  const said = stopped.said ? `: ${stopped.said}${/[.!?]$/.test(stopped.said) ? '' : '.'}` : '.';
  return `after ${runs(sentRuns)}. ${stopped.by === 'agent' ? `${stopped.agent ?? agent} said it’s done` : 'You stopped it'}${said}`;
}
