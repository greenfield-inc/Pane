import { describe, expect, it } from 'vitest';

import type { MachineFeed } from '@/features/allMachines/allMachinesList';

import { placeAt, rowsThatStayed, rowToHold } from './homePlace';
import { homeSessions } from './homeSessions';

const ROW = 80;
const HEIGHT = 400;

/** A machine's Sessions, made at the hours given, newest listed first. */
const feed = (key: string, hours?: readonly number[]): MachineFeed => ({
  key,
  name: key,
  snapshot: hours && {
    projects: [],
    sessions: hours.map(hour => ({ id: `${key}${hour}`, name: `${key}${hour}`, createdAt: new Date(Date.UTC(2026, 11, 1, hour)).toISOString(), updatedAt: new Date(Date.UTC(2026, 11, 1, hour)).toISOString(), associations: [] })),
  },
}) as unknown as MachineFeed;
const keysOf = (feeds: MachineFeed[]) => homeSessions(feeds).rows.map(row => row.key);

const positionsOf = (keys: readonly string[]) => (index: number) => (index < keys.length ? index * ROW : undefined);
const leave = (keys: readonly string[], offset: number) => placeAt(keys, offset, HEIGHT, positionsOf(keys));
/** Where the list goes when `place` is put back over `keys`. */
const offsetIn = (place: ReturnType<typeof leave>, keys: readonly string[]) => {
  const row = rowToHold(place, keys);
  return row && row.index * ROW - row.viewOffset;
};

// Two machines' Sessions, one from each in turn: A's on the even hours, B's on the odd.
const a = [20, 18, 16, 14, 12, 10, 8, 6];
const b = [19, 17, 15, 13, 11, 9];
const all = keysOf([feed('A', a), feed('B', b)]);

describe('Home’s place after a Session on another machine was open', () => {
  const place = leave(all, 5 * ROW + 30);

  it('is the same when nothing changed', () => {
    expect(offsetIn(place, all)).toBe(5 * ROW + 30);
  });

  it('shows the same rows when the machine it left lists fewer', () => {
    const keys = keysOf([feed('A', a.slice(1)), feed('B', b)]);
    expect(keys).toHaveLength(all.length - 1);
    expect(offsetIn(place, keys)).toBe(4 * ROW + 30);
  });

  it('holds a row it knows when that machine has no list yet, and is exact once it has', () => {
    const partial = keysOf([feed('A'), feed('B', b)]);
    const row = rowToHold(place, partial);
    expect(row && place?.rows.map(seen => seen.key)).toContain(partial[row!.index]);
    expect(offsetIn(place, keysOf([feed('A', a), feed('B', b)]))).toBe(5 * ROW + 30);
  });

  it('doesn’t follow the Session that was open to the top', () => {
    for (const seen of place!.rows) {
      const keys = [seen.key, ...all.filter(key => key !== seen.key)];
      // The rows around it moved by one at most.
      expect(Math.abs(offsetIn(place, keys)! - (5 * ROW + 30))).toBeLessThanOrEqual(ROW);
    }
  });

  it('waits while none of its rows is listed', () => {
    expect(rowToHold(place, [])).toBeUndefined();
  });
});

it('keeps nothing for a list at its top, so new rows show', () => {
  expect(leave(all, 0)).toBeUndefined();
});

describe('the rows that stayed as others came and went', () => {
  const before = ['a', 'b', 'c', 'd', 'e', 'f'];
  const stayed = (after: readonly string[], from: readonly string[] = before) => [...rowsThatStayed(from, after)].sort().join('');

  it('are all of them when rows arrive or leave', () => {
    expect(stayed(['new', ...before])).toBe('abcdef');
    expect(stayed(['a', 'b', 'x', 'c', 'd', 'y', 'e', 'f'])).toBe('abcdef');
    expect(stayed(['a', 'c', 'd', 'f'])).toBe('acdf');
  });

  it('are the others when one goes to the top, or down the list', () => {
    expect(stayed(['d', 'a', 'b', 'c', 'e', 'f'])).toBe('abcef');
    expect(stayed(['f', 'c', 'new', 'a', 'b', 'd', 'e'])).toBe('abde');
    expect(stayed(['b', 'c', 'd', 'e', 'a', 'f'])).toBe('bcdef');
  });

  it('don’t include the second row when it goes to the top', () => {
    expect(stayed(['b', 'a', 'c', 'd', 'e', 'f'])).toBe('acdef');
    expect(stayed(['b', 'a'], ['a', 'b'])).toBe('a');
  });

  it('are none when every row is new', () => {
    expect(stayed(['x', 'y'])).toBe('');
    expect(stayed([])).toBe('');
  });
});
