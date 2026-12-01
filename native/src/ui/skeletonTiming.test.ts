import { expect, it } from 'vitest';

import { SKELETON_REVEAL_MS, SKELETON_UNDERLAY_MS, skeletonReveal, skeletonStart, skeletonState } from './skeletonTiming';

it('shows no skeleton for a load that answers within 150 ms', () => {
  expect(skeletonState(1_000, null, 1_100)).toMatchObject({ skeleton: true, bones: false });
  expect(skeletonState(1_000, 1_120, 1_120)).toEqual({ skeleton: false, bones: false, reveal: false, changeAt: null });
});

it('shows bones from 150 ms and holds them 300 ms even when the load answers at 200 ms', () => {
  expect(skeletonState(1_000, null, 1_150)).toEqual({ skeleton: true, bones: true, reveal: false, changeAt: null });
  expect(skeletonState(1_000, 1_200, 1_200)).toEqual({ skeleton: true, bones: true, reveal: false, changeAt: 1_450 });
  expect(skeletonState(1_000, 1_200, 1_450)).toEqual({ skeleton: false, bones: false, reveal: true, changeAt: null });
});

it('swaps a long load’s skeleton for its content as soon as it answers', () => {
  expect(skeletonState(1_000, 1_900, 1_900)).toEqual({ skeleton: false, bones: false, reveal: true, changeAt: null });
});

it('tells the screen when the blank start turns into bones', () => {
  expect(skeletonState(1_000, null, 1_010).changeAt).toBe(1_150);
});

it('continues the timing of a skeleton that ended just before, and starts fresh after a pause', () => {
  expect(skeletonStart(2_050, { started: 1_000, ended: 2_000 })).toBe(1_000);
  expect(skeletonStart(2_300, { started: 1_000, ended: 2_000 })).toBe(2_300);
  expect(skeletonStart(2_300, null)).toBe(2_300);
});

it('never moves a skeleton’s start later, so two skeletons can’t keep taking over from each other', () => {
  // The skeleton's own earlier span, recorded as it took over a start of 1 000.
  expect(skeletonStart(1_000, { started: 2_000, ended: 2_010 })).toBe(1_000);
});

it('fades content in over the skeleton where the swap fills a box, so no blank frame shows between them', () => {
  expect(skeletonReveal({ fade: true, reveal: true, fills: true })).toBe('over-skeleton');
  expect(skeletonReveal({ fade: true, reveal: true, fills: false })).toBe('fade');
  // Nothing shown to fade from, or a skeleton that already drew this content.
  expect(skeletonReveal({ fade: true, reveal: false, fills: true })).toBe('none');
  expect(skeletonReveal({ fade: false, reveal: true, fills: true })).toBe('none');
});

it('keeps the skeleton under the content until its fade has finished', () => {
  expect(SKELETON_UNDERLAY_MS).toBeGreaterThan(SKELETON_REVEAL_MS);
});
