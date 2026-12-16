import { beforeEach, expect, it, vi } from 'vitest';

import { miniReact } from '@/testing/miniReact';

const screen = vi.hoisted(() => ({ focused: true }));
vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('expo-router', () => ({ useIsFocused: () => screen.focused }));

const { UndoFrame, undoInView, useUndoInView } = await import('./undoInView');

interface Drawn { type: { value: unknown }; props: { value: unknown; children: Drawn; ref: { current: unknown } } }
const at = (top: number, bottom: number) => ({ getBoundingClientRect: () => ({ top, bottom }) });

/** Draws a frame from 100 to 600, inside whatever frame is around it already. */
function frame(box: ReturnType<typeof miniReact.create>, covered = false) {
  // SAFETY: what a frame returns: two contexts with their values, around its view.
  const nested = miniReact.render(box, () => UndoFrame({ covered })) as unknown as Drawn;
  const sight = nested.props.children;
  sight.props.children.props.ref.current = at(100, 600);
  nested.type.value = nested.props.value;
  sight.type.value = sight.props.value;
  return () => { nested.type.value = false; sight.type.value = () => false; };
}
/** Draws something with an approval's Undo between `top` and `bottom`. */
function undo(box: ReturnType<typeof miniReact.create>, top: number, bottom: number, offers = true) {
  // SAFETY: the hook reads only its edges.
  miniReact.render(box, () => useUndoInView('q1', offers)).current = at(top, bottom) as never;
}

beforeEach(() => { screen.focused = true; });

it('sees an approval’s Undo only while all of it is in its frame, on the screen in front, with nothing over it', () => {
  const [outer, part] = [miniReact.create(), miniReact.create()];
  let leave = frame(outer);
  undo(part, 560, 600);
  expect(undoInView('q1')).toBe(true);
  expect(undoInView('q2')).toBe(false);
  undo(part, 80, 120);
  expect(undoInView('q1')).toBe(false);
  undo(part, 590, 630);
  expect(undoInView('q1')).toBe(false);
  // A hidden tab's parts have no height.
  undo(part, 200, 200);
  expect(undoInView('q1')).toBe(false);
  undo(part, 200, 240, false);
  expect(undoInView('q1')).toBe(false);
  leave();
  screen.focused = false;
  leave = frame(outer);
  undo(part, 200, 240);
  expect(undoInView('q1')).toBe(false);
  leave();
  screen.focused = true;
  leave = frame(outer, true);
  undo(part, 200, 240);
  expect(undoInView('q1')).toBe(false);
  leave();
  miniReact.unmount(part);
});

it('takes a frame inside another as covered when the one around it is', () => {
  const [outer, inner, part] = [miniReact.create(), miniReact.create(), miniReact.create()];
  const leave = frame(outer, true);
  frame(inner);
  undo(part, 200, 240);
  expect(undoInView('q1')).toBe(false);
  leave();
  miniReact.unmount(part);
});

it('counts any of the places that show it, until they are gone', () => {
  const [outer, card, row] = [miniReact.create(), miniReact.create(), miniReact.create()];
  const leave = frame(outer);
  undo(card, 700, 740);
  undo(row, 200, 240);
  expect(undoInView('q1')).toBe(true);
  // The page moved on to the next approval.
  miniReact.unmount(row);
  expect(undoInView('q1')).toBe(false);
  miniReact.unmount(card);
  leave();
});
