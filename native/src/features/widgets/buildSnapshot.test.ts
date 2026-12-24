import { describe, expect, it } from 'vitest';

import type { NotifyChoice, NotifyItem, NotifySharedState } from '@shared/types/notify';
import { STATUS_HISTORY_SLOT_MS } from '@shared/types/statusHistory';

import type { MachineFeed, MachineSnapshot } from '@/features/allMachines/allMachinesList';
import type { AgentStatusSnapshot } from '@/features/panes/agentStatus';

import { FIXTURES, withAgentText, type Fixture } from '../../../../main/src/test/compactFixtures';

import { buildWidgetSnapshot, oneTapAnswers, stripAt, type WidgetComputer } from './buildSnapshot';
import type { WidgetSnapshot } from './widgetSnapshot';

const NOW = Date.parse('2026-11-30T10:24:00Z');
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const clock = (at: number) => new Date(at).toISOString().slice(11, 16);

const notify = (items: Array<{ id: string; title: string; paneId?: string; choices?: string[] }>): NotifySharedState => ({
  machine: 'host', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [],
  items: items.map(({ paneId, choices, ...item }) => ({
    ...item, ui: 'options', state: 'waiting', createdAt: NOW - 4 * 60_000, choices: choices?.map(label => ({ label })),
    source: { name: 'offline-collapse', agent: 'Claude', ...(paneId ? { paneId } : {}) },
  })) as NotifyItem[],
});

/** Each Pane's one agent tab, in the state given. */
const statuses = (states: Record<string, 'working' | 'idle' | 'blocked'>, unseen: string[] = []): AgentStatusSnapshot => ({
  agentStatus: Object.fromEntries(Object.entries(states).map(([paneId, state]) => [`tab-${paneId}`, state])),
  agentStatusSession: Object.fromEntries(Object.keys(states).map(paneId => [`tab-${paneId}`, paneId])),
  agentType: {},
  unseen: Object.fromEntries(unseen.map(paneId => [paneId, true as const])),
});

/** A Session that reports when it was opened, so the host's `lastViewedAt` counts for Recent. */
const sessions = (id: string) => [{ id, name: id, updatedAt: minutesAgo(90), openedAt: minutesAgo(90), associations: [], internalSessionId: `chat-${id}` }] as unknown as MachineSnapshot['sessions'];

const devboxSnapshot: MachineSnapshot = {
  projects: [{ id: 1, name: 'Pane', sessions: [
    { id: 'disk', name: 'worktree-disk-savings', createdAt: minutesAgo(600), lastActivity: minutesAgo(0), isFavorite: true },
    { id: 'collapse', name: 'offline-collapse', createdAt: minutesAgo(600), lastActivity: minutesAgo(4), isFavorite: true },
    { id: 'mockups', name: 'widget-mockups', createdAt: minutesAgo(600), lastActivity: minutesAgo(1), lastViewedAt: minutesAgo(2) },
    { id: 'apk', name: 'apk-build-cache', createdAt: minutesAgo(600), lastActivity: minutesAgo(9), lastViewedAt: minutesAgo(30) },
    { id: 'triage', name: 'issue-triage', createdAt: minutesAgo(600), lastActivity: minutesAgo(22), lastViewedAt: minutesAgo(60) },
    { id: 'notes', name: 'release-notes', createdAt: minutesAgo(600), lastActivity: minutesAgo(180), paused: { at: minutesAgo(170), by: 'manual' } },
    { id: 'gone', name: 'archived-one', createdAt: minutesAgo(900), archived: true },
  ] }] as MachineSnapshot['projects'],
  statuses: statuses({ disk: 'working', mockups: 'working', apk: 'blocked', triage: 'idle', notes: 'working', 'chat-s-1': 'working' }, ['triage']),
  notify: notify([{ id: 'q-1', title: 'Merge #1812 now that CI result is green?', paneId: 'collapse', choices: ['Merge', 'Wait', 'Ask', 'Later'] }]),
  sessions: sessions('s-1'),
};
const devbox: MachineFeed = { key: 'devbox', name: 'Parsa-DevBox', snapshot: devboxSnapshot };

