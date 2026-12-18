import { afterEach, describe, expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => ({ load: (_marks: string | null): void => undefined }));
vi.mock('expo-router', () => ({ useFocusEffect: () => undefined }));
vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: () => new Promise<string | null>(resolve => { saved.load = resolve; }), setItem: () => Promise.resolve() } }));

import { useSeenWaiting } from './seenStore';
import type { WaitingThing } from './seenWaiting';

const thing: WaitingThing = { key: 'mac:q1', machineKey: 'mac' };
const LIMIT = 50;
const cleanups: (() => void)[] = [];

/** Home as React runs it: it draws again when the store's things change, and every draw publishes its own new objects. */
function mountHome(id: string, read: () => { things: WaitingThing[]; complete: string[] }) {
  const store = useSeenWaiting;
  let draws = 0;
  const publish = () => {
    if (++draws > LIMIT) return;
    const { things, complete } = read();
    store.getState().publish(id, things.map(item => ({ ...item })), new Set(complete));
  };
  const leave = store.getState().joinHome(id);
  const unsubscribe = store.subscribe((state, before) => {
    if (state.things !== before.things || state.homes !== before.homes) queueMicrotask(publish);
  });
  publish();
  const unmount = () => { unsubscribe(); leave(); };
  cleanups.push(unmount);
  return { draw: publish, draws: () => draws, unmount };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(() => cleanups.splice(0).forEach(cleanup => cleanup()));

// First in this file: the store reads the saved marks once, when it is created.
it('one Home settles before the saved marks load, and its things are reconciled when they do', async () => {
  const home = mountHome('only', () => ({ things: [thing], complete: ['mac'] }));
  await settle();
  expect(useSeenWaiting.getState().seen).toBeUndefined();
  expect(home.draws()).toBeLessThan(10);

  saved.load(null);
  await settle();
  // A first launch: what already waits counts as seen.
  expect(useSeenWaiting.getState().seen).toEqual({ 'mac:q1': { machine: 'mac' } });
});

describe('two Homes mounted at once', () => {
  it('settles while they disagree on whether a machine is offline', async () => {
    let underOffline = false;
    const under = mountHome('under', () => ({ things: [thing], complete: underOffline ? [] : ['mac'] }));
    const over = mountHome('over', () => ({ things: [thing], complete: ['mac'] }));
    await settle();

    // The connection drops, and the Home under the open screen times it out first.
    underOffline = true;
    under.draw();
    await settle();
    expect(under.draws()).toBeLessThan(10);
    expect(over.draws()).toBeLessThan(10);
    expect([...useSeenWaiting.getState().complete]).toEqual([]);
  });

  it('hands over to the Home that is left', async () => {
    const under = mountHome('under', () => ({ things: [], complete: [] }));
    mountHome('over', () => ({ things: [thing], complete: ['mac'] }));
    await settle();
    expect(useSeenWaiting.getState().things).toEqual([]);

    under.unmount();
    await settle();
    expect(useSeenWaiting.getState().things).toEqual([thing]);
  });
});
