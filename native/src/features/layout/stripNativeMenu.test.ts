import { describe, expect, it } from 'vitest';

import { nativeMenuItems } from './stripNativeMenu';

describe('nativeMenuItems', () => {
  it('keeps rows without sections flat and passes the flags', () => {
    expect(nativeMenuItems([
      { id: 'a', title: 'A', ios: 'plus', checked: false },
      { id: 'b', title: 'B', ios: 'trash', destructive: true },
    ])).toEqual([
      { id: 'a', title: 'A', symbol: 'plus', checked: false },
      { id: 'b', title: 'B', symbol: 'trash', destructive: true },
    ]);
  });

  it('turns sections into inline groups, the first one untitled when its rows have none', () => {
    const items = nativeMenuItems([
      { id: 'a', title: 'A', ios: 'x' },
      { id: 'b', title: 'B', ios: 'x', section: 'More' },
      { id: 'c', title: 'C', ios: 'x' },
      { id: 'd', title: 'D', ios: 'x', section: '' },
    ]);
    expect(items.map(item => [item.title, item.inline, item.children?.map(child => child.id)])).toEqual([
      ['', true, ['a']],
      ['More', true, ['b', 'c']],
      ['', true, ['d']],
    ]);
  });

  it('handles no rows', () => {
    expect(nativeMenuItems([])).toEqual([]);
  });
});