const macbook: MachineFeed = {
  key: 'macbook',
  name: 'Parsas-MacBook-Pro',
  offlineSince: Date.parse('2026-11-30T09:40:00Z'),
  snapshot: {
    projects: [{ id: 1, name: 'relay', sessions: [{ id: 'relay', name: 'relay-reconnect', createdAt: minutesAgo(600), lastActivity: minutesAgo(50), lastViewedAt: minutesAgo(55) }] }] as MachineSnapshot['projects'],
    statuses: statuses({ relay: 'idle' }),
    sessions: sessions('s-2'),
  },
};

const violet = { light: '#7c3aed', dark: '#c4b5fd' };
const cyan = { light: '#0e7490', dark: '#67e8f9' };
const onMac: WidgetComputer = { feed: macbook, color: cyan, history: null };
const computers: WidgetComputer[] = [{ feed: devbox, color: violet, history: null }, onMac];
const build = (over: Partial<Parameters<typeof buildWidgetSnapshot>[0]> = {}) => buildWidgetSnapshot({ computers, updatedAt: NOW - 3 * 60_000, now: NOW, clock, ...over });

describe('buildWidgetSnapshot', () => {
  it('says to pair a computer when none is saved', () => {
    expect(build({ computers: [] })).toMatchObject({ version: 1, state: 'unpaired', pinned: [], machines: [] });
  });

  it('is loading until a computer has answered once', () => {
    expect(build({ computers: [{ feed: { key: 'devbox', name: 'Parsa-DevBox', snapshot: undefined }, color: violet, history: null }] }).state).toBe('loading');
  });

  it('counts what Home counts: every Session, what needs you, working Sessions and ready, leaving paused Panes out', () => {
    // Needs you: the approval and the Pane waiting in its terminal. Working: Session s-1, whose chat works,
    // as Home's Working filter (which a tap on it opens) lists Sessions, not Panes.
    // Pinned: worktree-disk-savings and offline-collapse. Ready stays filled for widgets on builds from before Pinned.
    // All and Working are Sessions (s-1 on the DevBox, s-2 on the MacBook), as Home's filters list them.
    expect(build().counts).toEqual({ all: 2, needs: 2, working: 1, ready: 1, pinned: 2 });
  });

  it('lists Pinned, then the Panes last opened that are not pinned, each with its status and link', () => {
    const snapshot = build();
    expect(snapshot.pinned.map(row => [row.name, row.status])).toEqual([['worktree-disk-savings', 'working'], ['offline-collapse', 'needs']]);
    expect(snapshot.recent.map(row => row.name)).toEqual(['widget-mockups', 'apk-build-cache', 'relay-reconnect', 'issue-triage']);
    expect(snapshot.recent.find(row => row.name === 'issue-triage')).toMatchObject({ status: 'ready', faded: false, detail: null, machineName: 'Parsa-DevBox', machineColor: violet });
    expect(snapshot.pinned[0]?.link).toBe('pane://pane/disk?host=devbox');
    expect(snapshot.pinned[0]?.at).toBe(NOW);
  });

  it('fades an offline computer\'s rows and says since when', () => {
    expect(build().recent.find(row => row.name === 'relay-reconnect')).toMatchObject({ faded: true, status: 'idle', detail: 'Offline since 09:40', machineColor: cyan });
  });

  it('marks a paused Pane, and keeps it out of Working', () => {
    const snapshot = build({ onPhone: { devbox: { notes: NOW - 1_000 } } });
    expect(snapshot.recent[0]).toMatchObject({ name: 'release-notes', paused: true });
    expect(snapshot.working.map(row => row.name)).toEqual(['worktree-disk-savings', 'widget-mockups']);
    expect(snapshot.ready.map(row => row.name)).toEqual(['issue-triage']);
  });

  it('lists what waits: approvals with up to three choices and their own link, then Panes waiting in a terminal', () => {
    expect(build().waiting).toEqual([
      { id: 'devbox:question:q-1', kind: 'approval', from: 'offline-collapse', question: 'Merge now that CI result is green?', title: 'Merge #1812 now that CI result is green?', at: NOW - 4 * 60_000, choices: ['Merge', 'Wait', 'Ask'], quick: [], options: ['Merge', 'Wait', 'Ask', 'Later'].map(label => ({ label, value: `choice:${label}::v1` })), reply: false, headline: 'Merge now that CI result is green?', subhead: null, words: ['Merge', 'Wait', 'Ask', 'Later'], open: 'Open · 4 choices', revision: 1, answerable: false, link: 'pane://approval/q-1?host=devbox' },
      { id: 'devbox:pane:apk', kind: 'terminal', from: 'apk-build-cache', question: 'Waiting in its terminal', title: 'Waiting in its terminal', at: NOW - 9 * 60_000, choices: [], quick: [], options: [], reply: false, headline: 'Waiting in its terminal', subhead: null, words: [], open: null, revision: 1, answerable: false, link: 'pane://pane/apk?host=devbox&panel=tab-apk' },
    ]);
  });

  it('gives a one-tap button to a choice an older agent marked needsText (D-653)', () => {
    const answers = oneTapAnswers({ ui: 'options', choices: [{ label: 'Ship it' }, { label: 'Change something', needsText: true }] });
    expect(answers.map(answer => answer.label)).toEqual(['Ship it', 'Change something']);
  });

  it('gives the watch every choice, needsText or not (D-653)', () => {
    const watchButtons = (choices: NotifyChoice[]) => {
      const asked = notify([{ id: 'q-1', title: 'Ship the order page?', paneId: 'collapse', choices: [] }]);
      const feed: MachineFeed = { ...devbox, snapshot: { ...devboxSnapshot, notify: { ...asked, items: asked.items.map(item => ({ ...item, choices })) } } };
      return build({ computers: [{ feed, color: violet, history: null }] }).waiting[0]?.options;
    };
    expect(watchButtons([{ label: 'Ship it' }, { label: 'Change something', needsText: true }])).toEqual([{ label: 'Ship it', value: 'choice:Ship it::v1' }, { label: 'Change something', value: 'choice:Change something::v1' }]);
    expect(watchButtons([{ label: 'Ship it' }, { label: 'Wait' }])?.map(answer => answer.label)).toEqual(['Ship it', 'Wait']);
  });

  it('turns a permission request into a row that opens its Pane', () => {
    const feed: MachineFeed = { ...devbox, snapshot: { ...devboxSnapshot, notify: undefined, permissions: [{ id: 'perm-1', sessionId: 'mockups', toolName: 'Bash', input: {}, timestamp: NOW - 60_000 }] } };
    expect(build({ computers: [{ feed, color: violet, history: null }] }).waiting[0]).toMatchObject({ kind: 'terminal', from: 'widget-mockups', question: 'Allow Bash?', link: 'pane://pane/mockups?host=devbox' });
  });

  it('names the tab that waits in a permission request\'s link, but none in a Session\'s chat, whose link opens the Session', () => {
    const feed: MachineFeed = { ...devbox, snapshot: {
      ...devboxSnapshot, notify: undefined, statuses: statuses({ mockups: 'blocked', 'chat-s-1': 'blocked' }),
      permissions: ['mockups', 'chat-s-1'].map(sessionId => ({ id: `perm-${sessionId}`, sessionId, toolName: 'Bash', input: {}, timestamp: NOW - 60_000 })),
    } };
    const links = build({ computers: [{ feed, color: violet, history: null }] }).waiting.map(row => row.link);
    expect(links).toEqual(['pane://pane/mockups?host=devbox&panel=tab-mockups', 'pane://pane/chat-s-1?host=devbox']);
  });

  it('gives each computer a line: what needs you in amber, or since when it is offline', () => {
    expect(build().machines).toEqual([
      { key: 'devbox', name: 'Parsa-DevBox', color: violet, reachable: true, label: '2 need you', labelNeeds: true, strip: null, link: 'pane://machine/devbox' },
      { key: 'macbook', name: 'Parsas-MacBook-Pro', color: cyan, reachable: false, label: 'Offline since 09:40', labelNeeds: false, strip: null, link: 'pane://machine/macbook' },
    ]);
  });

  it('says working, then idle, when nothing needs you on a computer', () => {
    const quiet = (states: Record<string, 'working' | 'idle'>): WidgetComputer => ({
      feed: { key: 'devbox', name: 'Parsa-DevBox', snapshot: { projects: [{ id: 1, name: 'Pane', sessions: [{ id: 'disk', name: 'worktree-disk-savings', createdAt: minutesAgo(5) }] }] as MachineSnapshot['projects'], statuses: statuses(states) } },
      color: violet,
      history: null,
    });
    expect(build({ computers: [quiet({ disk: 'working' })] }).machines[0]?.label).toBe('1 working');
    expect(build({ computers: [quiet({ disk: 'idle' })] }).machines[0]?.label).toBe('Idle');
  });

  describe('with two computers answering', () => {
    const macOnline: MachineFeed = {
      key: 'macbook',
      name: 'Parsas-MacBook-Pro',
      snapshot: {
        ...macbook.snapshot,
        projects: [{ id: 1, name: 'relay', sessions: [
          { id: 'relay', name: 'relay-reconnect', createdAt: minutesAgo(600), lastActivity: minutesAgo(50) },
          { id: 'seo', name: 'seo-loop', createdAt: minutesAgo(600), lastActivity: minutesAgo(5) },
        ] }] as MachineSnapshot['projects'],
        statuses: statuses({ relay: 'idle', seo: 'working', 'chat-s-2': 'working' }),
        notify: notify([{ id: 'q-7', title: 'Fix the small review findings?' }, { id: 'q-8', title: 'Merge #473?' }, { id: 'q-9', title: 'Twilio Account SID' }]),
      },
    };
    const both = (devboxSnapshotNow: MachineSnapshot = devboxSnapshot) => build({ computers: [{ feed: { ...devbox, snapshot: devboxSnapshotNow }, color: violet, history: null }, { feed: macOnline, color: cyan, history: null }] });

    it('counts what needs you on the computer that asked, and the lines add up to the count every widget shows', () => {
      const snapshot = both();
      expect(snapshot.machines.map(machine => [machine.name, machine.label])).toEqual([['Parsa-DevBox', '2 need you'], ['Parsas-MacBook-Pro', '3 need you']]);
      // Working: one Session on each computer.
      expect(snapshot.counts).toMatchObject({ needs: 5, working: 2 });
      const onLines = snapshot.machines.reduce((sum, machine) => sum + Number.parseInt(machine.label, 10), 0);
      expect(onLines).toBe(snapshot.counts.needs);
      // Each question opens on its own computer.
      expect(snapshot.waiting.map(row => new URL(row.link).searchParams.get('host'))).toEqual(['devbox', 'macbook', 'macbook', 'macbook', 'devbox']);
    });

    it('says a computer is not up to date, never Idle, when its statuses and approvals could not be read', () => {
      // The screenshots of 1 Dec 2026: the devbox answered with its Panes, but not its statuses or approvals.
      const snapshot = both({ projects: devboxSnapshot.projects, sessions: devboxSnapshot.sessions, missed: ['statuses', 'notify'] });
      expect(snapshot.machines[0]).toMatchObject({ name: 'Parsa-DevBox', label: 'Not up to date', labelNeeds: false, reachable: true });
      expect(snapshot.machines[1]).toMatchObject({ label: '3 need you', labelNeeds: true });
    });

    it('leaves the lists a computer did not answer with out of the counts and the lists, as it does out of its line', () => {
      // Both reads failed and kept their last answer: one question, one Pane blocked in its terminal, two working.
      const snapshot = both({ ...devboxSnapshot, missed: ['statuses', 'notify'] });
      expect(snapshot.machines[0]).toMatchObject({ label: 'Not up to date', labelNeeds: false });
      // What is left is the other computer's: its three questions and its one working Session.
      expect(snapshot.counts).toMatchObject({ needs: 3, working: 1 });
      expect(snapshot.waiting.map(row => row.link.split('?host=')[1])).toEqual(['macbook', 'macbook', 'macbook']);
      expect(snapshot.working.map(row => row.machineName)).toEqual(['Parsas-MacBook-Pro']);
    });

    it('still says what needs you when only the statuses could not be read', () => {
      const snapshot = both({ ...devboxSnapshot, statuses: undefined, missed: ['statuses'] });
      expect(snapshot.machines[0]).toMatchObject({ label: '1 needs you', labelNeeds: true });
    });

    it('says not up to date in place of a working count read from old statuses', () => {
      const snapshot = both({ ...devboxSnapshot, notify: undefined, missed: ['statuses'] });
      expect(snapshot.machines[0]?.label).toBe('Not up to date');
    });
  });

  it('counts zero as needing you only when every computer answered with what waits on it', () => {
    const asksNothing = { ...devboxSnapshot, statuses: undefined, notify: undefined };
    const macQuiet: WidgetComputer = { feed: { key: 'macbook', name: 'Parsas-MacBook-Pro', snapshot: { projects: [] } }, color: cyan, history: null };
    const withMac = (feed: Partial<WidgetComputer['feed']>) => build({ computers: [{ feed: { ...devbox, snapshot: asksNothing }, color: violet, history: null }, { ...macQuiet, feed: { ...macQuiet.feed, ...feed } }] });
    expect(withMac({}).counts.needs).toBe(0);
    expect(withMac({}).menu[0]).toMatchObject({ icon: 'counts', title: 'Nothing needs you' });

    // Away: a question may have come since. The other counts stand, and the menu names the computer.
    const away = withMac({ offlineSince: Date.parse('2026-11-30T09:40:00Z') });
    expect(away.counts).toMatchObject({ needs: null, pinned: 2 });
    expect(away.menu[0]).toMatchObject({ icon: 'offline', title: 'Parsas-MacBook-Pro is offline', subtitle: expect.stringMatching(/^0 working · 2 pinned · \d+ all$/u) });
    // It never answered, or its approvals could not be read.
    const never = withMac({ snapshot: undefined });
    expect(never.counts.needs).toBeNull();
    expect(never.menu[0]).toMatchObject({ icon: 'offline', title: 'Parsas-MacBook-Pro is offline' });
    const unread = withMac({ snapshot: { projects: [], missed: ['notify'] } });
    expect(unread.counts.needs).toBeNull();
    expect(unread.menu[0]).toMatchObject({ icon: 'offline', title: 'Needs you: not up to date', label: 'Needs you: not up to date' });
    // What is known to wait is still counted.
    expect(build({ computers: [{ feed: devbox, color: violet, history: null }, { ...macQuiet, feed: { ...macQuiet.feed, offlineSince: 1 } }] }).counts.needs).toBe(2);
  });

  it('cannot vouch for the counts when the computer most rows are on stops answering', () => {
    const since = Date.parse('2026-11-30T09:40:00Z');
    const snapshot = build({ computers: [{ feed: { ...devbox, offlineSince: since }, color: violet, history: null }, onMac] });
    expect(snapshot.unreachable).toEqual({ name: 'Parsa-DevBox', since: '09:40', note: 'Can\'t reach Parsa-DevBox. Showing 09:40.' });
    expect(snapshot.counts).toEqual({ all: null, needs: null, working: null, ready: null, pinned: null });
    expect(snapshot.machines[0]).toMatchObject({ label: 'Can\'t reach', reachable: false, labelNeeds: false });
    // One offline computer with fewer rows fades its rows only.
    expect(build().unreachable).toBeNull();
  });

  it('draws a computer\'s history as its strip', () => {
    const slot = STATUS_HISTORY_SLOT_MS;
    const history = { slotMs: slot, endsAt: (Math.floor(NOW / slot) + 1) * slot, slots: 'iiwwwwwwbbwwwwwwwwdwwbbw' };
    expect(build({ computers: [{ feed: devbox, color: violet, history }] }).machines[0]?.strip).toBe('iiwwwwwwbbwwwwwwwwdwwbbw');
  });
});

