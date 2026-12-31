import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '../../../shared/validation/boundaryDecoder';
import type { WorkerState } from '../../../shared/types/orchestrationSession';
import type { Project } from '../database/models';
import type { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { PaneError } from '../../../shared/paneError';
import { CommandRunner } from '../utils/commandRunner';
import { sendToWorker, startWorker, type WorkerCommandHost, type WorkerStartRequest } from './runpaneWorkers';

let parent: string;
let repo: Project;
beforeEach(() => {
  parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-workers-test-'));
  // SAFETY: startWorker reads only the repository's id, name and path.
  repo = { id: 1, name: 'shop', path: path.join(parent, 'shop') } as Project;
  fs.mkdirSync(repo.path);
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=Pane Test', '-c', 'user.email=pane-test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init');
});
afterEach(() => fs.rmSync(parent, { recursive: true, force: true }));

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo.path, encoding: 'utf8' }).trim();
}

const say = <Said extends object>(answer: Said) => () => answer;
const BEGUN = { paneId: 'pane-1', panelId: 'tab-1', readiness: { ok: true }, initialInput: { submitted: true, verifiedSubmitted: true } };
const DIED = { paneId: 'pane-1', panelId: 'tab-1', readiness: { ok: false, reason: { code: 'command-exited', message: 'exited' } } };

type Answer = (request: JsonObject) => object;
type Command = 'panels:create' | 'panes:adopt' | 'panes:create' | 'panels:close' | 'panes:archive' | 'panels:resume' | 'panels:submit';

interface Setup {
  state?: WorkerState;
  /** What each daemon command answers; called with its request. */
  answers?: { [command in Command]?: Answer };
  place?: Awaited<ReturnType<WorkerCommandHost['branchPlace']>>;
  /** What `gh` prints for each of its commands; it is not signed in without this. */
  gh?: { prs: object[]; me: string };
  composer?: 'empty' | 'holds';
  /** It has not sent the report its brief asked for. */
  owes?: boolean;
  pausedBy?: 'manual' | 'auto';
  /** The Pane's terminal and chat tabs, as each look finds them. */
  tabs?: string[][];
}

function setup({ state = 'busy', answers = {}, place, gh, composer = 'empty', owes = false, pausedBy, tabs = [[]] }: Setup) {
  const known = new Map<string, Answer>(Object.entries({ 'panels:close': say({ ok: true }), 'panels:screen': say({ text: 'the screen' }), ...answers }));
  const calls: Array<[string, JsonObject]> = [];
  const sessions = {
    paneOverview: vi.fn(async () => ({ panels: [{ panelId: 'tab-1', worker: { state, since: null } }] })),
    get: vi.fn(async () => ({ id: 's-1', associations: [] })),
    associate: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    nameWorker: vi.fn<OrchestrationSessionManager['nameWorker']>(async (_selector, name) => ({ name })),
    dropWorkerName: vi.fn(async () => undefined),
  };
  const real = new CommandRunner({ path: repo.path });
  const commandRunner = {
    wslContext: null,
    execAsync: real.execAsync.bind(real),
    execFile: async (file: string, args: readonly string[], cwd: string) => {
      if (file !== 'gh') return real.execFile(file, args, cwd);
      if (!gh) throw new Error('gh: not signed in');
      return { stdout: args[0] === 'pr' ? JSON.stringify(gh.prs) : gh.me, stderr: '' };
    },
  };
  const deleteArchived = vi.fn();
  // SAFETY: These are the only services startWorker and sendToWorker use.
  const services = {
    orchestrationSessionManager: sessions,
    expectedReportTracker: { expectation: () => owes ? { since: '2026-12-21T10:00:00.000Z' } : undefined },
    sessionManager: { getProjectContextByProjectId: () => ({ commandRunner }) },
    databaseService: { deleteArchivedSessionPermanently: deleteArchived },
  } as never;
  const invoke = async (channel: string, [request]: [JsonObject]) => {
    const command = channel.replace('runpane:', '');
    calls.push([command, request]);
    const answer = known.get(command);
    if (!answer) throw new Error(`Unexpected ${command}`);
    return answer(request);
  };
  const host: WorkerCommandHost = {
    services,
    // SAFETY: This double answers the commands under test with their documented results.
    commands: { invoke } as never,
    branchPlace: async () => place,
    checkProject: async () => undefined,
    checkAccount: async () => undefined,
    agentOf: () => 'claude',
    composerFor: () => composer,
    pausedMark: () => pausedBy && { at: '2026-12-21T10:00:00.000Z', by: pausedBy },
    tabsIn: () => (tabs.length > 1 ? tabs.shift() : tabs[0]) ?? [],
    submitOnlyToAgent: (_panelId, submit) => submit(),
  };
  return { host, sessions, deleteArchived, calls, called: () => calls.map(([command]) => command).filter(command => command !== 'panels:screen') };
}

