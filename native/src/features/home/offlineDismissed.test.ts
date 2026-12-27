import { beforeEach, expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => new Map<string, string>());
vi.mock('@/auth/secureStore', () => ({
  secureStore: { getItem: (key: string) => new Promise(resolve => { setTimeout(() => resolve(saved.get(key) ?? null), 0); }), setItem: async (key: string, value: string) => { saved.set(key, value); } },
}));

const settle = () => new Promise(resolve => { setTimeout(resolve, 0); });
/** The app as it starts, before the phone's saved ids are in. */
const launch = async () => {
  vi.resetModules();
  const { offlineShown, useOfflineDismissed } = await import('./offlineDismissed');
  const store = useOfflineDismissed;
  return { ...store.getState(), shown: (...feeds: { key: string; offlineSince?: number }[]) => offlineShown(feeds, store.getState().ids).map(feed => feed.key) };
};
const laptop = { key: 'laptop', offlineSince: 1 };
const server = { key: 'server', offlineSince: 1 };

beforeEach(() => saved.clear());

it('names only the offline computers not dismissed, also after a relaunch', async () => {
  const app = await launch();
  await settle();
  expect(app.shown(laptop, { key: 'desk' })).toEqual(['laptop']);
  app.dismiss(['laptop']);
  expect(app.shown(laptop)).toEqual([]);
  expect(app.shown(laptop, server)).toEqual(['server']);

  const again = await launch();
  // Never a flash of the dismissed note before the saved ids load.
  expect(again.shown(laptop, server)).toEqual([]);
  await settle();
  expect(again.shown(laptop, server)).toEqual(['server']);
});

it('shows the note again once the computer has answered, even when it answered before the saved ids loaded', async () => {
  const app = await launch();
  await settle();
  app.dismiss(['laptop', 'server']);

  const again = await launch();
  again.reached('laptop');
  await settle();
  expect(again.shown(laptop, server)).toEqual(['laptop']);
  const last = await launch();
  await settle();
  expect(last.shown(laptop, server)).toEqual(['laptop']);
});
