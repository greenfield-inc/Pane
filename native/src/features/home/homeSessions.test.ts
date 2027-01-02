import { describe, expect, it } from 'vitest';

import { connectionNotice } from '@shared/remoteClient';
import type { NotifyItem, NotifySharedState } from '@shared/types/notify';
import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';
import type { TodosSnapshot } from '@shared/types/todos';

import { buildAllMachinesList, type MachineFeed } from '@/features/allMachines/allMachinesList';
import { activityNow } from '@/features/allMachines/machineSnapshotRead';

import { filterSessions, homeSessions, latestMessage, noSessions, offlineWords, railCounts, rowPreview, rowSpoken, rowTime, unreachableWords, workingSessions } from './homeSessions';
import { boardCounts } from './statusBoard';

const NOW = new Date(2026, 11, 12, 14, 0).getTime();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

type Extra = Partial<OrchestrationSessionRecord> & { panes?: string[] };
const session = (id: string, name: string, { panes = [], ...extra }: Extra = {}) => ({
  id, name, internalSessionId: `chat-${id}`, createdAt: ago(600), updatedAt: ago(600), associations: panes.map(paneId => ({ paneId })), ...extra,
} as unknown as OrchestrationSessionRecord);

const notify = (items: Array<{ id: string; title: string; at: number; session?: string; paneId?: string }>): NotifySharedState => ({
  machine: 'host', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [],
  items: items.map(item => ({
    id: item.id, title: item.title, createdAt: item.at, ui: 'approve', state: 'waiting',
    source: { name: 'agent', ...(item.session ? { session: { id: item.session, name: item.session } } : {}), ...(item.paneId ? { paneId: item.paneId } : {}) },
  })) as unknown as NotifyItem[],
});

const statuses = (working: string[]) => ({
  agentStatus: Object.fromEntries(working.map(pane => [`tab-${pane}`, 'working' as const])),
  agentStatusSession: Object.fromEntries(working.map(pane => [`tab-${pane}`, pane])),
  agentType: {}, unseen: {},
});

const studio: MachineFeed = {
  key: 'studio', name: 'MacBook Pro',
  snapshot: {
    projects: [{ id: 1, name: 'web', sessions: [{ id: 'p1', name: 'fix-tests' }, { id: 'p2', name: 'docs' }] }],
    statuses: statuses(['chat-a', 'p2']),
    notify: notify([
      { id: 'q1', title: 'Older question', at: NOW - 50 * 60_000, session: 'a' },
      { id: 'q2', title: 'Ship it?', at: NOW - 5 * 60_000, session: 'a' },
      { id: 'q3', title: 'From a Pane outside any Session field', at: NOW - 90 * 60_000, paneId: 'p1' },
      { id: 'q4', title: 'In no Session at all', at: NOW - 60_000 },
    ]),
    sessions: [
      session('a', 'Pane Development', { agentRepliedAt: ago(30), readState: { clock: 4, viewed: 2, replied: 3 } }),
      session('b', 'Composer', { panes: ['p1'], latestMessage: { text: 'QA passed on both machines.', at: ago(2) } }),
      session('c', 'Docs', { panes: ['p2'], agentRepliedAt: ago(200) }),
      session('gone', 'Old one', { archived: true }),
    ],
  },
};
const mini: MachineFeed = {
  key: 'mini', name: 'Mac mini',
  snapshot: {
    projects: [], statuses: statuses(['chat-a']),
    notify: notify([{ id: 'q1', title: 'Map the column types', at: NOW - 300 * 60_000, session: 'a' }]),
    // The same id as on the other machine.
    sessions: [session('a', 'Spanner migration', { readState: { clock: 2, viewed: 0, replied: 1 } })],
  },
};

const named = (feeds: MachineFeed[], held?: Set<string>) => Object.fromEntries(homeSessions(feeds, held).rows.map(row => [row.session.name, row]));