const request = (extra: Partial<WorkerStartRequest> = {}): WorkerStartRequest => ({
  name: 'search-page', branch: 'search', tool: { command: 'git', title: 'search-page' }, command: 'git', associateSession: 's-1', ...extra,
});

describe('runpane start', () => {
  it('starts on a new branch and names the worker', async () => {
    const { host, sessions, calls } = setup({ gh: { prs: [], me: 'ada' }, answers: { 'panes:create': say({ items: [BEGUN] }) } });
    expect(await startWorker(host, repo, request())).toMatchObject({ ok: true, name: 'search-page', paneId: 'pane-1', panelId: 'tab-1', warnings: [] });
    expect(calls[0]).toMatchObject(['panes:create', { associateSession: 's-1', waitReady: true, waitSetup: true, panes: [{ name: 'search-page', branch: 'search' }] }]);
    expect(sessions.nameWorker).toHaveBeenCalledWith({ sessionId: 's-1' }, 'search-page', 'tab-1');
  });

  it('returns once the worker is past starting, so a send right after it is taken', async () => {
    const { host, sessions } = setup({ answers: { 'panes:create': say({ items: [BEGUN] }) } });
    sessions.paneOverview.mockResolvedValueOnce({ panels: [{ panelId: 'tab-1', worker: { state: 'starting', since: null } }] });
    expect(await startWorker(host, repo, request())).toMatchObject({ ok: true });
    expect(sessions.paneOverview).toHaveBeenCalledTimes(2);
  });

  it('uses what a branch already has: its Pane, its worktree, or the branch alone', async () => {
    git('branch', 'search');
    const answers = { 'panels:create': say(BEGUN), 'panes:adopt': say({ items: [BEGUN] }), 'panes:create': say({ items: [BEGUN] }) };
    const worktreePath = path.join(parent, 'search');

    const pane = setup({ answers, place: { worktreePath, pane: { id: 'pane-1', name: 'Search' } } });
    expect(await startWorker(pane.host, repo, request())).toMatchObject({ ok: true, reused: 'pane', worktreePath });
    expect(pane.called()).toEqual(['panels:create']);
    expect(pane.sessions.associate).toHaveBeenCalledWith({ sessionId: 's-1' }, { paneId: 'pane-1' });

    const worktree = setup({ answers, place: { worktreePath } });
    expect(await startWorker(worktree.host, repo, request())).toMatchObject({ ok: true, reused: 'worktree' });
    expect(worktree.calls[0]).toMatchObject(['panes:adopt', { panes: [{ path: worktreePath, launch: true }] }]);

    const branch = setup({ answers });
    expect(await startWorker(branch.host, repo, request())).toMatchObject({ ok: true, reused: 'branch' });
    expect(branch.calls[0]).toMatchObject(['panes:create', { panes: [{ branch: 'search', existingBranch: true }] }]);
  });

  it('passes on the projects another computer keeps its caller to, however it makes the Pane', async () => {
    const projectLimit = { group: 'Client', projects: [{ key: 'github.com/acme/shop', name: 'shop' }], panes: [] };
    const answers = { 'panes:adopt': say({ items: [BEGUN] }), 'panes:create': say({ items: [BEGUN] }) };
    for (const place of [undefined, { worktreePath: path.join(parent, 'search') }]) {
      const { host, calls } = setup({ answers, place });
      await startWorker(host, repo, request({ projectLimit }));
      expect(calls[0][1]).toMatchObject({ projectLimit });
    }
  });

  it('asks whether the Session\'s group allows a Pane that is already there, before that Pane joins', async () => {
    const { host, sessions, called } = setup({ answers: { 'panels:create': say(BEGUN) }, place: { worktreePath: path.join(parent, 'search'), pane: { id: 'pane-1', name: 'Search' } } });
    const checkProject = vi.fn(async () => { throw new PaneError('PROJECT_NOT_IN_GROUP', 'Not there.', 'Ask.'); });
    await expect(startWorker({ ...host, checkProject }, repo, request())).rejects.toMatchObject({ code: 'PROJECT_NOT_IN_GROUP' });
    expect(checkProject).toHaveBeenCalledWith(request(), repo, 'pane-1');
    expect(sessions.associate).not.toHaveBeenCalled();
    expect(called()).toEqual([]);
  });

  it('says to look, not to start again, while a slow creation goes on', async () => {
    const late = { ok: false, agentTab: 'pending', error: { code: 'ERR_PANE_CREATE_TIMEOUT', message: 'Do not create it again now.' } };
    const slow = setup({ answers: { 'panes:create': say({ items: [late] }) } });
    await expect(startWorker(slow.host, repo, request())).rejects.toMatchObject({ code: 'ERR_WORKER_NOT_STARTED', next: expect.stringMatching(/^Look for it with `runpane panes list --json`.*Do not start it again unless/) });

    const failed = setup({ answers: { 'panes:create': say({ items: [{ ok: false, error: { code: 'ERR_RUNPANE_PANE_CREATE_FAILED', message: 'No Pane was created.' } }] }) } });
    await expect(startWorker(failed.host, repo, request())).rejects.toMatchObject({ next: 'Fix what it says, then start the worker again.' });
  });

  it('makes nothing for a launch command that does not exist', async () => {
    const { host, called } = setup({});
    await expect(startWorker(host, repo, request({ command: 'no-such-agent-xyz --fast' }))).rejects.toMatchObject({ code: 'ERR_WORKER_LAUNCH', message: expect.stringContaining('no-such-agent-xyz was not found') });
    expect(called()).toEqual([]);
  });

  it('makes nothing when the worker\'s account can\'t be used', async () => {
    const { host, sessions, called } = setup({ place: { worktreePath: path.join(parent, 'search'), pane: { id: 'pane-1', name: 'Search' } } });
    host.checkAccount = async () => { throw new PaneError('ACCOUNT_SIGNED_OUT', 'It isn\'t signed in.', 'Sign in.'); };
    await expect(startWorker(host, repo, request())).rejects.toMatchObject({ code: 'ACCOUNT_SIGNED_OUT' });
    expect(called()).toEqual([]);
    expect(sessions.associate).not.toHaveBeenCalled();
  });

  it('refuses a branch with another person\'s PR, but not one of your own or a fork\'s', async () => {
    const pr = (login: string, isCrossRepository = false) => ({ number: 7, url: 'https://example.test/7', isCrossRepository, author: { login } });
    const answers = { 'panes:create': say({ items: [BEGUN] }) };
    const theirs = setup({ answers, gh: { prs: [pr('grace')], me: 'ada' } });
    await expect(startWorker(theirs.host, repo, request())).rejects.toMatchObject({ code: 'ERR_WORKER_BRANCH_NOT_YOURS', message: expect.stringContaining('PR #7, opened by grace') });
    expect(theirs.called()).toEqual([]);
    for (const prs of [[pr('ada')], [pr('grace', true)]]) {
      expect(await startWorker(setup({ answers, gh: { prs, me: 'ada' } }).host, repo, request())).toMatchObject({ ok: true, warnings: [] });
    }
    expect((await startWorker(setup({ answers }).host, repo, request())).warnings).toEqual([expect.stringContaining('not signed in')]);
  });

  it('takes back only what it made when the agent ends at once', async () => {
    const commit = git('rev-parse', 'HEAD');
    const archived = say({ ok: true });
    const fresh = setup({ state: 'exited', answers: {
      'panes:create': () => { git('branch', 'search'); return { items: [{ ...DIED, base: { commit } }] }; }, 'panes:archive': archived,
    } });
    await expect(startWorker(fresh.host, repo, request())).rejects.toMatchObject({ code: 'ERR_WORKER_DIED', message: expect.stringContaining('the screen') });
    expect(git('branch', '--list', 'search')).toBe('');
    expect(fresh.sessions.detach).toHaveBeenCalledWith({ sessionId: 's-1' }, 'pane-1');

    // The branch was there before: its Pane goes, the branch stays.
    git('branch', 'search');
    const branch = setup({ state: 'exited', answers: {
      'panes:create': say({ items: [{ ...DIED, base: { commit } }] }),
      'panes:archive': ({ force }) => force ? { ok: true } : { ok: false, blocked: { code: 'unpushed-commits', message: 'unpushed' } },
    } });
    await expect(startWorker(branch.host, repo, request())).rejects.toMatchObject({ code: 'ERR_WORKER_DIED' });
    expect(git('rev-parse', 'search')).toBe(commit);
    expect(branch.called()).toEqual(['panes:create', 'panels:close', 'panes:archive', 'panes:archive']);

    const place = { worktreePath: path.join(parent, 'search') };
    const worktree = setup({ state: 'exited', place, answers: { 'panes:adopt': say({ items: [DIED] }), 'panes:archive': archived } });
    await expect(startWorker(worktree.host, repo, request())).rejects.toMatchObject({ code: 'ERR_WORKER_DIED' });
    expect(worktree.deleteArchived).toHaveBeenCalledWith('pane-1');
    expect(worktree.sessions.detach).toHaveBeenCalled();

    const pane = setup({ state: 'exited', place: { ...place, pane: { id: 'pane-1', name: 'Search' } }, answers: { 'panels:create': say(DIED)} });
    await expect(startWorker(pane.host, repo, request())).rejects.toMatchObject({ code: 'ERR_WORKER_DIED' });
    expect(pane.called()).toEqual(['panels:create', 'panels:close']);
  });

  it('keeps a Pane that holds work after the agent ended, and says so', async () => {
    const { host, called } = setup({ state: 'exited', answers: {
      'panes:create': say({ items: [DIED] }), 'panes:archive': say({ ok: false, blocked: { code: 'uncommitted-changes', message: 'It has uncommitted changes.' } }),
    } });
    await expect(startWorker(host, repo, request())).rejects.toMatchObject({ code: 'ERR_WORKER_DIED', message: expect.stringContaining('was kept: It has uncommitted changes.') });
    expect(called()).toEqual(['panes:create', 'panels:close', 'panes:archive']);
  });

  it('keeps a Pane another tab is in, and leaves that tab in the Session', async () => {
    const kept = setup({ state: 'exited', answers: { 'panes:create': say({ items: [DIED] }), 'panes:archive': ({ unlessInUse }) => {
      if (unlessInUse) throw new PaneError('ERR_RUNPANE_PANE_IN_USE', 'Its Pane, worktree and branch were kept, as another tab is in the Pane: joiner (panel tab-2).', '');
      return { ok: true };
    } } });
    const died = await startWorker(kept.host, repo, request()).catch((error: PaneError) => error);
    expect(died).toMatchObject({ code: 'ERR_WORKER_DIED', message: expect.stringContaining('were kept, as another tab is in the Pane: joiner'), next: expect.not.stringContaining('archive') });
    expect(kept.sessions.detach).not.toHaveBeenCalled();

    const place = { worktreePath: path.join(parent, 'search'), pane: { id: 'pane-1', name: 'Search' } };
    const joined = (after: string[]) => setup({ state: 'exited', place, tabs: [['old'], after], answers: { 'panels:create': say(DIED) } });
    const alone = joined(['old']);
    await expect(startWorker(alone.host, repo, request())).rejects.toMatchObject({ code: 'ERR_WORKER_DIED' });
    expect(alone.sessions.detach).toHaveBeenCalled();
    const shared = joined(['old', 'tab-2']);
    await expect(startWorker(shared.host, repo, request())).rejects.toMatchObject({ code: 'ERR_WORKER_DIED' });
    expect(shared.sessions.detach).not.toHaveBeenCalled();
  });

  it('says the name a worker has when another start took the one it asked for', async () => {
    const { host, sessions } = setup({ answers: { 'panes:create': say({ items: [BEGUN] }) } });
    const error = { code: 'ERR_WORKER_NAME_TAKEN', message: 'It is running as search-page-2.', next: '' };
    sessions.nameWorker.mockResolvedValue({ name: 'search-page-2', problem: error });
    expect(await startWorker(host, repo, request())).toMatchObject({ ok: false, name: 'search-page-2', panelId: 'tab-1', error });
  });

  it('keeps a worker that waits at a prompt, without calling it started', async () => {
    const waiting = { ...BEGUN, readiness: { ok: false, blocked: { message: 'Trust this folder?' } }, initialInput: { submitted: false, blocked: { message: 'Trust this folder?' } } };
    const { host, called, sessions } = setup({ state: 'waiting', answers: { 'panes:create': say({ items: [waiting] }) } });
    expect(await startWorker(host, repo, request())).toMatchObject({ ok: false, paneId: 'pane-1', error: { code: 'ERR_WORKER_NOT_BEGUN', message: expect.stringContaining('Trust this folder?') } });
    expect(called()).toEqual(['panes:create']);
    expect(sessions.nameWorker).toHaveBeenCalled();
  });
});

