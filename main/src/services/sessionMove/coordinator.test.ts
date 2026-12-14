import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_MOVE_TARGET_CHANNELS, type SessionMovePreflight, type SessionMoveProgress } from '../../../../shared/types/sessionMove';
import Database from 'better-sqlite3-multiple-ciphers';
import { ensureFileVersionsSchema, FileVersions } from '../../database/fileVersions';
import { databaseService } from '../database';
import { panelManager } from '../panelManager';
import type { OrchestrationSessionRecord } from '../../../../shared/types/orchestrationSession';
import { PaneCommandRegistry } from '../../daemon/commandRegistry';
import type { AppServices } from '../../ipc/types';
import { MoveCoordinator } from './coordinator';
import { createSnapshot } from './gitSnapshot';
import * as peers from './peer';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';

/**
 * The source side of a move against a real git worktree and the test PANE_DIR, with the move's
 * own steps (`run`) and preflight (`check`) swapped for ones the test controls.
 */

/** The parts of a source job this test reads and sets. */
interface TestJob {
  peer: { name: string; invoke: () => Promise<void> };
  snapshotRefs: { worktree: string; ref: string; previous: string | null }[];
  progress: SessionMoveProgress;
}

let root: string;
let previousPaneDir: string | undefined;
const gitEnv = () => ({ ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv() }).toString().trim();

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-move-source-')));
  previousPaneDir = process.env.PANE_DIR;
  process.env.PANE_DIR = path.join(root, 'pane');
});

afterEach(() => {
  if (previousPaneDir === undefined) delete process.env.PANE_DIR;
  else process.env.PANE_DIR = previousPaneDir;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('MoveCoordinator.start', () => {
  it('two overlapping starts of one Session run one move, so no failed job puts back the Restore ref of the move that runs', async () => {
    const repo = path.join(root, 'repo');
    const worktree = path.join(root, 'worktree');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'work'), 'base');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'worktree', 'add', '-qb', 'feature', worktree);
    fs.writeFileSync(path.join(worktree, 'work'), 'latest uncommitted work');
    const ref = 'refs/pane/move/member';

    const recordFixture = { id: 'session', name: 'Session', internalSessionId: 'owner', associations: [{ paneId: 'member' }] };
    // SAFETY: the coordinator reads only these record fields on the path this test drives.
    const record = recordFixture as OrchestrationSessionRecord;
    const servicesFixture = {
      configManager: { getConfig: () => ({}) },
      orchestrationSessionManager: { get: async () => record },
      sessionManager: { getSession: (id: string) => id === 'member' ? { id, name: 'member', worktreePath: worktree, archived: false } : undefined },
    };
    // SAFETY: the fixture supplies the exact AppServices members start, fail and status read, with their call shapes.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());

    // Both starts wait in preflight together, as two owner clients clicking Move at once do.
    let releasePreflight = () => {};
    const preflight = new Promise<void>(resolve => { releasePreflight = resolve; });
    const launched: TestJob[] = [];
    const snapshotted: Promise<void>[] = [];
    let allSnapshotted = () => {};
    const snapshotsDone = new Promise<void>(resolve => { allSnapshotted = resolve; });
    Object.assign(coordinator, {
      check: async ({ target }: { target: string }): Promise<SessionMovePreflight> => {
        await preflight;
        return { target, ready: true, checks: [], paneCount: 1, tabCount: 0, bytes: 0 };
      },
      tabsOf: () => [],
      // The pack step: each job snapshots in turn. A job the Session no longer runs then fails (its
      // send to the target broke), and start's own failure path cleans it up.
      run: async (job: TestJob) => {
        launched.push(job);
        job.peer = { name: 'B', invoke: async () => undefined };
        const earlier = [...snapshotted];
        const step = (async () => {
          await Promise.all(earlier);
          const snapshot = await createSnapshot(worktree, ref);
          job.snapshotRefs.push({ worktree, ref, previous: snapshot.previous });
        })();
        snapshotted.push(step);
        await step;
        await snapshotsDone;
        const active = await coordinator.status({ sessionId: 'session' });
        if (active?.moveId !== job.progress.moveId) throw new Error('send failed');
      },
    });

    const starts = [coordinator.start({ sessionId: 'session', target: 'B' }), coordinator.start({ sessionId: 'session', target: 'B' })];
    releasePreflight();
    const [first, second] = await Promise.all(starts);
    await Promise.all(snapshotted);
    allSnapshotted();
    // Wait until every job the Session no longer runs has failed and cleaned up.
    await vi.waitFor(async () => {
      const active = (await coordinator.status({ sessionId: 'session' }))?.moveId;
      expect(launched.filter(job => job.progress.moveId !== active).every(job => job.progress.phase === 'failed')).toBe(true);
    });

    // The Restore ref still holds the latest work.
    const remaining = git(repo, 'for-each-ref', '--format=%(objectname)', ref);
    expect(remaining).not.toBe('');
    expect(git(repo, 'show', `${remaining}:work`)).toBe('latest uncommitted work');
    expect(launched).toHaveLength(1);
    expect(second.moveId).toBe(first.moveId);
    expect((await coordinator.status({ sessionId: 'session' }))?.moveId).toBe(first.moveId);
  });
});

