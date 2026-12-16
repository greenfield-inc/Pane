import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';

import { withAttempt } from '../newSession/attempt';
import { buildCreatePaneRequest, createFolderPane, defaultBaseBranch, defaultProject, filterBranches, folderNote, keepShown, paneFromCreateResult, paneTarget, shownProject, suggestPaneName } from './createPane';
import type { ProjectWithPanes } from './paneList';

const branches = [
  { name: 'main', isCurrent: true, hasWorktree: true, isRemote: false },
  { name: 'feature/login', isCurrent: false, hasWorktree: false, isRemote: false },
  { name: 'origin/main', isCurrent: false, hasWorktree: false, isRemote: true },
  { name: 'origin/feature/login', isCurrent: false, hasWorktree: false, isRemote: true },
];

describe('defaultBaseBranch', () => {
  it('prefers the remote main branch, then the checked-out branch', () => {
    expect(defaultBaseBranch(branches)).toBe('origin/main');
    expect(defaultBaseBranch(branches.filter(branch => !branch.isRemote))).toBe('main');
    expect(defaultBaseBranch([])).toBeUndefined();
  });
});

describe('filterBranches', () => {
  it('lists remote branches first and filters by name', () => {
    expect(filterBranches(branches, '').map(branch => branch.name)).toEqual(['origin/main', 'origin/feature/login', 'main', 'feature/login']);
    expect(filterBranches(branches, 'LOGIN').map(branch => branch.name)).toEqual(['origin/feature/login', 'feature/login']);
  });
});

describe('suggestPaneName', () => {
  it('names the pane after the branch, avoiding names already taken', () => {
    expect(suggestPaneName('origin/fix-crash', [], branches)).toBe('fix-crash');
    expect(suggestPaneName('origin/fix-crash', ['fix-crash'], branches)).toBe('fix-crash-1');
    // `main` is checked out in the repo itself, so a worktree can't reuse it.
    expect(suggestPaneName('origin/main', [], branches)).toBe('main-1');
  });
});

describe('buildCreatePaneRequest', () => {
  it('asks the host for one pane running the chosen agent on the chosen base branch, pinned if asked', () => {
    expect(buildCreatePaneRequest({ projectId: 3, name: '  fix: login?  ', baseBranch: 'origin/main', agent: 'codex', pinned: true })).toEqual({
      kind: 'panes',
      request: {
        repo: { id: 3 },
        panes: [{ name: 'fix login', baseBranch: 'origin/main', pinned: true, tool: { agent: 'codex' } }],
      },
    });
  });

  it('explains what is missing instead of building a request', () => {
    expect(buildCreatePaneRequest({ projectId: 3, name: ' ?? ', baseBranch: 'main', agent: 'claude', pinned: false })).toEqual({ error: 'Give the pane a name.' });
    expect(buildCreatePaneRequest({ projectId: undefined, name: 'x', baseBranch: 'main', agent: 'claude', pinned: false })).toEqual({ error: 'Choose a repository.' });
    expect(buildCreatePaneRequest({ projectId: 3, name: 'x', baseBranch: undefined, agent: 'claude', pinned: false })).toEqual({ error: 'Choose a base branch.' });
  });
});

describe('paneFromCreateResult', () => {
  it('returns the new pane, or the host’s reason it could not be created', () => {
    expect(paneFromCreateResult({
      ok: true,
      repo: { id: 3, name: 'doozy', path: '/r', active: false, sessionCount: 1 },
      items: [{ ok: true, index: 0, name: 'x', pinned: false, paneId: 'pane-1', panelId: 'panel-1' }],
    })).toEqual({ paneId: 'pane-1' });

    expect(() => paneFromCreateResult({
      ok: false,
      repo: { id: 3, name: 'doozy', path: '/r', active: false, sessionCount: 0 },
      items: [{ ok: false, index: 0, error: { message: "Branch 'x' already has a worktree" } }],
    })).toThrow("Branch 'x' already has a worktree");
  });

  it('opens the Pane that was made when others failed, and says so', () => {
    expect(paneFromCreateResult({
      ok: false,
      repo: { id: 3, name: 'doozy', path: '/r', active: false, sessionCount: 1 },
      items: [{ ok: false, index: 0, error: { message: 'No space left' } }, { ok: true, index: 1, name: 'x-2', pinned: false, paneId: 'pane-2' }],
    })).toEqual({ paneId: 'pane-2', missed: '1 of 2 Panes were created. The rest failed: No space left' });
  });
});

describe('defaultProject', () => {
  it('starts on the repository open on the desktop, else the first one', () => {
    const projects: ProjectWithPanes[] = [{ id: 1, name: 'pane' }, { id: 2, name: 'doozy', active: true }];
    expect(defaultProject(projects)?.id).toBe(2);
    expect(defaultProject([{ id: 1, name: 'pane' }, { id: 2, name: 'doozy' }])?.id).toBe(1);
    expect(defaultProject([])).toBeUndefined();
  });
});

