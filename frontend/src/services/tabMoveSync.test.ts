import { describe, expect, it, vi } from 'vitest';
import type { SessionPanelLayout } from '../../../shared/types/panels';
import { followTabMove } from './tabMoveSync';

const layout = (panelIds: string[]): SessionPanelLayout => ({ version: 1, root: { type: 'group', id: 'g', panelIds, activePanelId: 'a' }, focusedGroupId: 'g' });
const memoryOf = (remembered: SessionPanelLayout | null) => ({ read: vi.fn(async () => remembered), remember: vi.fn() });

describe('followTabMove', () => {
  it('moves the tab in the layout this desktop remembers for the Pane', async () => {
    const memory = memoryOf(layout(['a', 'b', 'c']));
    await followTabMove({ sessionId: 'pane', panelId: 'c', anchorId: 'a', side: 'before' }, memory);
    expect(memory.read).toHaveBeenCalledWith('pane');
    expect(memory.remember).toHaveBeenCalledWith('pane', layout(['c', 'a', 'b']));
  });

  it('writes nothing for a Pane this desktop remembers no layout of, or a tab already in place', async () => {
    const none = memoryOf(null);
    await followTabMove({ sessionId: 'pane', panelId: 'c', anchorId: 'a', side: 'before' }, none);
    const inPlace = memoryOf(layout(['a', 'b']));
    await followTabMove({ sessionId: 'pane', panelId: 'b', anchorId: 'a', side: 'after' }, inPlace);
    expect(none.remember).not.toHaveBeenCalled();
    expect(inPlace.remember).not.toHaveBeenCalled();
  });
});
