import { describe, expect, it } from 'vitest';

import type { NotifyItem, NotifySharedState } from '@shared/types/notify';

import type { MachineSnapshot } from '@/features/allMachines/allMachinesList';
import type { AgentStatusSnapshot } from '@/features/panes/agentStatus';
import { buildWidgetSnapshot } from '@/features/widgets/buildSnapshot';
import type { WidgetPaneRow, WidgetQuestion, WidgetSnapshot } from '@/features/widgets/widgetSnapshot';

import { buildLiveBoard, LIVE_BOARD_STALE_MS, type LiveBoard } from './liveBoard';

const NOW = Date.parse('2026-12-02T09:30:00Z');
const SINCE = NOW - 26 * 60_000;
const clock = (at: number) => new Date(at).toISOString().slice(11, 16);
const color = { light: '#000', dark: '#fff' };

const pane = (name: string, at: number): WidgetPaneRow => ({ id: `box:pane:${name}`, name, status: 'working', paused: false, faded: false, at, detail: null, machineName: 'studio-mac', machineColor: color, link: `pane://pane/${name}?host=box` });
const approval = (id: string, at: number, over: Partial<WidgetQuestion> = {}): WidgetQuestion => ({
  id, kind: 'approval', from: 'rate-limit-retries', question: 'Run migration 0042?', title: 'Run migration 0042 on staging?', at, choices: [], options: [], reply: false,
  quick: [{ label: 'Deny', value: 'deny' }, { label: 'Approve', value: 'approve', recommended: true }],
  headline: 'Run migration 0042?', subhead: 'Adds one column', words: [], open: null, revision: 2, answerable: true, link: `pane://approval/${id}?host=box`, ...over,
});

/** A ready snapshot with one reachable computer; `live` and the rest as given. */
const snapshot = (over: Omit<Partial<WidgetSnapshot>, 'live'> & { live?: Partial<WidgetSnapshot['live']> } = {}): WidgetSnapshot => {
  const { live, ...rest } = over;
  return {
    version: 1, updatedAt: NOW, state: 'ready', unreachable: null, unsure: null,
    counts: { all: 7, needs: 0, working: 4, ready: 0, pinned: 3 },
    machines: [{ key: 'box', name: 'studio-mac', color, reachable: true, label: '4 working', labelNeeds: false, strip: null, link: 'pane://machine/box' }],
    pinned: [], recent: [], waiting: [], working: [], ready: [], menu: [], lastOpened: null, topPin: null,
    ...rest,
    live: { counts: { all: 7, needs: 0, working: 4, pinned: 3 }, longest: pane('fix-checkout-race', NOW - 12 * 60_000), offline: [], ...live },
  };
};
const board = (over: Parameters<typeof snapshot>[0] = {}): LiveBoard => {
  const built = buildLiveBoard(snapshot(over), { since: SINCE, clock });
  if (!built) throw new Error('no board');
  return built;
};