describe('several Panes, a Session, and no worktree', () => {
  const draft = { projectId: 3, name: 'fix', baseBranch: 'origin/main', agent: 'claude' as const, pinned: true };

  it('numbers several Panes, past the names already taken', () => {
    const made = buildCreatePaneRequest({ ...draft, count: 3, existingNames: ['fix', 'fix-2'] });
    expect(made).toMatchObject({ kind: 'panes', request: { panes: [{ name: 'fix-1' }, { name: 'fix-3' }, { name: 'fix-4' }] } });
  });

  it('joins a Session instead of the pinned section', () => {
    expect(buildCreatePaneRequest({ ...draft, sessionId: 's1' })).toMatchObject({ request: { associateSession: 's1', panes: [{ pinned: false }] } });
    expect(buildCreatePaneRequest(draft)).not.toHaveProperty('request.associateSession');
  });

  it('makes one Pane in the repository folder without a worktree, whatever the count', () => {
    expect(buildCreatePaneRequest({ ...draft, worktree: false, count: 4 })).toMatchObject({
      kind: 'folder', agent: 'claude', request: { isMainRepo: true, count: 1, worktreeTemplate: 'fix', projectId: 3, startPinned: true },
    });
  });
});

describe('createFolderPane', () => {
  type Listed = { id: string; name: string }[];
  const request = { prompt: '', worktreeTemplate: 'fix', baseBranch: 'main' };
  const startAgent = vi.fn(async () => undefined);
  beforeEach(() => {
    vi.useFakeTimers();
    startAgent.mockClear();
  });
  afterEach(() => { vi.useRealTimers(); });

  /** Runs it to its end, however long it waits. */
  const settled = async <T>(work: Promise<T>): Promise<T> => {
    work.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(600_000);
    return work;
  };
  /** Taps Create on one form, each time with the computer's list as `listPanes` gives it. */
  const form = (create: () => Promise<unknown> = async () => undefined) => {
    const draft = {};
    const ids: string[] = [];
    const tap = (listPanes: () => Promise<Listed>) => settled(withAttempt(draft, 'mac', attempt => (
      createFolderPane({ request, agent: 'codex', attempt, listPanes, create: () => { ids.push(attempt.id); return create(); }, startAgent })
    )));
    return { tap, ids };
  };
  const unread = () => Promise.reject(new Error('offline'));

  it('waits for the new Pane, not one that was there, then starts its agent', async () => {
    const old = { id: 'old', name: 'fix' };
    const listPanes = vi.fn().mockResolvedValueOnce([old]).mockResolvedValueOnce([old]).mockResolvedValue([old, { id: 'other', name: 'docs' }, { id: 'new', name: 'fix 1' }]);
    await expect(form().tap(listPanes)).resolves.toEqual({ paneId: 'new' });
    expect(startAgent).toHaveBeenCalledExactlyOnceWith({ paneId: 'new', tool: { agent: 'codex' } });
  });

  it('never opens another Pane whose name only starts the same', async () => {
    const theirs = ['fix-the-docs', 'fix the docs', 'fix 2 docs', 'fix-1b', 'fixes'].map(name => ({ id: name, name }));
    const listPanes = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(theirs).mockResolvedValue([...theirs, { id: 'mine', name: 'fix' }]);
    await expect(form().tap(listPanes)).resolves.toEqual({ paneId: 'mine' });
  });

  it('still opens the Pane when only its agent failed to start', async () => {
    startAgent.mockRejectedValueOnce(new Error('Codex is missing'));
    const listPanes = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ id: 'new', name: 'fix' }]);
    await expect(form().tap(listPanes)).resolves.toMatchObject({ paneId: 'new', agentProblem: expect.stringContaining('didn’t start: Codex is missing') });
  });

  it('says to look before starting another agent when its start wasn\'t confirmed', async () => {
    startAgent.mockRejectedValueOnce(new RemoteUnconfirmedResultError('lost'));
    const listPanes = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ id: 'new', name: 'fix' }]);
    expect((await form().tap(listPanes)).agentProblem).toContain('Look in the Pane before starting one');
  });

  it('opens the Pane a create made though its answer was lost, rather than sending another', async () => {
    const { tap, ids } = form(() => Promise.reject(new RemoteUnconfirmedResultError('may exist')));
    await expect(tap(async () => [])).rejects.toThrow('may exist');
    await expect(tap(async () => [{ id: 'made', name: 'fix' }])).resolves.toEqual({ paneId: 'made' });
    expect(ids).toHaveLength(1);
    expect(startAgent).toHaveBeenCalledOnce();
  });

  it('repeats a create whose answer was lost under its own id, for the first name, when its Pane isn\'t there', async () => {
    const draft = {};
    const create = vi.fn().mockRejectedValueOnce(new RemoteUnconfirmedResultError('may exist')).mockResolvedValue(undefined);
    const ids: string[] = [];
    const tap = (listPanes: () => Promise<Listed>, worktreeTemplate: string) => settled(withAttempt(draft, 'mac', attempt => {
      ids.push(attempt.id);
      return createFolderPane({ request: { ...request, worktreeTemplate }, agent: 'codex', attempt, listPanes, create, startAgent });
    }));
    await expect(tap(async () => [], 'fix')).rejects.toThrow('may exist');
    const listPanes = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ id: 'new', name: 'fix' }]);
    await expect(tap(listPanes, 'other')).resolves.toEqual({ paneId: 'new' });
    expect(create).toHaveBeenLastCalledWith(request);
    expect(ids[1]).toBe(ids[0]);
  });

  it('opens a Pane that turned up after New gave up on it, whichever way the wait ended', async () => {
    // Its list was read to the end, or not at the end.
    for (const lastReads of [async () => [], unread]) {
      const { tap, ids } = form();
      const from = Date.now();
      await expect(tap(() => (Date.now() - from < 25_000 ? Promise.resolve([]) : lastReads()))).rejects.toBeInstanceOf(RemoteUnconfirmedResultError);
      await expect(tap(unread)).rejects.toThrow('nothing new was sent');
      await expect(tap(async () => [{ id: 'late', name: 'fix' }])).resolves.toEqual({ paneId: 'late' });
      expect(ids).toHaveLength(1);
    }
    expect(startAgent).toHaveBeenCalledTimes(2);
  });

  it('says a Pane that never shows has probably failed and why, and creates again only when it still isn\'t there', async () => {
    const { tap, ids } = form();
    await expect(tap(async () => [])).rejects.toThrow(/probably failed.*stop it switching to main.*may still add it/);
    await expect(tap(async () => [])).rejects.toThrow('probably failed');
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
  });

  it('stops waiting after 30 seconds, however long each read takes, and says when only the wait is left', async () => {
    const reads: (() => Promise<Listed>)[] = [
      () => new Promise((_, refuse) => { setTimeout(() => refuse(new Error('timeout')), 15_000); }),
      () => new Promise(() => undefined),
    ];
    for (const slow of reads) {
      const listPanes = vi.fn(slow).mockResolvedValueOnce([]);
      let taken = 0;
      let ended = 0;
      const from = Date.now();
      await settled(createFolderPane({
        request, agent: 'codex', attempt: { id: 'a' }, listPanes, startAgent,
        create: () => new Promise(resolve => { setTimeout(resolve, 5_000); }), onTaken: () => { taken = Date.now() - from; },
      }).catch(() => { ended = Date.now() - from; }));
      expect(taken).toBe(5_000);
      expect(ended).toBeGreaterThanOrEqual(35_000);
      expect(ended).toBeLessThan(36_000);
    }
  });

  it('sends nothing when the list before a create doesn\'t come', async () => {
    const { tap, ids } = form();
    await expect(tap(() => new Promise(() => undefined))).rejects.toThrow('nothing was sent');
    expect(ids).toHaveLength(0);
  });
});

