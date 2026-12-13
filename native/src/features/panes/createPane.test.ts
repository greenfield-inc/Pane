import { describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';

import { withAttempt } from '../newSession/attempt';
import { buildCreatePaneRequest, createFolderPane, defaultBaseBranch, defaultProject, filterBranches, folderNote, paneFromCreateResult, paneTarget, shownProject, suggestPaneName } from './createPane';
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
  const request = { prompt: '', worktreeTemplate: 'fix' };
  const wait = async () => undefined;

  it('waits for the new Pane, not one that was there, then starts its agent', async () => {
    const old = { id: 'old', name: 'fix' };
    const listPanes = vi.fn().mockResolvedValueOnce([old]).mockResolvedValueOnce([old]).mockResolvedValue([old, { id: 'other', name: 'docs' }, { id: 'new', name: 'fix-1' }]);
    const startAgent = vi.fn(async () => undefined);
    await expect(createFolderPane({ request, agent: 'codex', attempt: { id: 'a' }, listPanes, create: async () => undefined, startAgent, wait })).resolves.toEqual({ paneId: 'new' });
    expect(startAgent).toHaveBeenCalledExactlyOnceWith({ paneId: 'new', tool: { agent: 'codex' } });
  });

  it('still opens the Pane when only its agent failed to start', async () => {
    const listPanes = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ id: 'new', name: 'fix' }]);
    const made = createFolderPane({ request, agent: 'codex', attempt: { id: 'a' }, listPanes, create: async () => undefined, startAgent: async () => { throw new Error('Codex is missing'); }, wait });
    await expect(made).resolves.toMatchObject({ paneId: 'new', agentProblem: expect.stringContaining('didn’t start: Codex is missing') });
  });

  it('finds the Pane an unconfirmed first try made, though New suggests another name by then', async () => {
    const attempt = { id: 'a' };
    const create = vi.fn().mockRejectedValueOnce(new RemoteUnconfirmedResultError('may exist')).mockResolvedValue(undefined);
    const listPanes = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('dropped')).mockResolvedValue([{ id: 'new', name: 'fix' }]);
    const run = (asked: typeof request) => createFolderPane({ request: asked, agent: 'codex', attempt, listPanes, create, startAgent: async () => undefined, wait });
    await expect(run(request)).rejects.toThrow('may exist');
    await expect(run({ ...request, worktreeTemplate: 'other' })).resolves.toEqual({ paneId: 'new' });
    expect(create).toHaveBeenLastCalledWith(request);
  });

  it('says to look before starting another agent when its start wasn\'t confirmed', async () => {
    const listPanes = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ id: 'new', name: 'fix' }]);
    const startAgent = () => Promise.reject(new RemoteUnconfirmedResultError('lost'));
    const made = await createFolderPane({ request, agent: 'codex', attempt: { id: 'a' }, listPanes, create: async () => undefined, startAgent, wait });
    expect(made.agentProblem).toContain('Look in the Pane before starting one');
  });

  it('opens a Pane that turned up after New gave up on it, rather than making a second', async () => {
    const draft = {};
    const create = vi.fn(async () => undefined);
    const startAgent = vi.fn(async () => undefined);
    const run = (listPanes: () => Promise<{ id: string; name: string }[]>) => withAttempt(draft, 'mac', attempt => (
      createFolderPane({ request, agent: 'codex', attempt, listPanes, create, startAgent, wait })
    ));
    await expect(run(async () => [])).rejects.toThrow('may still add it');
    await expect(run(() => Promise.reject(new Error('offline')))).rejects.toThrow('nothing new was sent');
    await expect(run(async () => [{ id: 'late', name: 'fix' }])).resolves.toEqual({ paneId: 'late' });
    expect(create).toHaveBeenCalledOnce();
    expect(startAgent).toHaveBeenCalledExactlyOnceWith({ paneId: 'late', tool: { agent: 'codex' } });
  });

  it('says a Pane that never shows has probably failed and why, and lets the next try create it', async () => {
    const draft = {};
    const ids: string[] = [];
    const run = (listPanes: () => Promise<{ id: string; name: string }[]>) => withAttempt(draft, 'mac', attempt => createFolderPane({
      request: { ...request, baseBranch: 'main' }, agent: 'codex', attempt, listPanes, create: async () => { ids.push(attempt.id); }, startAgent: async () => undefined, wait,
    }));
    await expect(run(async () => [])).rejects.toThrow(/probably failed.*stop it switching to main/);
    // Still not there when looked for again, so this is a new create. Then its list can't be read: the Pane may be there.
    let reads = 0;
    const unread = () => (reads++ === 0 ? Promise.resolve([]) : Promise.reject(new Error('offline')));
    await expect(run(unread)).rejects.toThrow('can’t be read to see');
    // So the next try repeats that one.
    await expect(run(async () => [])).rejects.toThrow('probably failed');
    expect(ids).toHaveLength(3);
    expect(ids[1]).not.toBe(ids[0]);
    expect(ids[2]).toBe(ids[1]);
  });
});

describe('the repository New shows', () => {
  const project = (id: number, active: boolean) => ({ id, name: `repo-${id}`, active, sessions: [] }) as unknown as ProjectWithPanes;

  it('stays the one first shown when another is opened on the computer', () => {
    const shown = shownProject([project(1, true), project(2, false)], 'mac', undefined);
    expect(shown?.id).toBe(1);
    const kept = { machineKey: 'mac', id: shown?.id ?? 0 };
    const opened = [project(1, false), project(2, true)];
    expect(shownProject(opened, 'mac', kept)?.id).toBe(1);
    expect(shownProject(opened, 'mini', kept)?.id).toBe(2);
    expect(shownProject([project(2, true)], 'mac', kept)?.id).toBe(2);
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
