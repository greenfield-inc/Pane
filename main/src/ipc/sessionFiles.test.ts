import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import Database from 'better-sqlite3-multiple-ciphers';
import type { IpcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem, type NotifyLink } from '../../../shared/types/notify';
import { SESSION_FILE_PREVIEW_CHANNEL, type SessionFile, type SessionFilesResult } from '../../../shared/types/sessionFiles';
import { mayInvoke } from '../daemon/accessLevel';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { APPROVAL_RETENTION_MS, ApprovalStore, thisMachineName } from '../services/approvals/approvalStore';
import { NotifyQueue } from '../services/notify/notifyQueue';
import { sessionWorkspacePath } from '../services/sessionWorkspace';
import { TodoService } from '../services/todos/todoService';
import { TodoStore } from '../services/todos/todoStore';
import { FakeHost } from '../services/todos/todoTestHost';
import { createFilePreviews } from '../services/filePreviews/filePreviews';
import { PathResolver } from '../utils/pathResolver';
import { registerReadDoc } from './autopilot';
import { registerOrchestrationSessionHandlers } from './orchestrationSessions';

const SESSION = 'sA';
const OWN_PANE = '__orchestration_session_sA__';
const T0 = Date.UTC(2026, 11, 12, 9, 0);
const person = { kind: 'person' as const };

