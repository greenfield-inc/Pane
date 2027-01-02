import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { miniReact } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({
  client: {} as object, connection: { status: 'connected', lastError: null, lastSeenAt: '1' as string | null },
  appState: [] as ((state: string) => void)[],
}));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: (_name: string, handler: (state: string) => void) => { phone.appState.push(handler); return { remove: () => undefined }; } } }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ client: phone.client, profile: { id: 'h', label: 'Studio' }, connection: phone.connection }) }));
vi.mock('@/daemon/direct/checkedAddress', () => ({}));

const { useConnectionPresence } = await import('./useConnectionPresence');

/** A screen: each call draws it again and says whether it takes the computer as there. */
function screen() {
  const box = miniReact.create();
  const draw = () => {
    let shown = miniReact.render(box, useConnectionPresence);
    while (box.dirty) shown = miniReact.render(box, useConnectionPresence);
    return shown.live;
  };
  draw();
  return draw;
}
const connection = (status: string, lastSeenAt: string) => { phone.connection = { status, lastError: null, lastSeenAt }; };

beforeEach(() => {
  vi.useFakeTimers();
  phone.client = {};
  phone.appState = [];
  connection('connected', '1');
});
afterEach(() => vi.useRealTimers());

it('a screen opened once another has waited the drop out says offline at once, and comes back by itself', () => {
  const list = screen();
  connection('reconnecting', '1');
  expect(list()).toBe(true);
  vi.advanceTimersByTime(10_000);
  expect(list()).toBe(false);
  const viewer = screen();
  expect(viewer()).toBe(false);
  connection('connected', '2');
  expect(viewer()).toBe(true);
  // The next drop gets its own wait, on a screen already open and on a new one.
  connection('reconnecting', '2');
  expect(viewer()).toBe(true);
  expect(screen()()).toBe(true);
});

it('waits again after a return from the background', () => {
  const list = screen();
  connection('reconnecting', '1');
  list();
  vi.advanceTimersByTime(10_000);
  expect(list()).toBe(false);
  for (const state of ['background', 'active']) phone.appState.forEach(handler => handler(state));
  expect(list()).toBe(true);
  expect(screen()()).toBe(true);
});
