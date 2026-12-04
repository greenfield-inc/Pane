import { describe, expect, it, vi } from 'vitest';

const calls: { delay: unknown[]; timing: unknown[] } = { delay: [], timing: [] };
vi.mock('react-native-reanimated', () => ({
  ReduceMotion: { System: 'system', Always: 'always', Never: 'never' },
  cancelAnimation: () => {},
  withTiming: (...args: unknown[]) => {
    calls.timing.push(args);
    return { timing: args };
  },
  withDelay: (...args: unknown[]) => {
    calls.delay.push(args);
    return { delay: args };
  },
}));

const { raiseShield } = await import('./tapShield');
const { PARKED_X } = await import('./approvalDeckMotion');

describe('raiseShield', () => {
  it('covers the deck at once and parks itself after `ms`, even with Reduce Motion on (N-1)', () => {
    const x = { value: PARKED_X };
    raiseShield(x as never, 136);
    // Reanimated's default (ReduceMotion.System) would skip the delay, dropping the shield on its first frame.
    expect(calls.delay).toEqual([[136, { timing: [PARKED_X, { duration: 0, reduceMotion: 'never' }] }, 'never']]);
    expect(x.value).toEqual({ delay: calls.delay[0] });
  });
});
