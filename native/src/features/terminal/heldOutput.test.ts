import { describe, expect, it } from 'vitest';

import { HeldOutput, HOLD_LIMIT, HOLD_MAX_MS } from './heldOutput';

/** main/src/ptyHost/flowControl.ts: the host pauses a PTY once its viewers are this far behind. */
const HIGH_WATERMARK = 100_000;

/** The host's view of one viewer: characters sent minus characters acked. */
function host() {
  const state = { behind: 0, peak: 0, acked: 0 };
  return {
    state,
    send: (units: number) => {
      state.behind += units;
      state.peak = Math.max(state.peak, state.behind);
    },
    ack: (units: number) => {
      state.behind -= units;
      state.acked += units;
    },
  };
}

describe('output held while a terminal is covered', () => {
  it('never lets a busy stream under Home reach the host’s pause', () => {
    const computer = host();
    const held = new HeldOutput(computer.ack);
    const chunk = 'x'.repeat(4_000);
    // 10 s of a busy agent: 4k every 16 ms, covered the whole time, the page drawing whatever it is handed.
    for (let now = 0; now < 10_000; now += 16) {
      computer.send(chunk.length);
      if (held.add(chunk, true, now)) held.drawn(held.take().length);
    }
    expect(computer.state.peak).toBeLessThan(HIGH_WATERMARK);
    expect(computer.state.behind).toBe(0);
  });

  it('acks each character once, across covering and uncovering', () => {
    const computer = host();
    const held = new HeldOutput(computer.ack);
    computer.send(10);
    expect(held.add('a'.repeat(10), true, 0)).toBe(false);
    computer.send(5);
    held.add('b'.repeat(5), true, 10);
    // Uncovered: the held 15 are drawn, then 7 more arrive in view.
    held.drawn(held.take().length);
    computer.send(7);
    expect(held.add('c'.repeat(7), false, 20)).toBe(true);
    held.drawn(held.take().length);
    expect(computer.state.acked).toBe(22);
    expect(computer.state.behind).toBe(0);
  });

  it('draws at least once a second and past its size limit, so queries still get answers', () => {
    const held = new HeldOutput(() => undefined);
    expect(held.add('?', true, 0)).toBe(false);
    expect(held.add('?', true, HOLD_MAX_MS)).toBe(true);
    held.take();
    expect(held.add('x'.repeat(HOLD_LIMIT + 1), true, 0)).toBe(true);
  });

  it('acks only what was not acked yet when a fresh screen replaces held output', () => {
    const computer = host();
    const held = new HeldOutput(computer.ack);
    computer.send(8);
    held.add('a'.repeat(8), false, 0);
    computer.send(4);
    held.add('b'.repeat(4), true, 1);
    held.discard();
    expect(computer.state.acked).toBe(12);
    expect(held.waiting).toBe(false);
  });
});
