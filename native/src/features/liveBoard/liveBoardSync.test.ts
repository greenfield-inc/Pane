import { describe, expect, it, vi } from 'vitest';

import type { WidgetSnapshot } from '@/features/widgets/widgetSnapshot';

import { NO_BOARD } from './liveBoardRules';
import { createLiveBoardSync } from './liveBoardSync';

vi.mock('react-native', () => ({ AppState: { currentState: 'active' }, Platform: { OS: 'android' } }));
vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: () => Promise.resolve(null), setItem: () => Promise.resolve() } }));
vi.mock('./liveBoardSetting', () => ({ liveBoardOn: () => Promise.resolve(true) }));
vi.mock('../../../modules/pane-widgets', () => ({ showLiveBoard: vi.fn(), endLiveBoard: vi.fn(), takeLiveBoardEnd: vi.fn() }));
vi.mock('@/features/widgets/widgetRefresh', () => ({ widgetClock: () => '9:40' }));


const T0 = Date.parse('2026-12-02T09:04:00Z');
const MIN = 60_000;

const snapshot = (working: number, updatedAt: number): WidgetSnapshot => ({
  version: 1, updatedAt, state: 'ready', unreachable: null, unsure: null,
  counts: { all: 3, needs: 0, working, ready: 0, pinned: 0 },
  machines: [{ key: 'box', name: 'studio-mac', color: { light: '#000', dark: '#fff' }, reachable: true, label: '', labelNeeds: false, strip: null, link: 'pane://machine/box' }],
  pinned: [], recent: [], working: [], ready: [], menu: [], lastOpened: null, topPin: null, waiting: [],
  live: { counts: { all: 3, needs: 0, working, pinned: 0 }, longest: null, offline: [] },
});

/** A phone: its saved memory, what the native side was asked to do, and how the board went meanwhile. */
function phone(over: { enabled?: boolean; showFails?: boolean } = {}) {
  const state = { saved: null as string | null, now: T0, ended: null as 'dismissed' | 'system' | null, calls: [] as string[] };
  const board = createLiveBoardSync({
    load: () => Promise.resolve(state.saved),
    save: text => {
      state.saved = text;
      return Promise.resolve();
    },
    enabled: () => Promise.resolve(over.enabled ?? true),
    canStart: () => true,
    now: () => state.now,
    clock: () => '9:40',
    show: (json, kind, alert) => {
      if (over.showFails) return Promise.reject(new Error('NotificationsDisabled'));
      state.calls.push(`${kind}${alert ? ' loud' : ''} ${(JSON.parse(json) as { state: string }).state}`);
      return Promise.resolve();
    },
    end: lingerMs => {
      state.calls.push(`end ${lingerMs}`);
      return Promise.resolve();
    },
    takeEnd: () => {
      const ended = state.ended;
      state.ended = null;
      return Promise.resolve(ended);
    },
  });
  return { state, board };
}

describe('the app drives the board from each snapshot', () => {
  it('puts it up when agents work, sends nothing for an unchanged read, and keeps its memory between runs', async () => {
    const { state, board } = phone();
    await board.sync(snapshot(2, T0));
    state.now = T0 + 2 * MIN;
    await board.sync(snapshot(2, T0 + 2 * MIN));
    state.now = T0 + 3 * MIN;
    await board.sync(snapshot(3, T0 + 3 * MIN));
    expect(state.calls).toEqual(['start working', 'update working']);
    expect(JSON.parse(state.saved ?? '')).toMatchObject({ since: T0, startedAt: T0 });
  });

  it('a board swiped away stays down while the same agents work (S-12)', async () => {
    const { state, board } = phone();
    await board.sync(snapshot(2, T0));
    state.ended = 'dismissed';
    state.now = T0 + MIN;
    await board.sync(snapshot(3, T0 + MIN));
    expect(state.calls).toEqual(['start working']);
    expect(JSON.parse(state.saved ?? '')).toMatchObject({ since: null, dismissed: true });
  });

  it('a board the system ended is started fresh by the next run', async () => {
    const { state, board } = phone();
    await board.sync(snapshot(2, T0));
    state.ended = 'system';
    state.now = T0 + MIN;
    await board.sync(snapshot(2, T0 + MIN));
    expect(state.calls).toEqual(['start working', 'start working']);
  });

  it('a native call that fails leaves the memory as it was, so the next run tries again', async () => {
    const { state, board } = phone({ showFails: true });
    await expect(board.sync(snapshot(2, T0))).rejects.toThrow('NotificationsDisabled');
    expect(state.saved).toBeNull();
  });

  it('stop takes a board that is up down at once, and does nothing with none up', async () => {
    const { state, board } = phone();
    await board.stop();
    expect(state.calls).toEqual([]);
    await board.sync(snapshot(2, T0));
    await board.stop();
    expect(state.calls).toEqual(['start working', 'end 0']);
    expect(JSON.parse(state.saved ?? '')).toEqual(NO_BOARD);
  });
});
