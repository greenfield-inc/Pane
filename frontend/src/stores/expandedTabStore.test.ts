import { afterEach, describe, expect, it, vi } from 'vitest';
import { approvalExpandId, browserExpandId, collapseExpandedTab, isExpandedTab, registerExpandPreparer, toggleExpandedTab, useExpandedTabStore } from './expandedTabStore';

describe('the expanded tab (T-161)', () => {
  afterEach(() => useExpandedTabStore.setState({ expandedId: null }));

  it('expands one tab at a time, and the same toggle collapses it', async () => {
    const page = browserExpandId('p1');
    await toggleExpandedTab(page);
    expect(isExpandedTab(page)).toBe(true);
    await toggleExpandedTab(page);
    expect(useExpandedTabStore.getState().expandedId).toBeNull();
  });

  it('expanding another tab replaces the first, and collapse clears it', async () => {
    const first = browserExpandId('p1');
    const second = approvalExpandId('approvals', 'q19', 'link:0');
    await toggleExpandedTab(first);
    await toggleExpandedTab(second);
    expect(isExpandedTab(first)).toBe(false);
    expect(isExpandedTab(second)).toBe(true);
    collapseExpandedTab();
    expect(useExpandedTabStore.getState().expandedId).toBeNull();
  });

  it('collapsing with nothing expanded changes nothing', () => {
    const before = useExpandedTabStore.getState();
    collapseExpandedTab();
    expect(useExpandedTabStore.getState()).toBe(before);
  });

  it('a tab prepares before it expands (its page notes its scroll while still in place)', async () => {
    const page = browserExpandId('p2');
    const order: string[] = [];
    const stop = registerExpandPreparer(page, async () => { order.push(`prepared while ${useExpandedTabStore.getState().expandedId ?? 'in place'}`); });
    await toggleExpandedTab(page);
    order.push(`then ${useExpandedTabStore.getState().expandedId}`);
    stop();
    expect(order).toEqual(['prepared while in place', 'then browser:p2']);
  });

  it('a page that never answers holds the expand back only a moment', async () => {
    vi.useFakeTimers();
    try {
      const page = browserExpandId('p3');
      const stop = registerExpandPreparer(page, () => new Promise<void>(() => undefined));
      const expanding = toggleExpandedTab(page);
      expect(isExpandedTab(page)).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      await expanding;
      expect(isExpandedTab(page)).toBe(true);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('names browser tabs and approval pages apart', () => {
    expect(browserExpandId('abc')).toBe('browser:abc');
    expect(approvalExpandId('session:s1', 'q1', 'summary')).toBe('approval:session:s1:q1:summary');
  });
});