describe('stripAt', () => {
  const slot = STATUS_HISTORY_SLOT_MS;
  const endsAt = (Math.floor(NOW / slot) + 1) * slot;

  it('keeps a history that ends in the current slot as it is', () => {
    expect(stripAt({ slotMs: slot, endsAt, slots: 'iiwwwwwwbbwwwwwwwwdwwbbw' }, NOW)).toBe('iiwwwwwwbbwwwwwwwwdwwbbw');
  });

  it('shifts an older read left and marks the slots it has not reported as unknown', () => {
    expect(stripAt({ slotMs: slot, endsAt: endsAt - 3 * slot, slots: 'iiwwwwwwbbwwwwwwwwdwwbbw' }, NOW)).toBe('wwwwwbbwwwwwwwwdwwbbwooo');
  });

  it('marks every slot after the computer went offline as unknown', () => {
    expect(stripAt({ slotMs: slot, endsAt, slots: 'w'.repeat(24) }, NOW, NOW - 44 * 60_000)).toBe(`${'w'.repeat(16)}${'o'.repeat(8)}`);
  });

  it('reads anything it does not know as unknown', () => {
    expect(stripAt({ slotMs: slot, endsAt, slots: 'x'.repeat(24) }, NOW)).toBe('o'.repeat(24));
    expect(stripAt({ slotMs: 0, endsAt, slots: '' }, NOW)).toBe('o'.repeat(24));
  });
});