describe('the text Pane kept for a moved Session\'s files', () => {
  it.each([['goes to a target that can hold it', ['file-versions'], true], ['stays here when the target is too old, as the check says', [], false]])('%s', async (_name, features, goes) => {
    const db = new Database(':memory:');
    ensureFileVersionsSchema(db);
    const versions = new FileVersions(() => db);
    versions.keep('owner', 'a.txt', { kind: 'theirs', base: 'mine', content: 'theirs' });
    vi.spyOn(databaseService, 'getDb').mockReturnValue(db);
    vi.spyOn(databaseService, 'getSession').mockReturnValue(undefined);
    vi.spyOn(databaseService, 'getSessionPanelLayout').mockReturnValue(null);
    vi.spyOn(panelManager, 'getPanelsForSession').mockReturnValue([]);

    const recordFixture = { id: 'session', name: 'Session', internalSessionId: 'owner', associations: [] };
    // SAFETY: the coordinator reads only these record fields on the path this test drives.
    const record = recordFixture as OrchestrationSessionRecord;
    const servicesFixture = { configManager: { getConfig: () => ({}) }, orchestrationSessionManager: { get: async () => record }, sessionManager: { getSession: () => undefined } };
    // SAFETY: the fixture supplies the exact AppServices members the steps up to the send read, with their call shapes.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());
    const sent: string[] = [];
    vi.spyOn(peers, 'resolvePeer').mockReturnValue({ name: 'B', invoke: async (channel, [request], schema) => {
      const asked = decodeBoundary(request, boundary.object({ path: boundary.optional(boundary.string), last: boundary.optional(boundary.object({ bytes: boundary.number, sha256: boundary.string })) }));
      if (channel === 'runpane:doctor') return decodeBoundary({ daemon: { features: ['session-move', ...features] } }, schema);
      if (channel !== SESSION_MOVE_TARGET_CHANNELS.write) throw new Error('the move ends here');
      if (asked.path) sent.push(asked.path);
      return decodeBoundary({ path: asked.path, ...asked.last }, schema);
    } });
    Object.assign(coordinator, {
      check: async ({ target }: { target: string }): Promise<SessionMovePreflight> => ({ target, ready: true, checks: [], paneCount: 0, tabCount: 0, bytes: 0 }),
    });
    await coordinator.start({ sessionId: 'session', target: 'B' });
    await vi.waitFor(async () => { expect((await coordinator.status({ sessionId: 'session' }))?.phase).toBe('failed'); });
    expect(sent).toContain('manifest.json');
    expect(sent.includes('file-versions/owner.json')).toBe(goes);
    expect(versions.forMove('owner')).toHaveLength(1);
    vi.restoreAllMocks();
    db.close();
  });
});

describe('MoveCoordinator.resume (T-44)', () => {
  const card = (id: string) => ({ item: { id, ui: 'ask', title: `Q-${id}: go?`, state: 'waiting', createdAt: 1, source: { name: 'S', agent: 'Claude', panelId: 'orch' } } });
  const handoff = (moveId: string, ids: string[]) => {
    const dir = path.join(root, 'pane', 'moves-out', moveId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'approvals.json'), JSON.stringify(ids.map(card)));
    return path.join(dir, 'approvals.json');
  };

  it('puts back the cards of a move that never froze, and keeps those of a finished one away', async () => {
    const lost = handoff('move-never-froze', ['1', '2']);
    const done = handoff('move-finished', ['3']);
    const adopted: string[] = [];
    const servicesFixture = {
      configManager: { getConfig: () => ({}) },
      orchestrationSessionManager: { list: async () => ({ sessions: [{ id: 'gone', name: 'Moved away', move: { state: 'moved', machine: 'B', moveId: 'move-finished', at: '' } }] }) },
      notifyService: { adoptMovedApprovals: (approvals: Array<{ item: { id: string } }>) => adopted.push(...approvals.map(approval => approval.item.id)) },
    };
    // SAFETY: the fixture supplies the exact AppServices members resume reads, with their call shapes.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());
    await coordinator.resume();
    expect(adopted).toEqual(['1', '2']);
    expect(fs.existsSync(lost)).toBe(false);
    expect(fs.existsSync(done)).toBe(false);
  });
});

describe('MoveCoordinator: a to-do\'s own Session (T-51, W11)', () => {
  const record = { id: 'todo-sess', name: 'T-28 work', internalSessionId: '__todo__', associations: [], archived: false, todoNumber: 28 };
  const coordinatorFor = (session: Partial<OrchestrationSessionRecord>) => {
    const servicesFixture = {
      // No saved machine: the check must refuse before it looks for the target.
      configManager: { getConfig: () => ({}) },
      orchestrationSessionManager: { get: async () => session },
    };
    // SAFETY: the fixture supplies the exact AppServices members check and start read before they refuse.
    return new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());
  };

  it('the preflight blocks it, naming the to-do, and asks nothing of the target', async () => {
    const preflight = await coordinatorFor(record).check({ sessionId: 'todo-sess', target: 'macbook' });
    expect(preflight.ready).toBe(false);
    expect(preflight.checks).toEqual([expect.objectContaining({ id: 'todo', level: 'block', title: "T-28's Session stays on this machine" })]);
  });

  it('a start is refused with ERR_MOVE_TODO_SESSION and moves nothing', async () => {
    await expect(coordinatorFor(record).start({ sessionId: 'todo-sess', target: 'macbook' })).rejects.toMatchObject({ code: 'ERR_MOVE_TODO_SESSION' });
  });
});
