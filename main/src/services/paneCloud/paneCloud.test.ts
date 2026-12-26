import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeSessionGroups, type SessionGroup } from '../../../../shared/types/sessionGroups';
import { SessionGroupStore } from '../sessionGroups';
import type { CloudSession, CloudTab, HistoryEntry } from './cloudSessions';
import { PaneCloud, type PaneCloudDeps } from './paneCloud';

const clinic = { id: 7, path: '/code/clinic', name: 'Clinic' };
const shop = { id: 8, path: '/code/shop', name: 'Shop' };
const session = (id: string, more: Partial<CloudSession> = {}): CloudSession => ({
  id, name: `Session ${id}`, directory: `/pane/sessions/${id}`, startedAt: '2026-12-20T10:00:00.000Z', archived: false, moved: false, wsl: false,
  panes: [{ paneId: `${id}-own`, panelIds: [] }], ...more,
});
const tab = (id: string, paneId: string, more: Partial<CloudTab> = {}): CloudTab => ({ panelId: id, paneId, kind: 'worker', name: id, readable: true, launch: `launch-${id}`, ...more });

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'pane-cloud-')); });
const running: PaneCloud[] = [];
afterEach(() => {
  for (const cloud of running.splice(0)) cloud.stop();
  rmSync(root, { recursive: true, force: true });
});

interface World { on: boolean; sessions: CloudSession[]; tabs: CloudTab[]; alive: boolean }

function setup(options: { on?: boolean; available?: boolean; remote?: () => Promise<boolean | undefined> } = {}) {
  const world: World = { on: options.on ?? true, sessions: [], tabs: [], alive: false };
  const groups = new SessionGroupStore(path.join(root, 'session-groups.json'));
  mkdirSync(path.join(root, 'agent-farm'), { recursive: true });
  writeFileSync(path.join(root, 'agent-farm', 'history-sign-in.json'), JSON.stringify({ registry: 'http://127.0.0.1:1', token: 'made-up' }));
  // Stands in for Agent Farm: says every listed Session is saved, until its input closes.
  const program = path.join(root, 'sender.cjs');
  writeFileSync(program, `
    const fs = require('fs'), file = ${JSON.stringify(path.join(root, 'agent-farm', 'session-history.json'))};
    fs.appendFileSync(${JSON.stringify(path.join(root, 'runs'))}, process.argv.slice(2).join(' ') + ' ' + process.pid + '\\n');
    if (process.argv[3] !== 'send') process.exit(0);
    process.stdin.resume().once('end', () => process.exit());
    setInterval(() => { try { for (const s of JSON.parse(fs.readFileSync(file, 'utf8')).sessions) console.log(JSON.stringify({ session: s.id, organization: s.organization, state: 'saved' })); } catch {} }, 20);`);
  const deps: PaneCloudDeps = {
    directory: root, on: () => world.on, available: () => options.available ?? true, serviceAddress: () => 'http://127.0.0.1:1',
    agentFarm: args => ({ executable: process.execPath, args: [program, ...args], env: { PATH: process.env.PATH } }),
    groups, sessions: () => world.sessions, tabs: () => world.tabs,
    project: id => [clinic, shop].find(project => project.id === id),
    remoteNever: options.remote ?? (async () => undefined), running: async () => world.alive, computer: 'maya-laptop',
  };
  const start = () => { const cloud = new PaneCloud(deps); running.push(cloud); cloud.sync(); return cloud; };
  const file = path.join(root, 'agent-farm', 'session-history.json');
  // SAFETY: PaneCloud wrote the file with writeHistory, as HistoryEntry items.
  const listed = (): HistoryEntry[] => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).sessions : [];
  return { world, groups, start, file, listed, ids: () => listed().map(entry => entry.id), runs: () => existsSync(path.join(root, 'runs')) ? readFileSync(path.join(root, 'runs'), 'utf8').trim().split('\n') : [] };
}
const until = async (check: () => boolean) => { await expect.poll(check, { timeout: 8_000, interval: 20 }).toBe(true); };

