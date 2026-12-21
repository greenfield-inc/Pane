import { describe, expect, it } from 'vitest';
import { dropOrder, rangeSelection, stepOrder, toggleSelection } from './sessionReorder';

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
