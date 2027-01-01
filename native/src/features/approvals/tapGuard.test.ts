import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { miniReact } from '@/testing/miniReact';

const reader = vi.hoisted(() => ({ on: false, changed: (_on: boolean): void => undefined }));
vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isScreenReaderEnabled: () => Promise.resolve(reader.on),
    addEventListener: (_event: string, changed: (on: boolean) => void) => { reader.changed = changed; return { remove: () => undefined }; },
  },
}));

const { TapGuard, useGuardedPress, useTapGuard } = await import('./tapGuard');

const screen = miniReact.create();
let answers: string[] = [];
/** The list as it is now: what is under the finger is `top`'s Approve. */
const show = (arrangement: string[]) => {
  const settled = miniReact.render(screen, () => useTapGuard(arrangement.join()));
  // SAFETY: miniReact's contexts hold their value.
  (TapGuard as unknown as { value: () => number | null }).value = settled;
  const top = arrangement[0];
  return miniReact.render(miniReact.create(), () => useGuardedPress(() => void answers.push(top)));
};
// React Native ends a lift with onPressOut, then onPress.
const tap = (button: ReturnType<typeof show>) => { button.onPressIn(); button.onPressOut(); button.onPress(); vi.advanceTimersByTime(0); };

beforeEach(() => { vi.useFakeTimers({ toFake: ['performance', 'setTimeout'] }); answers = []; show(['a', 'b']); vi.advanceTimersByTime(1_000); });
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

it('ignores a press that lifts after its approval was reworded under the finger', () => {
  const screenOf = (words: string, answers: () => void) => {
    show([words]);
    return miniReact.render(button, () => useGuardedPress(answers));
  };
  const button = miniReact.create();
  const before = screenOf('version 1', () => void answers.push('v1'));
  vi.advanceTimersByTime(1_000);
  before.onPressIn();
  const after = screenOf('version 2', () => void answers.push('v2'));
  vi.advanceTimersByTime(800);
  after.onPressOut();
  after.onPress();
  expect(answers).toEqual([]);
  tap(after);
  expect(answers).toEqual(['v2']);
});

it('doesn’t wait while a screen reader is on, which may tap like a finger', () => {
  reader.changed(true);
  tap(show(['b']));
  expect(answers).toEqual(['b']);
  reader.changed(false);
  tap(show(['c']));
  expect(answers).toEqual(['b']);
});

it('forgets a touch that became a scroll, so the next activation without one goes through', () => {
  const button = miniReact.create();
  const draw = (list: string) => {
    show([list]);
    return miniReact.render(button, () => useGuardedPress(() => void answers.push(list)));
  };
  const before = draw('start');
  before.onPressIn();
  before.onPressOut();
  vi.advanceTimersByTime(5_000);
  draw('later');
  vi.advanceTimersByTime(5_000);
  draw('later').onPress();
  expect(answers).toEqual(['later']);
});

it('keeps watching a finger that slid off and straight back, though its first lift is heard late', () => {
  const at = (timestamp: number) => ({ nativeEvent: { timestamp } });
  const button = miniReact.create();
  const draw = (words: string) => {
    show([words]);
    return miniReact.render(button, () => useGuardedPress(() => void answers.push(words)));
  };
  draw('b');
  vi.advanceTimersByTime(1_000);
  const before = draw('b');
  before.onPressIn(at(1_000));
  before.onPressIn(at(1_080));
  before.onPressOut(at(1_040));
  vi.advanceTimersByTime(300);
  const after = draw('reworded');
  after.onPressOut(at(1_400));
  after.onPress();
  expect(answers).toEqual([]);
});

it('lets through an activation with no finger landing, as a controller’s', () => {
  show(['b']).onPress();
  expect(answers).toEqual(['b']);
});