describe('homeSessions', () => {
  it('lists every open Session as each machine saved its order, machine by machine, Pinned first', () => {
    expect(homeSessions([studio, mini]).rows.map(row => row.session.name)).toEqual(['Pane Development', 'Composer', 'Docs', 'Spanner migration']);
    const pinned = (feed: MachineFeed, id: string): MachineFeed => ({ ...feed, snapshot: { ...feed.snapshot!, sessions: feed.snapshot!.sessions!.map(item => (item.id === id ? { ...item, isPinned: true } : item)) } });
    // A reply doesn't move a row: only a drag (on any device) or a pin does.
    expect(homeSessions([pinned(studio, 'c'), pinned(mini, 'a')]).rows.map(row => row.session.name)).toEqual(['Docs', 'Spanner migration', 'Pane Development', 'Composer']);
  });

  it('counts the approvals on each Session\'s Approvals tab, and everything that waits in total', () => {
    const rows = named([studio, mini]);
    // One of Composer's Panes asks outside the Session: the row says so, but its Approvals tab has nothing to count.
    expect(rows.Composer).toMatchObject({ waiting: 0, question: 'From a Pane outside any Session field' });
    expect([rows['Pane Development'].waiting, rows.Docs.waiting, rows['Spanner migration'].waiting]).toEqual([2, 0, 1]);
    expect(homeSessions([studio, mini]).waiting).toBe(5);
  });

  it('counts no Pane waiting in its terminal, and the approvals of the to-dos a Session requested', () => {
    const box: MachineFeed = { key: 'box', name: 'Box', snapshot: {
      projects: [{ id: 1, name: 'web', sessions: [{ id: 'p1', name: 'fix-tests' }] }],
      statuses: { agentStatus: { t1: 'blocked' }, agentStatusSession: { t1: 'p1' }, agentType: {}, unseen: {} },
      notify: notify([{ id: 'q1', title: 'Ship it?', at: NOW, session: 'a' }, { id: 'q2', title: 'From its to-do', at: NOW - 1, session: 'hidden' }]),
      sessions: [session('a', 'Ship', { panes: ['p1'] })],
    } };
    const read = { rows: [{ todo: { number: 1, parentNumber: null, state: 'in_progress', sessionId: 'hidden', requester: { kind: 'orchestrator', sessionId: 'a' } } }] } as unknown as TodosSnapshot;
    const waiting = (machineKey: string) => homeSessions([box], undefined, { machineKey, read }).rows[0].waiting;
    expect(waiting('box')).toBe(2);
    expect(waiting('another')).toBe(1);
  });

  it('leaves out an approval held for Undo, and takes its question off the row', () => {
    const held = new Set(['studio:question:q2']);
    expect(named([studio], held)['Pane Development']).toMatchObject({ waiting: 1, question: 'Older question' });
    expect(homeSessions([studio], held).waiting).toBe(3);
  });

  it('reads as working while its own agent or one in its Panes works, and not while paused', () => {
    const rows = named([studio]);
    expect([rows['Pane Development'].working, rows.Docs.working, rows.Composer.working]).toEqual([true, true, false]);
    const paused: MachineFeed = { ...studio, snapshot: { ...studio.snapshot!, sessions: [session('a', 'A', { paused: { at: ago(1), by: 'manual' } as never })] } };
    expect(homeSessions([paused]).rows[0]).toMatchObject({ working: false, paused: true });
  });

  it('goes by what the host says is at work when it says so', () => {
    const says: MachineFeed = { ...studio, snapshot: { ...studio.snapshot!, activity: [{ sessionId: 'b', state: 'working', workingPanes: 0 }, { sessionId: 'a', state: 'idle', workingPanes: 0 }] } };
    const rows = named([says]);
    expect([rows['Pane Development'].working, rows.Docs.working, rows.Composer.working]).toEqual([false, false, true]);
  });

  it('says nothing of who works from saved statuses, until the machine answers in this run', () => {
    const saved: MachineFeed = { ...studio, snapshot: { ...studio.snapshot!, statuses: { ...statuses(['chat-a', 'p2']), saved: true } } };
    expect(homeSessions([saved]).rows.filter(row => row.working)).toEqual([]);
    const answered: MachineFeed = { ...saved, snapshot: { ...saved.snapshot!, activity: [{ sessionId: 'a', state: 'working', workingPanes: 0 }] } };
    expect(homeSessions([answered]).rows.filter(row => row.working).map(row => row.session.id)).toEqual(['a']);
  });

  it('goes by the Panes\' statuses once the read of who works fails, not by its last answer', () => {
    const last = [{ sessionId: 'b', state: 'working' as const, workingPanes: 0 }];
    const working = (isError: boolean) => homeSessions([{ ...studio, snapshot: { ...studio.snapshot!, activity: activityNow({ isError, data: last }) } }])
      .rows.filter(row => row.working).map(row => row.session.id);
    expect(working(false)).toEqual(['b']);
    expect(working(true)).toEqual(['a', 'c']);
  });

  it('times a row by its agent\'s last reply when that is newer than its latest message, as after a cut-off turn', () => {
    const cutOff = session('a', 'Cut off', { latestMessage: { text: 'Yesterday\'s news', at: ago(24 * 60) }, agentRepliedAt: ago(1) });
    const other = session('b', 'Other', { latestMessage: { text: 'Hi', at: ago(60) } });
    const { rows } = homeSessions([{ key: 'm', name: 'M', snapshot: { projects: [], sessions: [other, cutOff] } }]);
    expect(rows.map(row => [row.session.name, rowTime(row.at, NOW)])).toEqual([['Other', rowTime(NOW - 60 * 60_000, NOW)], ['Cut off', '1m']]);
  });

  it('doesn\'t change the time of a Session with no reply when it is pinned', () => {
    const quiet = session('a', 'Quiet', { updatedAt: ago(0), isPinned: true });
    const other = session('b', 'Other', { agentRepliedAt: ago(60) });
    const { rows } = homeSessions([{ key: 'm', name: 'M', snapshot: { projects: [], sessions: [other, quiet] } }]);
    expect(rows.map(row => [row.session.name, row.at])).toEqual([['Quiet', NOW - 600 * 60_000], ['Other', NOW - 60 * 60_000]]);
    expect(rowSpoken(rows[0], undefined, NOW)).toContain('Quiet, Pinned');
  });

  it('goes by the last change on a computer too old to report replies', () => {
    const busy = session('a', 'Busy', { createdAt: ago(60 * 24 * 40), updatedAt: ago(3) });
    const idle = session('b', 'Idle', { createdAt: ago(60 * 24), updatedAt: ago(60 * 5) });
    const { rows } = homeSessions([{ key: 'm', name: 'M', snapshot: { projects: [], sessions: [idle, busy] } }]);
    expect(rows.map(row => [row.session.name, row.at])).toEqual([['Idle', NOW - 300 * 60_000], ['Busy', NOW - 3 * 60_000]]);
  });

  it('keeps an offline machine\'s rows and counts, but not unread or working', () => {
    const { rows, waiting } = homeSessions([studio, { ...mini, offlineSince: 1 }]);
    expect(rows.find(row => row.machineKey === 'mini')).toMatchObject({ stale: true, unread: false, working: false, waiting: 1 });
    expect(rows.find(row => row.session.name === 'Pane Development')).toMatchObject({ stale: false, unread: true });
    expect(waiting).toBe(5);
  });
});

