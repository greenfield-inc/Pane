import { describe, expect, it } from 'vitest';
import { clickSelection, dropOrder, rangeSelection, stepOrder, toggleSelection, type RowSelection } from './sessionReorder';

describe('dropOrder', () => {
  it('puts the dragged Session before the row it is dropped on', () => {
    expect(dropOrder(['a', 'b', 'c', 'd'], ['d'], { targetId: 'b', edge: 'before' })).toEqual(['a', 'd', 'b', 'c']);
  });

  it('puts the dragged Session after the row it is dropped on', () => {
    expect(dropOrder(['a', 'b', 'c', 'd'], ['a'], { targetId: 'c', edge: 'after' })).toEqual(['b', 'c', 'a', 'd']);
  });

  it('returns null when the drop leaves the order as it was', () => {
    expect(dropOrder(['a', 'b', 'c'], ['b'], { targetId: 'c', edge: 'before' })).toBeNull();
    expect(dropOrder(['a', 'b', 'c'], ['b'], { targetId: 'b', edge: 'after' })).toBeNull();
  });

  it('returns null when either Session is not in the list', () => {
    expect(dropOrder(['a', 'b'], ['x'], { targetId: 'a', edge: 'before' })).toBeNull();
    expect(dropOrder(['a', 'b'], ['a'], { targetId: 'x', edge: 'before' })).toBeNull();
  });
});

describe('dropOrder with several Sessions', () => {
  it('lands them together before the target, keeping their list order', () => {
    expect(dropOrder(['a', 'b', 'c', 'd', 'e'], ['e', 'c'], { targetId: 'a', edge: 'before' })).toEqual(['c', 'e', 'a', 'b', 'd']);
  });

  it('lands them together after the target', () => {
    expect(dropOrder(['a', 'b', 'c', 'd', 'e'], ['a', 'c'], { targetId: 'd', edge: 'after' })).toEqual(['b', 'd', 'a', 'c', 'e']);
  });

  it('returns null when dropped on one of them or when nothing moves', () => {
    expect(dropOrder(['a', 'b', 'c'], ['a', 'b'], { targetId: 'b', edge: 'after' })).toBeNull();
    expect(dropOrder(['a', 'b', 'c'], ['a', 'b'], { targetId: 'c', edge: 'before' })).toBeNull();
  });

  it('ignores selected Sessions that are not in the list', () => {
    expect(dropOrder(['a', 'b', 'c'], ['x', 'c'], { targetId: 'a', edge: 'before' })).toEqual(['c', 'a', 'b']);
  });
});

describe('rangeSelection', () => {
  it('selects from the anchor to the clicked Session either way', () => {
    expect(rangeSelection(['a', 'b', 'c', 'd'], 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(rangeSelection(['a', 'b', 'c', 'd'], 'c', 'a')).toEqual(['a', 'b', 'c']);
  });

  it('selects just the clicked Session without an anchor in the list', () => {
    expect(rangeSelection(['a', 'b'], null, 'b')).toEqual(['b']);
    expect(rangeSelection(['a', 'b'], 'x', 'a')).toEqual(['a']);
  });
});

describe('toggleSelection', () => {
  it('adds a Session, and takes it out again', () => {
    expect(toggleSelection(['a'], 'c')).toEqual(['a', 'c']);
    expect(toggleSelection(['a', 'c'], 'a')).toEqual(['c']);
  });
});

describe('clickSelection', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const none: RowSelection = { list: 'sessions', ids: [], anchor: null };
  const plain = { shift: false, toggle: false }, shift = { shift: true, toggle: false }, toggle = { shift: false, toggle: true };

  it('a plain click selects nothing and becomes the anchor for Shift', () => {
    const clicked = clickSelection(none, 'sessions', ids, 'b', plain);
    expect(clicked).toEqual({ list: 'sessions', ids: [], anchor: 'b' });
    expect(clickSelection(clicked, 'sessions', ids, 'd', shift).ids).toEqual(['b', 'c', 'd']);
  });

  it('⌘-click adds and takes out one, and a plain click clears them', () => {
    const one = clickSelection(none, 'sessions', ids, 'a', toggle);
    const two = clickSelection(one, 'sessions', ids, 'c', toggle);
    expect(two.ids).toEqual(['a', 'c']);
    expect(clickSelection(two, 'sessions', ids, 'a', toggle).ids).toEqual(['c']);
    expect(clickSelection(two, 'sessions', ids, 'd', plain).ids).toEqual([]);
  });

  it('starts again in another list', () => {
    const inSessions = clickSelection({ list: 'sessions', ids: ['a', 'b'], anchor: 'a' }, 'pinned', ['p', 'q'], 'q', shift);
    expect(inSessions).toEqual({ list: 'pinned', ids: ['q'], anchor: 'q' });
  });
});

describe('stepOrder', () => {
  it('moves a Session one place down or up', () => {
    expect(stepOrder(['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c']);
    expect(stepOrder(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b']);
  });

  it('returns null at either end of the list', () => {
    expect(stepOrder(['a', 'b', 'c'], 'a', -1)).toBeNull();
    expect(stepOrder(['a', 'b', 'c'], 'c', 1)).toBeNull();
  });
});
