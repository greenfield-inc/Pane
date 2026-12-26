import path from 'node:path';
import type { TestSequencer, WorkspaceSpec } from 'vitest/node';
import durations from './testDurations.json';

/** What the sequencer reads of vitest's context. */
interface SequencerContext { config: { root: string; shard?: { index: number; count: number }; sequence: { seed?: number } } }

/** Files this slow start first in their shard, so none is left running alone at the end. */
const START_FIRST_SECONDS = 10;

/**
 * Gives each `--shard` about the same seconds of tests, where vitest gives each the same number of
 * files. Times are in testDurations.json (`node scripts/record-main-test-durations.mjs --run=<run id>`);
 * a file it does not name counts as `default` seconds, so a new test needs no entry. Every file is in
 * exactly one shard whatever the times say: each goes, longest first, to the shard with the least so far.
 */
export default class TimedSequencer implements TestSequencer {
  private readonly seed: number;

  constructor(private readonly ctx: SequencerContext) {
    this.seed = ctx.config.sequence.seed ??= Date.now();
  }

  private key(spec: WorkspaceSpec): string {
    return path.relative(this.ctx.config.root, spec.moduleId).split(path.sep).join('/');
  }

  private seconds(spec: WorkspaceSpec): number {
    const times: Record<string, number> = process.platform === 'win32' ? durations.windows : durations.linux;
    return times[this.key(spec)] ?? durations.default;
  }

  async shard(files: WorkspaceSpec[]): Promise<WorkspaceSpec[]> {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
    const shards: Array<{ seconds: number; files: WorkspaceSpec[] }> = Array.from({ length: count }, () => ({ seconds: 0, files: [] }));
    const longestFirst = files.map(file => ({ file, key: this.key(file), seconds: this.seconds(file) }))
      .sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : 1));
    for (const { file, seconds } of longestFirst) {
      const lightest = shards.reduce((least, shard) => (shard.seconds < least.seconds ? shard : least));
      lightest.files.push(file);
      lightest.seconds += seconds;
    }
    return shards[index - 1].files;
  }

  /** Shuffled, as `sequence.shuffle.files` asks and vitest's own sequencer does; `--sequence.seed=<seed>` repeats an order. */
  async sort(files: WorkspaceSpec[]): Promise<WorkspaceSpec[]> {
    console.log(`Running test files in the order of --sequence.seed=${this.seed}`);
    const order = [...files].sort((a, b) => (this.key(a) < this.key(b) ? -1 : 1));
    let state = this.seed >>> 0;
    const random = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let mixed = Math.imul(state ^ (state >>> 15), state | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
    };
    for (let last = order.length - 1; last > 0; last -= 1) {
      const pick = Math.floor(random() * (last + 1));
      [order[last], order[pick]] = [order[pick], order[last]];
    }
    return [...order.filter(file => this.seconds(file) >= START_FIRST_SECONDS), ...order.filter(file => this.seconds(file) < START_FIRST_SECONDS)];
  }
}
