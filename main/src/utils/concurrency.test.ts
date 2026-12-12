import { describe, expect, it } from 'vitest';
import { mapWithConcurrency } from './concurrency';

describe('mapWithConcurrency', () => {
  it('returns an empty array for empty input without invoking the worker', async () => {
    let calls = 0;
    const result = await mapWithConcurrency([], 4, async (item: number) => {
      calls += 1;
      return item;
    });
    expect(result).toEqual([]);
    expect(calls).toBe(0);
  });

  it('preserves input order even when earlier items finish later and passes index', async () => {
    const delays = [30, 5, 20, 1, 15];
    const seenIndices: number[] = [];
    const result = await mapWithConcurrency(delays, 3, async (delay, index) => {
      seenIndices.push(index);
      await new Promise(resolve => setTimeout(resolve, delay));
      return `${index}:${delay}`;
    });
    expect(result).toEqual(['0:30', '1:5', '2:20', '3:1', '4:15']);
    expect(seenIndices.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  it('enforces the concurrency bound strictly', async () => {
    let active = 0;
    let maxActive = 0;
    const items = Array.from({ length: 15 }, (_, i) => i);

    const result = await mapWithConcurrency(items, 3, async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return item * 2;
    });

    expect(maxActive).toBe(3);
    expect(result).toEqual(items.map(i => i * 2));
  });

  it('clamps non-positive limits to 1 and handles limits larger than items.length', async () => {
    let active = 0;
    let maxActive = 0;
    const sequential = await mapWithConcurrency([1, 2, 3], 0, async (n) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active -= 1;
      return n + 10;
    });
    expect(maxActive).toBe(1);
    expect(sequential).toEqual([11, 12, 13]);

    const wide = await mapWithConcurrency([1, 2], 100, async n => n * 3);
    expect(wide).toEqual([3, 6]);
  });

  it('clamps NaN and -Infinity limits to 1 while Infinity runs unbounded up to items.length', async () => {
    for (const badLimit of [Number.NaN, -Infinity]) {
      let active = 0;
      let maxActive = 0;
      const out = await mapWithConcurrency([1, 2, 3, 4], badLimit, async (n) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, 2));
        active -= 1;
        return n * 10;
      });
      expect(maxActive).toBe(1);
      expect(out).toEqual([10, 20, 30, 40]);
    }

    let active = 0;
    let maxActive = 0;
    const out = await mapWithConcurrency([1, 2, 3, 4], Infinity, async (n) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return n;
    });
    expect(maxActive).toBe(4);
    expect(out).toEqual([1, 2, 3, 4]);
  });

  it('propagates worker errors and stops dispatching queued items', async () => {
    const started: number[] = [];
    await expect(
      mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (item) => {
        started.push(item);
        if (item === 1) throw new Error('boom-1');
        await new Promise(resolve => setTimeout(resolve, 25));
        return item;
      }),
    ).rejects.toThrow('boom-1');

    // Only the initial two lanes should have started before item 1 failed synchronously/immediately.
    expect(started).toEqual([0, 1]);
  });
});
