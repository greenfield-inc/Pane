import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native-reanimated', () => ({ ReduceMotion: { System: 'system', Always: 'always', Never: 'never' } }));

const { fade } = await import('./fade');

describe('fade', () => {
  it('keeps fading under Reduce Motion: Reanimated would otherwise finish it on the first frame', () => {
    expect(fade(220)).toEqual({ duration: 220, reduceMotion: 'never' });
  });

  it('keeps its easing', () => {
    const easing = (k: number) => k;
    expect(fade(160, easing)).toEqual({ duration: 160, easing, reduceMotion: 'never' });
  });
});
