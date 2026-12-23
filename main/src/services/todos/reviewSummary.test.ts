import { describe, expect, it } from 'vitest';
import { checkReviewSummary } from './reviewSummary';

describe('checkReviewSummary (T-157)', () => {
  it('passes a headline, Try it and Accept means, with every id described', () => {
    expect(checkReviewSummary([
      'Switching to another Mac’s Session is now instant.',
      'Try it: on build 13, open All machines and arrow to the other Mac’s chat.',
      'Accept means: the last three PRs merge after T-87 (the base switching PR, already approved), keyboard fix first.',
    ].join('\n'))).toEqual([]);
  });

  it('asks for a summary when there is none', () => {
    expect(checkReviewSummary(undefined)).toEqual([expect.stringContaining('There is no --summary')]);
    expect(checkReviewSummary('   ')).toHaveLength(1);
  });

  it('names each part missing and each bare id, as the person read T-116’s card', () => {
    const warnings = checkReviewSummary("Try build 13 on both Macs. If it works, say 'merge after T-87' (that unlocks #1777, #1780 and #1781). 4 of 8 PRs are merged.");
    expect(warnings).toEqual([
      expect.stringContaining('no "Try it:" line'),
      expect.stringContaining('no "Accept means:" line'),
      expect.stringContaining('names T-87, #1777, #1780, #1781 only by id'),
    ]);
  });

  it('wants the headline first, not a labelled line', () => {
    expect(checkReviewSummary('Try it: open it.\nAccept means: it merges.')).toEqual([expect.stringContaining('put a one-line headline')]);
  });
});