describe('the hold menu and the fields added beside version 1', () => {
  it('keeps version 1 and fills Ready, so widgets on builds from before keep drawing', () => {
    const snapshot = build();
    expect(snapshot.version).toBe(1);
    expect(snapshot.counts.ready).toBe(1);
  });

  it('names the top pin and the Pane this phone opened last', () => {
    expect(build().topPin).toMatchObject({ name: 'worktree-disk-savings', link: 'pane://pane/disk?host=devbox' });
    // The host's own "last viewed" doesn't count: only what this phone opened.
    expect(build().lastOpened).toBeNull();
    expect(build({ onPhone: { devbox: { triage: NOW - 60_000, apk: NOW - 120_000 } } }).lastOpened).toMatchObject({ name: 'issue-triage' });
  });

  it('lists the counts, the oldest approval, then the pins', () => {
    expect(build().menu.map(({ title, subtitle, label, link }) => ({ title, subtitle, label, link }))).toEqual([
      { title: '2 need you', subtitle: '1 working · 2 pinned · 2 all', label: '2 need you · 1 working', link: 'pane://home?tile=needs' },
      { title: 'Merge now that CI result is green?', subtitle: 'offline-collapse · 10:20', label: 'Merge now that CI…', link: 'pane://approval/q-1?host=devbox' },
      { title: 'worktree-disk-savings', subtitle: 'Pinned · Parsa-DevBox', label: 'worktree-disk-savings', link: 'pane://pane/disk?host=devbox' },
      { title: 'offline-collapse', subtitle: 'Pinned · Parsa-DevBox', label: 'offline-collapse', link: 'pane://pane/collapse?host=devbox' },
    ]);
  });

  it('gives the pin slot to the next pin when the top pin is the Pane opened last', () => {
    const menu = build({ onPhone: { devbox: { disk: NOW - 60_000 } } }).menu;
    expect(menu.map(item => [item.icon, item.title, item.subtitle])).toEqual([
      ['counts', '2 need you', '1 working · 2 pinned · 2 all'],
      ['approval', 'Merge now that CI result is green?', 'offline-collapse · 10:20'],
      ['pane', 'worktree-disk-savings', 'Last opened 10:23'],
      ['pin', 'offline-collapse', 'Pinned · Parsa-DevBox'],
    ]);
  });

  it('says the computer most Panes are on is offline in place of counts, and keeps its pins', () => {
    const since = Date.parse('2026-11-30T09:40:00Z');
    const menu = build({ computers: [{ feed: { ...devbox, offlineSince: since }, color: violet, history: null }, onMac] }).menu;
    expect(menu[0]).toMatchObject({ icon: 'offline', title: 'Parsa-DevBox is offline', subtitle: 'Last heard 09:40' });
    // Its approval can't be answered, so it is left out; its pins stay.
    expect(menu.some(item => item.icon === 'approval')).toBe(false);
    expect(menu.filter(item => item.icon === 'pin').map(item => item.title)).toEqual(['worktree-disk-savings', 'offline-collapse']);
  });

  it('says to pair a computer when none is saved, and offers New Session alone before the first read', () => {
    expect(build({ computers: [] }).menu).toEqual([{ id: 'pane://home', icon: 'pair', status: null, title: 'Pair a computer', subtitle: null, label: 'Pair a computer', link: 'pane://home' }]);
    const loading = build({ computers: [{ feed: { key: 'devbox', name: 'Parsa-DevBox', snapshot: undefined }, color: violet, history: null }] });
    expect(loading.menu).toEqual([expect.objectContaining({ icon: 'new', title: 'New Session', subtitle: 'On Parsa-DevBox', link: 'pane://new?host=devbox' })]);
  });

  it('creates New Session on the computer New was last used on, never one paired read only', () => {
    const quiet = (key: string, name: string, readOnly = false): WidgetComputer => ({ feed: { key, name, snapshot: { projects: [] } }, color: violet, history: null, ...(readOnly ? { readOnly } : {}) });
    const newOf = (over: Partial<Parameters<typeof buildWidgetSnapshot>[0]>) => build(over).menu.find(item => item.icon === 'new')?.link;
    expect(newOf({ computers: [quiet('a', 'A'), quiet('b', 'B')], lastNew: 'b' })).toBe('pane://new?host=b');
    expect(newOf({ computers: [quiet('a', 'A'), quiet('b', 'B')], lastNew: 'gone' })).toBe('pane://new?host=a');
    expect(newOf({ computers: [quiet('a', 'A', true), quiet('b', 'B')], lastNew: 'a' })).toBe('pane://new?host=b');
    expect(newOf({ computers: [quiet('a', 'A', true)] })).toBeUndefined();
  });
});

