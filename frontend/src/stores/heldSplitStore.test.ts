import { describe, expect, it } from 'vitest';
import type { SessionPanelLayout } from '../../../shared/types/panels';
import { HELD_SPLIT_ID, rightSideShare, showHeldSplit } from './heldSplitStore';

const single: SessionPanelLayout = { version: 1, root: { type: 'group', id: 'chat', panelIds: ['agent'], activePanelId: 'agent' } };
const split: SessionPanelLayout = {
  version: 1,
  root: {
    type: 'split', id: 'root', direction: 'row', sizes: [0.7, 0.3],
    children: [
      { type: 'group', id: 'chat', panelIds: ['agent'], activePanelId: 'agent' },
      { type: 'group', id: 'side', panelIds: ['page'], activePanelId: 'page' },
    ],
  },
};

describe('held split', () => {
  it('draws a Session with nothing on the right beside an empty placeholder at the held width', () => {
    const shown = showHeldSplit(single, true, 0.4, 'placeholder');
    expect(shown.root).toEqual({
      type: 'split', id: HELD_SPLIT_ID, direction: 'row', sizes: [0.6, 0.4],
      children: [single.root, { type: 'group', id: 'placeholder', panelIds: [], activePanelId: null }],
    });
    expect(rightSideShare(shown)).toBeCloseTo(0.4);
  });

  it('draws a Session with its own split at the held width', () => {
    const shown = showHeldSplit(split, true, 0.4, 'placeholder');
    expect(shown.root.type === 'split' && shown.root.children).toEqual(split.root.type === 'split' && split.root.children);
    expect(rightSideShare(shown)).toBeCloseTo(0.4);
  });

  it('leaves the conversation alone while closed, and shares the held width between columns while open', () => {
    expect(showHeldSplit(split, false, 0.4, 'placeholder').root).toEqual(split.root.type === 'split' && split.root.children[0]);
    const three: SessionPanelLayout = split.root.type === 'split'
      ? { version: 1, root: { ...split.root, sizes: [0.4, 0.45, 0.15], children: [split.root.children[0], { type: 'group', id: 'middle', panelIds: ['file'], activePanelId: 'file' }, split.root.children[1]] } } : split;
    expect(showHeldSplit(three, false, 0.4, 'placeholder').root).toMatchObject({ id: 'chat' });
    const open = showHeldSplit(three, true, 0.4, 'placeholder').root;
    expect(open.type === 'split' && open.sizes.map(size => Math.round(size * 100))).toEqual([60, 30, 10]);
  });

  it('changes nothing until a split is first opened or closed', () => {
    expect(showHeldSplit(single, null, 0.4, 'placeholder')).toBe(single);
    expect(showHeldSplit(split, null, 0.4, 'placeholder')).toBe(split);
    expect(rightSideShare(single)).toBeNull();
  });
});