describe('orchestration-sessions:files', () => {
  let root: string;
  let folder: string;
  let worktree: string;
  let db: Database.Database;
  let host: FakeHost;
  let todos: TodoService;
  let now: number;
  let items: NotifyItem[];
  /** A real queue over a real store, in place of `items`. */
  let kept: NotifyQueue | undefined;
  let registry: PaneCommandRegistry;
  let archived: Set<string>;
  let todoWorktree: string;
  let get: Mock;
  const draw = vi.fn(async (html: string) => Buffer.from(html));

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-files-')));
    vi.stubEnv('PANE_DIR', path.join(root, 'pane'));
    folder = sessionWorkspacePath(SESSION);
    if (!folder.startsWith(root)) throw new Error(`The Session folder is outside the test's own: ${folder}`);
    worktree = path.join(root, 'worktree');
    fs.mkdirSync(worktree);
    fs.mkdirSync(folder, { recursive: true });
    db = new Database(':memory:');
    host = new FakeHost();
    now = T0;
    todos = new TodoService(new TodoStore(db), host, () => now);
    items = [];
    kept = undefined;
    archived = new Set();
    todoWorktree = path.join(root, 'todo-worktree');
    get = vi.fn(async () => ({ id: SESSION, internalSessionId: OWN_PANE }));
    const folders = new Map([[OWN_PANE, folder], ['worker', worktree], ['todo-worker', todoWorktree]]);
    const queue = { keptItems: () => kept?.keptItems() ?? items };
    const services = {
      orchestrationSessionManager: {
        get,
        sessionIdForPane: async () => SESSION,
        todoSessionInfo: (id: string) => (id === SESSION ? { ownPaneId: OWN_PANE, paneIds: ['worker'] } : id === 's1' ? { ownPaneId: 'gone', paneIds: ['todo-worker'] } : undefined),
        remoteMember: (id: string) => (id === 'far-worker' ? { machine: { id: 'mini', label: 'Mac mini' } } : undefined),
      },
      notifyService: { queue },
      configManager: { getConfig: () => ({ todosEnabled: true }) },
      todoService: todos,
      sessionManager: {
        getSession: (id: string) => (folders.has(id) ? { id, worktreePath: folders.get(id), archived: archived.has(id), isHidden: id === OWN_PANE } : undefined),
        getProjectContext: (id: string) => (id === OWN_PANE ? undefined : { pathResolver: new PathResolver({ path: folders.get(id) ?? '' }) }),
      },
    };
    registry = new PaneCommandRegistry();
    // SAFETY: The handlers only call ipcMain.handle, and the files channel reads only the services above.
    registerOrchestrationSessionHandlers({ handle: () => undefined } as IpcMain, services as never, registry);
    // SAFETY: the read asks the queue only for its items.
    registerReadDoc(registry, { manager: { snapshot: () => ({ stack: { entries: [] }, run: null }) as never }, queue: queue as never, attachedFiles: () => todos.attachedFiles(), scopes: { paneWorktree: () => undefined }, previews: createFilePreviews({ draw }) });
  });

  afterEach(() => {
    db.close();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function write(...parts: string[]): string {
    const file = path.join(...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '<h1>Hi</h1>');
    return file;
  }

  function approval(id: string, links: NotifyLink[], more: Partial<NotifyItem> = {}): NotifyItem {
    return {
      id, ui: 'approve', title: id, state: 'waiting', createdAt: T0, links,
      source: { name: 'planner', agent: 'Claude', paneId: 'worker', session: { id: SESSION, name: 'Ship', paneId: OWN_PANE } },
      ...more,
    };
  }

  async function list(): Promise<SessionFile[]> {
    const answer = await registry.invokeRemote('orchestration-sessions:files', [{ sessionId: SESSION }]);
    // SAFETY: the handler types its answer as SessionFilesResult.
    const { data } = answer as { data: SessionFilesResult };
    expect(answer).toMatchObject({ success: true });
    // Whatever is listed as on this machine opens through the viewer's own read, as listed.
    for (const file of data.files) {
      if (!file.path || file.elsewhere) continue;
      const read = await registry.invokeRemote('autopilot:read-doc', [file.path, { inline: true, ...(file.approval && { approval: file.approval }) }]);
      expect(decodeBoundary(read, boundary.object({ kind: boundary.string })).kind, file.path).not.toBe('missing');
    }
    return data.files;
  }

  it('answers an empty list for a Session with none', async () => {
    items = [approval('other', [{ label: 'x', url: 'https://x.dev' }], { source: { name: 'x', agent: 'Claude', session: { id: 'sB', name: 'B', paneId: 'b' } } })];
    expect(await list()).toEqual([]);
  });

  it('lists its and its workers\' approval links, newest first, with who added them and the Pane that opens them', async () => {
    const plan = write(folder, 'plans', 'plan.html');
    const shot = write(worktree, 'shots', 'home.png');
    items = [
      approval('orchestrator-card', [{ label: 'Plan', path: plan }, { label: 'Q-1', approval: 'x' }], { source: { name: 'Ship', agent: 'Claude', session: { id: SESSION, name: 'Ship', paneId: OWN_PANE, orchestrator: true } } }),
      approval('worker-card', [{ label: 'Home', path: shot }, { label: 'PR #12', url: 'https://github.com/o/r/pull/12' }], { createdAt: T0 + 1000 }),
    ];
    const machine = thisMachineName();
    expect(await list()).toEqual([
      { label: 'Home', kind: 'mockup', path: shot, addedBy: 'planner', addedAt: T0 + 1000, machine, paneId: 'worker', approval: 'worker-card' },
      { label: 'PR #12', kind: 'pr', url: 'https://github.com/o/r/pull/12', addedBy: 'planner', addedAt: T0 + 1000, machine, paneId: OWN_PANE },
      { label: 'Plan', kind: 'page', path: plan, addedBy: 'Ship orchestrator', addedAt: T0, machine, paneId: OWN_PANE, approval: 'orchestrator-card' },
    ]);
  });

  it('dates an updated approval\'s link by the version that brought it', async () => {
    const before = { label: 'Before', url: 'https://x.dev/before' };
    items = [approval('a', [before, { label: 'After', url: 'https://x.dev/after' }], {
      versions: [{ version: 1, title: 'a', links: [before], at: T0 }],
      revision: { asked: 'why?', whatChanged: ['more'], by: 'planner', at: T0 + 5000 },
    })];
    expect((await list()).map(file => [file.label, file.addedAt])).toEqual([['After', T0 + 5000], ['Before', T0]]);
  });

  it('lists attachments of the to-dos it requested and their sub-to-dos, and no other Session\'s', async () => {
    const tab = host.addRequester();
    const todo = await todos.create({ title: 'Requested', startNow: false }, { kind: 'agent', panelId: tab });
    const sub = await todos.create({ title: 'Sub', parentNumber: todo.number, startNow: false }, person);
    const other = await todos.create({ title: 'Mine', startNow: false }, person);
    const notes = write(worktree, 'notes.md');
    const mock = write(worktree, 'home.html');
    todos.attach(todo.number, { target: notes }, { kind: 'agent', panelId: tab });
    now += 1000;
    todos.attach(sub.number, { target: mock, kind: 'mockup' }, person);
    todos.attach(other.number, { target: write(worktree, 'private.html') }, person);
    expect(await list()).toMatchObject([
      { label: 'home.html', kind: 'mockup', path: mock, addedBy: 'you', addedAt: T0 + 1000, paneId: 'worker' },
      { label: 'notes.md', kind: 'other', path: notes, addedBy: 'Billing rewrite orchestrator', addedAt: T0, paneId: 'worker' },
    ]);
  });

  it('lists its status file\'s pages last, and a local one only when Pane already serves it', async () => {
    const unserved = write(folder, 'plans', 'draft.html');
    write(folder, 'session', 'index.html');
    const served = write(folder, 'plans', 'plan.html');
    items = [approval('elsewhere-in-pane', [{ label: 'Plan', path: served }], { source: { name: 'x', agent: 'Claude' } })];
    write(folder, '.agent', 'status.json');
    fs.writeFileSync(path.join(folder, '.agent', 'status.json'), JSON.stringify({
      sources: [{ label: 'Draft', link: '../plans/draft.html' }, { label: 'The plan', link: pathToFileURL(served).href }],
      links: [{ label: 'Docs', link: 'https://docs.dev/guide' }, { label: 'Tab', link: 'pane://open?pane=worker' }],
    }));
    const files = await list();
    expect(files).toEqual([
      { label: 'The plan', kind: 'page', path: served, machine: thisMachineName(), paneId: OWN_PANE },
      { label: 'Docs', kind: 'page', url: 'https://docs.dev/guide', machine: thisMachineName(), paneId: OWN_PANE },
    ]);
    expect(await registry.invokeRemote('autopilot:read-doc', [unserved, { inline: true }])).toMatchObject({ kind: 'missing' });
  });

  it('merges duplicates into the newest, keeping who linked what Pane copied to a to-do', async () => {
    const plan = write(worktree, 'plan.html');
    const link = { label: 'Plan', path: plan };
    const todo = await todos.create({ title: 'Requested', startNow: false }, { kind: 'agent', panelId: host.addRequester() });
    now = T0 + 10;
    items = [
      approval('card', [link, { label: 'PR', url: 'https://github.com/o/r/pull/3/' }], { todo: { number: todo.number, title: todo.title } }),
      approval('later', [{ label: 'PR again', url: 'https://github.com/o/r/pull/3#discussion' }], { createdAt: T0 + 500 }),
    ];
    todos.onApprovalsChanged(items);
    expect(await list()).toMatchObject([
      { label: 'PR again', addedAt: T0 + 500, addedBy: 'planner' },
      { label: 'Plan', path: plan, addedAt: T0 + 10, addedBy: 'planner', approval: 'card' },
    ]);
  });

  it('leaves out a missing file and keeps the rest', async () => {
    const kept = write(worktree, 'kept.html');
    items = [approval('a', [{ label: 'Gone', path: path.join(worktree, 'gone.html') }, { label: 'A folder', path: worktree }, { label: 'Kept', path: kept }])];
    expect((await list()).map(file => file.label)).toEqual(['Kept']);
  });

  it('lists and serves an ended approval\'s files for the 7 days the store keeps it, though Approvals shows it for one', async () => {
    const day = 24 * 60 * 60_000;
    const recent = write(worktree, 'recent.html');
    const old = write(worktree, 'old.html');
    const store = new ApprovalStore(db, 'mini');
    kept = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], store });
    // Saved after the start's prune, so the age is checked on each read and not only when old rows are dropped.
    const ended = (id: string, file: string, ago: number) => store.saveItem(approval(id, [{ label: id, path: file }], { state: 'answered', createdAt: Date.now() - ago - 1000, resolvedAt: Date.now() - ago }));
    ended('recent', recent, 2 * day);
    ended('old', old, APPROVAL_RETENTION_MS + 60_000);
    expect(kept.snapshot().items).toEqual([]);
    expect((await list()).map(file => [file.path, file.approval])).toEqual([[recent, 'recent']]);
    for (const options of [{ inline: true }, { inline: true, approval: 'old' }]) {
      expect(await registry.invokeRemote('autopilot:read-doc', [old, options])).toMatchObject({ kind: 'missing' });
    }
    // Naming the approval serves its own links only.
    expect(await registry.invokeRemote('autopilot:read-doc', [old, { inline: true, approval: 'recent' }])).toMatchObject({ kind: 'missing' });
  });

  it('marks another machine\'s file, which no Pane here opens, apart from the same path here', async () => {
    const plan = write(worktree, 'plan.html');
    items = [
      approval('here', [{ label: 'Plan', path: plan }], { machineId: 'local', machine: 'studio' }),
      approval('mini:there', [{ label: 'Plan', path: plan }], { machineId: 'mini', machine: 'Mac mini', createdAt: T0 + 1 }),
    ];
    expect(await list()).toEqual([
      { label: 'Plan', kind: 'page', path: plan, addedBy: 'planner', addedAt: T0 + 1, machine: 'Mac mini', elsewhere: true },
      expect.objectContaining({ path: plan, machine: thisMachineName(), paneId: 'worker', approval: 'here' }),
    ]);
  });

  it('marks a file linked by a worker on another machine, whose card is kept here', async () => {
    // The same path exists here too: it is another file.
    const plan = write(worktree, 'plan.html');
    items = [approval('far', [{ label: 'Plan', path: plan }], { source: { name: 'ui on Mac mini', agent: 'Claude', paneId: 'far-worker', session: { id: SESSION, name: 'Ship', paneId: OWN_PANE } } })];
    expect(await list()).toEqual([{ label: 'Plan', kind: 'page', path: plan, addedBy: 'ui on Mac mini', addedAt: T0, machine: 'Mac mini', elsewhere: true }]);
  });

  function realQueue(): NotifyQueue {
    kept = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], tabAlive: () => true, typeIntoTab: async () => {}, store: new ApprovalStore(db, 'mini') });
    return kept;
  }
  const ship = { id: SESSION, name: 'Ship', paneId: OWN_PANE };
  const orchestrator = { name: 'Ship', agent: 'Claude', paneId: OWN_PANE, panelId: 'orchestrator-tab', session: { ...ship, orchestrator: true } };

  it('credits a file to the orchestrator that linked it on a worker\'s card, from then, and the worker\'s own to the worker', async () => {
    const [own, relayed, updated, again] = ['own', 'relayed', 'updated', 'again'].map(name => write(worktree, `${name}.html`));
    const hourAgo = Date.now() - 60 * 60_000;
    const queue = realQueue();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: go?', source: { name: 'planner', agent: 'Claude', paneId: 'worker', panelId: 'worker-tab', session: ship }, at: hourAgo, links: [{ label: 'own', path: own }] });
    const before = Date.now();
    void queue.ask({ relays: 'in-1', question: { ui: 'ask', title: 'Q-1: go?', links: [{ label: 'own', path: own }, { label: 'relayed', path: relayed }] }, source: orchestrator });
    const added = async () => (await list()).map(file => [file.label, file.addedBy, (file.addedAt ?? 0) >= before]);
    expect(await added()).toEqual([['relayed', 'Ship orchestrator', true], ['own', 'planner', false]]);
    const links = [own, relayed, updated].map(file => ({ label: path.basename(file, '.html'), path: file }));
    void queue.update({ panelId: 'orchestrator-tab' }, 'in-1', { asked: '', whatChanged: 'one more', links });
    expect((await added()).sort()).toEqual([['own', 'planner', false], ['relayed', 'Ship orchestrator', true], ['updated', 'Ship orchestrator', true]]);
    // The worker's own update is still the worker's.
    void queue.update({ panelId: 'worker-tab' }, 'in-1', { asked: '', whatChanged: 'and one', links: [...links, { label: 'again', path: again }] });
    expect((await added()).sort()[0]).toEqual(['again', 'planner', true]);
    queue.dispose();
  });

  it('keeps the date and the name of a worker\'s link through Autopilot\'s rewrite of its card', async () => {
    const own = write(worktree, 'own.html');
    const added = write(worktree, 'added.html');
    const hourAgo = Date.now() - 60 * 60_000;
    const queue = realQueue();
    queue.addWorkerQuestion({ id: 'in-3', question: 'Q-3: go?', source: { name: 'planner', agent: 'Claude', paneId: 'worker', panelId: 'worker-tab', session: ship }, at: hourAgo, links: [{ label: 'own', path: own }] });
    const before = Date.now();
    queue.agentAct({ type: 'agent-rewrite', id: 'in-3', question: { ui: 'ask', title: 'Q-3: Ship it?', links: [{ label: 'own', path: own }, { label: 'added', path: added }] } });
    const files = await list();
    expect(files.map(file => [file.label, file.addedBy])).toEqual([['added', 'Autopilot'], ['own', 'planner']]);
    expect(files[0].addedAt).toBeGreaterThanOrEqual(before);
    expect(files[1].addedAt).toBe(hourAgo);
    queue.dispose();
  });

  it('keeps another machine\'s file elsewhere after its worker is detached and on a to-do, and never serves this machine\'s', async () => {
    const plan = write(worktree, 'plan.html');
    const brief = write(folder, 'brief.html');
    const todo = await todos.create({ title: 'Requested', startNow: false }, { kind: 'agent', panelId: host.addRequester() });
    const source = { name: 'ui on Mac mini', agent: 'Claude', paneId: 'detached-worker', panelId: 'far-tab', session: ship };
    const queue = realQueue();
    queue.addWorkerQuestion({ id: 'in-2', question: 'Q-2: go?', source, at: Date.now(), links: [{ label: 'Plan', path: plan, machine: 'Mac mini' }], todo: { number: todo.number, title: todo.title } });
    void queue.ask({ relays: 'in-2', question: { ui: 'ask', title: 'Q-2: go?', links: [{ label: 'Plan', path: plan }, { label: 'Brief', path: brief }] }, source: orchestrator });
    now = Date.now() + 1000;
    todos.onApprovalsChanged(queue.snapshot().items);
    const files = await list();
    expect(files).toHaveLength(2);
    expect(files.find(file => file.label === 'Plan')).toEqual({ label: 'Plan', kind: 'page', path: plan, addedBy: 'ui on Mac mini', addedAt: now, machine: 'Mac mini', elsewhere: true });
    expect(files.find(file => file.label === 'Brief')).toMatchObject({ addedBy: 'Ship orchestrator', paneId: OWN_PANE, approval: 'in-2' });
    for (const options of [{ inline: true }, { inline: true, approval: 'in-2' }]) {
      expect(await registry.invokeRemote('autopilot:read-doc', [plan, options])).toEqual({ kind: 'missing', path: plan, message: 'plan.html is on Mac mini. Open it in Pane there.' });
    }
    // Once the approval is gone its to-do still says whose it was, and where.
    queue.dispose();
    kept = undefined;
    expect((await list()).map(file => [file.label, file.addedBy, file.machine])).toEqual(expect.arrayContaining([['Plan', 'ui on Mac mini', 'Mac mini'], ['Brief', 'Ship orchestrator', thisMachineName()]]));
    expect(await registry.invokeRemote('autopilot:read-doc', [plan, { inline: true }])).toMatchObject({ kind: 'missing' });
    // Something here that links the same path serves this machine's file, as ever.
    todos.attach(todo.number, { target: plan }, person);
    expect(await registry.invokeRemote('autopilot:read-doc', [plan, { inline: true }])).toMatchObject({ kind: 'html' });
  });

  it('leaves out files on a hung disk, answers with the rest, and stacks no second check on it', async () => {
    const share = path.join(root, 'share');
    const hung = [1, 2, 3, 4].map(index => write(share, `${index}.html`));
    const good = write(worktree, 'good.html');
    items = [approval('a', [...hung, good].map(file => ({ label: path.basename(file), path: file })))];
    const real = fs.promises.stat.bind(fs.promises);
    const wake: Array<() => void> = [];
    const stat = vi.spyOn(fs.promises, 'stat').mockImplementation(async (file) => {
      if (String(file).startsWith(share)) await new Promise<void>(resolve => { wake.push(resolve); });
      return real(file);
    });
    try {
      expect((await list()).map(file => [file.label, file.paneId])).toEqual([['good.html', 'worker']]);
      expect(await list()).toHaveLength(1);
      expect(wake).toHaveLength(1);
    } finally {
      wake.forEach(resolve => resolve());
      stat.mockRestore();
    }
    await vi.waitFor(async () => expect(await list()).toHaveLength(5));
  }, 15_000);

  it('answers when a Pane\'s own worktree is on the hung disk, without that Pane', async () => {
    // The Session's own folder is asked first.
    const good = write(worktree, 'good.html');
    items = [approval('a', [{ label: 'good', path: good }])];
    const real = fs.promises.realpath.bind(fs.promises);
    const wake: Array<() => void> = [];
    // SAFETY: only the promise form of realpath is called here.
    const realpath = vi.spyOn(fs.promises, 'realpath').mockImplementation((async (file: string) => {
      if (file === folder) await new Promise<void>(resolve => { wake.push(resolve); });
      return real(file);
    }) as never);
    try {
      expect(await registry.invokeRemote('orchestration-sessions:files', [{ sessionId: SESSION }])).toMatchObject({ data: { files: [{ label: 'good', paneId: 'worker' }] } });
      expect(realpath).toHaveBeenCalledWith(folder);
    } finally {
      wake.forEach(resolve => resolve());
      realpath.mockRestore();
    }
  }, 15_000);

  it('counts the approvals and Panes of the Session a to-do it requested works in', async () => {
    const todo = await todos.create({ title: 'Requested' }, { kind: 'agent', panelId: host.addRequester() });
    expect(todo.sessionId).toBe('s1');
    const plan = write(todoWorktree, 'plan.html');
    items = [approval('in-todo', [{ label: 'Plan', path: plan }], { source: { name: 'builder', agent: 'Claude', paneId: 'todo-worker', session: { id: 's1', name: 'T-1', paneId: 'gone' } }, todo: { number: todo.number, title: todo.title } })];
    now = T0 + 10;
    todos.onApprovalsChanged(items);
    expect(await list()).toMatchObject([{ path: plan, addedBy: 'builder', approval: 'in-todo', paneId: 'todo-worker' }]);
  });

  it('keeps who attached a file, and the kind they gave it, through a review card and a later link', async () => {
    const home = write(worktree, 'home.html');
    const todo = await todos.create({ title: 'Requested', startNow: false }, { kind: 'agent', panelId: host.addRequester() });
    todos.attach(todo.number, { target: home, kind: 'mockup' }, person);
    const links = [{ label: 'home', path: home }];
    items = [approval('review', links, { createdAt: T0 + 500, source: { name: 'T-1', agent: 'Pane', session: { id: SESSION, name: 'Ship', paneId: OWN_PANE } }, todo: { number: todo.number, title: todo.title, kind: 'review' } })];
    expect(await list()).toMatchObject([{ kind: 'mockup', addedBy: 'you', addedAt: T0 }]);
    items = [approval('later', links, { createdAt: T0 + 500 })];
    expect(await list()).toMatchObject([{ kind: 'mockup', addedBy: 'planner', addedAt: T0 + 500 }]);
  });

  it('reads the Session store as often for many files as for one', async () => {
    items = [approval('a', [{ label: '0', path: write(folder, '0.html') }])];
    await list();
    const once = get.mock.calls.length;
    items = [approval('a', Array.from({ length: 40 }, (_, index) => ({ label: `${index}`, path: write(folder, `${index}.html`) })))];
    expect(await list()).toHaveLength(40);
    expect(get.mock.calls.length).toBe(once * 2);
  });

  it('names no Pane for a file outside their worktrees, or whose Pane is archived', async () => {
    const outside = write(root, 'outside.html');
    const inside = write(worktree, 'inside.html');
    items = [approval('a', [{ label: 'Outside', path: outside }, { label: 'Inside', path: inside }])];
    archived.add('worker');
    expect((await list()).map(file => [file.label, file.paneId])).toEqual([['Outside', undefined], ['Inside', undefined]]);
  });

  it('previews a listed page, and nothing the read refuses', async () => {
    const preview = (file: string, options: { approval?: string } = {}) => registry.invokeRemote(SESSION_FILE_PREVIEW_CHANNEL, [file, options]);
    const none = { kind: 'none' };
    const [plan, far, old, unlisted, attached] = ['plan', 'far', 'old', 'unlisted', 'attached'].map(name => write(worktree, `${name}.html`));
    const queue = realQueue();
    const store = new ApprovalStore(db, 'mini');
    store.saveItem(approval('here', [{ label: 'Plan', path: plan }, { label: 'Far', path: far, machine: 'Mac mini' }], { state: 'answered', createdAt: Date.now() - 2000, resolvedAt: Date.now() - 1000 }));
    store.saveItem(approval('old', [{ label: 'Old', path: old }], { state: 'answered', createdAt: 1, resolvedAt: Date.now() - APPROVAL_RETENTION_MS - 60_000 }));
    const todo = await todos.create({ title: 'Requested', startNow: false }, person);
    todos.attach(todo.number, { target: attached }, person);
    draw.mockClear();
    for (const [file, options] of [
      [unlisted, {}], [unlisted, { approval: 'here' }], [attached, { approval: 'here' }], [plan, { approval: 'no-such-approval' }],
      [far, {}], [far, { approval: 'here' }], [old, {}], [old, { approval: 'old' }], [`${worktree}/../worktree/plan.html`, {}], [worktree, {}],
    ] as const) {
      expect(await registry.invokeRemote('autopilot:read-doc', [file, { inline: true, ...options }]), file).toMatchObject({ kind: 'missing' });
      expect(await preview(file, options), file).toEqual(none);
    }
    expect(draw).not.toHaveBeenCalled();

    const picture = { kind: 'image', dataUrl: `data:image/jpeg;base64,${Buffer.from('<h1>Hi</h1>').toString('base64')}` };
    expect(await preview(plan)).toEqual(picture);
    expect(await preview(plan, { approval: 'here' })).toEqual(picture);
    expect(await preview(attached)).toEqual(picture);
    // A kept picture isn't served once the file can't be read.
    fs.rmSync(plan);
    expect(await preview(plan)).toEqual(none);
    queue.dispose();
  });

  it('is refused to a device paired Read only, as reading the files is', () => {
    expect(['orchestration-sessions:files', 'autopilot:read-doc', SESSION_FILE_PREVIEW_CHANNEL].map(channel => mayInvoke('read', channel))).toEqual([false, false, false]);
    expect(mayInvoke('full', 'orchestration-sessions:files')).toBe(true);
  });
});
