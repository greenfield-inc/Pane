import { createElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { RecentRow } from '@/features/allMachines/allMachinesList';
import { drawTouchable, tap } from '@/testing/touch';

/** The rows under **Send to**, each a button that picks it. */
const rows = vi.hoisted(() => [
  { type: 'pane', machineKey: 'host-1', pane: { id: 'p1' } },
  { type: 'session', machineKey: 'host-1', session: { id: 's1' } },
]);
vi.mock('react-native', () => ({}));
vi.mock('expo-router', () => ({ router: { back: () => undefined } }));
vi.mock('@/ui', () => ({ Text: () => null }));
vi.mock('@/daemon/savedStateFiles', () => ({ lastTabsFiles: { read: () => null, write: () => undefined, remove: () => undefined, list: () => [] } }));
vi.mock('@/features/demo/demoHost', () => ({ DEMO_PROFILE: { id: 'pane-demo' } }));
vi.mock('../controller/RecentSheet', async () => {
  const react = await import('react');
  const { Pressable } = await import('@/testing/touch');
  return { RecentPicker: ({ onPick }: { onPick: (row: RecentRow) => void }) => rows.map(row => react.createElement(Pressable, { key: row.type, testID: row.type, onPress: () => onPick(row as unknown as RecentRow) })) };
});

const { ShareSheet } = await import('./ShareSheet');
const { clearPendingShare, holdShare, shareDestination } = await import('./pendingShare');
const { useLastTabs } = await import('../terminal/useLastTabs');

beforeEach(() => {
  vi.useFakeTimers();
  useLastTabs.getState().forget('host-1');
});
afterEach(() => {
  clearPendingShare();
  vi.useRealTimers();
});

it.each([{ picked: 'pane', id: 'p1' }, { picked: 'session', id: 's1' }])('opens the picked $picked as the first time, not on a tab with no message box', async ({ picked, id }) => {
  const { record } = useLastTabs.getState();
  record('host-1', id, { left: 'diff', right: null, focus: 'left' });
  record('host-1', 'other', { left: 'page', right: null, focus: 'left' });
  holdShare({ text: 'hello', files: [] });
  drawTouchable(createElement(ShareSheet));
  await vi.advanceTimersByTimeAsync(100);
  tap(picked);
  expect(shareDestination()).toBe(id);
  expect(Object.keys(useLastTabs.getState().last['host-1'])).toEqual(['other']);
});