describe('what the board shows', () => {
  it('shows nothing new before a computer is paired or read', () => {
    expect(buildLiveBoard(snapshot({ state: 'unpaired' }), { since: SINCE, clock })).toBeNull();
    expect(buildLiveBoard(snapshot({ state: 'loading' }), { since: SINCE, clock })).toBeNull();
  });

  it('agents working: the four counts, since, and the Pane working longest with its clock', () => {
    expect(board()).toMatchObject({
      state: 'working', since: SINCE, counts: { all: 7, needs: 0, working: 4, pinned: 3 },
      line: { name: 'fix-checkout-race', at: NOW - 12 * 60_000, link: 'pane://pane/fix-checkout-race?host=box' },
      question: null, offline: null, link: 'pane://home',
      android: { title: '4 working · none need you', text: '7 Panes · 3 pinned · fix-checkout-race', locked: 'Pane · none need you · 4 working', chip: '4' },
    });
  });

  it('needs you, answerable here: the question, its clock and the two buttons in order', () => {
    const one = board({ waiting: [approval('box:question:q-1', NOW - 130_000)], live: { counts: { all: 7, needs: 1, working: 3, pinned: 3 } } });
    expect(one).toMatchObject({
      state: 'needs', line: null,
      question: { id: 'box:question:q-1', from: 'rate-limit-retries', headline: 'Run migration 0042?', subhead: 'Adds one column', at: NOW - 130_000, position: null, revision: 2, link: 'pane://approval/box:question:q-1?host=box' },
      android: { title: 'Run migration 0042?', text: 'rate-limit-retries · 1 needs you · 3 working', chip: '1 need' },
    });
    expect(one.question?.buttons).toEqual([{ label: 'Deny', value: 'deny' }, { label: 'Approve', value: 'approve', recommended: true }]);
  });

  it('draws a choice\'s short word on its button, and sends its full label', () => {
    const quick = [{ label: 'Hold the release, until Monday', value: 'choice:Hold the release, until Monday', short: 'Hold' }, { label: 'Ship it', value: 'choice:Ship it', recommended: true }];
    const one = board({ waiting: [approval('box:question:q-1', NOW, { quick })], live: { counts: { all: 7, needs: 1, working: 3, pinned: 3 } } });
    expect(one.question?.buttons).toEqual([{ label: 'Hold', value: 'choice:Hold the release, until Monday' }, { label: 'Ship it', value: 'choice:Ship it', recommended: true }]);
  });

  it('needs you, other kinds: no buttons, so the card says to open Pane', () => {
    expect(board({ waiting: [approval('box:question:q-1', NOW, { answerable: false })], live: { counts: { all: 7, needs: 1, working: 3, pinned: 3 } } }).question?.buttons).toEqual([]);
    const terminal: WidgetQuestion = { ...approval('box:pane:apk', NOW), kind: 'terminal', from: 'apk-build-cache', quick: [], answerable: false, headline: 'Waiting in its terminal', link: 'pane://pane/apk?host=box' };
    expect(board({ waiting: [terminal], live: { counts: { all: 7, needs: 1, working: 3, pinned: 3 } } }).question).toMatchObject({ headline: 'Waiting in its terminal', buttons: [], link: 'pane://pane/apk?host=box' });
  });

  it('leads with the question that has waited longest, and says 1 of 3', () => {
    // The snapshot lists what waits oldest first (Needs you's order).
    const waiting = [approval('box:question:old', NOW - 600_000), approval('box:question:mid', NOW - 300_000), approval('box:question:new', NOW - 60_000)];
    expect(board({ waiting, live: { counts: { all: 7, needs: 3, working: 1, pinned: 3 } } }).question).toMatchObject({ id: 'box:question:old', position: '1 of 3' });
    // More wait than the snapshot lists: the count says how many.
    expect(board({ waiting: waiting.slice(0, 1), live: { counts: { all: 7, needs: 9, working: 1, pinned: 3 } } }).question?.position).toBe('1 of 9');
  });

  it('nothing working or waiting: all clear with the counts', () => {
    expect(board({ live: { counts: { all: 7, needs: 0, working: 0, pinned: 3 }, longest: null } })).toMatchObject({
      state: 'clear', line: null, question: null, counts: { all: 7, needs: 0, working: 0, pinned: 3 },
      android: { title: 'All clear', text: '7 Panes · 3 pinned', chip: 'Idle' },
    });
  });

  it('a computer can\'t be reached: its counts are out of the totals and a line names it', () => {
    const machines = [...snapshot().machines, { key: 'mac', name: 'studio-mac', color, reachable: false, label: 'Offline since 09:40', labelNeeds: false, strip: null, link: 'pane://machine/mac' }];
    const one = board({ machines, live: { offline: [{ name: 'studio-mac', since: '09:40' }] } });
    expect(one).toMatchObject({ state: 'working', counts: { all: 7, working: 4 }, offline: 'studio-mac offline since 09:40', android: { text: 'studio-mac offline since 09:40', chip: '4' } });
    expect(board({ machines: [...machines, { ...machines[1]!, key: 'c' }], live: { offline: [{ name: 'studio-mac', since: '09:40' }, { name: 'c', since: '' }] } }).offline).toBe('studio-mac and 1 more offline');
  });

  it('never says all clear, or that none need you, while a computer did not say', () => {
    const machines = [...snapshot().machines, { ...snapshot().machines[0]!, key: 'old', name: 'old-laptop', reachable: false }];
    const counts = { ...snapshot().counts, needs: null };
    const offline = [{ name: 'old-laptop', since: '09:40' }];
    const quiet = { counts: { all: 7, needs: 0, working: 0, pinned: 3 }, longest: null };
    expect(board({ machines, counts, live: { offline } })).toMatchObject({ state: 'working', android: { title: '4 working', text: 'old-laptop offline since 09:40', locked: 'Pane · 4 working', chip: '4' } });
    expect(board({ machines, counts, live: { ...quiet, offline } })).toMatchObject({
      state: 'offline', counts: null, offline: 'old-laptop offline since 09:40', android: { title: 'Can\'t check every computer', text: 'old-laptop offline since 09:40', locked: 'Pane · not up to date' },
    });
    // Every computer answered, one without its approvals.
    expect(board({ counts, live: quiet })).toMatchObject({ state: 'offline', counts: null, offline: 'Not up to date' });
    // What is known to wait still leads.
    expect(board({ machines, waiting: [approval('box:question:q-1', NOW)], live: { counts: { all: 7, needs: 1, working: 3, pinned: 3 }, offline } })).toMatchObject({ state: 'needs', counts: { needs: 1 } });
  });

  it('no computer answers: dashes, and Offline on the chip', () => {
    const machines = [{ ...snapshot().machines[0]!, reachable: false }];
    expect(board({ machines, live: { offline: [{ name: 'studio-mac', since: '09:40' }] } })).toMatchObject({ state: 'offline', counts: null, question: null, android: { chip: 'Offline', locked: 'Pane · offline' } });
  });

  it('no update for 45 minutes: the card knows when to call itself out of date, and from when', () => {
    const read = NOW - 5 * 60_000;
    expect(board({ updatedAt: read })).toMatchObject({ updatedAt: read, staleAt: read + LIVE_BOARD_STALE_MS, updatedClock: '09:25' });
  });

  it('keeps names and the question off the locked Android text', () => {
    const locked = board({ waiting: [approval('box:question:q-1', NOW)], live: { counts: { all: 7, needs: 1, working: 3, pinned: 3 } } }).android.locked;
    expect(locked).toBe('Pane · 1 needs you · 3 working');
    expect(locked).not.toMatch(/rate-limit|migration|fix-checkout/u);
  });
});

