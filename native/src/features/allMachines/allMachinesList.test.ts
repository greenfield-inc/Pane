import { describe, expect, it } from 'vitest';

import type { NotifyItem, NotifySharedState } from '@shared/types/notify';
import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';

import { sessionKey } from '@/features/approvals/approvals';
import { sessionWaiting } from '@/features/home/statusBoard';
import type { AgentStatusSnapshot } from '@/features/panes/agentStatus';

import { buildAllMachinesList, feedsAnswered, recentlyOpened, sinceLabel, type MachineFeed } from './allMachinesList';

const notify = (items: Array<Pick<NotifyItem, 'id' | 'createdAt' | 'title'> & { paneId?: string }>): NotifySharedState => ({
  machine: 'host', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [],
  items: items.map(({ paneId, ...item }) => ({
    ...item, ui: 'approve', state: 'waiting', source: { name: 'agent', agent: 'Claude', ...(paneId ? { paneId } : {}) },
  })) as NotifyItem[],
});

const session = (id: string, name: string, paneIds: string[], updatedAt: string): OrchestrationSessionRecord => ({
  id, name, updatedAt, associations: paneIds.map(paneId => ({ paneId })),
} as unknown as OrchestrationSessionRecord);

// Two machines whose hosts both numbered their first repository 1 and named a Pane "fix-tests".
const studio: MachineFeed = {
  key: 'profile-studio',
  name: 'studio-mac',
  snapshot: {
    projects: [{ id: 1, name: 'acme-web', sessions: [
      { id: 'pane-1', name: 'fix-tests', createdAt: '2026-10-30T09:00:00Z', lastActivity: '2026-10-30T09:40:00Z' },
      { id: 'pane-2', name: 'old-branch', createdAt: '2026-10-30T08:00:00Z', archived: true },
    ] }],
    notify: notify([{ id: 'q-2', createdAt: 2_000, title: 'Apply migration 0042 to staging?', paneId: 'pane-1' }]),
    sessions: [session('s-1', 'Spring sale launch', ['pane-1'], '2026-10-30T09:20:00Z')],
  },
};
const build: MachineFeed = {
  key: 'profile-build',
  name: 'build-box',
  snapshot: {
    projects: [{ id: 1, name: 'infra', sessions: [
      { id: 'pane-1', name: 'fix-tests', createdAt: '2026-10-30T09:30:00Z' },
      { id: 'pane-9', name: 'workspace', createdAt: '2026-10-30T09:59:00Z', isHidden: true },
    ] }],
    notify: notify([{ id: 'q-1', createdAt: 1_000, title: 'Rotate the S3 key now?' }]),
    permissions: [{ id: 'perm-1', sessionId: 'pane-1', toolName: 'Bash', input: {}, timestamp: 3_000 }],
  },
};

