import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { miniReact } from '@/testing/miniReact';

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));

const { answerTaken, answerUndone, useUndoTime } = await import('./undoTime');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => { answerUndone('q1'); vi.useRealTimers(); });

/** What shows the answer mounts now; says whether it offers Undo, after `ms` more. */
const shows = () => {
  const box = miniReact.create();
  const offers = () => miniReact.render(box, () => useUndoTime('q1'));
  offers();
  return (ms: number) => { vi.advanceTimersByTime(ms); return offers(); };
};

it('ends three seconds after the computer took the answer, however late the row turned', () => {
  answerTaken('q1');
  vi.advanceTimersByTime(2_000);
  const after = shows();
  expect(after(900)).toBe(true);
  expect(after(100)).toBe(false);
});

it('never starts with under half a second left', () => {
  answerTaken('q1');
  vi.advanceTimersByTime(2_501);
  expect(shows()(0)).toBe(false);
  vi.advanceTimersByTime(5_000);
  expect(shows()(0)).toBe(false);
});

it('counts an answer from another screen from when it shows, also after one of this phone’s was undone or is long over', () => {
  expect(shows()(2_900)).toBe(true);
  answerTaken('q1');
  vi.advanceTimersByTime(2_900);
  answerUndone('q1');
  expect(shows()(2_900)).toBe(true);
  answerTaken('q1');
  vi.advanceTimersByTime(60_000);
  const after = shows();
  expect(after(2_900)).toBe(true);
  expect(after(100)).toBe(false);
});
