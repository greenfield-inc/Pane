import { createHash } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeSessionGroups, type SessionGroup } from '../../../../shared/types/sessionGroups';
import { SessionGroupStore } from '../sessionGroups';
import type { CloudSession, CloudTab, HistoryEntry } from './cloudSessions';
import { SAVED_PROBLEMS, type PaneCloudChange } from '../../../../shared/types/paneCloud';
import { PaneCloud, PaneCloudAskError, type PaneCloudDeps } from './paneCloud';

const clinic = { id: 7, path: '/code/clinic', name: 'Clinic' };
const shop = { id: 8, path: '/code/shop', name: 'Shop' };
/** In the group Work unless `more` says otherwise. */
const session = (id: string, more: Partial<CloudSession> = {}): CloudSession => ({
  id, groupId: 'work', name: `Session ${id}`, directory: `/pane/sessions/${id}`, startedAt: '2026-12-20T10:00:00.000Z', archived: false, moved: false, wsl: false,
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

interface World { address: string; sessions: CloudSession[]; tabs: CloudTab[]; alive: boolean }

const work: SessionGroup = { id: 'work', name: 'Work', icon: { kind: 'letter', letter: 'W' }, color: '#4b8467', position: 0, updatedAt: 1 };
const names = [{ key: 'acme', name: 'Acme' }, { key: 'globex', name: 'Globex' }];
const maya = { id: 'person-1', login: 'maya-example', organizations: names.map(({ key }) => key) };

function setup(options: { unused?: boolean; available?: boolean; remote?: () => Promise<boolean | undefined>; registry?: string } = {}) {
  const world: World = { address: 'http://127.0.0.1:1', sessions: [], tabs: [], alive: false };
  const groups = new SessionGroupStore(path.join(root, 'session-groups.json'));
  if (!existsSync(path.join(root, 'session-groups.json'))) groups.apply([work]);
  mkdirSync(path.join(root, 'agent-farm'), { recursive: true });
  const registry = options.registry ?? 'http://127.0.0.1:1';
  const signIn = (token = 'made-up') => writeFileSync(path.join(root, 'agent-farm', 'history-sign-in.json'), JSON.stringify({ registry, token }));
  // As the last run left it: signed in, and remembering only who that is.
  if (!options.unused) {
    signIn();
    const hash = createHash('sha256').update(JSON.stringify([{ registry, token: 'made-up' }, world.address])).digest('hex');
    writeFileSync(path.join(root, 'pane-cloud.json'), JSON.stringify({ version: 1, neverProjects: [], sessions: {}, deleted: [], signIn: hash, account: maya, names }));
  }
  // Stands in for Agent Farm: says every listed Session is saved, until its input closes.
  const program = path.join(root, 'sender.cjs');
  writeFileSync(program, `
    const fs = require('fs'), file = ${JSON.stringify(path.join(root, 'agent-farm', 'session-history.json'))};
    fs.appendFileSync(${JSON.stringify(path.join(root, 'runs'))}, process.argv.slice(2).join(' ') + ' ' + process.pid + '\\n');
    if (process.argv[3] === 'sign-out') fs.rmSync(${JSON.stringify(path.join(root, 'agent-farm', 'history-sign-in.json'))});
    if (process.argv[3] !== 'send') process.exit(0);
    process.stdin.resume().once('end', () => process.exit());
    setInterval(() => { try { for (const s of JSON.parse(fs.readFileSync(file, 'utf8')).sessions) console.log(JSON.stringify({ session: s.id, organization: s.organization, state: 'saved' })); } catch {} }, 20);`);
  const deps: PaneCloudDeps = {
    directory: root, available: () => options.available ?? true, serviceAddress: () => world.address,
    agentFarm: args => ({ executable: process.execPath, args: [program, ...args], env: { PATH: process.env.PATH } }),
    groups, sessions: () => world.sessions, tabs: () => world.tabs,
    project: id => [clinic, shop].find(project => project.id === id),
    remoteNever: options.remote ?? (async () => undefined), running: async () => world.alive, computer: 'maya-laptop',
  };
  const start = () => { const cloud = new PaneCloud(deps); running.push(cloud); cloud.start(); return cloud; };
  const file = path.join(root, 'agent-farm', 'session-history.json');
  // SAFETY: PaneCloud wrote the file with writeHistory, as HistoryEntry items.
  const listed = (): HistoryEntry[] => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).sessions : [];
  return { world, groups, start, signIn, file, listed, ids: () => listed().map(entry => entry.id), runs: () => existsSync(path.join(root, 'runs')) ? readFileSync(path.join(root, 'runs'), 'utf8').trim().split('\n') : [] };
}
const until = async (check: () => boolean) => { await expect.poll(check, { timeout: 8_000, interval: 20 }).toBe(true); };

/** Makes the change as the window does: says yes to each question as it was asked. */
function agree(cloud: PaneCloud, change: PaneCloudChange): string[] {
  const yes: PaneCloudAskError['ask'][] = [];
  for (;;) {
    try { return cloud.change(change, yes); } catch (error) {
      if (!(error instanceof PaneCloudAskError)) throw error;
      yes.push(error.ask);
    }
  }
}
/** Stands in for the service: `answer` says what each request gets. */
const servers: Server[] = [];
afterEach(() => { for (const server of servers.splice(0)) { server.closeAllConnections(); server.close(); } });
async function serve(answer: (request: { method?: string; url?: string }) => { status: number; body?: object; retryAfter?: number }): Promise<string> {
  const server = createServer((request, response) => {
    const { status, body = {}, retryAfter } = answer(request);
    response.writeHead(status, retryAfter ? { 'retry-after': String(retryAfter) } : {}).end(JSON.stringify(body));
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  servers.push(server);
  // SAFETY: a server listening on a port, not a pipe, has an AddressInfo.
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const me = (organizations: Array<{ key: string; name: string }> = names) => ({ id: maya.id, login: maya.login, name: 'Maya', organizations: organizations.map(one => ({ ...one, admin: false })) });
const refusal = (change: () => object) => { try { change(); } catch (error) { return error; } return undefined; };

describe('what is saved', () => {
  it('saves nothing until a rule says so', () => {
    const { world, groups, start, ids } = setup();
    world.sessions = [session('a'), session('b', { groupId: groups.create({ name: 'Storefront' }).id })];
    const cloud = start();
    expect(ids()).toEqual([]);
    expect(cloud.markOf('a')).toBeUndefined();
  });

  it('leaves out a personal group and a new one while another is saved', () => {
    const { world, groups, start, ids } = setup();
    const personal = groups.create({ name: 'Personal' });
    world.sessions = [session('work'), session('photos', { groupId: personal.id })];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    const fresh = groups.create({ name: 'Fresh' });
    expect(fresh.save).toBeUndefined();
    world.sessions.push(session('first', { groupId: fresh.id, startedAt: new Date(Date.now() + 1_000).toISOString() }));
    cloud.apply();
    expect(ids()).toEqual(['work']);
    expect(cloud.markOf('photos')).toBeUndefined();
  });

  it('saves nothing of a group it does not know, or that was deleted on another computer', () => {
    const { world, groups, start, ids } = setup();
    const gone = groups.create({ name: 'Personal' });
    world.sessions = [session('a', { groupId: 'never-heard-of' }), session('b', { groupId: gone.id })];
    agree(start(), { kind: 'rule', group: 'work', to: 'acme' });
    groups.delete(gone.id);
    expect(ids()).toEqual([]);
  });

  it('never saves a Session in no group, whatever an older test copy left behind', () => {
    const { world, groups, start, ids } = setup();
    const id = 'pane-cloud-no-group';
    // The marker such a copy synced in, and the yes it kept for it.
    groups.apply([{ ...work, id, name: 'No group', deleted: true, save: { to: 'acme', at: 5 } }]);
    const file = path.join(root, 'pane-cloud.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), agreed: [{ group: id, to: 'acme', at: 5 }] }));
    const cloud = start();
    const later = new Date(Date.now() + 1_000).toISOString();
    world.sessions = [session('a', { groupId: undefined }), session('new', { groupId: undefined, startedAt: later }), session('odd', { groupId: id, startedAt: later })];
    cloud.apply();
    expect([ids(), cloud.state().asks, ...world.sessions.map(one => cloud.markOf(one.id))]).toEqual([[], [], undefined, undefined, undefined]);
    expect(refusal(() => cloud.change({ kind: 'rule', group: id, to: 'acme' }))).toMatchObject({ code: 'ERR_GROUP_NOT_FOUND' });
  });

  it('starts when a Session is moved in, after a yes, and stops when it leaves for no group', () => {
    const { world, start, ids } = setup();
    world.sessions = [session('a', { groupId: undefined })];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    const asked = refusal(() => cloud.refuseUnaskedMove(['a'], 'work'));
    if (!(asked instanceof PaneCloudAskError)) throw new Error('not asked');
    const starting = cloud.refuseUnaskedMove(['a'], 'work', [asked.ask]);
    world.sessions = [session('a')];
    cloud.answer(starting, true);
    expect(ids()).toEqual(['a']);
    world.sessions = [session('a', { groupId: undefined })];
    cloud.apply();
    expect([ids(), cloud.markOf('a')]).toEqual([[], undefined]);
  });

  it('stops at once when a Session is moved out, before anything else runs', () => {
    const { world, groups, start, ids } = setup();
    const store = groups.create({ name: 'Storefront' });
    world.sessions = [session('a', { groupId: store.id })];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: store.id, to: 'acme' });
    expect(ids()).toEqual(['a']);
    world.sessions = [session('a')];
    cloud.apply();
    expect(ids()).toEqual([]);
  });

  it('never saves a Session with a Pane in a marked project, also after that Pane left', () => {
    const { world, start, ids } = setup();
    world.sessions = [session('a', { panes: [{ paneId: 'a-own', panelIds: [] }, { paneId: 'p', panelIds: [], project: clinic }] })];
    const cloud = start();
    cloud.change({ kind: 'project', projectId: clinic.id, never: true });
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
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
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    expect(ids()).toEqual([]);
    expect(cloud.markOf('a')).toMatchObject({ state: 'waiting', reason: expect.stringContaining('mini') });
    never = false;
    await until(() => ids().includes('a'));
    expect(cloud.markOf('a')?.missing).toEqual(['what runs on mini', 'tabs closed before Pane Cloud was on']);
  }, 12_000);

  it('offers to delete what was sent when a Pane in a never-saved project joins, until that is answered', () => {
    const { world, start, ids } = setup();
    world.sessions = [session('a')];
    const cloud = start();
    cloud.change({ kind: 'project', projectId: clinic.id, never: true });
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    expect([ids(), cloud.state().stopped]).toEqual([['a'], []]);
    world.sessions = [session('a', { panes: [{ paneId: 'a-own', panelIds: [] }, { paneId: 'p', panelIds: [], project: clinic }] })];
    cloud.apply();
    expect([ids(), cloud.state().stopped]).toEqual([[], [{ id: 'a', name: 'Session a', organization: 'acme' }]]);
    cloud.stop();
    const again = start();
    expect(again.state().stopped).toHaveLength(1);
    again.change({ kind: 'keep', sessions: ['a'] });
    expect(again.state().stopped).toEqual([]);
  });

  it('leaves the Session out when the other computer says never', async () => {
    const { world, start, ids } = setup({ remote: async () => true });
    world.sessions = [session('a', { panes: [{ paneId: 'a-own', panelIds: [] }, { paneId: 'far', panelIds: [], computer: 'mini' }] })];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    await until(() => cloud.markOf('a')?.state === 'off');
    expect(ids()).toEqual([]);
  });

  it('saves nothing when what it remembers cannot be read, since a "never" may be in it', () => {
    const { world, groups, start, ids } = setup();
    writeFileSync(path.join(root, 'pane-cloud.json'), '{"version":1,');
    groups.setSaveRule('work', 'acme');
    world.sessions = [session('a')];
    const cloud = start();
    expect(ids()).toEqual([]);
    expect(cloud.markOf('a')?.state).toBe('waiting');
    expect(cloud.neverSaves(shop)).toBe(true);
    expect(readFileSync(path.join(root, 'pane-cloud.json'), 'utf8')).toBe('{"version":1,');
  });

  it('never writes over what it remembers while that cannot be read, also after a delete', async () => {
    const { world, start } = setup({ registry: await serve(() => ({ status: 200, body: me() })) });
    writeFileSync(path.join(root, 'pane-cloud.json'), '{"version":1,');
    world.sessions = [session('a')];
    const cloud = start();
    await cloud.readAccount();
    expect(await cloud.deleteSaved(['a'], 'acme')).toEqual([]);
    await cloud.signOut();
    expect(readFileSync(path.join(root, 'pane-cloud.json'), 'utf8')).toBe('{"version":1,');
  });

  it('never saves a Session that had a Pane in a marked project before Pane Cloud was on, and the question says so', () => {
    const { world, groups, start, ids } = setup();
    world.sessions = [session('a', { past: [clinic] }), session('b')];
    const cloud = start();
    cloud.change({ kind: 'project', projectId: clinic.id, never: true });
    const out = [{ name: 'Session a', reason: 'it had a Pane in Clinic, which is never saved to Pane Cloud' }];
    expect(refusal(() => cloud.change({ kind: 'rule', group: 'work', to: 'acme' }))).toMatchObject({ ask: { sessions: [{ id: 'b' }], out } });
    // The question about a rule from another computer says it too.
    groups.setSaveRule('work', 'acme');
    expect(cloud.state().asks?.[0]).toMatchObject({ sessions: [{ id: 'b' }], out, fresh: true });
    cloud.change({ kind: 'answer', organization: 'acme', sessions: ['b'], yes: true });
    expect(ids()).toEqual(['b']);
  });
});

describe('says so first', () => {
  it('refuses a rule, a move and an unmarked project that start saving unasked, and changes nothing', () => {
    const { world, groups, start, ids } = setup();
    const saving = groups.create({ name: 'Storefront' });
    const personal = groups.create({ name: 'Personal' });
    world.sessions = [session('photos', { groupId: personal.id }), session('chart', { panes: [{ paneId: 'chart-own', panelIds: [] }, { paneId: 'p', panelIds: [], project: clinic }] })];
    const cloud = start();
    cloud.change({ kind: 'project', projectId: clinic.id, never: true });
    // Asked even when no Session here starts: its Sessions may be on the person's other computers.
    expect(() => cloud.change({ kind: 'rule', group: saving.id, to: 'acme' })).toThrow(/Acme/);
    agree(cloud, { kind: 'rule', group: saving.id, to: 'acme' });
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });

    expect(() => cloud.change({ kind: 'rule', group: personal.id, to: 'acme' })).toThrow(/Session photos/);
    expect(() => cloud.refuseUnaskedMove(['photos'], saving.id)).toThrow(/everyone in Acme/);
    expect(() => cloud.change({ kind: 'project', projectId: clinic.id, never: false })).toThrow(/Session chart/);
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
    expect(() => cloud.refuseUnaskedMove(['a'], two.id)).not.toThrow();
    agree(cloud, { kind: 'rule', group: one.id, to: 'acme' });
    agree(cloud, { kind: 'rule', group: two.id, to: 'acme' });
    expect(() => cloud.refuseUnaskedMove(['a'], two.id)).not.toThrow();
    expect(() => cloud.refuseUnaskedMove(['a'], null)).not.toThrow();
    agree(cloud, { kind: 'rule', group: two.id, to: 'globex' });
    expect(() => cloud.refuseUnaskedMove(['a'], two.id)).toThrow(/Session a/);
  });
});

describe('the file for Agent Farm', () => {
  it('gives a Session an id Agent Farm takes, since Pane’s own start with an underscore', async () => {
    const { world, start, ids } = setup();
    const id = '__orchestration_session_11111111-1111-4111-8111-111111111111__';
    world.sessions = [session(id)];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    expect(ids()).toEqual(['orchestration_session_11111111-1111-4111-8111-111111111111']);
    await until(() => cloud.markOf(id)?.state === 'saved');
    expect(cloud.change({ kind: 'rule', group: 'work', to: null })).toEqual([id]);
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
      agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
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
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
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
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    // One archived before anything was saved stays out.
    world.sessions = [{ ...world.sessions[0], archived: true }, world.sessions[1], session('ancient', { archived: true })];
    cloud.apply();
    expect(listed().map(entry => [entry.id, entry.ended_at])).toEqual([['old', null], ['new', null]]);
    world.alive = false;
    await until(() => listed().some(entry => entry.ended_at !== null));
    expect(listed().map(entry => entry.id)).toEqual(['new', 'old']);
  }, 12_000);
});

describe('the person’s yes', () => {
  const later = () => new Date(Date.now() + 1_000).toISOString();

  it('sends nothing when a rule arrives from another computer until each Session was listed and allowed, once', () => {
    const { world, groups, start, ids } = setup();
    world.sessions = [session('family'), session('old', { archived: true })];
    let cloud = start();
    groups.setSaveRule('work', 'acme');
    expect(ids()).toEqual([]);
    expect(cloud.markOf('family')).toMatchObject({ state: 'waiting', reason: expect.stringContaining('yes') });
    // One that shows up while the dialog is open wasn't listed, so the yes isn't for it.
    world.sessions = [...world.sessions, session('late')];
    cloud.apply();
    const listed = ['family', 'old', 'late'].map(id => ({ id, name: id === 'old' ? 'Session old (archived)' : `Session ${id}` }));
    expect(refusal(() => cloud.change({ kind: 'answer', organization: 'acme', sessions: ['family', 'old'], yes: true }))).toMatchObject({ ask: { organization: 'acme', sessions: listed } });
    expect(ids()).toEqual([]);
    cloud.change({ kind: 'answer', organization: 'acme', sessions: ['late'], yes: false });
    // Those already answered aren't asked about again.
    expect(refusal(() => cloud.change({ kind: 'answer', organization: 'acme', sessions: ['late'], yes: true }))).toMatchObject({ ask: { sessions: listed.slice(0, 2) } });
    cloud.change({ kind: 'answer', organization: 'acme', sessions: ['family', 'old'], yes: true });
    expect(ids()).toEqual(['family']);
    expect(cloud.markOf('late')).toMatchObject({ state: 'off', reason: expect.stringContaining('no') });
    cloud.stop();
    cloud = start();
    world.sessions = [session('family'), session('old'), session('late'), session('new', { startedAt: later() })];
    cloud.apply();
    // The yes was for those listed, not for ones started later.
    expect(ids().sort()).toEqual(['family', 'old']);
    expect(refusal(() => cloud.change({ kind: 'answer', organization: 'acme', sessions: [], yes: true }))).toMatchObject({ ask: { sessions: [{ id: 'new' }] } });
  });

  it('covers Sessions started later only in the group whose rule was set here, and no copy of that rule', () => {
    const { world, groups, start, ids } = setup();
    const store = groups.create({ name: 'Storefront' });
    const personal = groups.create({ name: 'Personal' });
    const cloud = start();
    const started = (id: string, groupId?: string) => { world.sessions = [...world.sessions, session(id, { groupId, startedAt: later() })]; cloud.apply(); return ids().includes(id); };
    agree(cloud, { kind: 'rule', group: store.id, to: 'acme' });
    expect(started('next', store.id)).toBe(true);
    // The same rule on another group, as an agent or another computer can send it.
    groups.apply([{ ...groups.get(personal.id), save: groups.get(store.id).save }]);
    expect(started('diary', personal.id)).toBe(false);
    // A yes to moving one Session, or to the waiting ones, is for those alone.
    world.sessions = [...world.sessions, session('photos')];
    cloud.apply();
    const asked = refusal(() => cloud.refuseUnaskedMove(['photos'], personal.id));
    if (!(asked instanceof PaneCloudAskError)) throw new Error('not asked');
    const starting = cloud.refuseUnaskedMove(['photos'], personal.id, [asked.ask]);
    world.sessions = world.sessions.map(one => one.id === 'photos' ? { ...one, groupId: personal.id } : one);
    cloud.answer(starting, true);
    cloud.change({ kind: 'answer', organization: 'acme', sessions: ['diary'], yes: true });
    expect(ids().sort()).toEqual(['diary', 'next', 'photos']);
    expect(started('after-move', personal.id)).toBe(false);
    const fresh = groups.create({ name: 'Fresh' });
    expect(started('in-fresh', fresh.id)).toBe(false);
    expect(refusal(() => cloud.change({ kind: 'rule', group: fresh.id, to: 'acme' }))).toMatchObject({ ask: { organization: 'acme', sessions: [{ id: 'in-fresh' }] } });
    agree(cloud, { kind: 'rule', group: fresh.id, to: 'acme' });
    expect(started('in-fresh-later', fresh.id)).toBe(true);
    // Said once, the same rule isn't asked about again.
    expect(cloud.change({ kind: 'rule', group: fresh.id, to: 'acme' })).toEqual([]);
  });

  it('asks again, with nothing changed, when the list or the organization is no longer what was asked', () => {
    const { world, groups, start, ids } = setup();
    const work = groups.create({ name: 'Shop work' });
    world.sessions = [session('shop', { groupId: work.id }), session('diary')];
    const cloud = start();
    const ask = (organization: string, ...listed: string[]) => ({ organization, sessions: listed.map(id => ({ id, name: `Session ${id}` })) });
    const rule = { kind: 'rule', group: work.id, to: 'acme' } as const;
    expect(refusal(() => cloud.change(rule))).toMatchObject({ ask: ask('acme', 'shop') });
    world.sessions = world.sessions.map(one => one.id === 'diary' ? { ...one, groupId: work.id } : one);
    cloud.apply();
    expect(refusal(() => cloud.change(rule, [ask('acme', 'shop')]))).toMatchObject({ ask: ask('acme', 'shop', 'diary') });
    expect([ids(), groups.get(work.id).save?.to ?? null]).toEqual([[], null]);
    // The group's rule changed while the question about moving one there was open.
    world.sessions = [...world.sessions, session('notes', { groupId: undefined })];
    groups.setSaveRule('work', 'globex');
    expect(refusal(() => cloud.refuseUnaskedMove(['notes'], 'work', [ask('acme', 'notes')]))).toMatchObject({ ask: ask('globex', 'notes') });
    expect(cloud.refuseUnaskedMove(['notes'], 'work', [ask('globex', 'notes')])).toMatchObject([{ id: 'notes', to: 'globex' }]);
  });

  it('names the group’s Sessions that stay out, and why', () => {
    const { world, groups, start } = setup();
    const other = groups.create({ name: 'Other' });
    const inClinic = { panes: [{ paneId: 'p', panelIds: [], project: clinic }] };
    world.sessions = [session('shop'), session('chart', inClinic), session('linux', { wsl: true }), session('gone', { moved: true }), session('elsewhere', { groupId: other.id, ...inClinic })];
    const cloud = start();
    cloud.change({ kind: 'project', projectId: clinic.id, never: true });
    expect(refusal(() => cloud.change({ kind: 'rule', group: 'work', to: 'acme' }))).toMatchObject({ ask: {
      sessions: [{ id: 'shop', name: 'Session shop' }],
      out: [{ name: 'Session chart', reason: 'it has a Pane in Clinic, which is never saved to Pane Cloud' }, { name: 'Session linux', reason: 'Sessions that run in WSL can’t be saved yet' }],
    } });
  });

  it('asks once per organization', () => {
    const { world, groups, start, ids } = setup();
    const [one, two] = ['One', 'Two'].map(name => groups.create({ name }));
    const inClinic = (id: string, groupId: string) => session(id, { groupId, panes: [{ paneId: `${id}-own`, panelIds: [] }, { paneId: `${id}-p`, panelIds: [], project: clinic }] });
    world.sessions = [inClinic('a', one.id), inClinic('b', two.id)];
    const cloud = start();
    cloud.change({ kind: 'project', projectId: clinic.id, never: true });
    agree(cloud, { kind: 'rule', group: one.id, to: 'acme' });
    agree(cloud, { kind: 'rule', group: two.id, to: 'globex' });
    const allow = { kind: 'project', projectId: clinic.id, never: false } as const;
    const acme = { organization: 'acme', sessions: [{ id: 'a', name: 'Session a' }] };
    const globex = { organization: 'globex', sessions: [{ id: 'b', name: 'Session b' }] };
    expect(refusal(() => cloud.change(allow))).toMatchObject({ ask: acme });
    expect(refusal(() => cloud.change(allow, [acme]))).toMatchObject({ ask: globex });
    expect(ids()).toEqual([]);
    cloud.change(allow, [acme, globex]);
    expect(ids().sort()).toEqual(['a', 'b']);
  });

  it('ends with the sign-in it was given for, and when the service address changes', async () => {
    const { world, start, signIn, ids } = setup({ registry: await serve(() => ({ status: 200, body: me() })) });
    world.sessions = [session('a')];
    const cloud = start();
    const again = async () => { await cloud.readAccount(); agree(cloud, { kind: 'answer', organization: 'acme', sessions: ['a'], yes: true }); expect(ids()).toEqual(['a']); };
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    expect(ids()).toEqual(['a']);
    // It ended by itself, and someone signed in again.
    signIn('another-token');
    cloud.apply();
    expect([ids(), cloud.markOf('a')?.state]).toEqual([[], 'waiting']);
    await again();
    world.address = 'http://127.0.0.1:2';
    cloud.apply();
    expect(ids()).toEqual([]);
    await again();
    cloud.stop();
    start();
    expect(ids()).toEqual(['a']);
  });

  it('ends every yes in a group turned off and on again, here or on another computer, also after a restart, and when signing out', async () => {
    const { world, groups, start, ids } = setup();
    const other = groups.create({ name: 'Other' });
    world.sessions = [session('a'), session('b', { groupId: other.id })];
    let cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    agree(cloud, { kind: 'rule', group: other.id, to: 'acme' });
    expect(cloud.state().agreed).toEqual(['work', other.id]);
    cloud.change({ kind: 'rule', group: 'work', to: null });
    expect(ids()).toEqual(['b']);
    expect(refusal(() => cloud.change({ kind: 'rule', group: 'work', to: 'acme' }))).toMatchObject({ ask: { sessions: [{ id: 'a' }] } });
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    expect(ids().sort()).toEqual(['a', 'b']);
    cloud.stop();
    // Another computer turned it off and on while Pane was closed here: only the time of the rule tells.
    groups.setSaveRule('work', null);
    groups.setSaveRule('work', 'acme');
    cloud = start();
    expect([ids(), cloud.state().agreed]).toEqual([['b'], [other.id]]);
    world.sessions = [...world.sessions, session('new', { startedAt: later() })];
    cloud.apply();
    expect(ids()).toEqual(['b']);
    expect(cloud.state().asks).toMatchObject([{ sessions: [{ id: 'a' }, { id: 'new' }], fresh: true }]);
    cloud.change({ kind: 'answer', organization: 'acme', sessions: ['a', 'new'], yes: true });
    // Saying yes to that rule here leaves it, and the yes on the other computer, as they are.
    const { save } = groups.get('work');
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    expect([groups.get('work').save, cloud.state().agreed]).toEqual([save, ['work', other.id]]);
    expect(ids()).toHaveLength(3);
    await cloud.signOut();
    expect(ids()).toEqual([]);
  });

  it('ends a yes to a group’s rule that an earlier version kept, so a new Session there waits too', () => {
    const { world, start, ids } = setup();
    world.sessions = [session('a')];
    let cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    cloud.stop();
    // Such a version kept no `rules`.
    const file = path.join(root, 'pane-cloud.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), rules: undefined }));
    cloud = start();
    cloud.change({ kind: 'answer', organization: 'acme', sessions: ['a'], yes: false });
    world.sessions = [...world.sessions, session('new', { startedAt: later() })];
    cloud.apply();
    expect([ids(), cloud.state().agreed]).toEqual([[], []]);
    expect(cloud.state().asks).toMatchObject([{ sessions: [{ id: 'new' }], fresh: true }]);
  });

  it('keeps what is still to be asked about each organization apart', () => {
    const { world, groups, start } = setup();
    const other = groups.create({ name: 'Other' });
    world.sessions = [session('a'), session('b', { groupId: other.id })];
    const cloud = start();
    groups.setSaveRule('work', 'acme');
    groups.setSaveRule(other.id, 'globex');
    cloud.change({ kind: 'answer', organization: 'acme', sessions: ['a'], yes: false });
    expect(cloud.state().asks).toMatchObject([{ organization: 'acme', sessions: [{ id: 'a' }], fresh: false }, { organization: 'globex', sessions: [{ id: 'b' }], fresh: true }]);
  });

  it('ends with the group: one deleted here that another computer brings back sends nothing before a new yes', () => {
    const { world, groups, start, ids } = setup();
    world.sessions = [session('a')];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    const elsewhere = { ...groups.get('work'), name: 'Work renamed', updatedAt: Date.now() + 60_000 };
    groups.delete('work');
    expect(ids()).toEqual([]);
    groups.apply([elsewhere]);
    expect(groups.get('work').save?.to).toBe('acme');
    world.sessions = [...world.sessions, session('new', { startedAt: later() })];
    cloud.apply();
    expect(ids()).toEqual([]);
    expect(cloud.state().asks?.[0]?.sessions.map(({ id }) => id)).toEqual(['a', 'new']);
  });

  it('counts archived Sessions in the question, and restoring one never starts saving it', () => {
    const { world, groups, start, ids } = setup();
    const personal = groups.create({ name: 'Personal' });
    const store = groups.create({ name: 'Storefront' });
    world.sessions = [session('notes', { groupId: personal.id, archived: true })];
    const cloud = start();
    const asked = { ask: { organization: 'acme', sessions: [{ id: 'notes', name: 'Session notes (archived)' }] } };
    agree(cloud, { kind: 'rule', group: store.id, to: 'acme' });
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    expect(refusal(() => cloud.refuseUnaskedMove(['notes'], store.id))).toMatchObject(asked);
    expect(refusal(() => cloud.change({ kind: 'rule', group: personal.id, to: 'acme' }))).toMatchObject(asked);
    world.sessions = [session('notes')];
    cloud.apply();
    expect(ids()).toEqual([]);
  });

  it('says so and saves nothing when what it remembered is gone', () => {
    const { world, groups, start, ids } = setup();
    rmSync(path.join(root, 'pane-cloud.json'));
    groups.setSaveRule('work', 'acme');
    world.sessions = [session('a')];
    const cloud = start();
    expect(ids()).toEqual([]);
    expect(cloud.markOf('a')?.reason).toContain('missing');
    expect(() => cloud.change({ kind: 'answer', organization: 'acme', sessions: ['a'], yes: true })).toThrow(/missing/);
  });
});

describe('a Session from another computer', () => {
  it('stays out when that computer never saves it or can’t say, and sends nothing while it arrives', () => {
    const { world, start, ids } = setup();
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    const from = (id: string, may: 'save' | 'never' | 'unknown', moved = false) => session(id, { moved, arrival: { may }, startedAt: new Date(Date.now() + 1_000).toISOString() });
    world.sessions = [from('fine', 'save', true), from('chart', 'never', true), from('older', 'unknown', true)];
    cloud.apply();
    expect([ids(), cloud.markOf('fine')]).toEqual([[], undefined]);
    world.sessions = [from('fine', 'save'), from('chart', 'never'), from('older', 'unknown')];
    cloud.apply();
    // Nobody was asked about it on this computer.
    expect(ids()).toEqual([]);
    cloud.change({ kind: 'answer', organization: 'acme', sessions: ['fine'], yes: true });
    expect(ids()).toEqual(['fine']);
    expect(cloud.markOf('chart')).toMatchObject({ state: 'off', reason: expect.stringContaining('never saved') });
    expect(cloud.markOf('older')).toMatchObject({ state: 'off', reason: expect.stringContaining('couldn’t say') });
  });

  it('takes along whether it may be saved, also from a third computer, and what is held back', async () => {
    let never: boolean | undefined;
    const { world, start } = setup({ remote: async () => never });
    const far = { paneId: 'far', panelIds: [], computer: 'mini' };
    world.sessions = [session('a', { panes: [{ paneId: 'a-own', panelIds: [] }, { paneId: 'p', panelIds: [], project: clinic }] }), session('b', { panes: [far] }), session('c', { panes: [{ paneId: 'c-own', panelIds: [] }] }), session('private')];
    world.tabs = [tab('one', 'c-own', { conversation: 'shared' }), tab('two', 'private-own', { conversation: 'shared' })];
    const cloud = start();
    cloud.change({ kind: 'project', projectId: clinic.id, never: true });
    world.sessions = [session('a'), ...world.sessions.slice(1)];
    expect(await cloud.arrival('a')).toEqual({ may: 'never' });
    expect(await cloud.arrival('b')).toEqual({ may: 'unknown' });
    never = false;
    expect(await cloud.arrival('b')).toEqual({ may: 'save' });
    never = true;
    expect(await cloud.arrival('b')).toEqual({ may: 'never' });
    expect(await cloud.arrival('c')).toEqual({ may: 'save', held: ['shared'] });
  });
});

describe('conversations of another Session', () => {
  it('are never sent with a saved one, and the mark names them', () => {
    const { world, groups, start, listed } = setup();
    const personal = groups.create({ name: 'Personal' });
    const own = (id: string) => ({ paneId: `${id}-own`, panelIds: [] });
    const worker = { paneId: 'p', panelIds: [] };
    const diary = (more: Partial<CloudSession> = {}) => session('diary', { groupId: personal.id, ...more });
    world.sessions = [diary({ panes: [own('diary'), worker] }), session('work')];
    world.tabs = [tab('taxes', 'p', { launch: 'taxes-launch' }), tab('lead', 'work-own'), tab('notes', 'diary-own', { launch: 'notes-launch', conversation: 'notes-talk' })];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    // Its Pane leaves the private Session for the saved one.
    world.sessions = [diary(), session('work', { panes: [own('work'), worker] })];
    cloud.apply();
    expect(JSON.stringify(listed())).toContain('launch-lead');
    expect(JSON.stringify(listed())).not.toContain('taxes-launch');
    expect(cloud.markOf('work')?.missing?.join()).toContain('taxes');
    // A private conversation resumed in the saved one, the private Session archived and its tab closed, then gone.
    world.sessions = [diary({ archived: true }), session('work', { panes: [own('work'), worker] })];
    world.tabs = [tab('lead', 'work-own'), tab('again', 'work-own', { launch: 'second-launch', conversation: 'notes-talk' })];
    cloud.apply();
    expect(JSON.stringify(listed())).not.toContain('second-launch');
    world.sessions = [world.sessions[1]];
    cloud.apply();
    expect(JSON.stringify(listed())).not.toContain('second-launch');
    expect(cloud.markOf('work')?.missing?.join()).toContain('again');
  });

  it('stay held back once a saved one went on in a private Session or in no Session, after that tab closed', () => {
    const { world, groups, start, listed } = setup();
    const personal = groups.create({ name: 'Personal' });
    world.sessions = [session('diary', { groupId: personal.id }), session('work')];
    const own = [tab('one', 'work-own', { launch: 'l1' }), tab('two', 'work-own', { launch: 'l2' }), tab('three', 'work-own', { launch: 'l3' })];
    world.tabs = own;
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    world.tabs = [...own, tab('private', 'diary-own', { launch: 'l1' }), tab('loose', 'somewhere', { launch: 'l2' })];
    cloud.apply();
    world.tabs = own;
    cloud.apply();
    expect(listed()[0].agents.map(agent => agent.launch)).toEqual(['l3']);
  });
});

describe('a Pane that joins a Session', () => {
  it('doesn’t bring the tabs that were open before, and the mark names them', () => {
    const { world, start, listed } = setup();
    const at = (minute: number) => `2026-12-20T10:0${minute}:00.000Z`;
    world.sessions = [session('work', { panes: [{ paneId: 'work-own', panelIds: [] }, { paneId: 'p', panelIds: [], joinedAt: at(5) }] })];
    world.tabs = [tab('lead', 'work-own', { openedAt: at(1) }), tab('loose', 'p', { openedAt: at(4), conversation: 'loose-talk' }), tab('worker', 'p', { openedAt: at(6) })];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    const launches = () => listed()[0].agents.map(agent => agent.launch);
    expect(launches()).toEqual(['launch-lead', 'launch-worker']);
    expect(cloud.markOf('work')?.missing?.join()).toContain('loose (its tab was open before its Pane joined');
    // The same conversation goes on in a new tab.
    world.tabs = [...world.tabs, tab('again', 'p', { openedAt: at(7), conversation: 'loose-talk' })];
    cloud.apply();
    expect(launches()).toEqual(['launch-lead', 'launch-worker']);
  });

  it('saves a chat that was moved into a Session of its own, though Pane last saw it in the Pane it came from', () => {
    const { world, start, listed } = setup();
    const at = (minute: number) => `2026-12-20T10:0${minute}:00.000Z`;
    world.sessions = [session('moved', { promoted: true, panes: [{ paneId: 'moved-own', panelIds: [] }, { paneId: 'p', panelIds: [], joinedAt: at(5) }] })];
    const chat = { openedAt: at(1), conversation: 'chat' };
    const cloud = start();
    world.tabs = [tab('chat', 'p', chat), tab('neighbour', 'p', { openedAt: at(2) })];
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    const launches = () => listed()[0].agents.map(agent => agent.launch);
    expect(launches()).toEqual([]);
    world.tabs = [tab('chat', 'moved-own', chat), tab('neighbour', 'p', { openedAt: at(2) })];
    cloud.apply();
    // The other tab of the Pane that joined stays out.
    expect(launches()).toEqual(['launch-chat']);
    expect(cloud.markOf('moved')?.missing).toEqual(['tabs closed before Pane Cloud was on', 'neighbour (its tab was open before its Pane joined this Session)']);
  });
});

describe('deleting what was saved', () => {
  /** The service: whether the person is a member, and what a delete answers. */
  const service = (answer: { member: boolean; status: number; retryAfter?: number }) => serve(({ method, url }) =>
    url === '/v1/me' ? { status: 200, body: me() } : !answer.member ? { status: 404 } : method === 'DELETE' ? answer : { status: 200 });

  it('ends the yes, so a restored Session is saved again only after a new question', async () => {
    const { world, start, ids } = setup({ registry: await service({ member: true, status: 200 }) });
    const id = '__orchestration_session_1__';
    world.sessions = [session(id)];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    expect(ids()).toHaveLength(1);
    // Archived and sent to its end, then deleted from the organization's page, which knows the service's id.
    world.sessions = [session(id, { archived: true, moved: true })];
    cloud.apply();
    world.sessions = [session(id, { archived: true })];
    cloud.change({ kind: 'answer', organization: 'acme', sessions: [id], yes: true });
    expect(await cloud.deleteSaved(['orchestration_session_1'], 'acme')).toEqual([]);
    world.sessions = [session(id)];
    cloud.apply();
    expect(ids()).toEqual([]);
    expect(cloud.state().stopped).toEqual([]);
    cloud.change({ kind: 'answer', organization: 'acme', sessions: [id], yes: true });
    expect(ids()).toHaveLength(1);
  }, 12_000);

  it('says it worked only when the service says it is gone', async () => {
    const answer = { member: true, status: 500 };
    const { world, start } = setup({ registry: await service(answer) });
    world.sessions = [session('a')];
    const cloud = start();
    expect(await cloud.deleteSaved(['a'], 'acme')).toEqual(['a']);
    Object.assign(answer, { status: 404 });
    expect(await cloud.deleteSaved(['a'], 'acme')).toEqual([]);
    // No longer a member: the service answers 404 as well.
    Object.assign(answer, { member: false });
    expect(await cloud.deleteSaved(['a'], 'acme')).toEqual(['a']);
    // Not now is neither a no nor gone.
    Object.assign(answer, { member: true, status: 503, retryAfter: 60 });
    await expect(cloud.deleteSaved(['a'], 'acme')).rejects.toMatchObject({ code: SAVED_PROBLEMS.later });
  }, 12_000);
});

it('takes no endless answer about who is signed in', async () => {
  let padding = 9 * 1024 * 1024;
  const registry = await serve(() => ({ status: 200, body: { ...me(), padding: ' '.repeat(padding) } }));
  const { start, signIn } = setup({ registry });
  signIn('another-token');
  const cloud = start();
  await cloud.readAccount();
  expect(cloud.state().signedIn).toBeUndefined();
  padding = 0;
  await cloud.readAccount();
  expect(cloud.state().signedIn?.login).toBe('maya-example');
});

describe('who is signed in', () => {
  it('goes by keys: two organizations with one name stay apart, and a renamed one keeps its rule', async () => {
    let organizations = [{ key: 'org-1', name: 'acme labs' }, { key: 'org-2', name: 'acme labs' }];
    const { world, start, listed } = setup({ registry: await serve(() => ({ status: 200, body: me(organizations) })) });
    world.sessions = [session('a')];
    const cloud = start();
    await cloud.readAccount();
    agree(cloud, { kind: 'rule', group: 'work', to: 'org-2' });
    expect(listed().map(entry => entry.organization)).toEqual(['org-2']);
    expect(cloud.state()).toMatchObject({ signedIn: { id: maya.id, organizations: ['org-1', 'org-2'] }, names: [...organizations, ...names] });
    organizations = [organizations[0], { key: 'org-2', name: 'Globex & $& Co' }];
    await cloud.readAccount();
    expect(listed().map(entry => entry.organization)).toEqual(['org-2']);
    expect(cloud.state().names).toContainEqual({ key: 'org-2', name: 'Globex & $& Co' });
    expect(refusal(() => cloud.change({ kind: 'rule', group: 'work', to: 'org-1' }))).toMatchObject({ message: expect.stringMatching(/everyone in acme labs can/) });
  });

  it('asks nothing and saves nothing for an organization that isn’t in the answer, and names none by its key', () => {
    const { world, groups, start, ids } = setup();
    groups.setSaveRule('work', 'org-9');
    world.sessions = [session('a'), session('b', { groupId: undefined })];
    const cloud = start();
    expect([ids(), cloud.state().ask]).toEqual([[], undefined]);
    expect(cloud.markOf('a')).toMatchObject({ state: 'waiting', reason: expect.stringContaining('isn’t in that organization') });
    expect(refusal(() => cloud.change({ kind: 'rule', group: 'work', to: 'org-9' }))).toMatchObject({ code: SAVED_PROBLEMS.notMember, message: expect.not.stringContaining('org-9') });
    expect(cloud.refuseUnaskedMove(['b'], 'work')).toEqual([]);
  });

  it('knows who and where while the service can’t be reached, and only the names once signed out', async () => {
    const { world, start, ids } = setup();
    world.sessions = [session('a')];
    const cloud = start();
    expect(await cloud.readAccount()).toBe(false);
    expect(cloud.state()).toMatchObject({ signedIn: maya, names });
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    expect(ids()).toEqual(['a']);
    await cloud.signOut();
    const { signedIn, signIn } = cloud.state();
    expect([signedIn, signIn, cloud.state().names]).toEqual([undefined, undefined, names]);
  });

  it('takes 503 for later, never for signed out, and asks again when it was told to', async () => {
    let status = 503;
    const registry = await serve(() => ({ status, body: status === 200 ? me() : { error: 'busy' }, retryAfter: status === 503 ? 1 : undefined }));
    const { start, signIn } = setup({ registry });
    signIn('first-time');
    const cloud = start();
    await cloud.readAccount();
    expect(cloud.state()).toMatchObject({ signIn: { checking: true } });
    status = 200;
    await until(() => cloud.state().signedIn?.id === maya.id);
    status = 503;
    expect(await cloud.readAccount()).toBe(false);
    expect(cloud.state().signedIn).toEqual(maya);
    status = 401;
    await cloud.readAccount();
    expect([cloud.state().signedIn, cloud.state().signIn]).toEqual([undefined, undefined]);
  }, 12_000);
});

describe('starting and the sender', () => {
  it('leaves no trace until it is used, then goes on after a restart', async () => {
    const { world, groups, start, signIn, file, runs } = setup({ unused: true, registry: await serve(() => ({ status: 200, body: me() })) });
    const memory = path.join(root, 'pane-cloud.json');
    world.sessions = [session('a')];
    world.tabs = [tab('lead', 'a-own')];
    let cloud = start();
    groups.create({ name: 'Storefront' });
    expect([existsSync(file), existsSync(memory), runs()]).toEqual([false, false, []]);
    // What signing in starts with.
    cloud.startSignIn();
    expect(existsSync(memory)).toBe(true);
    await until(() => cloud.state().signIn === undefined);
    signIn();
    await cloud.readAccount();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
    await until(() => cloud.markOf('a')?.state === 'saved');
    cloud.stop();
    cloud = start();
    await until(() => cloud.markOf('a')?.state === 'saved');
  }, 12_000);

  it('a rule from another computer starts it, and nothing is sent', () => {
    const { world, groups, start, ids, runs } = setup({ unused: true });
    world.sessions = [session('a')];
    const cloud = start();
    groups.setSaveRule('work', 'acme');
    expect([ids(), runs(), cloud.markOf('a')?.state]).toEqual([[], [], 'waiting']);
  });

  it('stays off with an Agent Farm that cannot save, and takes away the file one that could left', () => {
    const { groups, file, start } = setup({ available: false });
    writeFileSync(file, '{"sessions":[]}');
    groups.setSaveRule('work', 'acme');
    const cloud = start();
    expect(cloud.state()).toMatchObject({ available: false });
    expect(existsSync(file)).toBe(false);
    expect(refusal(() => cloud.change({ kind: 'rule', group: 'work', to: 'acme' }))).toMatchObject({ code: 'ERR_PANE_CLOUD_OFF' });
  });

  it('starts one sender again when it ends, and goes on after a restart', async () => {
    const { world, start, runs, ids } = setup();
    world.sessions = [session('a')];
    const cloud = start();
    agree(cloud, { kind: 'rule', group: 'work', to: 'acme' });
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
    there.apply(here.all());
    expect(there.list().map(item => item.name)).toEqual(['Personal']);
    there.setSaveRule(group.id, null);
    // An older Pane edits the group and drops the rule.
    const older: SessionGroup[] = here.all().map(({ save: _dropped, ...rest }) => ({ ...rest, description: 'Mine', updatedAt: 9_000 }));
    const merged = mergeSessionGroups(here.all(), older, there.all());
    expect(merged.find(item => item.id === group.id)).toMatchObject({ description: 'Mine', save: { to: null } });
    const at = 5;
    const tie = (first: string | null, second: string | null) => mergeSessionGroups([{ ...group, save: { to: first, at } }], [{ ...group, save: { to: second, at } }])[0].save?.to;
    expect([tie('acme', null), tie(null, 'acme')]).toEqual([null, null]);
  });
});
