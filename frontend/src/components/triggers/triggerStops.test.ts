import { describe, expect, it } from 'vitest';
import { readTriggerStops, triggerProgressText, triggerStoppedText, triggerStopsText, triggerStopsWords, untilIsDate } from '../../../../shared/utils/triggerStops';

const done = "it's done";

describe('readTriggerStops', () => {
  it.each([
    ['every day at 9', 'every day at 9', undefined, undefined],
    ['every day at 9, 4 times', 'every day at 9', 4, undefined],
    ['every day at 9 four times', 'every day at 9', 4, undefined],
    ['weekdays at 9 for at most 3 runs', 'weekdays at 9', 3, undefined],
    ['every day at 9 until it’s done', 'every day at 9', undefined, done],
    ['every day at 9, 4 times, until the file is here', 'every day at 9', 4, 'the file is here'],
    ['every day at 9 until the File is here, or 4 times', 'every day at 9', 4, 'the File is here'],
    // After "until", a count is the limit with a limiting word, a comma, "or", "but" or brackets.
    ...[
      ' at most 4 times', ' max 4 times', ' maximum 4 times', ' up to 4 times', ' only 4 times', ' no more than 4 runs', ' 4 times max', ' 4 times at most',
      ' and at most 4 times', ', but at most 4 times', ' but at most four times', ' or at most 4 times', ' (4 times max)', ' (4 times)', ' (max 4)', ' max 4', ' at most 4', ', max 4', ', at most 4', ', up to 4.',
    ].map((end): [string, string, number, string] => [`daily at 9am until it's done${end}`, 'daily at 9am', 4, done]),
    ['daily at 9am until the file is here, max 4', 'daily at 9am', 4, 'the file is here'],
    ['daily at 9am, max 4', 'daily at 9am', 4, undefined],
    ['hourly until the queue is at most 4', 'hourly', undefined, 'the queue is at most 4'],
    ['hourly until at least 3 runs passed', 'hourly', undefined, 'at least 3 runs passed'],
    ['hourly until it failed at least 3 times', 'hourly', undefined, 'it failed at least 3 times'],
    // What it waits for is kept as written, a count in it included.
    ['hourly until it failed 3 times', 'hourly', undefined, 'it failed 3 times'],
    ["hourly until Friday's report is in", 'hourly', undefined, "Friday's report is in"],
    ['4 times', '', 4, undefined],
    // Not a limit: these words are left for the time reader to refuse.
    ['3 times a day', '3 times a day', undefined, undefined],
  ])('%s', (typed, when, limit, until) => {
    expect(readTriggerStops(typed)).toEqual({ when, limit, until });
    // What Pane writes back in the box reads the same.
    expect(readTriggerStops(`${when}${triggerStopsWords({ limit, until })}`)).toEqual({ when, limit, until });
  });

  it('refuses a date, an empty until and a count it cannot take', () => {
    for (const date of ['friday', 'Friday at 5pm', 'dec 24', 'tomorrow', 'the end of the month', 'next week', '2026-12-31', 'the 5th', '5pm', "friday or it's done"]) {
      expect(readTriggerStops(`every day at 9 until ${date}`), date).toMatchObject({ when: 'every day at 9', problem: 'date' });
    }
    expect(['the report is in', 'the march numbers are here', 'the end', 'all 12 pages are live'].filter(untilIsDate)).toEqual([]);
    expect(readTriggerStops('every day at 9 until').problem).toBe('until');
    expect(readTriggerStops('every day at 9, 0 times').problem).toBe('limit');
    expect(readTriggerStops('every day at 9, 1000 times').problem).toBe('limit');
  });
});

it('says when a trigger stops, how far it is and why it stopped', () => {
  const file = 'the file is here';
  expect([{}, { limit: 4 }, { limit: 1 }, { until: done }, { limit: 4, until: file }].map(stops => triggerStopsText(stops, 'Claude'))).toEqual([
    'Never stops', 'Stops after 4 runs', 'Stops after 1 run', 'Stops when Claude says it’s done', 'Stops when Claude says “the file is here”, or after 4 runs',
  ]);
  expect([{}, { limit: 4, sentRuns: 2 }, { until: done }, { limit: 4, until: file }].map(stops => triggerProgressText(stops, 'Claude'))).toEqual([
    '', '2 of 4 done', 'stops when Claude says it’s done', '0 of 4 done, may stop sooner',
  ]);
  expect(triggerStoppedText({ limit: 4, until: done, sentRuns: 4, stopped: { by: 'limit' } }, 'Claude')).toBe('after 4 of 4 runs. Claude didn’t say it was done.');
  expect(triggerStoppedText({ limit: 4, sentRuns: 4, stopped: { by: 'limit' } }, 'Claude')).toBe('after 4 of 4 runs.');
  expect(triggerStoppedText({ until: done, sentRuns: 3, stopped: { by: 'agent', agent: 'Codex', said: 'the chart is live' } }, 'Claude')).toBe('after 3 runs. Codex said it’s done: the chart is live.');
});
