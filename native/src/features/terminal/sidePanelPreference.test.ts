import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, string>();

vi.mock('expo-secure-store', () => ({
  getItem: (key: string) => stored.get(key) ?? null,
  setItemAsync: (key: string, value: string) => {
    stored.set(key, value);
    return Promise.resolve();
  },
  deleteItemAsync: (key: string) => {
    stored.delete(key);
    return Promise.resolve();
  },
}));

const KEY = 'pane.native.sidePanelExpanded';

async function freshStore() {
  vi.resetModules();
  return (await import('./sidePanelPreference')).useSidePanel;
}

describe('the side panel\'s full screen', () => {
  beforeEach(() => stored.clear());

  it('starts in split view', async () => {
    expect((await freshStore()).getState().expanded).toBe(false);
  });

  it('stays expanded after the app restarts, until the person shrinks it', async () => {
    (await freshStore()).getState().setExpanded(true);
    expect(stored.get(KEY)).toBe('1');

    const restarted = await freshStore();
    expect(restarted.getState().expanded).toBe(true);

    restarted.getState().setExpanded(false);
    expect(stored.has(KEY)).toBe(false);
    expect((await freshStore()).getState().expanded).toBe(false);
  });
});
