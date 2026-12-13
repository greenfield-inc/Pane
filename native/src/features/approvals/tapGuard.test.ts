import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { miniReact } from '@/testing/miniReact';

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);

const { TapGuard, useGuardedPress, useTapGuard } = await import('./tapGuard');

const screen = miniReact.create();
let answers: string[] = [];
/** The list as it is now: what is under the finger is `top`'s Approve. */
const show = (arrangement: string[]) => {
  const settled = miniReact.render(screen, () => useTapGuard(arrangement.join()));
  // SAFETY: miniReact's contexts hold their value.
  (TapGuard as unknown as { value: () => boolean }).value = settled;
  const top = arrangement[0];
  return miniReact.render(miniReact.create(), () => useGuardedPress(() => void answers.push(top)));
};
const tap = (button: ReturnType<typeof show>) => { button.onPressIn(); button.onPress(); };

beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }); answers = []; show(['a', 'b']); vi.advanceTimersByTime(1_000); });
afterEach(() => vi.useRealTimers());

it.each([0, 250, 450])('ignores a second tap %i ms after the next approval moved under the finger', wait => {
  tap(show(['a', 'b']));
  const next = show(['b']);
  vi.advanceTimersByTime(wait);
  tap(next);
  expect(answers).toEqual(['a']);
});

it('answers the next one once it has stood still', () => {
  const next = show(['b']);
  vi.advanceTimersByTime(500);
  tap(next);
  expect(answers).toEqual(['b']);
});

it('ignores a finger that landed as a new approval arrived on top, however late it lifts', () => {
  const arrived = show(['new', 'a', 'b']);
  arrived.onPressIn();
  vi.advanceTimersByTime(600);
  arrived.onPress();
  expect(answers).toEqual([]);
  tap(arrived);
  expect(answers).toEqual(['new']);
});

it('lets a screen reader answer at once: its activation has no finger landing', () => {
  show(['b']).onPress();
  expect(answers).toEqual(['b']);
});
