import { describe, expect, it } from 'vitest';

import { fullSwipe, rowMenu } from './rowGestures';

const noop = () => undefined;

describe('a row’s long-press menu', () => {
  it('offers Open, then what the row’s swipes do, with Archive last and marked destructive', () => {
    const menu = rowMenu('api-fix', noop, { pinned: false, onTogglePinned: noop, onArchive: noop, pause: { paused: false, onToggle: noop } });
    expect(menu?.title).toBe('api-fix');
    expect(menu?.actions.map(action => [action.label, action.destructive === true])).toEqual([['Open', false], ['Pin', false], ['Pause', false], ['Archive', true]]);
  });

  it('names the actions by the row’s state', () => {
    const menu = rowMenu('api-fix', noop, { pinned: true, onTogglePinned: noop, onArchive: noop, pause: { paused: true, onToggle: noop } });
    expect(menu?.actions.map(action => action.label)).toEqual(['Open', 'Unpin', 'Resume', 'Archive']);
  });

  it('leaves out what the row can’t do', () => {
    expect(rowMenu('Merge #1660?', noop, { onArchive: noop })?.actions.map(action => action.label)).toEqual(['Open', 'Archive']);
  });

  it('has no menu for a row that only opens: a tap already does that', () => {
    expect(rowMenu('api-fix', noop, undefined)).toBeNull();
  });

  it('runs the action picked', () => {
    const ran: string[] = [];
    const menu = rowMenu('api-fix', () => ran.push('open'), { onArchive: () => ran.push('archive') });
    menu?.actions.forEach(action => action.onPress());
    expect(ran).toEqual(['open', 'archive']);
  });
});

describe('a full swipe', () => {
  // The row is 400 wide; the finger moves twice as far as the row (friction 2).
  const row = { rowWidth: 400, friction: 2, overshootFriction: 8 };

  it('arms the outermost action once the finger crossed most of the row', () => {
    // Left, over Pause and Archive (168 wide): the row has moved 130, the finger 260.
    expect(fullSwipe({ ...row, translation: -130, actionsWidth: 168 })).toBe('end');
    // Right, over Pin (84 wide): past the action the row barely moves, so the finger's travel is worked back.
    expect(fullSwipe({ ...row, translation: 84 + 5, actionsWidth: 84 })).toBe('start');
  });

  it('only reveals the actions on a shorter swipe', () => {
    expect(fullSwipe({ ...row, translation: -100, actionsWidth: 168 })).toBeNull();
    expect(fullSwipe({ ...row, translation: 84, actionsWidth: 84 })).toBeNull();
    expect(fullSwipe({ ...row, translation: 0, actionsWidth: 84 })).toBeNull();
  });

  it('never arms before the row has been measured', () => {
    expect(fullSwipe({ ...row, rowWidth: 0, translation: -130, actionsWidth: 168 })).toBeNull();
  });
});