describe('buildAllMachinesList', () => {
  it('keeps rows from two machines with the same ids apart, each tagged with its machine', () => {
    const { recent } = buildAllMachinesList([studio, build], '');
    const panes = recent.filter(row => row.type === 'pane');
    expect(panes.map(row => [row.key, row.machineKey])).toEqual([
      ['profile-studio:pane:pane-1', 'profile-studio'],
      ['profile-build:pane:pane-1', 'profile-build'],
    ]);
  });

  it('puts every machine\'s questions first, oldest first, then permission requests, then rows newest first', () => {
    const { waiting, recent } = buildAllMachinesList([studio, build], '');
    expect(waiting.map(row => row.key)).toEqual(['profile-build:question:q-1', 'profile-studio:question:q-2', 'profile-build:permission:perm-1']);
    expect(recent.map(row => row.key)).toEqual([
      // Last active 09:40.
      'profile-studio:pane:pane-1',
      // Never active, created 09:30.
      'profile-build:pane:pane-1',
      // Updated 09:20.
      'profile-studio:session:s-1',
    ]);
  });

  it('describes a Pane with its repository and Session, and marks it blocked while it waits on you', () => {
    const { recent } = buildAllMachinesList([studio, build], '');
    const fromStudio = recent.find(row => row.key === 'profile-studio:pane:pane-1');
    expect(fromStudio?.type === 'pane' && fromStudio.pane).toMatchObject({ repository: 'acme-web', session: { name: 'Spring sale launch' }, status: 'blocked' });
    const fromBuild = recent.find(row => row.key === 'profile-build:pane:pane-1');
    expect(fromBuild?.type === 'pane' && fromBuild.pane).toMatchObject({ repository: 'infra', status: 'blocked' });
  });

  it('names the tab whose agent waits, on its Pane\'s row and on its permission request', () => {
    const statuses = { agentStatus: { shell: 'working', chat: 'blocked' }, agentStatusSession: { shell: 'pane-1', chat: 'pane-1' }, agentType: {}, unseen: {} } satisfies AgentStatusSnapshot;
    const { waiting, recent } = buildAllMachinesList([{ ...build, snapshot: { ...build.snapshot!, statuses } }], '');
    expect(recent.map(row => row.type === 'pane' && row.pane.waitingTab)).toEqual(['chat']);
    expect(waiting.map(row => row.type === 'permission' && row.waitingTab)).toEqual([false, 'chat']);
  });

  it('searches every machine\'s rows, its machine name included', () => {
    expect(buildAllMachinesList([studio, build], 'infra').recent.map(row => row.key)).toEqual(['profile-build:pane:pane-1']);
    expect(buildAllMachinesList([studio, build], 'build fix').recent.map(row => row.key)).toEqual(['profile-build:pane:pane-1']);
  });

  it('dims an unreachable machine\'s rows and keeps the rest live', () => {
    const { recent } = buildAllMachinesList([studio, { ...build, offlineSince: 1_000 }], '');
    expect(recent.map(row => [row.key, row.stale])).toEqual([
      ['profile-studio:pane:pane-1', false],
      ['profile-build:pane:pane-1', true],
      ['profile-studio:session:s-1', false],
    ]);
  });

  it('counts each Session row\'s waiting approvals on its own machine, even when another machine has a Session with the same id', () => {
    const inSession = (id: string, createdAt: number, extra: Partial<NotifyItem> = {}): NotifyItem => ({
      id, createdAt, title: id, ui: 'approve', state: 'waiting',
      source: { name: 'orchestrator', agent: 'Claude', session: { id: 's-1', name: 'Spring sale launch', paneId: 'pane-1' } }, ...extra,
    });
    const studioNotify: NotifySharedState = { ...studio.snapshot!.notify!, items: [
      inSession('a', 10),
      inSession('fallback', 20, { ui: 'info', relay: { inboxItemId: 'i1', worker: 'api-fix', question: 'Retry?' } }),
      inSession('held', 30, { state: 'sent' }),
    ] };
    const buildNotify: NotifySharedState = { ...studio.snapshot!.notify!, items: [inSession('b', 40)] };
    const counts = sessionWaiting(buildAllMachinesList([
      { ...studio, snapshot: { ...studio.snapshot!, notify: studioNotify } },
      { ...build, snapshot: { ...build.snapshot!, notify: buildNotify, sessions: [session('s-1', 'Spring sale launch', [], '2026-10-30T09:10:00Z')] } },
    ], ''));
    expect(counts.get(sessionKey('profile-studio', 's-1'))).toBe(2);
    expect(counts.get(sessionKey('profile-build', 's-1'))).toBe(1);
  });

  it('lists a machine that has not answered yet as nothing', () => {
    expect(buildAllMachinesList([{ key: 'profile-new', name: 'new-box', snapshot: undefined }], '')).toEqual({ waiting: [], staleQuestions: [], answered: [], offline: [], recent: [] });
  });

  it('replaces an offline machine\'s approvals with one count, out of every other count (J20)', () => {
    const inSession = { name: 'orchestrator', agent: 'Claude', session: { id: 's-1', name: 'Spring sale launch', paneId: 'pane-1' } };
    const items: NotifyItem[] = [
      { id: 'a', createdAt: 1, title: 'a', ui: 'approve', state: 'waiting', source: inSession },
      { id: 'held', createdAt: 2, title: 'held', ui: 'approve', state: 'sent', source: inSession },
      { id: 'old', createdAt: 3, title: 'old', ui: 'approve', state: 'waiting', staleSince: 9, source: inSession },
      { id: 'commented', createdAt: 4, title: 'commented', ui: 'approve', state: 'waiting', talk: [{ id: 't', text: 'Why?', at: Date.now(), state: 'delivered' }], talkStatus: { kind: 'working' }, source: inSession },
    ];
    const list = buildAllMachinesList([
      studio,
      { ...build, offlineSince: 1_000, snapshot: { ...build.snapshot!, notify: { ...build.snapshot!.notify!, items }, sessions: [session('s-1', 'Spring sale launch', [], '2026-10-30T09:10:00Z')] } },
    ], '');
    // One waiting question, one whose agent can't be read any more, and one permission request; the held answer and the stale item don't count.
    expect(list.offline).toEqual([{ key: 'profile-build', name: 'build-box', waiting: 3 }]);
    expect(list.waiting.map(row => row.machineKey)).toEqual(['profile-studio']);
    expect(list.staleQuestions).toEqual([]);
  });

  it('shows no row for an offline machine with nothing waiting', () => {
    const quiet: MachineFeed = { key: 'quiet', name: 'quiet-box', offlineSince: 1, snapshot: { projects: [] } };
    expect(buildAllMachinesList([quiet], '').offline).toEqual([]);
  });

  it('moves stale items to their own group, out of the counts and the blocked dot', () => {
    const stale: NotifyItem = { id: 's', createdAt: 5, title: 's', ui: 'approve', state: 'waiting', staleSince: 9, source: { name: 'a', agent: 'Claude', paneId: 'pane-1', session: { id: 's-1', name: 'Spring sale launch', paneId: 'pane-1' } } };
    const list = buildAllMachinesList([{ ...studio, snapshot: { ...studio.snapshot!, notify: { ...studio.snapshot!.notify!, items: [stale] } } }], '');
    expect(list.waiting).toEqual([]);
    expect(list.staleQuestions.map(row => row.key)).toEqual(['profile-studio:question:s']);
    const pane = list.recent.find(row => row.key === 'profile-studio:pane:pane-1');
    expect(pane?.type === 'pane' && pane.pane.status).not.toBe('blocked');
  });

  it('lists the last 24 hours\' answered and closed items from online machines, newest first', () => {
    const now = 100 * 60 * 60 * 1000;
    const done = (id: string, resolvedAt: number): NotifyItem => ({ id, createdAt: 1, title: id, ui: 'approve', state: 'answered', resolvedAt, source: { name: 'a', agent: 'Claude' } });
    const list = buildAllMachinesList([
      { ...studio, snapshot: { ...studio.snapshot!, notify: { ...studio.snapshot!.notify!, items: [done('one', now - 1000), done('old', now - 25 * 60 * 60 * 1000)] } } },
      { ...build, snapshot: { ...build.snapshot!, notify: { ...build.snapshot!.notify!, items: [done('two', now - 500)] } } },
      { key: 'gone', name: 'gone-box', offlineSince: 1, snapshot: { projects: [], notify: { ...studio.snapshot!.notify!, items: [done('three', now)] } } },
    ], '', now);
    expect(list.answered.map(row => row.key)).toEqual(['profile-build:question:two', 'profile-studio:question:one']);
  });
});