describe('latestMessage', () => {
  it('reads the field when the computer sends it, and nothing otherwise', () => {
    expect(latestMessage(session('x', 'X', { latestMessage: { text: 'a', at: '2026-12-12T10:00:00.000Z' } }))).toEqual({ text: 'a', at: Date.parse('2026-12-12T10:00:00.000Z') });
    expect(latestMessage(session('x', 'X'))).toBeUndefined();
  });

  it('ignores a message whose text isn’t text', () => {
    // SAFETY: wrong on purpose, as a newer Pane might send it.
    const odd = { text: { parts: ['a'] }, at: ago(1) } as unknown as OrchestrationSessionRecord['latestMessage'];
    expect(latestMessage(session('x', 'X', { latestMessage: odd }))).toBeUndefined();
  });
});

describe('the collapsed rail', () => {
  it('counts Working as Home’s Working filter does: working Sessions, not Panes', () => {
    // One Session works by its own agent, with none of its Panes working.
    const feeds: MachineFeed[] = [{ ...studio, snapshot: { ...studio.snapshot!, statuses: statuses(['chat-a']) } }];
    const { rows } = homeSessions(feeds);
    const board = buildAllMachinesList(feeds, '');
    const counts = railCounts(board, [], rows);
    expect(counts.working).toBe(filterSessions(rows, 'working', '').length);
    expect(counts.working).toBe(workingSessions(rows));
    expect(counts.working).toBe(1);
    expect(boardCounts(board).working).toBe(0);
    // The others are the board's: they open Panes and Approvals.
    expect({ ...counts, working: 0 }).toEqual(boardCounts(board));
  });
});

