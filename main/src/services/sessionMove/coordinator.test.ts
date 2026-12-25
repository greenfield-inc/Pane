import { execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_MOVE_TARGET_CHANNELS, type SessionMoveMark, type SessionMovePreflight, type SessionMoveProgress } from '../../../../shared/types/sessionMove';
import Database from 'better-sqlite3-multiple-ciphers';
import { ensureFileVersionsSchema, FileVersions } from '../../database/fileVersions';
import { databaseService } from '../database';
import { panelManager } from '../panelManager';
import type { OrchestrationSessionRecord } from '../../../../shared/types/orchestrationSession';
import { normalizeRemoteDaemonConfig } from '../../../../shared/types/remoteDaemon';
import { PaneCommandRegistry } from '../../daemon/commandRegistry';
import type { AppServices } from '../../ipc/types';
import { MoveCoordinator } from './coordinator';
import { createSnapshot } from './gitSnapshot';
import * as peers from './peer';
import { boundary, decodeBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';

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
      orchestrationSessionManager: { get: async () => record, holdTimersForMove: () => undefined },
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
    const servicesFixture = { configManager: { getConfig: () => ({}) }, orchestrationSessionManager: { get: async () => record, holdTimersForMove: () => undefined }, sessionManager: { getSession: () => undefined } };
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

describe('a move of a Session whose trigger stops by itself', () => {
  it('waits until the other computer is updated, so the limit is never dropped', async () => {
    vi.spyOn(databaseService, 'getDb').mockReturnValue(new Database(':memory:'));
    vi.spyOn(FileVersions.prototype, 'countOpen').mockReturnValue(0);
    const recordFixture = { id: 'session', name: 'Session', internalSessionId: 'owner', associations: [], triggers: [{ name: 'supplier-file', limit: 4 }, { name: 'weekly-notes' }] };
    // SAFETY: the check reads only these record fields on the path this test drives.
    const record = recordFixture as OrchestrationSessionRecord;
    const servicesFixture = { configManager: { getConfig: () => ({}) }, orchestrationSessionManager: { get: async () => record }, sessionManager: { getSession: () => undefined } };
    // SAFETY: the fixture supplies the exact AppServices members the check reads, with their call shapes.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());
    Object.assign(coordinator, { manifest: async () => ({ manifest: { panes: [] } }), estimate: async () => 0, heldBackChecks: () => [] });
    let features = ['session-move', 'file-versions'];
    vi.spyOn(peers, 'resolvePeer').mockReturnValue({ name: 'B', invoke: async (channel, _args, schema) => decodeBoundary(channel === 'runpane:doctor' ? { daemon: { features } } : { machine: 'B', checks: [], branchTips: {}, home: '/home' }, schema) });

    const older = await coordinator.check({ sessionId: 'session', target: 'B' });
    expect(older).toMatchObject({ ready: false, checks: [{ id: 'trigger-stops', level: 'block', title: 'Update Pane on B' }] });
    expect(older.checks[0].detail).toContain('“supplier-file”');
    expect(older.checks[0].detail).not.toContain('weekly-notes');
    features = [...features, 'trigger-stops'];
    expect((await coordinator.check({ sessionId: 'session', target: 'B' })).ready).toBe(true);
    vi.restoreAllMocks();
  });
});

describe('a move of a Session with a webhook trigger', () => {
  it('needs a Pane that knows webhooks there, and says the address stays behind', async () => {
    vi.spyOn(databaseService, 'getDb').mockReturnValue(new Database(':memory:'));
    vi.spyOn(FileVersions.prototype, 'countOpen').mockReturnValue(0);
    const recordFixture = { id: 'session', name: 'Session', internalSessionId: 'owner', associations: [], triggers: [{ name: 'CI broke on main', webhook: { from: 'signed', fields: [] } }] };
    // SAFETY: the check reads only these record fields on the path this test drives.
    const record = recordFixture as OrchestrationSessionRecord;
    const servicesFixture = { configManager: { getConfig: () => ({}) }, orchestrationSessionManager: { get: async () => record }, sessionManager: { getSession: () => undefined } };
    // SAFETY: the fixture supplies the exact AppServices members the check reads, with their call shapes.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());
    Object.assign(coordinator, { manifest: async () => ({ manifest: { panes: [] } }), estimate: async () => 0, heldBackChecks: () => [] });
    let features = ['session-move', 'file-versions'];
    vi.spyOn(peers, 'resolvePeer').mockReturnValue({ name: 'B', invoke: async (channel, _args, schema) => decodeBoundary(channel === 'runpane:doctor' ? { daemon: { features } } : { machine: 'B', checks: [], branchTips: {}, home: '/home' }, schema) });

    expect(await coordinator.check({ sessionId: 'session', target: 'B' })).toMatchObject({ ready: false, checks: [{ id: 'trigger-webhooks', level: 'block' }] });
    features = [...features, 'trigger-webhooks'];
    expect(await coordinator.check({ sessionId: 'session', target: 'B' })).toMatchObject({ ready: true, checks: [{ id: 'trigger-webhooks', level: 'warning', detail: expect.stringContaining('needs a new address') }] });
    vi.restoreAllMocks();
  });
});

describe('a move to a linked computer', () => {
  it('whose connection drops halfway through sending leaves the Session whole here: not frozen, its uncommitted work and refs as they were', async () => {
    const worktree = path.join(root, 'repo');
    fs.mkdirSync(worktree);
    git(worktree, 'init', '-q');
    fs.writeFileSync(path.join(worktree, 'work'), 'base');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-qm', 'base');
    fs.writeFileSync(path.join(worktree, 'work'), 'uncommitted');
    const before = [git(worktree, 'status', '--porcelain'), git(worktree, 'for-each-ref')];

    // The computer's Pane takes the first file, then the connection goes away.
    const channels: string[] = [];
    let dropped = false;
    const server = http.createServer((request, response) => {
      let text = '';
      request.on('data', chunk => { text += chunk; });
      request.on('end', () => {
        const { channel, args } = decodeBoundary(JSON.parse(text), boundary.object({ channel: boundary.string, args: boundary.array(boundary.jsonObject) }));
        channels.push(channel);
        if (dropped) { request.socket.destroy(); return; }
        const reply = channel === 'runpane:doctor' ? { daemon: { features: ['session-move', 'session-move-linked'] } } : { path: args[0].path, ...decodeBoundary(args[0].last, boundary.jsonObject) };
        dropped = channel === SESSION_MOVE_TARGET_CHANNELS.write;
        response.end(JSON.stringify({ ok: true, result: reply }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    // SAFETY: a TCP server that is listening reports an AddressInfo.
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const remoteDaemon = normalizeRemoteDaemonConfig({ client: { mode: 'local', computers: [{ id: 'studio', label: 'Studio', routes: [{ id: 'relay:x', kind: 'relay', source: 'link', baseUrl, token: 'link-token', relay: { computerId: 'studiorelayid', fingerprint: 'key' } }] }] } });

    vi.spyOn(databaseService, 'getSession').mockReturnValue(undefined);
    vi.spyOn(databaseService, 'getSessionPanelLayout').mockReturnValue(null);
    vi.spyOn(panelManager, 'getPanelsForSession').mockReturnValue([]);
    const folder = path.join(root, 'pane', 'sessions', 'session');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'notes.md'), 'notes');
    const marks: Array<SessionMoveMark | undefined> = [];
    const held: boolean[] = [];
    const servicesFixture = {
      configManager: { getConfig: () => ({ remoteDaemon }) },
      orchestrationSessionManager: {
        get: async () => ({ id: 'session', name: 'Session', internalSessionId: 'owner', associations: [{ paneId: 'member' }] }),
        holdTimersForMove: (_id: string, hold: boolean) => held.push(hold),
        setMoveMark: async (_id: string, mark: SessionMoveMark | undefined) => { marks.push(mark); },
      },
      sessionManager: { getSession: (id: string) => id === 'member' ? { id, name: 'member', worktreePath: worktree, archived: false } : undefined },
    };
    // SAFETY: the fixture supplies the exact AppServices members the steps up to the send read, with their call shapes.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());
    Object.assign(coordinator, {
      check: async ({ target }: { target: string }): Promise<SessionMovePreflight> => ({ target, ready: true, checks: [], paneCount: 1, tabCount: 0, bytes: 0 }),
    });
    try {
      await coordinator.start({ sessionId: 'session', target: 'Studio', computerId: 'studio' });
      await vi.waitFor(async () => { expect((await coordinator.status({ sessionId: 'session' }))?.phase).toBe('failed'); }, { timeout: 10_000 });
    } finally {
      server.close();
      vi.restoreAllMocks();
    }
    const failed = await coordinator.status({ sessionId: 'session' });
    expect(channels.filter(channel => channel === SESSION_MOVE_TARGET_CHANNELS.write).length).toBeGreaterThan(1);
    expect(failed).toMatchObject({ frozen: false, error: { message: expect.stringContaining('The Session is running here again, unchanged.') } });
    expect(marks).toEqual([]);
    expect(held.at(-1)).toBe(false);
    expect([git(worktree, 'status', '--porcelain'), git(worktree, 'for-each-ref')]).toEqual(before);
    expect(fs.readFileSync(path.join(worktree, 'work'), 'utf8')).toBe('uncommitted');
    expect(fs.readFileSync(path.join(folder, 'notes.md'), 'utf8')).toBe('notes');
  });

  it('on an older Pane asks to update it before anything else', async () => {
    const invoke = vi.fn(async (_channel: string, _args: JsonValue[], schema: Parameters<peers.MovePeer['invoke']>[2]) => decodeBoundary({ daemon: { features: ['session-move'] } }, schema));
    // SAFETY: the peer answers only the doctor call this path makes.
    vi.spyOn(peers, 'resolvePeer').mockReturnValue({ name: 'Studio', invoke } as peers.MovePeer);
    const servicesFixture = { configManager: { getConfig: () => ({}) }, orchestrationSessionManager: { get: async () => ({ id: 'session', name: 'Session', internalSessionId: 'owner', associations: [] }) } };
    // SAFETY: the fixture supplies the exact AppServices members check reads before the target's version.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());
    const result = await coordinator.check({ sessionId: 'session', target: 'Studio', computerId: 'studio' });
    expect(result).toMatchObject({ ready: false, checks: [{ id: 'version', title: 'Update Pane on Studio' }] });
    expect(invoke).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('interrupted by a restart after the freeze asks the same computer again', async () => {
    const resolved = vi.spyOn(peers, 'resolvePeer').mockReturnValue({ name: 'Studio', invoke: async () => { throw new Error('offline'); } });
    vi.spyOn(panelManager, 'getPanelsForSession').mockReturnValue([]);
    const record = { id: 'session', name: 'Session', internalSessionId: 'owner', associations: [], move: { state: 'moving', machine: 'Studio', computerId: 'studio', moveId: 'move-0001', at: '' } };
    const servicesFixture = { configManager: { getConfig: () => ({}) }, orchestrationSessionManager: { get: async () => record } };
    // SAFETY: the fixture supplies the exact AppServices members recovery reads.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());
    expect(await coordinator.status({ sessionId: 'session' })).toMatchObject({ phase: 'confirming', frozen: true });
    expect(resolved).toHaveBeenCalledWith('Studio', expect.anything(), 'studio');
    // Ends the move: it would go on asking the offline computer into the next file, whose fake timers it would never let finish.
    coordinator['jobs'].clear();
    vi.restoreAllMocks();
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

describe('MoveCoordinator: a to-do\'s former Session', () => {
  it('moves like any other: its check goes on to look for the target', async () => {
    const record = { id: 'todo-sess', name: 'T-28 work', internalSessionId: '__todo__', associations: [], archived: false, todoNumber: 28 };
    const servicesFixture = {
      // No saved machine, so the first check past the Session's own can't reach the target.
      configManager: { getConfig: () => ({}) },
      orchestrationSessionManager: { get: async () => record, holdTimersForMove: () => undefined },
    };
    // SAFETY: the fixture supplies the exact AppServices members check reads before it needs the target.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, new PaneCommandRegistry());
    expect((await coordinator.check({ sessionId: 'todo-sess', target: 'macbook' })).checks).toEqual([expect.objectContaining({ id: 'reach' })]);
  });
});