describe('the Live Activity\'s part of the snapshot', () => {
  const approve = (over: Partial<NotifyItem> & { compact?: unknown } = {}): NotifySharedState => ({
    machine: 'host', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [],
    items: [{ id: 'q-2', ui: 'approve', state: 'waiting', createdAt: NOW - 2 * 60_000, title: 'Run migration 0042 on the staging database before the deploy window closes?', context: 'It adds a column.\nSecond line.', source: { name: 'rate-limit-retries', agent: 'Claude' }, ...over }] as NotifyItem[],
  });
  const withNotify = (state: NotifySharedState, over: Partial<WidgetComputer> = {}): WidgetComputer => ({ feed: { ...devbox, snapshot: { ...devboxSnapshot, notify: state } }, color: violet, history: null, ...over });

  it('counts only the computers that answered, and names the ones that did not', () => {
    // The MacBook is offline: its Session is in Home's All, not in the board's.
    expect(build().counts.all).toBe(2);
    expect(build().live).toMatchObject({ counts: { all: 1, needs: 2, working: 1, pinned: 2 }, offline: [{ name: 'Parsas-MacBook-Pro', since: '09:40' }] });
  });

  it('gives the board the working Pane longest without news', () => {
    // worktree-disk-savings (active now) and widget-mockups (a minute ago) work; release-notes is paused.
    expect(build().live.longest).toMatchObject({ name: 'widget-mockups', at: NOW - 60_000, link: 'pane://pane/mockups?host=devbox' });
  });

  it('marks an Approve/Deny approval on a reachable computer as answerable, with its version and small text', () => {
    const [question] = build({ computers: [withNotify(approve({ version: 3 }))] }).waiting;
    expect(question).toMatchObject({ answerable: true, revision: 3, headline: 'Run migration 0042 on the staging…', subhead: 'It adds a column.' });
    // The watch is sent the buttons but not `revision`, so each button's value names the version.
    expect(question?.quick.map(answer => answer.value)).toEqual(['deny::v3', 'approve::v3']);
    expect(question?.options.map(answer => answer.value)).toEqual(['approve::v3', 'deny::v3']);
    expect([...(question?.headline ?? '')].length).toBeLessThanOrEqual(40);
  });

  it('uses the agent\'s own small text when its computer sends it (D-28)', () => {
    const [question] = build({ computers: [withNotify(approve({ compact: { headline: 'Run migration 0042?', subhead: 'Adds one column' } }))] }).waiting;
    expect(question).toMatchObject({ headline: 'Run migration 0042?', subhead: 'Adds one column' });
  });

  it('is not answerable from a read-only or offline computer, or with anything but two one-tap answers', () => {
    const one = (computer: WidgetComputer) => build({ computers: [computer] }).waiting[0]?.answerable;
    expect(one(withNotify(approve(), { readOnly: true }))).toBe(false);
    // An offline computer's questions are not listed at all, so none of them can be answered.
    expect(one(withNotify(approve(), { feed: { ...devbox, offlineSince: NOW - 60_000, snapshot: { ...devboxSnapshot, notify: approve() } } }))).toBeFalsy();
    expect(one(withNotify(approve({ ui: 'options', choices: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] })))).toBe(false);
    expect(one(withNotify(approve({ ui: 'options', choices: [{ label: 'Ship' }, { label: 'Hold' }] })))).toBe(true);
  });
});