describe('filterSessions', () => {
  const { rows } = homeSessions([studio, mini]);
  const names = (filter: string, query: string) => filterSessions(rows, filter, query).map(row => row.session.name);

  it('filters by working and by machine', () => {
    expect(names('working', '')).toEqual(['Pane Development', 'Docs', 'Spanner migration']);
    expect(names('mini', '')).toEqual(['Spanner migration']);
  });

  it('keeps the Sessions that wait on you for Needs you', () => {
    const waiting = rows.filter(row => row.waiting > 0 || row.question).map(row => row.session.name);
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.length).toBeLessThan(rows.length);
    expect(names('needs', '')).toEqual(waiting);
  });

  it('searches names and latest messages, every word, within the filter', () => {
    expect(names('all', 'qa MACHINES')).toEqual(['Composer']);
    expect(names('all', 'composer passed')).toEqual(['Composer']);
    expect(names('all', '  ')).toHaveLength(4);
    expect(names('working', 'composer')).toEqual([]);
    // A question or a machine's name is neither.
    expect(names('all', 'ship')).toEqual([]);
    expect(names('all', 'macbook')).toEqual([]);
  });
});

describe('rowPreview', () => {
  const preview = (extra: Extra, feed: Partial<NonNullable<MachineFeed['snapshot']>> = {}) =>
    rowPreview(homeSessions([{ key: 'm', name: 'M', snapshot: { projects: [], ...feed, sessions: [session('a', 'A', extra)] } }]).rows[0], NOW);
  const asked = { notify: notify([{ id: 'q', title: 'Ship it?', at: NOW, session: 'a' }]) };

  it('prefers the latest message, then the waiting question, then Working, then when it replied', () => {
    expect(preview({ latestMessage: { text: 'Done.', at: ago(1) } }, { ...asked, statuses: statuses(['chat-a']) })).toEqual({ state: 'Working', text: 'Done.' });
    expect(preview({}, asked)).toEqual({ text: 'Ship it?' });
    expect(preview({}, { statuses: statuses(['chat-a']) })).toEqual({ state: 'Working' });
    expect(preview({ agentRepliedAt: ago(5) })).toEqual({ text: 'Last replied 5 min ago' });
    expect(preview({ agentRepliedAt: ago(24 * 60) })).toEqual({ text: 'Last replied yesterday' });
    expect(preview({})).toEqual({ text: 'No reply yet' });
  });
});

describe('rowTime', () => {
  it('says minutes, then the clock, Yesterday, the weekday and the date', () => {
    expect(rowTime(NOW + 5_000, NOW)).toBe('now');
    expect(rowTime(NOW - 2 * 60_000, NOW)).toBe('2m');
    expect(rowTime(new Date(2026, 11, 12, 9, 12).getTime(), NOW)).toMatch(/^0?9:12/);
    // Ten hours ago, but yesterday by the calendar.
    expect(rowTime(new Date(2026, 11, 11, 23, 59).getTime(), NOW)).toBe('Yesterday');
    expect(rowTime(new Date(2026, 11, 7, 12).getTime(), NOW)).toBe(new Date(2026, 11, 7).toLocaleDateString([], { weekday: 'short' }));
    expect(rowTime(new Date(2026, 10, 2, 12).getTime(), NOW)).toBe(new Date(2026, 10, 2).toLocaleDateString([], { month: 'short', day: 'numeric' }));
  });
});

