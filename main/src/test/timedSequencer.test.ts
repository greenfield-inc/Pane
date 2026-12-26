import path from 'node:path';
import type { WorkspaceSpec } from 'vitest/node';
import { describe, expect, it, vi } from 'vitest';
import durations from './testDurations.json';
import TimedSequencer from './timedSequencer';

const ROOT = path.resolve('/repo/main');
const names = [...new Set([...Object.keys(durations.linux), ...Object.keys(durations.windows), ...Array.from({ length: 400 }, (_, index) => `src/new/${index}.test.ts`)])];
// SAFETY: the sequencer reads only a spec's moduleId.
const specs = names.map(name => ({ moduleId: path.join(ROOT, name) }) as WorkspaceSpec);

const sequencer = (shard?: { index: number; count: number }, seed?: number) => new TimedSequencer({ config: { root: ROOT, shard, sequence: { seed } } });

describe('the main process test shards', () => {
  it.each([1, 5, 6])('puts every file in exactly one of %i shards, whatever order it is given', async count => {
    const shards = await Promise.all(Array.from({ length: count }, (_, index) => sequencer({ index: index + 1, count }).shard(index % 2 ? [...specs].reverse() : specs)));
    expect(shards.flat().map(spec => spec.moduleId).sort()).toEqual(specs.map(spec => spec.moduleId).sort());
  });

  it('starts the longest files first and shuffles the rest by its seed', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const order = async (seed: number) => (await sequencer(undefined, seed).sort(specs)).map(spec => path.relative(ROOT, spec.moduleId).split(path.sep).join('/'));
    const [first, again, other] = [await order(7), await order(7), await order(8)];
    log.mockRestore();
    expect(first).toEqual(again);
    expect(first).not.toEqual(other);
    expect([...first].sort()).toEqual([...names].sort());
    const times: Record<string, number> = process.platform === 'win32' ? durations.windows : durations.linux;
    const long = names.filter(name => (times[name] ?? 0) >= 10);
    expect(first.slice(0, long.length).sort()).toEqual(long.sort());
  });
});