describe('what is saved', () => {
  it('saves nothing until a rule says so', () => {
    const { world, groups, start, ids } = setup();
    world.sessions = [session('a'), session('b', { groupId: groups.create({ name: 'Storefront' }).id })];
    const cloud = start();
    expect(ids()).toEqual([]);
    expect(cloud.markOf('a')).toBeUndefined();
  });

  it('leaves out a personal group while everything else is saved by default', () => {
    const { world, groups, start, ids } = setup();
    const personal = groups.create({ name: 'Personal' });
    world.sessions = [session('work'), session('photos', { groupId: personal.id })];
    const cloud = start();
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    expect(ids()).toEqual(['work']);
    expect(cloud.markOf('photos')).toBeUndefined();
  });

  it('saves nothing of a group it does not know, or that was deleted on another computer', () => {
    const { world, groups, start, ids } = setup();
    const gone = groups.create({ name: 'Personal' });
    world.sessions = [session('a', { groupId: 'never-heard-of' }), session('b', { groupId: gone.id })];
    start().change({ kind: 'rule', group: null, to: 'acme' }, true);
    groups.delete(gone.id);
    expect(ids()).toEqual([]);
  });

  it('starts a new group with the default, and only while Pane Cloud is on', () => {
    const { world, start } = setup();
    const cloud = start();
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    expect(cloud.ruleForNewGroup()?.to).toBe('acme');
    world.on = false;
    expect(cloud.ruleForNewGroup()).toBeUndefined();
  });

  it('stops at once when a Session is moved out, before anything else runs', () => {
    const { world, groups, start, ids } = setup();
    const store = groups.create({ name: 'Storefront' });
    world.sessions = [session('a', { groupId: store.id })];
    const cloud = start();
    cloud.change({ kind: 'rule', group: store.id, to: 'acme' }, true);
    expect(ids()).toEqual(['a']);
    world.sessions = [session('a')];
    cloud.apply();
    expect(ids()).toEqual([]);
  });

  it('never saves a Session with a Pane in a marked project, also after that Pane left', () => {
    const { world, start, ids } = setup();
    world.sessions = [session('a', { panes: [{ paneId: 'a-own', panelIds: [] }, { paneId: 'p', panelIds: [], project: clinic }] })];
    const cloud = start();
    cloud.change({ kind: 'project', projectId: clinic.id, never: true }, false);
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    expect(ids()).toEqual([]);
    expect(cloud.markOf('a')).toMatchObject({ state: 'off', reason: expect.stringContaining('Clinic') });
    world.sessions = [session('a')];
    cloud.apply();
    expect(ids()).toEqual([]);
    // Added to Pane again, the project has another id and the same folder.
    expect(cloud.neverSaves({ id: 99, path: clinic.path })).toBe(true);
  });

  it('waits for the other computer before saving a Session with a Pane there, and names it once saved', async () => {
    let never: boolean | undefined;
    const { world, start, ids } = setup({ remote: async () => never });
    world.sessions = [session('a', { panes: [{ paneId: 'a-own', panelIds: [] }, { paneId: 'far', panelIds: [], computer: 'mini' }] })];
    const cloud = start();
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    expect(ids()).toEqual([]);
    expect(cloud.markOf('a')).toMatchObject({ state: 'waiting', reason: expect.stringContaining('mini') });
    never = false;
    await until(() => ids().includes('a'));
    expect(cloud.markOf('a')?.missing).toEqual(['what runs on mini']);
  }, 12_000);

  it('leaves the Session out when the other computer says never', async () => {
    const { world, start, ids } = setup({ remote: async () => true });
    world.sessions = [session('a', { panes: [{ paneId: 'a-own', panelIds: [] }, { paneId: 'far', panelIds: [], computer: 'mini' }] })];
    const cloud = start();
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    await until(() => cloud.markOf('a')?.state === 'off');
    expect(ids()).toEqual([]);
  });

  it('saves nothing when what it remembers cannot be read, since a "never" may be in it', () => {
    const { world, groups, start, ids } = setup();
    writeFileSync(path.join(root, 'pane-cloud.json'), '{"version":1,');
    groups.setSaveRule('pane-cloud-no-group', 'acme');
    world.sessions = [session('a')];
    const cloud = start();
    expect(ids()).toEqual([]);
    expect(cloud.markOf('a')?.state).toBe('waiting');
    expect(cloud.neverSaves(shop)).toBe(true);
    expect(readFileSync(path.join(root, 'pane-cloud.json'), 'utf8')).toBe('{"version":1,');
  });
});