describe('rowSpoken', () => {
  it('names the Session first, then its state, its text, its time and its machine', () => {
    const rows = named([studio, { ...mini, offlineSince: 1 }]);
    expect(rowSpoken(rows['Pane Development'], 'MacBook Pro', NOW)).toBe('Pane Development, Unread, 2 waiting, Working, Ship it?, 5 minutes ago, MacBook Pro');
    expect(rowSpoken(rows['Spanner migration'], undefined, NOW)).toBe('Spanner migration, 1 waiting, Map the column types, Offline');
  });
});

describe('offlineWords', () => {
  const snapshot = { projects: [], sessions: [] };
  const seen = (name: string) => ({ name, snapshot, offlineSince: NOW - 5 * 60_000 });
  const never = (name: string) => ({ name, snapshot: undefined, offlineSince: 0 });
  it('names every machine, and promises only what it last sent', () => {
    expect(offlineWords([seen('A')], NOW)).toEqual({ title: 'A is offline.', text: expect.stringMatching(/^Its Sessions show what it last sent, at 0?1:55.*\.$/) as string });
    // The same words a minute later, so a screen reader isn't told again.
    expect(offlineWords([seen('A')], NOW + 60_000)).toEqual(offlineWords([seen('A')], NOW));
    expect(offlineWords([{ ...seen('A'), offlineSince: NOW - 24 * 60 * 60_000 }], NOW).text).toMatch(/last sent, yesterday at 0?2:00/);
    expect(offlineWords([never('A')], NOW).text).toBe('Its Sessions show here once it answers.');
    expect(offlineWords([seen('A'), seen('B'), seen('C')], NOW)).toEqual({ title: 'A, B and C are offline.', text: 'Their Sessions show what they last sent.' });
    expect(offlineWords([seen('A'), never('B')], NOW).text).toBe('Their Sessions show what each last sent, if anything.');
    expect(offlineWords([never('A'), never('B')], NOW).text).toBe('Their Sessions show here once they answer.');
  });
});

describe('noSessions', () => {
  const empty: MachineFeed = { key: 'm', name: 'M', snapshot: { projects: [], sessions: [] } };
  it('waits for every reachable machine before it says there are none', () => {
    expect(noSessions([empty])).toBe('none');
    expect(noSessions([empty, { key: 'n', name: 'N', snapshot: undefined }])).toBe('loading');
    expect(noSessions([{ ...empty, waiting: { lists: false, approvals: false, sessions: true } }])).toBe('loading');
    expect(noSessions([empty, { key: 'n', name: 'N', snapshot: undefined, offlineSince: 1 }])).toBe('none');
  });

  it('tells a failed read, no machine answering and a Pane without Sessions apart', () => {
    expect(noSessions([{ key: 'm', name: 'M', snapshot: undefined, error: 'boom' }])).toBe('failed');
    expect(noSessions([{ key: 'm', name: 'M', snapshot: { projects: [], missed: ['sessions'] } }])).toBe('failed');
    expect(noSessions([{ ...empty, offlineSince: 1 }])).toBe('unreachable');
    expect(noSessions([{ key: 'm', name: 'M', snapshot: { projects: [] } }])).toBe('unsupported');
  });
});

describe('Home with no list yet and no computer answering', () => {
  const notice = (lastError: string) => connectionNotice({ status: 'reconnecting', lastError }, 10_000, 'Studio Mac', { asleepSince: null });

  it('gives the real reason when the phone knows it', () => {
    expect(unreachableWords('Studio Mac', notice('Something else is answering for Studio Mac.')))
      .toEqual({ title: 'Can’t reach Studio Mac', text: 'Something else is answering for Studio Mac. Trying again…' });
    expect(unreachableWords('Studio Mac', notice('This phone’s web proxy blocks the relay. Turn the proxy off for this network, or connect over Tailscale.')).text)
      .toBe('This phone’s web proxy blocks the relay. Turn the proxy off for this network, or connect over Tailscale.');
  });

  it('asks about the computer when it is simply off', () => {
    const text = 'Is it awake, with Pane open, and this phone online? Pane keeps trying.';
    expect(unreachableWords('Studio Mac', notice('The network connection was lost.'))).toEqual({ title: 'Can’t reach Studio Mac', text });
    expect(unreachableWords(undefined, null)).toEqual({ title: 'Can’t reach your machines', text });
  });
});
