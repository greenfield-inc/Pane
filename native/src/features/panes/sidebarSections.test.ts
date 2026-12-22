import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, string>();

vi.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
  getItemAsync: (key: string) => Promise.resolve(stored.get(key) ?? null),
  setItemAsync: (key: string, value: string) => {
    stored.set(key, value);
    return Promise.resolve();
  },
}));

/** The app starting again: the store reads what it saved before. */
async function relaunch() {
  vi.resetModules();
  const store = (await import('./sidebarSections')).useSidebarSections;
  await new Promise(resolve => setTimeout(resolve, 0));
  return store;
}

describe('the sidebar\'s sections', () => {
  beforeEach(() => stored.clear());

  it('start open, with no header tapped yet', async () => {
    const { expanded, touched } = (await relaunch()).getState();
    expect(expanded).toMatchObject({ pinned: true, sessions: true });
    expect(touched).toEqual([]);
  });

  it('collapse on the first tap, open on the next, and stay as left after the app restarts', async () => {
    (await relaunch()).getState().toggle('pinned');

    const restarted = await relaunch();
    expect(restarted.getState().expanded.pinned).toBe(false);
    expect(restarted.getState().touched).toEqual(['pinned']);

    restarted.getState().toggle('pinned');
    const again = (await relaunch()).getState();
    expect(again.expanded.pinned).toBe(true);
    expect(again.touched).toEqual(['pinned']);
  });

  it('read a save from before headers were tracked as never tapped', async () => {
    stored.set('pane.native.sidebarSections', JSON.stringify({ pinned: false, sessions: true, repositories: true, archived: false, allPinned: true }));
    const { expanded, allPinned, touched } = (await relaunch()).getState();
    expect(expanded.pinned).toBe(false);
    expect(allPinned).toBe(true);
    expect(touched).toEqual([]);
  });
});
