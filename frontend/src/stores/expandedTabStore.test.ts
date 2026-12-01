import { afterEach, describe, expect, it } from 'vitest';
import { approvalExpandId, browserExpandId, collapseExpandedTab, isExpandedTab, toggleExpandedTab, useExpandedTabStore } from './expandedTabStore';

describe('the expanded tab (T-161)', () => {
  afterEach(() => useExpandedTabStore.setState({ expandedId: null }));

  it('expands one tab at a time, and the same toggle collapses it', () => {
    const page = browserExpandId('p1');
    toggleExpandedTab(page);
    expect(isExpandedTab(page)).toBe(true);
    toggleExpandedTab(page);
    expect(useExpandedTabStore.getState().expandedId).toBeNull();
  });

  it('expanding another tab replaces the first, and collapse clears it', () => {
    const first = browserExpandId('p1');
    const second = approvalExpandId('approvals', 'q19', 'link:0');
    toggleExpandedTab(first);
    toggleExpandedTab(second);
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

  it('names browser tabs and approval pages apart', () => {
    expect(browserExpandId('abc')).toBe('browser:abc');
    expect(approvalExpandId('session:s1', 'q1', 'summary')).toBe('approval:session:s1:q1:summary');
  });
});
