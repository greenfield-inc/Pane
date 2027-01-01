import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import { draw } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({ insets: {}, folded: 0 }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), use: () => phone.folded }));
vi.mock('react-native', () => ({ ScrollView: 'ScrollView', View: 'View' }));
vi.mock('@legendapp/list/react-native', () => ({ LegendList: 'LegendList' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => phone.insets }));

const { LegendList, ScrollView } = await import('./scrollBar');

/** What each kind of scroll view tells iOS about its bar, in a window with these insets. */
function barInsets(insets: { top: number; left: number; right: number }, folded = 0) {
  Object.assign(phone, { insets, folded });
  return [createElement(ScrollView), createElement(LegendList as () => null)].map(element => draw(element).at(-1)?.props.automaticallyAdjustsScrollIndicatorInsets);
}

it('keeps iOS from moving a bar in from the status column on the unfolded Duo, and leaves every other window alone', () => {
  const column = { top: 0, left: 0, right: 84 };
  expect(barInsets(column)).toEqual([false, false]);
  // Folded, a view can run on under the column.
  expect(barInsets(column, 84)).toEqual([undefined, undefined]);
  expect(barInsets({ top: 59, left: 0, right: 0 })).toEqual([undefined, undefined]);
  // A phone on its side.
  expect(barInsets({ top: 0, left: 59, right: 59 })).toEqual([undefined, undefined]);
});
