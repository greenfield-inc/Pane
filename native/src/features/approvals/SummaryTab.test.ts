import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

const phone = vi.hoisted(() => ({ reads: [] as unknown[][] }));
vi.mock('react-native', () => ({ StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('@/daemon', () => ({ useInvokeQuery: (_channel: string, args: unknown[]) => { phone.reads.push(args); return { isPending: true }; } }));
vi.mock('@/features/tabs/StateScreen', () => ({}));
vi.mock('@/features/pages/StaticPage', () => ({ PageSkeleton: 'PageSkeleton' }));
vi.mock('@/theme', () => ({ useTheme: () => ({ scheme: 'dark' }) }));
vi.mock('@/ui', () => ({ SkeletonSwap: 'SkeletonSwap' }));

const { draw } = await import('@/testing/miniReact');
const { SummaryTab } = await import('./SummaryTab');

const item: NotifyItem = { id: 'q1', ui: 'approve', title: 'Ship it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, version: 1, summaryPage: '/w/one.html' };
/** The read's arguments, which key the phone's cache. */
const readFor = (shown: NotifyItem) => {
  draw(createElement(SummaryTab, { notifyId: 'q1', item: shown }));
  return JSON.stringify(phone.reads.at(-1));
};

it('reads the Explainer again for a new version at the same path, and for another page, not for other changes', () => {
  const first = readFor(item);
  expect(readFor({ ...item, quiet: true })).toBe(first);
  expect(readFor({ ...item, version: 2 })).not.toBe(first);
  expect(readFor({ ...item, summaryPage: '/w/two.html' })).not.toBe(first);
});