describe('runpane send', () => {
  const DELIVERED = { ok: true, verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'transcript' }, messageId: 'M-1' };
  const RESUMED = { ok: true, action: 'resumed', readiness: { ok: true } };
  const send = (options: Setup, expectReply = false) => {
    const made = setup({ ...options, answers: { 'panels:submit': say(DELIVERED), 'panels:resume': say(RESUMED), ...options.answers } });
    return sendToWorker(made.host, 'tab-1', 'pane-1', 'Hello', expectReply).then(result => ({ result, calls: made.calls, called: made.called() }));
  };

  it.each(['idle', 'busy'] as const)('delivers to a worker that is %s, owing no reply', async state => {
    const { result, calls } = await send({ state });
    expect(result).toEqual({ ok: true, delivered: true, restarted: false, delivery: DELIVERED.delivery, messageId: 'M-1' });
    expect(calls).toEqual([['panels:submit', { panelId: 'tab-1', input: 'Hello', expectReport: false, expectReply: false }]]);
  });

  it('expects a report when a reply is asked for, also from a worker that still owes one', async () => {
    expect((await send({ state: 'idle' }, true)).calls[0][1]).toMatchObject({ expectReport: true, expectReply: true });
    expect((await send({ state: 'busy', owes: true }, true)).calls[0][1]).toMatchObject({ expectReport: false, expectReply: true });
  });

  it('restarts an ended agent first, also one that said it was done', async () => {
    const exited = await send({ state: 'exited' });
    expect(exited.result).toMatchObject({ ok: true, restarted: true });
    expect(exited.called).toEqual(['panels:resume', 'panels:submit']);
    expect((await send({ state: 'done', answers: { 'panels:resume': say({ ok: true, action: 'none' }) } })).result).toMatchObject({ ok: true, restarted: false });
    const failed = await send({ state: 'exited', answers: { 'panels:resume': say({ ok: false, action: 'resumed', readiness: { ok: false, reason: { code: 'command-exited', message: 'exited' } } }) } });
    expect(failed.result).toMatchObject({ ok: false, delivered: false, error: { code: 'ERR_WORKER_NOT_RESTARTED' } });
    expect(failed.called).toEqual(['panels:resume']);
  });

  it.each([['waiting', 'ERR_WORKER_WAITING'], ['usage-limit', 'ERR_WORKER_USAGE_LIMIT'], ['starting', 'ERR_WORKER_STARTING'], ['unknown', 'ERR_WORKER_UNKNOWN']] as const)(
    'types nothing into a worker that is %s, and shows its screen', async (state, code) => {
      const { result, called } = await send({ state });
      expect(result).toMatchObject({ ok: false, delivered: false, screen: 'the screen', error: { code } });
      expect(called).toEqual([]);
    });

  it('leaves a worker the person paused stopped, also a done one, and wakes an auto-paused one', async () => {
    for (const state of ['exited', 'done'] as const) {
      const { result, called } = await send({ state, pausedBy: 'manual' });
      expect(result).toMatchObject({ ok: false, delivered: false, error: { code: 'ERR_WORKER_PAUSED', next: expect.stringContaining('runpane panels resume --panel tab-1') } });
      expect(called).toEqual([]);
    }
    expect((await send({ state: 'exited', pausedBy: 'auto' })).result).toMatchObject({ ok: true, restarted: true });
  });

  it('leaves text someone typed alone, and does not call an unseen message delivered', async () => {
    const held = await send({ state: 'idle', composer: 'holds' });
    expect(held.result).toMatchObject({ delivered: false, error: { code: 'ERR_WORKER_INPUT_IN_USE' } });
    expect(held.called).toEqual([]);
    expect((await send({ state: 'idle', answers: { 'panels:submit': say({ ok: true, verifiedSubmitted: false }) } })).result).toMatchObject({ ok: false, delivered: false, error: { code: 'ERR_WORKER_NOT_CONFIRMED' } });
  });
});
