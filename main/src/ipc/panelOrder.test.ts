import { describe, expect, it } from 'vitest';
import type { PanelLayoutNode } from '../../../shared/types/panels';
import { movedPositions, moveTabBeside } from '../../../shared/panelOrder';

const tabs = (...ids: string[]) => ids.map((id, position) => ({ id, position }));
const group = (id: string, panelIds: string[], activePanelId = panelIds[0] ?? null): PanelLayoutNode => ({ type: 'group', id, panelIds, activePanelId });

describe('movedPositions', () => {
  it('puts a tab before the tab named, and numbers only the tabs whose place changed', () => {
    expect(movedPositions(tabs('a', 'b', 'c', 'd'), { panelId: 'c', anchorId: 'b', side: 'before' })).toEqual(new Map([['c', 1], ['b', 2]]));
  });

  it('puts a tab after the tab named', () => {
    expect(movedPositions(tabs('a', 'b', 'c'), { panelId: 'a', anchorId: 'c', side: 'after' })).toEqual(new Map([['b', 0], ['c', 1], ['a', 2]]));
  });

  it('gives tabs that share a position distinct ones, in the order listed', () => {
    const shared = [{ id: 'a', position: 0 }, { id: 'b', position: 0 }, { id: 'c', position: 0 }];
    expect(movedPositions(shared, { panelId: 'c', anchorId: 'a', side: 'before' })).toEqual(new Map([['a', 1], ['b', 2]]));
  });

  it('follows positions, not the order listed', () => {
    const listed = [{ id: 'late', position: 5 }, { id: 'early', position: 2 }, { id: 'mid', position: 3 }];
    expect(movedPositions(listed, { panelId: 'late', anchorId: 'early', side: 'before' })).toEqual(new Map([['late', 0], ['early', 1], ['mid', 2]]));
  });

  it('changes nothing for a tab already there', () => {
    expect(movedPositions(tabs('a', 'b', 'c'), { panelId: 'b', anchorId: 'a', side: 'after' })).toEqual(new Map());
  });

  it('refuses a tab that is not in the list, and a tab beside itself', () => {
    expect(movedPositions(tabs('a', 'b'), { panelId: 'gone', anchorId: 'a', side: 'after' })).toBeNull();
    expect(movedPositions(tabs('a', 'b'), { panelId: 'a', anchorId: 'gone', side: 'after' })).toBeNull();
    expect(movedPositions(tabs('a', 'b'), { panelId: 'a', anchorId: 'a', side: 'after' })).toBeNull();
  });
});

describe('moveTabBeside', () => {
  it('moves a tab beside another in the same group and keeps the open tab', () => {
    const root = group('g', ['a', 'b', 'c'], 'a');
    expect(moveTabBeside(root, { panelId: 'c', anchorId: 'a', side: 'before' })).toEqual(group('g', ['c', 'a', 'b'], 'a'));
    expect(moveTabBeside(root, { panelId: 'a', anchorId: 'b', side: 'after' })).toEqual(group('g', ['b', 'a', 'c'], 'a'));
  });

  it('reaches a group inside a split and leaves the other groups as they are', () => {
    const left = group('left', ['a', 'b']);
    const root: PanelLayoutNode = { type: 'split', id: 's', direction: 'row', sizes: [1, 1], children: [left, group('right', ['c', 'd'])] };
    const moved = moveTabBeside(root, { panelId: 'd', anchorId: 'c', side: 'before' });
    expect(moved).toEqual({ ...root, children: [left, group('right', ['d', 'c'], 'c')] });
    expect(moved.type === 'split' && moved.children[0]).toBe(left);
  });

  it('returns the same tree when the two tabs are in different groups, so no tab changes split', () => {
    const root: PanelLayoutNode = { type: 'split', id: 's', direction: 'row', sizes: [1, 1], children: [group('left', ['a', 'b']), group('right', ['c'])] };
    expect(moveTabBeside(root, { panelId: 'c', anchorId: 'a', side: 'after' })).toBe(root);
  });

  it('returns the same tree for a tab the layout does not hold or one already in place', () => {
    const root = group('g', ['a', 'b', 'c']);
    expect(moveTabBeside(root, { panelId: 'gone', anchorId: 'a', side: 'after' })).toBe(root);
    expect(moveTabBeside(root, { panelId: 'b', anchorId: 'a', side: 'after' })).toBe(root);
  });
});