describe('the board\'s size', () => {
  const statuses = (ids: string[]): AgentStatusSnapshot => ({
    agentStatus: Object.fromEntries(ids.map(id => [`tab-${id}`, 'working'])),
    agentStatusSession: Object.fromEntries(ids.map(id => [`tab-${id}`, id])),
    agentType: {},
    unseen: {},
  });

  it('stays under iOS\'s 4 KB with 100 Panes and long names', () => {
    const long = (index: number) => `a-very-long-pane-name-that-goes-on-and-on-and-on-for-a-while-${index}-${'x'.repeat(120)}`;
    const ids = Array.from({ length: 100 }, (_, index) => `p${index}`);
    const notify: NotifySharedState = {
      machine: 'host', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [],
      items: ids.slice(0, 6).map((id, index) => ({
        id: `q-${index}`, ui: 'options', state: 'waiting', createdAt: NOW - index * 60_000, title: `${'Should we '.repeat(40)}?`, context: 'w'.repeat(2000),
        choices: [{ label: `First ${'choice '.repeat(40)}` }, { label: `Second ${'choice '.repeat(40)}` }],
        source: { name: long(index), agent: 'Claude' },
      })) as NotifyItem[],
    };
    const feed = { key: 'k'.repeat(200), name: 'n'.repeat(200), snapshot: {
      projects: [{ id: 1, name: 'repo', sessions: ids.map((id, index) => ({ id, name: long(index), createdAt: new Date(NOW - 600_000).toISOString(), lastActivity: new Date(NOW - index * 1000).toISOString(), isFavorite: index % 3 === 0 })) }] as MachineSnapshot['projects'],
      statuses: statuses(ids),
      notify,
    } };
    const offline = { key: 'o'.repeat(200), name: 'o'.repeat(200), offlineSince: NOW - 3_600_000, snapshot: { projects: [] } };
    const snap = buildWidgetSnapshot({ computers: [{ feed, color, history: null }, { feed: offline, color, history: null }], updatedAt: NOW, now: NOW, clock });
    const built = buildLiveBoard(snap, { since: SINCE, clock });
    expect(built?.state).toBe('needs');
    expect(new TextEncoder().encode(JSON.stringify(built)).length).toBeLessThan(4096);
  });
});