describe('recentlyOpened', () => {
  const at = (iso: string) => Date.parse(iso);

  it('lists what was last opened on any machine, newest first, at most ten, from hosts that report it', () => {
    const opened: MachineFeed = {
      key: 'profile-studio',
      name: 'studio-mac',
      snapshot: {
        // Hosts send a Pane's last view as SQLite's UTC time, a Session's as ISO.
        projects: [{ id: 1, name: 'acme-web', sessions: [
          { id: 'pane-1', name: 'fix-tests', lastViewedAt: '2026-10-30 09:40:00' },
          { id: 'pane-2', name: 'never-opened' },
          { id: 'pane-3', name: 'hidden-chat', lastViewedAt: '2026-10-30 09:59:00', isHidden: true },
          ...Array.from({ length: 10 }, (_, index) => ({ id: `old-${index}`, name: `old-${index}`, lastViewedAt: `2026-10-29 0${index}:00:00` })),
        ] }],
        sessions: [{ ...session('s-1', 'Spring sale launch', [], '2026-10-30T08:00:00Z'), openedAt: '2026-10-30T09:50:00.000Z' }],
      },
    };
    const other: MachineFeed = {
      key: 'profile-build',
      name: 'build-box',
      snapshot: {
        projects: [{ id: 1, name: 'infra', sessions: [{ id: 'pane-1', name: 'deploy', lastViewedAt: '2026-10-30 09:45:00' }] }],
        sessions: [{ ...session('s-9', 'Infra', [], '2026-10-01T08:00:00Z'), openedAt: '2026-10-01T08:00:00.000Z' }],
      },
    };
    const rows = recentlyOpened(buildAllMachinesList([opened, other], '').recent);
    expect(rows.map(row => row.key)).toEqual([
      'profile-studio:session:s-1',
      'profile-build:pane:pane-1',
      'profile-studio:pane:pane-1',
      ...[9, 8, 7, 6, 5, 4, 3].map(index => `profile-studio:pane:old-${index}`),
    ]);
    expect(rows[0].openedAt).toBe(at('2026-10-30T09:50:00Z'));
    expect(rows[2].openedAt).toBe(at('2026-10-30T09:40:00Z'));
  });

  it('counts a Session as opened when a Pane in it was, on the desktop or this phone', () => {
    const machine: MachineFeed = {
      key: 'profile-studio',
      name: 'studio-mac',
      snapshot: {
        projects: [{ id: 1, name: 'acme-web', sessions: [
          { id: 'worker', name: 'worker', lastViewedAt: '2026-10-30 09:30:00' },
          { id: 'other', name: 'other', lastViewedAt: '2026-10-30 09:20:00' },
        ] }],
        sessions: [
          { ...session('s-1', 'App and fixes', ['worker', 'other'], '2026-10-30T08:00:00Z'), openedAt: '2026-10-30T08:00:00.000Z' },
          { ...session('s-2', 'Cloud', [], '2026-10-30T08:00:00Z'), openedAt: '2026-10-30T09:00:00.000Z' },
        ],
      },
    };
    const list = buildAllMachinesList([machine], '').recent;
    expect(recentlyOpened(list).map(row => [row.key, row.openedAt])).toEqual([
      ['profile-studio:session:s-1', at('2026-10-30T09:30:00Z')],
      ['profile-studio:pane:worker', at('2026-10-30T09:30:00Z')],
      ['profile-studio:pane:other', at('2026-10-30T09:20:00Z')],
      ['profile-studio:session:s-2', at('2026-10-30T09:00:00Z')],
    ]);
    // Opened since on this phone, before the host's list caught up.
    expect(recentlyOpened(list, { 'profile-studio': { other: at('2026-10-30T09:55:00Z') } }).slice(0, 2).map(row => row.key))
      .toEqual(['profile-studio:session:s-1', 'profile-studio:pane:other']);
  });

  it('lists only what this phone opened on a host that does not report Sessions\' openedAt', () => {
    // Such a host never marked a Session's Panes viewed, so its Panes' last views are days old.
    const olderHost: MachineFeed = {
      key: 'profile-studio',
      name: 'studio-mac',
      snapshot: {
        projects: [{ id: 1, name: 'acme-web', sessions: [
          { id: 'stale', name: 'stale', lastViewedAt: '2026-10-21 09:00:00' },
          { id: 'worker', name: 'worker', lastViewedAt: '2026-10-21 08:00:00' },
          { id: 'chat', name: 'chat', isHidden: true },
        ] }],
        sessions: [{ ...session('s-1', 'App and fixes', ['worker'], '2026-10-30T08:00:00Z'), internalSessionId: 'chat' }],
      },
    };
    const list = buildAllMachinesList([olderHost], '').recent;
    expect(recentlyOpened(list)).toEqual([]);
    expect(recentlyOpened(list, { 'profile-studio': { chat: at('2026-10-30T09:50:00Z'), worker: at('2026-10-30T09:10:00Z') } })
      .map(row => [row.key, row.openedAt])).toEqual([
      ['profile-studio:session:s-1', at('2026-10-30T09:50:00Z')],
      ['profile-studio:pane:worker', at('2026-10-30T09:10:00Z')],
    ]);
  });
});