describe('the repository New shows', () => {
  const project = (id: number, active: boolean) => ({ id, name: `repo-${id}`, active, sessions: [] }) as unknown as ProjectWithPanes;

  it('stays the one first shown when another is opened on the computer', () => {
    const shown = keepShown({}, 'mac', shownProject([project(1, true), project(2, false)], undefined)?.id ?? 0);
    expect(shownProject([project(1, false), project(2, true)], shown.mac)?.id).toBe(1);
    expect(shownProject([project(2, true)], shown.mac)?.id).toBe(2);
  });

  it('is still the one picked after a look at another computer', () => {
    const mac = [project(1, true), project(2, false)];
    let shown = keepShown({}, 'mac', 2);
    shown = keepShown(shown, 'mini', shownProject([project(7, true)], shown.mini)?.id ?? 0);
    expect(shownProject(mac, shown.mac)?.id).toBe(2);
    expect(keepShown(shown, 'mac', 2)).toBe(shown);
  });

  it('never repeats an unconfirmed create for another repository or branch', async () => {
    const draft = {};
    const idFor = async (target: string) => {
      let id = '';
      await withAttempt(draft, target, attempt => { id = attempt.id; return Promise.reject(new RemoteUnconfirmedResultError('may exist')); }).catch(() => undefined);
      return id;
    };
    const first = await idFor(paneTarget('mac', 1, 'origin/main'));
    expect(await idFor(paneTarget('mac', 2, 'origin/main'))).not.toBe(first);
    expect(await idFor(paneTarget('mac', 1, 'origin/next'))).not.toBe(first);
    expect(await idFor(paneTarget('mac', 1, 'origin/main'))).toBe(first);
  });
});

describe('folderNote', () => {
  it('says which branch a Pane without a worktree switches the project folder to', () => {
    const onLogin = branches.map(branch => ({ ...branch, isCurrent: branch.name === 'feature/login' }));
    expect(folderNote('shop', 'origin/main', onLogin)).toBe('No worktree: runs in shop’s own folder and switches it from feature/login to main.');
    expect(folderNote('shop', 'origin/main', branches)).toBe('No worktree: runs in shop’s own folder, on main.');
    expect(folderNote('shop', 'feature/login', branches)).toContain('from main to feature/login');
  });
});