describe('says so first', () => {
  it('refuses a rule, a move, a deleted group and an unmarked project that start saving unasked, and changes nothing', () => {
    const { world, groups, start, ids } = setup();
    const saving = groups.create({ name: 'Storefront' });
    const personal = groups.create({ name: 'Personal' });
    world.sessions = [session('photos', { groupId: personal.id }), session('chart', { panes: [{ paneId: 'chart-own', panelIds: [] }, { paneId: 'p', panelIds: [], project: clinic }] })];
    const cloud = start();
    cloud.change({ kind: 'project', projectId: clinic.id, never: true }, false);
    // Asked even when no Session here starts: its Sessions may be on the person's other computers.
    expect(() => cloud.change({ kind: 'rule', group: saving.id, to: 'acme' }, false)).toThrow(/Acme/);
    cloud.change({ kind: 'rule', group: saving.id, to: 'acme' }, true);
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);

    expect(() => cloud.change({ kind: 'rule', group: personal.id, to: 'acme' }, false)).toThrow(/Session photos/);
    expect(() => cloud.refuseUnaskedMove(['photos'], saving.id, false)).toThrow(/everyone in Acme/);
    expect(() => cloud.refuseUnaskedDelete(personal.id, false)).toThrow(/Session photos/);
    expect(() => cloud.change({ kind: 'project', projectId: clinic.id, never: false }, false)).toThrow(/Session chart/);
    expect(ids()).toEqual([]);
    expect(cloud.state().neverProjects).toEqual([clinic.id]);
    expect(groups.get(personal.id).save?.to ?? null).toBeNull();
  });

  it('does not ask about moves that change nothing, or that stop saving', () => {
    const { world, groups, start } = setup();
    const one = groups.create({ name: 'One' });
    const two = groups.create({ name: 'Two' });
    world.sessions = [session('a', { groupId: one.id })];
    const cloud = start();
    expect(() => cloud.refuseUnaskedMove(['a'], two.id, false)).not.toThrow();
    cloud.change({ kind: 'rule', group: one.id, to: 'acme' }, true);
    cloud.change({ kind: 'rule', group: two.id, to: 'acme' }, true);
    expect(() => cloud.refuseUnaskedMove(['a'], two.id, false)).not.toThrow();
    expect(() => cloud.refuseUnaskedMove(['a'], null, false)).not.toThrow();
    cloud.change({ kind: 'rule', group: two.id, to: 'globex' }, true);
    expect(() => cloud.refuseUnaskedMove(['a'], two.id, false)).toThrow(/Session a/);
  });
});

describe('the file for Agent Farm', () => {
  it('gives a Session an id Agent Farm takes, since Pane’s own start with an underscore', async () => {
    const { world, start, ids } = setup();
    const id = '__orchestration_session_11111111-1111-4111-8111-111111111111__';
    world.sessions = [session(id)];
    const cloud = start();
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    expect(ids()).toEqual(['orchestration_session_11111111-1111-4111-8111-111111111111']);
    await until(() => cloud.markOf(id)?.state === 'saved');
    expect(cloud.change({ kind: 'rule', group: null, to: null }, false)).toEqual([id]);
  });

  it('names every launch and conversation a tab had, closed tabs included, and none that is open in another Session', async () => {
    const home = path.join(root, 'claude');
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    mkdirSync(path.join(home, 'projects', 'shop'), { recursive: true });
    for (const id of ids) writeFileSync(path.join(home, 'projects', 'shop', `${id}.jsonl`), '{}\n');
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = home;
    try {
      const { world, start, listed } = setup();
      world.sessions = [session('a', { panes: [{ paneId: 'a-own', panelIds: [] }, { paneId: 'p', panelIds: [], project: shop }] }), session('b', { groupId: 'personal' })];
      world.tabs = [tab('fixer', 'p'), tab('lead', 'a-own', { kind: 'orchestrator', launch: undefined, conversation: ids[0] })];
      const cloud = start();
      world.tabs = [tab('lead', 'a-own', { kind: 'orchestrator', launch: undefined, conversation: ids[1] })];
      cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
      const transcripts = () => listed()[0].agents.flatMap(agent => agent.transcripts ?? []).map(file => path.basename(file, '.jsonl'));
      await until(() => transcripts().length === 2);
      expect(transcripts()).toEqual(ids);
      expect(listed()[0].agents.map(agent => [agent.kind, agent.launch])).toEqual([['orchestrator', undefined], ['worker', 'launch-fixer']]);

      // The person goes on with the first conversation, and with the worker's launch, in a personal Session.
      world.tabs = [...world.tabs, tab('other', 'b-own', { launch: 'launch-fixer', conversation: ids[0] })];
      cloud.apply();
      expect(transcripts()).toEqual([ids[1]]);
      expect(JSON.stringify(listed())).not.toContain('launch-fixer');
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
    }
  }, 12_000);

  it('lets go of a Pane that left the Session, with its tabs', () => {
    const { world, start, listed } = setup();
    world.sessions = [session('a', { panes: [{ paneId: 'a-own', panelIds: [] }, { paneId: 'p', panelIds: [] }] })];
    world.tabs = [tab('fixer', 'p')];
    const cloud = start();
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    expect(JSON.stringify(listed())).toContain('launch-fixer');
    world.sessions = [session('a')];
    cloud.apply();
    world.tabs = [];
    cloud.apply();
    expect(JSON.stringify(listed())).not.toContain('launch-fixer');
  });

  it('ends an archived Session once its agents are gone, and lists running Sessions first', async () => {
    const { world, start, listed } = setup();
    world.sessions = [session('old', { startedAt: '2026-12-24T10:00:00.000Z' }), session('new')];
    world.tabs = [tab('lead', 'old-own')];
    world.alive = true;
    const cloud = start();
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    // One archived before anything was saved stays out.
    world.sessions = [{ ...world.sessions[0], archived: true }, world.sessions[1], session('ancient', { archived: true })];
    cloud.apply();
    expect(listed().map(entry => [entry.id, entry.ended_at])).toEqual([['old', null], ['new', null]]);
    world.alive = false;
    await until(() => listed().some(entry => entry.ended_at !== null));
    expect(listed().map(entry => entry.id)).toEqual(['new', 'old']);
  }, 12_000);
});

