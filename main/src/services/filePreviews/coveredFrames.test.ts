import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COVER_LEFT_MS, coveredFrame, uncoveredFrame, type Tile, type WatchFrames } from './coveredFrames';

const MAGENTA = [255, 0, 255, 255];
const RED = [0, 0, 255, 255];
const TEXT = [0, 0, 0, 255];

/** A frame of four pixels. */
const frame = (...colors: number[][]): Tile => ({ tile: { toJPEG: () => Buffer.alloc(0) }, pixels: Buffer.from(colors.flat()) });
const COVER = frame(MAGENTA, MAGENTA, MAGENTA, MAGENTA);
const HALF = frame(TEXT, RED, MAGENTA, MAGENTA);
const FINISHED = frame(TEXT, RED, RED, RED);

/** A page that paints when told to, and how many listen to it. */
function page() {
  const listeners = new Set<(frame: Tile) => void>();
  const watch: WatchFrames = (onFrame) => {
    listeners.add(onFrame);
    return () => { listeners.delete(onFrame); };
  };
  return { watch, listeners, paint: (painted: Tile) => { for (const listener of [...listeners]) listener(painted); } };
}

describe('frames of a covered page', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('knows the cover from an earlier frame of the page', async () => {
    const { watch, listeners, paint } = page();
    const covered = coveredFrame(watch);
    paint(FINISHED);
    paint(COVER);
    expect(await covered).toBe(COVER);
    expect(listeners.size).toBe(0);
  });

  it('waits for the whole cover to go, and then no longer', async () => {
    const { watch, listeners, paint } = page();
    const uncovered = uncoveredFrame(watch, COVER.pixels);
    paint(COVER);
    paint(HALF);
    paint(FINISHED);
    expect(await uncovered).toBe(FINISHED);
    expect(listeners.size).toBe(0);
  });

  it('takes the newest frame of a page that shows the cover\'s colour itself and never stops moving', async () => {
    const { watch, listeners, paint } = page();
    const taken = vi.fn();
    void uncoveredFrame(watch, COVER.pixels).then(taken);
    let newest = HALF;
    for (let waited = 0; waited < COVER_LEFT_MS; waited += 50) {
      expect(taken).not.toHaveBeenCalled();
      newest = frame(TEXT, RED, MAGENTA, RED);
      paint(newest);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(taken.mock.calls).toEqual([[newest]]);
    expect(listeners.size).toBe(0);
  });
});
