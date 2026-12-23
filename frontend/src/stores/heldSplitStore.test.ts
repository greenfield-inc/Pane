import { describe, expect, it } from 'vitest';
import type { SessionPanelLayout } from '../../../shared/types/panels';
import { HELD_SPLIT_ID, rightSplitShare, showHeldSplit } from './heldSplitStore';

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
    const shown = showHeldSplit(single, 0.4, 'placeholder');
    expect(shown.root).toEqual({
      type: 'split', id: HELD_SPLIT_ID, direction: 'row', sizes: [0.6, 0.4],
      children: [single.root, { type: 'group', id: 'placeholder', panelIds: [], activePanelId: null }],
    });
    expect(rightSplitShare(shown)).toBeCloseTo(0.4);
  });

  it('draws a Session with its own split at the held width', () => {
    const shown = showHeldSplit(split, 0.4, 'placeholder');
    expect(shown.root.type === 'split' && shown.root.children).toEqual(split.root.type === 'split' && split.root.children);
    expect(rightSplitShare(shown)).toBeCloseTo(0.4);
  });

  it('changes nothing while no split is held', () => {
    expect(showHeldSplit(single, null, 'placeholder')).toBe(single);
    expect(rightSplitShare(single)).toBeNull();
  });
});
