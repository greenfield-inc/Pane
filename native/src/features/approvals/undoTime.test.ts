import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { answerTaken, answerUndone, undoLeft } from './undoTime';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => { answerUndone('q1'); vi.useRealTimers(); });

it('runs three seconds from when the computer took the answer', () => {
  answerTaken('q1');
  vi.advanceTimersByTime(2_000);
  expect(undoLeft('q1')).toBe(1_000);
});