describe('the switch and the sender', () => {
  it('leaves no trace while off, and takes its file away when turned off', async () => {
    const { world, start, file, runs } = setup({ on: false });
    world.sessions = [session('a')];
    world.tabs = [tab('lead', 'a-own')];
    const cloud = start();
    expect([existsSync(file), existsSync(path.join(root, 'pane-cloud.json')), existsSync(path.join(root, 'session-groups.json')), runs()]).toEqual([false, false, false, []]);
    expect(() => cloud.change({ kind: 'rule', group: null, to: 'acme' }, true)).toThrow(/off/);
    world.on = true;
    cloud.sync();
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    await until(() => cloud.markOf('a')?.state === 'saved');
    world.on = false;
    cloud.sync();
    expect(existsSync(file)).toBe(false);
    expect(cloud.markOf('a')).toBeUndefined();
  });

  it('stays off with an Agent Farm that cannot save', () => {
    const { start } = setup({ available: false });
    expect(start().state()).toMatchObject({ on: false, available: false });
  });

  it('starts one sender again when it ends, and goes on after a restart', async () => {
    const { world, start, runs, ids } = setup();
    world.sessions = [session('a')];
    const cloud = start();
    cloud.change({ kind: 'rule', group: null, to: 'acme' }, true);
    await until(() => cloud.markOf('a')?.state === 'saved');
    process.kill(Number(runs()[0].split(' ').at(-1)));
    await until(() => runs().length === 2);
    cloud.stop();
    const again = start();
    expect(ids()).toEqual(['a']);
    await until(() => again.markOf('a')?.state === 'saved');
    expect(runs().filter(run => run.startsWith('history send --follow'))).toHaveLength(3);
  }, 12_000);
});

describe('rules between computers', () => {
  it('follow the groups, survive an older Pane, and keep the later one', () => {
    const here = new SessionGroupStore(path.join(root, 'here.json'), () => 1_000);
    const there = new SessionGroupStore(path.join(root, 'there.json'), () => 2_000);
    const group = here.create({ name: 'Personal' });
    here.setSaveRule(group.id, 'acme');
    here.setSaveRule('pane-cloud-no-group', 'acme');
    there.apply(here.all());
    expect(there.list().map(item => item.name)).toEqual(['Personal']);
    there.setSaveRule(group.id, null);
    // An older Pane edits the group and drops the rule.
    const older: SessionGroup[] = here.all().map(({ save: _dropped, ...rest }) => ({ ...rest, description: 'Mine', updatedAt: 9_000 }));
    const merged = mergeSessionGroups(here.all(), older, there.all());
    expect(merged.find(item => item.id === group.id)).toMatchObject({ description: 'Mine', save: { to: null } });
    expect(merged.find(item => item.id === 'pane-cloud-no-group')?.save?.to).toBe('acme');
    const at = 5;
    const tie = (first: string | null, second: string | null) => mergeSessionGroups([{ ...group, save: { to: first, at } }], [{ ...group, save: { to: second, at } }])[0].save?.to;
    expect([tie('acme', null), tie(null, 'acme')]).toEqual([null, null]);
  });
});
