import fs from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TodoAttachment } from '../../../shared/types/todos';
import { listSessionFiles, type SessionFileSources } from './sessionFiles';

/** One Session's sources: `count` attached files in `folder`, the last one newest. */
function sourcesOf(folder: string, count: number, over: Partial<SessionFileSources> = {}): SessionFileSources {
  return {
    sessionIds: new Set([folder]), machine: 'mini', approvals: [], pages: [], machineOfPane: () => undefined, isServed: () => true,
    attachments: Array.from({ length: count }, (_, index): TodoAttachment => ({
      id: index, todoNumber: 1, kind: 'doc', target: `${folder}/${index}.html`, label: `${index}`, addedBy: 'you', source: 'attached', addedAt: index,
    })),
    paneIds: ['pane'], paneForFile: async () => 'pane', ...over,
  };
}

describe('listSessionFiles on a slow disk', () => {
  let stat: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers();
    // SAFETY: the list only asks whether it is a file.
    stat = vi.spyOn(fs, 'stat').mockImplementation((async () => {
      await new Promise(resolve => { setTimeout(resolve, 50); });
      return { isFile: () => true };
    }) as never);
  });
  afterEach(async () => {
    await vi.runAllTimersAsync();
    // Real timers first: restoring mocks puts back every spy this worker ever made, and one on setTimeout
    // from another file would make useRealTimers delete it.
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** The answers, and how long the slowest took. */
  async function timed(...asked: SessionFileSources[]) {
    const started = Date.now();
    let took = 0;
    const answers = Promise.all(asked.map(sources => listSessionFiles(sources).finally(() => { took = Date.now() - started; })));
    await vi.advanceTimersByTimeAsync(20_000);
    return { lists: await answers, took };
  }

  it('answers in 5 seconds with every file, the newest checked and the rest without a Pane', async () => {
    const { lists: [files], took } = await timed(sourcesOf('/slow', 200));
    expect(took).toBe(5_000);
    expect(files.map(file => file.addedAt)).toEqual(Array.from({ length: 200 }, (_, index) => 199 - index));
    const opened = files.filter(file => file.paneId).length;
    expect(opened).toBeGreaterThan(90);
    expect(files.slice(opened).some(file => file.paneId)).toBe(false);
    // Nothing goes on checking for an answer already given.
    const checks = stat.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stat.mock.calls.length).toBe(checks);
  });

  it('answers in time when it is the Pane check that is slow, and tells it to stop', async () => {
    let signal: AbortSignal | undefined;
    const { lists: [files], took } = await timed(sourcesOf('/panes', 3, { paneForFile: (_file, given) => { signal = given; return new Promise(() => {}); } }));
    expect(took).toBe(5_000);
    expect(files).toHaveLength(3);
    expect(signal?.aborted).toBe(true);
  });

  it('checks once for two requests at once, and again for one asked after a change', async () => {
    const first = sourcesOf('/same', 20);
    const { lists: [one, two] } = await timed(first, sourcesOf('/same', 20));
    expect(two).toEqual(one);
    expect(stat).toHaveBeenCalledTimes(20);
    const { lists: [before, after] } = await timed(first, sourcesOf('/same', 21));
    expect([before.length, after.length]).toEqual([20, 21]);
  });

  it('lets two Sessions take turns, so a long list does not hold up a short one', async () => {
    const started = Date.now();
    let shortTook = 0;
    const long = listSessionFiles(sourcesOf('/long', 200));
    const short = listSessionFiles(sourcesOf('/short', 10)).finally(() => { shortTook = Date.now() - started; });
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await short).every(file => file.paneId)).toBe(true);
    expect(shortTook).toBeLessThanOrEqual(1_100);
    expect(await long).toHaveLength(200);
  });
});
