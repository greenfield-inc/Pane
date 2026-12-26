import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { RemoteDaemonClient } from '@shared/remoteClient';

import { drawTouchable } from '@/testing/touch';

/** The real `/open` screen, which every alert and link goes through, on its way to a chat the person left scrolled up. */
const phone = vi.hoisted(() => ({ asked: {} as Record<string, string>, went: [] as unknown[], screens: undefined as object | undefined }));
const Children = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);
// SAFETY: only a key for the chat client made from it; nothing reads its members.
const client = vi.hoisted(() => ({})) as RemoteDaemonClient;
vi.mock('react-native', () => ({ AppState: {}, StyleSheet: { create: <T>(styles: T) => styles }, View: Children }));
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }));
vi.mock('expo-router', () => ({ useNavigationContainerRef: () => ({ getRootState: () => phone.screens }), router: { back: () => phone.went.push('back'), dismissTo: (to: string) => phone.went.push(to), push: (to: unknown) => phone.went.push(to) }, useLocalSearchParams: () => phone.asked }));
vi.mock('@/auth/hostsStore', () => {
  const hosts = { profiles: [{ id: 'mac', label: 'MacBook', baseUrl: 'https://mac.example' }], activeId: 'mac', setActive: () => undefined };
  return { useHostsStore: <T>(pick: (state: typeof hosts) => T) => pick(hosts) };
});
vi.mock('@/daemon', () => ({ useDaemon: () => ({ client }) }));
vi.mock('@/features/app/useNavigatorReady', () => ({ useNavigatorReady: () => true }));
vi.mock('@/features/approvals/ReplyVoice', () => ({ useAfterWords: () => (then: () => void) => then() }));
vi.mock('@/features/layout/wideLayout', () => ({ useWideLayout: { getState: () => ({ wide: false }) } }));
vi.mock('@/features/machines/machinePrefs', () => ({ useMachinePrefs: {} }));
vi.mock('@/features/sessions/hooks', () => ({ useSessions: () => ({ data: { sessions: [] }, isPending: false }) }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {} }) }));
vi.mock('@/ui', () => ({ Button: Children, EmptyState: Children }));
vi.mock('./chatTabClient', () => ({ chatTabClient: () => ({}) }));

const { default: OpenScreen } = await import('@/app/open');
const { chatPlaces } = await import('./chatPlaces');
const { chatTabViewerFor } = await import('./useChatTab');

const place = { row: 'ask:user', into: 40 };
/** Where the chat opens once this was tapped. */
const opensAt = async (asked: Record<string, string>, from = '/') => {
  const { viewer } = chatTabViewerFor('mac', 'chat', client);
  chatPlaces.leave(viewer, place);
  Object.assign(phone, { asked: { host: 'mac', paneId: 'pane', panelId: 'chat', ...asked }, went: [] });
  drawTouchable(createElement(OpenScreen));
  await vi.advanceTimersByTimeAsync(100);
  expect(phone.went).toEqual([from, { pathname: '/pane/[paneId]', params: { paneId: 'pane', panelId: 'chat' } }]);
  return chatPlaces.left(viewer);
};
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('opens a chat at its newest message from an alert, which is about what came in last', async () => {
  expect(await opensAt({ from: 'alert' })).toBeUndefined();
});

it('does so over the screens that were open too', async () => {
  phone.screens = { routes: [{ name: '__root', state: { routes: [{ name: 'index' }, { name: 'open' }] } }] };
  expect(await opensAt({ from: 'alert' }, 'back')).toBeUndefined();
  phone.screens = undefined;
});

it('opens a chat where it was left from a link', async () => {
  expect(await opensAt({})).toEqual(place);
});