describe('sinceLabel', () => {
  const now = Date.parse('2026-10-30T10:00:00Z');
  it('says how long ago in a few characters', () => {
    expect(sinceLabel(Date.parse('2026-10-30T09:59:30Z'), now)).toBe('now');
    expect(sinceLabel(Date.parse('2026-10-30T09:51:00Z'), now)).toBe('9 min');
    expect(sinceLabel(Date.parse('2026-10-30T07:00:00Z'), now)).toBe('3 h');
    expect(sinceLabel(Date.parse('2026-10-29T09:00:00Z'), now)).toBe('1 day');
    expect(sinceLabel(Date.parse('2026-10-28T09:00:00Z'), now)).toBe('2 days');
  });
});

describe('feedsAnswered', () => {
  const unread: MachineFeed = { key: 'profile-new', name: 'new-mac', snapshot: undefined };

  it('waits for every machine on All, not the first one to answer', () => {
    expect(feedsAnswered([build, unread])).toEqual({ lists: false, approvals: false });
    expect(feedsAnswered([build, studio])).toEqual({ lists: true, approvals: true });
  });

  it('counts an offline machine with its last-known rows', () => {
    expect(feedsAnswered([build, { ...studio, offlineSince: 1_000, waiting: { lists: true, approvals: true } }])).toEqual({ lists: true, approvals: true });
  });

  it('lets All count once an asleep machine with nothing saved is known to be unreachable', () => {
    expect(feedsAnswered([build, unread])).toEqual({ lists: false, approvals: false });
    expect(feedsAnswered([build, { ...unread, offlineSince: 0 }])).toEqual({ lists: true, approvals: true });
  });

  it('keeps a lone machine that is offline and never seen at dashes, not zeros', () => {
    expect(feedsAnswered([{ ...unread, offlineSince: 0 }])).toEqual({ lists: false, approvals: false });
  });

  it('holds approvals until the phone’s own machine has read them, while its Panes already count', () => {
    const here = { ...studio, waiting: { lists: false, approvals: true } };
    expect(feedsAnswered([here])).toEqual({ lists: true, approvals: false });
  });

  it('counts a machine whose Panes read failed as answered for lists only', () => {
    expect(feedsAnswered([{ ...unread, error: 'Timed out' }])).toEqual({ lists: true, approvals: false });
  });
});