describe('button words for two-button surfaces', () => {
  it('gives a two-choice question\'s buttons the agent\'s short words, or the cut-down ones (D-28)', () => {
    const state: NotifySharedState = {
      machine: 'host', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [],
      items: [{ id: 'q-3', ui: 'options', state: 'waiting', createdAt: NOW - 60_000, title: 'Which?', source: { name: 's', agent: 'Claude' },
        choices: [{ label: 'Ship it to production now', short: 'Ship', recommended: true }, { label: 'Hold the release, until Monday' }] }] as NotifyItem[],
    };
    const [question] = build({ computers: [{ feed: { ...devbox, snapshot: { ...devboxSnapshot, notify: state } }, color: violet, history: null }] }).waiting;
    expect(question?.quick).toEqual([
      { label: 'Hold the release, until Monday', value: 'choice:Hold the release, until Monday::v1', short: 'Hold the' },
      { label: 'Ship it to production now', value: 'choice:Ship it to production now::v1', recommended: true, short: 'Ship' },
    ]);
  });
});

describe('the short text of the six real cards (C4, V-P3)', () => {
  const asPosted = (fixture: Fixture, id: string): NotifyItem => ({
    id, ui: 'options', state: 'waiting', createdAt: NOW - 60_000, source: { name: 'launch-d', agent: 'Claude' }, ...fixture.card,
  }) as NotifyItem;
  const snapshotOf = (items: NotifyItem[]) => build({ computers: [{ feed: { ...devbox, snapshot: { ...devboxSnapshot, notify: { machine: 'host', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [], items } } }, color: violet, history: null }] });
  const approvalFor = (snapshot: WidgetSnapshot, id: string) => snapshot.waiting.find(row => row.id === `devbox:question:${id}`);

  for (const [qn, fixture] of Object.entries(FIXTURES) as [string, Fixture][]) {
    it(`${qn} as posted: the cut-down headline where the widgets draw the question, the whole title beside it`, () => {
      const snapshot = snapshotOf([asPosted(fixture, qn)]);
      expect(snapshot.version).toBe(1);
      expect(approvalFor(snapshot, qn)).toMatchObject({
        question: fixture.cut.headline, headline: fixture.cut.headline, title: fixture.card.title,
        subhead: fixture.cut.subhead, words: fixture.cut.words, open: fixture.cut.open,
      });
    });

    it(`${qn} with the agent's text: the agent's headline, subhead and words`, () => {
      const row = approvalFor(snapshotOf([{ ...asPosted(fixture, qn), ...withAgentText(fixture) } as NotifyItem]), qn);
      expect(row).toMatchObject({ question: fixture.agent.headline, title: fixture.card.title, subhead: fixture.agent.subhead, open: fixture.cut.open });
      expect(row?.words).toEqual(fixture.agent.words ?? fixture.cut.words);
    });
  }

  it('gives the Watch two words and two full labels for Q-3 and Q-2, and nothing to answer for Q-13', () => {
    const snapshot = snapshotOf(['Q-3', 'Q-2', 'Q-13'].map(qn => ({ ...asPosted(FIXTURES[qn as keyof typeof FIXTURES], qn), ...withAgentText(FIXTURES[qn as keyof typeof FIXTURES]) } as NotifyItem)));
    const buttons = (qn: string) => approvalFor(snapshot, qn)?.quick.map(answer => [answer.short ?? answer.label, answer.label]);
    expect(buttons('Q-3')).toEqual([['Merge', 'Merge #1843'], ['Hold', 'Hold']]);
    expect(buttons('Q-2')).toEqual([['Added', 'Added them'], ['Later', 'Later']]);
    expect(buttons('Q-13')).toEqual([]);
  });

  it('gives the hold menu the headline, not the whole title', () => {
    const snapshot = snapshotOf([{ ...asPosted(FIXTURES['Q-13'], 'Q-13'), ...withAgentText(FIXTURES['Q-13']) } as NotifyItem]);
    expect(snapshot.menu.find(item => item.icon === 'approval')).toMatchObject({ title: 'Merge the desktop launch animation?', link: 'pane://approval/Q-13?host=devbox' });
  });

  it('keeps a Pane waiting in its terminal as it was, with no words or Open label', () => {
    expect(build().waiting.find(row => row.kind === 'terminal')).toMatchObject({ question: 'Waiting in its terminal', title: 'Waiting in its terminal', words: [], open: null });
  });
});
