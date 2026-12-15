import { createElement, useEffect, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { drawTouchable } from '@/testing/touch';

/** The window's width, and how often the approval's page and its answering box were mounted. */
const phone = vi.hoisted(() => ({ wide: false, redraw: () => undefined as void, pages: 0, boxes: 0, workspaces: [] as string[], beside: [] as boolean[] }));

vi.mock('react-native', async () => ({ Platform: { OS: 'ios' }, StyleSheet: { create: <T>(styles: T) => styles }, View: 'RCTView', Pressable: (await import('@/testing/touch')).Pressable }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('expo-router', () => ({ router: {}, useIsFocused: () => true }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }) }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {} }) }));
vi.mock('@/ui', async () => {
  const react = await import('react');
  const View = ({ children }: { children?: ReactNode }) => react.createElement('RCTView', null, children);
  return {
    BottomGap: () => null, ErrorState: () => null, Skeleton: () => null, Text: () => null, KeyboardAvoider: View,
    SkeletonSwap: ({ loading, skeleton, children }: { loading: boolean; skeleton: ReactNode; children: ReactNode }) => (loading ? skeleton : children),
  };
});
vi.mock('@/features/home/HomeNotes', () => ({ Empty: () => null }));
vi.mock('@/features/home/useBoard', () => ({ useBoard: () => ({ board: undefined }) }));
vi.mock('@/features/home/useHomeData', () => ({ useHomeFeeds: () => ({ feeds: [], notice: null, retry: () => undefined }) }));
vi.mock('@/features/hosts/ConnectionStatus', () => ({ ConnectionBar: () => null }));
vi.mock('@/features/layout/wideLayout', () => ({ useAvoidsKeyboard: () => true, useWideLayout: (read: (state: { wide: boolean }) => unknown) => read({ wide: phone.wide }) }));
vi.mock('@/features/perf/usePerfMarks', () => ({ useJourneyMark: () => undefined, useScreenJourney: () => undefined }));
vi.mock('@/features/sessions/hooks', () => ({ useSessionView: () => ({}) }));
// The asking Pane's workspace draws the approval as its own tab, at the same place in its tree at any width.
vi.mock('@/features/terminal/TerminalScreen', async () => {
  const react = await import('react');
  return {
    TerminalScreen: ({ paneId, leading }: { paneId: string; leading: { body: ReactNode } }) => {
      phone.workspaces.push(paneId);
      return react.createElement('RCTView', null, leading.body);
    },
  };
});
vi.mock('./Answering', () => ({
  AnsweringProvider: ({ children }: { children: ReactNode }) => {
    useEffect(() => void phone.boxes++, []);
    return children;
  },
}));
vi.mock('./ApprovalPage', () => ({
  ApprovalPage: ({ beside }: { beside: boolean }) => {
    useEffect(() => void phone.pages++, []);
    phone.beside.push(beside);
    return createElement('RCTView');
  },
}));
vi.mock('./ApprovalFooter', () => ({ OnwardFooter: () => null }));
vi.mock('./ApprovalNav', () => ({ ApprovalNav: () => null, NavButton: () => null }));
vi.mock('./approvalSortPreference', () => ({ useApprovalSort: (read: (state: { sort: string }) => unknown) => read({ sort: 'newest' }) }));
vi.mock('./approvalWalk', () => ({ approvalStops: () => [], walkApprovals: () => ({}) }));
vi.mock('./openApproval', () => ({ openFromApprovals: () => undefined }));
vi.mock('./sessionApprovals', () => ({ sessionWaitingApprovals: () => [] }));
vi.mock('./useSessionTodoScope', () => ({ useSessionTodoScope: () => undefined }));

const asked: NotifyItem = { id: 'q1', ui: 'options', title: 'Merge it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude', paneId: 'p1' }, choices: [{ label: 'Merge' }, { label: 'Wait' }] };
vi.mock('@/features/notify/hooks', () => ({ useNotifyShared: () => ({ data: { items: [asked], answered: [] }, refetch: () => Promise.resolve() }) }));

const { ApprovalScreen } = await import('./ApprovalScreen');

function Phone() {
  const [, setDraws] = useState(0);
  phone.redraw = () => setDraws(draws => draws + 1);
  return createElement(ApprovalScreen, { notifyId: 'q1' });
}
/** React draws what changed one step after it. */
const settle = () => vi.advanceTimersByTimeAsync(1_000);
const open = async () => { drawTouchable(createElement(Phone)); await settle(); };
const fold = async (wide: boolean) => { phone.wide = wide; phone.redraw(); await settle(); };
/** Whether the page last drew with the Pane's tabs beside it. */
const beside = () => phone.beside.at(-1);

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(phone, { wide: false, pages: 0, boxes: 0, workspaces: [], beside: [] });
});
afterEach(() => vi.useRealTimers());

describe('an approval through a fold', () => {
  it('keeps its page and the box being typed into when the phone unfolds and folds again', async () => {
    await open();
    expect(beside()).toBe(false);
    await fold(true);
    expect(beside()).toBe(true);
    await fold(false);
    expect(beside()).toBe(false);
    // Mounted once: its open part, question and own answer are the page's and the box's state.
    expect(phone.pages).toBe(1);
    expect(phone.boxes).toBe(1);
  });

  it('opens in the asking Pane’s workspace at a phone’s width too, as beside the docked Home', async () => {
    await open();
    expect(phone.workspaces).toContain('p1');
  });
});
