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
import { terminalPanelManager } from '../terminalPanelManager';
import { panelManager as terminalPanelStore } from '../../test/setup';
import type { OrchestrationSessionRecord } from '../../../../shared/types/orchestrationSession';
import { pausedMarkOf, type TerminalPausedMark, type ToolPanel } from '../../../../shared/types/panels';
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
    Object.assign(coordinator, { manifest: async () => ({ manifest: { panes: [] } }), estimate: async () => ({ bytes: 0, missing: [] }), heldBackChecks: () => [] });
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

describe('a move to a linked computer', { timeout: 30_000 }, () => {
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
      // A Pane running on this computer probes each new local port (listeningPorts.ts). Only the move's calls count.
      if (request.method === 'HEAD') { response.end(); return; }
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
      await vi.waitFor(async () => { expect((await coordinator.status({ sessionId: 'session' }))?.phase).toBe('failed'); }, { timeout: 20_000 });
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

interface MovedSession {
  id: string;
  name: string;
  internalSessionId: string;
  associations: Array<{ paneId: string }>;
  move?: SessionMoveMark;
}

describe('what a move leaves on this machine', { timeout: 30_000 }, () => {
  let repo: string;
  let panes: Map<string, { id: string; name: string; worktreePath: string; archived: boolean }>;
  let panels: Map<string, ToolPanel>;
  let record: MovedSession;
  let archived: string[];
  /** What the Session's activity says. */
  let activity: string[];
  let ownership: 'pane' | 'external';
  /** Why archiving a Pane is refused, when it is. */
  let refusal: string | undefined;
  /** What the target was asked, in order. */
  let asked: string[];
  /** What happens here or there while the target handles a call. */
  let during: Partial<Record<string, () => void | Promise<void>>>;

  const openPane = (id: string) => {
    const worktreePath = path.join(root, id);
    git(repo, 'worktree', 'add', '-q', '-b', id, worktreePath);
    panes.set(id, { id, name: id, worktreePath, archived: false });
    record.associations.push({ paneId: id });
    return worktreePath;
  };
  const openTab = (id: string, sessionId: string) => {
    panels.set(id, { id, sessionId, type: 'terminal', title: id, state: { isActive: false, customState: {} }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });
  };
  const heldTabs = () => [...panels.values()].filter(panel => pausedMarkOf(panel)?.by === 'move').map(panel => panel.id).sort();
  const outbox = () => fs.readdirSync(path.join(root, 'pane', 'moves-out'));

  /** Pane as it runs here: a new one on the same data is Pane after a restart. */
  const startPane = (archive: (paneId: string) => Promise<JsonValue> = async paneId => {
    if (refusal) return { success: false, error: refusal };
    archived.push(paneId);
    // Archiving removes a worktree Pane made and leaves an adopted one.
    if (ownership === 'pane') git(repo, 'worktree', 'remove', '--force', panes.get(paneId)?.worktreePath ?? '');
    return { success: true };
  }) => {
    const servicesFixture = {
      configManager: { getConfig: () => ({}) },
      orchestrationSessionManager: {
        get: async () => record, list: async () => ({ sessions: [record] }), holdTimersForMove: () => undefined,
        setMoveMark: async (_id: string, mark: SessionMoveMark | undefined, message?: string) => { record.move = mark; if (message) activity.push(message); },
      },
      sessionManager: { getSession: (id: string) => panes.get(id) },
    };
    const registry = new PaneCommandRegistry();
    registry.register('sessions:delete', archive);
    // SAFETY: the fixture supplies the exact AppServices members a whole move reads, with their call shapes.
    const coordinator = new MoveCoordinator(servicesFixture as AppServices, registry);
    // The target's checks aren't under test.
    Object.assign(coordinator, { check: async ({ target }: { target: string }): Promise<SessionMovePreflight> => ({ target, ready: true, checks: [], paneCount: 1, tabCount: 1, bytes: 0 }) });
    return coordinator;
  };
  const move = async () => {
    const coordinator = startPane();
    await coordinator.start({ sessionId: 'session', target: 'studio' });
    await vi.waitFor(async () => { expect((await coordinator.status({ sessionId: 'session' }))?.phase).toBe('done'); }, { timeout: 20_000 });
    return (await coordinator.status({ sessionId: 'session' }))?.summary;
  };

  beforeEach(() => {
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(repo, '.gitignore'), '.env\n');
    fs.writeFileSync(path.join(repo, 'work'), 'base');
    fs.writeFileSync(path.join(repo, 'settings.yml'), 'shared');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    panes = new Map();
    panels = new Map();
    archived = [];
    activity = [];
    asked = [];
    during = {};
    ownership = 'pane';
    refusal = undefined;
    record = { id: 'session', name: 'Session', internalSessionId: 'owner', associations: [] };
    const worktree = openPane('api');
    openTab('agent', 'api');
    fs.writeFileSync(path.join(worktree, 'work'), 'packed');
    fs.writeFileSync(path.join(worktree, '.env'), 'KEY=mine');

    vi.spyOn(databaseService, 'getSession').mockImplementation(id => {
      const pane = panes.get(id);
      const row = pane && { id, name: pane.name, worktree_path: pane.worktreePath, worktree_name: id, project_id: 1, is_main_repo: false, worktree_ownership: ownership };
      // SAFETY: the move reads only these columns of a Pane's row.
      return row as ReturnType<typeof databaseService.getSession>;
    });
    // SAFETY: the move reads only a project's path.
    vi.spyOn(databaseService, 'getProject').mockReturnValue({ id: 1, path: repo } as ReturnType<typeof databaseService.getProject>);
    vi.spyOn(databaseService, 'getProjectEnvVars').mockReturnValue([]);
    vi.spyOn(databaseService, 'getSessionPanelLayout').mockReturnValue(null);
    vi.spyOn(databaseService, 'getPanelBuffers').mockReturnValue(null);
    vi.spyOn(panelManager, 'getPanelsForSession').mockImplementation(id => [...panels.values()].filter(panel => panel.sessionId === id));
    vi.spyOn(panelManager, 'getPanel').mockImplementation(id => panels.get(id));
    vi.spyOn(panelManager, 'emitPanelEvent').mockResolvedValue(undefined);
    // The terminal manager reads its panels from the test setup's stand-in, so both serve the same ones.
    vi.spyOn(terminalPanelStore, 'getPanel').mockImplementation((id: string) => panels.get(id));
    vi.spyOn(terminalPanelStore, 'commitPaused').mockImplementation(async (id: string, paused: TerminalPausedMark | undefined) => {
      const panel = panels.get(id);
      if (panel) panels.set(id, { ...panel, state: { ...panel.state, customState: { ...panel.state.customState, paused } } });
    });
    vi.spyOn(terminalPanelManager, 'isTerminalInitialized').mockReturnValue(true);
    vi.spyOn(terminalPanelManager, 'isAgentMidTurn').mockResolvedValue(false);
    vi.spyOn(peers, 'resolvePeer').mockReturnValue({ name: 'studio', invoke: async (channel, [request], schema) => {
      asked.push(channel);
      await during[channel]?.();
      if (channel === 'runpane:doctor') return decodeBoundary({ daemon: { features: ['session-move'] } }, schema);
      if (channel === SESSION_MOVE_TARGET_CHANNELS.write) {
        const file = decodeBoundary(request, boundary.object({ path: boundary.string, last: boundary.optional(boundary.jsonObject) }));
        return decodeBoundary({ path: file.path, ...file.last }, schema);
      }
      const stage = asked.includes(SESSION_MOVE_TARGET_CHANNELS.start) ? 'started' : 'built';
      return decodeBoundary({ moveId: 'm', stage, panesDone: 1, panesTotal: 1 }, schema);
    } });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    ['', () => undefined],
    [', also when git is set to hide untracked files', () => git(repo, 'config', 'status.showUntrackedFiles', 'no')],
  ])('archives a Pane that is still what the move packed, with its ignored files set aside first%s', async (_name, configure) => {
    configure();
    expect((await move())?.stayedHere).toEqual([]);
    expect(archived).toEqual(['api']);
    expect(fs.readFileSync(path.join(repo, '.git', 'pane-moved', 'api', '.env'), 'utf8')).toBe('KEY=mine');
  });

  it.each([
    ['a file was saved after the pack', () => fs.writeFileSync(path.join(root, 'api', 'work'), 'saved later'), 'files in it changed after the move packed them, and studio doesn\'t have those changes', 'saved later'],
    ['Pane can\'t compare it with the pack', () => { git(repo, 'update-ref', '-d', 'refs/pane/move/api'); }, 'Pane couldn\'t check whether its files changed', 'packed'],
    ['archiving it is refused', () => { refusal = 'It has git submodules.'; }, 'Pane couldn\'t archive it (It has git submodules.)', 'packed'],
    ['a tab was opened in it after the pack', () => openTab('late', 'api'), 'a tab was opened in it after the move packed it', 'packed'],
    ['a worktree in an ignored folder of it has commits on no branch', () => {
      fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), '.claude/\n');
      const inside = path.join(root, 'api', '.claude', 'worktrees', 'agent');
      git(repo, 'worktree', 'add', '-q', '--detach', inside);
      git(inside, 'commit', '-q', '--allow-empty', '-m', 'only here');
    }, 'archiving it would lose work. Another git worktree inside it, .claude/worktrees/agent, is deleted with it. Its latest commits are on no branch', 'packed'],
  ])('keeps a Pane\'s folder, ignored files included, when %s', async (_name, meanwhile, reason, work) => {
    during[SESSION_MOVE_TARGET_CHANNELS.build] = meanwhile;
    expect((await move())?.stayedHere).toEqual([expect.stringContaining(reason)]);
    expect(archived).toEqual([]);
    expect(fs.readFileSync(path.join(root, 'api', 'work'), 'utf8')).toBe(work);
    expect(fs.readFileSync(path.join(root, 'api', '.env'), 'utf8')).toBe('KEY=mine');
  });

  it('leaves a Pane opened after the pack running, and names it', async () => {
    during[SESSION_MOVE_TARGET_CHANNELS.build] = () => { openPane('late'); openTab('late-agent', 'late'); };
    expect((await move())?.stayedHere).toEqual([expect.stringContaining('Pane “late” was opened after the move packed the Session')]);
    expect(archived).toEqual(['api']);
    expect(heldTabs()).not.toContain('late-agent');
  });

  it.each([
    ['an edit to a file git was told to skip', (worktree: string) => { git(worktree, 'update-index', '--skip-worktree', 'settings.yml'); fs.writeFileSync(path.join(worktree, 'settings.yml'), 'mine'); }, 'settings.yml was edited, but git was told to skip it'],
    ['a merge in progress', (worktree: string) => { git(repo, 'commit', '-q', '--allow-empty', '-m', 'main moved'); git(worktree, 'commit', '-q', '--allow-empty', '-m', 'mine'); git(worktree, 'merge', '-q', '--no-commit', '--no-ff', git(repo, 'rev-parse', 'HEAD')); }, 'A merge is in progress in it.'],
    ['a commit in a submodule that is on no remote', (worktree: string) => { git(worktree, 'init', '-q', 'lib'); git(path.join(worktree, 'lib'), 'commit', '-q', '--allow-empty', '-m', 'only here'); git(worktree, 'add', 'lib'); }, 'Pane can\'t find the latest commits of the git submodule lib in it on a remote.'],
    ['a worktree inside it with uncommitted changes', (worktree: string) => { fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), '.claude/\n'); const inside = path.join(worktree, '.claude', 'worktrees', 'agent'); git(repo, 'worktree', 'add', '-q', '-b', 'agent', inside); fs.writeFileSync(path.join(inside, 'draft.txt'), 'draft'); }, 'Another git worktree inside it, .claude/worktrees/agent, has uncommitted changes. Commit it there on a branch'],
  ])('refuses to go, changing nothing, while a Pane has %s', async (_name, prepare, reason) => {
    prepare(path.join(root, 'api'));
    const coordinator = startPane();
    await coordinator.start({ sessionId: 'session', target: 'studio' });
    await vi.waitFor(async () => { expect((await coordinator.status({ sessionId: 'session' }))?.phase).toBe('failed'); }, { timeout: 20_000 });
    expect((await coordinator.status({ sessionId: 'session' }))?.error).toMatchObject({ message: expect.stringContaining('Pane “api” has work a move can\'t carry'), next: expect.stringContaining(reason) });
    expect(asked).not.toContain(SESSION_MOVE_TARGET_CHANNELS.write);
    expect(archived).toEqual([]);
    expect(heldTabs()).toEqual([]);
  });

  it('takes nothing out of a worktree the person added themselves', async () => {
    ownership = 'external';
    await move();
    expect(archived).toEqual(['api']);
    expect(fs.readFileSync(path.join(root, 'api', '.env'), 'utf8')).toBe('KEY=mine');
  });

  it('stops and moves a tab and a Pane opened while it waits for a turn to end', async () => {
    let turnEnds = false;
    vi.spyOn(terminalPanelManager, 'isAgentMidTurn').mockImplementation(async () => {
      if (turnEnds) return false;
      turnEnds = true;
      openTab('second', 'api');
      openPane('worker');
      openTab('worker-agent', 'worker');
      return true;
    });
    let packed: Record<string, string[]> = {};
    let held: string[] = [];
    during[SESSION_MOVE_TARGET_CHANNELS.build] = () => {
      const manifest = decodeBoundary(JSON.parse(fs.readFileSync(path.join(root, 'pane', 'moves-out', outbox()[0], 'manifest.json'), 'utf8')), boundary.object({ panes: boundary.array(boundary.object({ id: boundary.string, tabs: boundary.array(boundary.object({ id: boundary.string })) })) }));
      packed = Object.fromEntries(manifest.panes.map(pane => [pane.id, pane.tabs.map(tab => tab.id)]));
      held = heldTabs();
    };
    await move();
    expect(packed).toEqual({ owner: [], api: ['agent', 'second'], worker: ['worker-agent'] });
    expect(held).toEqual(['agent', 'second', 'worker-agent']);
    expect(archived.sort()).toEqual(['api', 'worker']);
  });

  it('lets its tabs go after Pane quit before the other computer started, and has that computer undo its part once it answers', async () => {
    // Pane quits while the target builds: the call never comes back.
    during[SESSION_MOVE_TARGET_CHANNELS.build] = () => new Promise(() => undefined);
    await startPane().start({ sessionId: 'session', target: 'studio' });
    await vi.waitFor(() => { expect(asked).toContain(SESSION_MOVE_TARGET_CHANNELS.build); }, { timeout: 20_000 });
    expect(heldTabs()).toEqual(['agent']);

    during[SESSION_MOVE_TARGET_CHANNELS.abort] = () => { throw new Error('offline'); };
    await startPane().resume();
    expect(heldTabs()).toEqual([]);
    expect(outbox()).toHaveLength(1);

    during[SESSION_MOVE_TARGET_CHANNELS.abort] = undefined;
    await startPane().resume();
    expect(asked.filter(channel => channel === SESSION_MOVE_TARGET_CHANNELS.abort)).toHaveLength(2);
    expect(outbox()).toEqual([]);
    expect(fs.readFileSync(path.join(root, 'api', 'work'), 'utf8')).toBe('packed');
  });

  it('finishes archiving the moved Panes after Pane quit in the middle of it, without asking the other computer', async () => {
    let archiving = false;
    await startPane(() => { archiving = true; return new Promise(() => undefined); }).start({ sessionId: 'session', target: 'studio' });
    await vi.waitFor(() => { expect(archiving).toBe(true); }, { timeout: 20_000 });
    expect(record.move?.state).toBe('moved');

    asked = [];
    await startPane().resume();
    expect(archived).toEqual(['api']);
    expect(asked).toEqual([]);
    expect(activity).toEqual(['Moving to studio.', 'Moved to studio.']);
  });

  it('says in the Session\'s activity which Pane stayed, and why, when Pane quit in the middle of archiving', async () => {
    let archiving = false;
    await startPane(() => { archiving = true; return new Promise(() => undefined); }).start({ sessionId: 'session', target: 'studio' });
    await vi.waitFor(() => { expect(archiving).toBe(true); }, { timeout: 20_000 });

    fs.writeFileSync(path.join(root, 'api', 'work'), 'saved later');
    await startPane().resume();
    expect(archived).toEqual([]);
    expect(record.move?.state).toBe('moved');
    expect(activity).toEqual(['Moving to studio.', 'Moved to studio.', expect.stringMatching(/^Not everything was archived here after the move to studio\. Pane “api” stays here with its worktree, .*files in it changed after the move packed them/)]);
    // Said once: the next start has nothing left to finish.
    await startPane().resume();
    expect(activity).toHaveLength(3);
  });
});
