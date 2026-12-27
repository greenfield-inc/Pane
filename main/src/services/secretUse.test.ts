import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneError } from '../../../shared/paneError';
import { PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { registerPaneSecretHandlers } from '../ipc/paneSecrets';
import { ORCHESTRATION_SESSION_STORE_VERSION, type OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import type { SessionGroup } from '../../../shared/types/sessionGroups';
import { DatabaseService } from '../database/database';
import { FakeKeychain } from '../test/fakeKeychain';
import { memoryConfig, memorySecretStore } from '../test/memorySecretStore';
import { openAppStore } from './orchestrationSessionStore';
import { keychainSecretBackend, type PaneSecretStore } from './paneSecrets';
import { ProjectEnvService } from './projectEnvVars';
import { SecretLeaseStore } from './secretLeases';
import { allowSecretInGroup, notePaneJoining, TabSecrets } from './secretUse';
import { sessionGroupStore } from './sessionGroups';

const VALUE = 'pane-canary-groups-41c2';
const AT = '2026-12-01T12:00:00.000Z';

let dir: string;
let secrets: PaneSecretStore;
let clinic: SessionGroup;
let shop: SessionGroup;

/** A Session whose own tab is `<id>-tab` in the Pane `<id>-pane`, with one worker Pane, `<id>-worker`. */
function session(id: string, groupId?: string, more: Partial<OrchestrationSessionRecord> = {}): OrchestrationSessionRecord {
  return {
    id, name: `The ${id} work`, agent: 'claude', internalSessionId: `${id}-pane`,
    panelIds: { claude: `${id}-tab`, codex: `${id}-codex`, cursor: `${id}-cursor`, opencode: `${id}-opencode`, pi: `${id}-pi`, agy: `${id}-agy` },
    goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], activity: [],
    associations: [{ paneId: `${id}-worker`, panelIds: [], attachedAt: AT, source: 'agent' }],
    revision: 1, createdAt: AT, updatedAt: AT, ...(groupId && { groupId }), ...more,
  };
}

const save = (...sessions: OrchestrationSessionRecord[]) => openAppStore().write({ version: ORCHESTRATION_SESSION_STORE_VERSION, sessions });
const from = (paneId?: string, panelId?: string) => new TabSecrets({ paneId, panelId }, secrets);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-secret-use-'));
  vi.stubEnv('PANE_DIR', dir);
  secrets = memorySecretStore(new FakeKeychain());
  clinic = sessionGroupStore(dir).create({ name: 'Clinic' });
  shop = sessionGroupStore(dir).create({ name: 'Storefront' });
  await secrets.set('stripe', 'SHARED', 'for-everyone');
  await secrets.set('stripe', 'LIVE_KEY', VALUE);
  await secrets.setGroups('stripe', 'LIVE_KEY', [shop.id]);
  save(session('shop', shop.id), session('clinic', clinic.id), session('loose'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('which secrets a tab may use', () => {
  it.each([
    ['the Session\'s own tab', 'shop-pane', 'shop-tab', true],
    ['a worker\'s tab', 'shop-worker', 'any', true],
    ['another group\'s Session', 'clinic-pane', 'clinic-tab', false],
    ['another group\'s worker', 'clinic-worker', 'any', false],
    ['a Session in no group', 'loose-pane', 'loose-tab', false],
    ['a tab in no Session', 'plain-pane', 'any', false],
    ['a caller that names no tab', undefined, undefined, false],
  ])('%s', async (_who, paneId, panelId, allowed) => {
    const mine = from(paneId, panelId);
    expect(await mine.read('stripe', 'SHARED')).toBe('for-everyone');
    expect(mine.list('stripe').map(secret => secret.name)).toEqual(allowed ? ['LIVE_KEY', 'SHARED'] : ['SHARED']);
    if (allowed) expect(await mine.read('stripe', 'LIVE_KEY')).toBe(VALUE);
    else await expect(mine.read('stripe', 'LIVE_KEY')).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
  });

  it('counts a Session\'s move at once, both ways', async () => {
    save(session('clinic', shop.id));
    expect(await from('clinic-worker').read('stripe', 'LIVE_KEY')).toBe(VALUE);
    save(session('clinic', clinic.id));
    await expect(from('clinic-worker').read('stripe', 'LIVE_KEY')).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
  });

  it('refuses a value when the Session moved while it was being read', async () => {
    const read = secrets.read.bind(secrets);
    vi.spyOn(secrets, 'read').mockImplementation(async (project, name) => {
      const value = await read(project, name);
      save(session('shop', clinic.id));
      return value;
    });
    await expect(from('shop-worker').read('stripe', 'LIVE_KEY')).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
  });

  it('treats a Pane shared by Sessions of different groups, an archived Session and another computer\'s Pane as no group', () => {
    const shared = { associations: [{ paneId: 'both', panelIds: [], attachedAt: AT, source: 'agent' }] } satisfies Partial<OrchestrationSessionRecord>;
    save(session('shop', shop.id, shared), session('clinic', clinic.id, shared));
    expect(from('both').list('stripe')).toHaveLength(1);
    save(session('shop', shop.id, shared), session('other', shop.id, shared));
    expect(from('both').list('stripe')).toHaveLength(2);
    save(session('shop', shop.id, { archived: true }));
    expect(from('shop-worker').list('stripe')).toHaveLength(1);
    save(session('shop', shop.id, { associations: [{ ...shared.associations[0], machine: { id: 'devbox', label: 'devbox' } }] }));
    expect(from('both').list('stripe')).toHaveLength(1);
  });

  it('gives a new Pane\'s setup its Session\'s secrets before it joins, and only until then', () => {
    notePaneJoining('new-pane', 'shop');
    expect(from('new-pane').list('stripe')).toHaveLength(2);
    notePaneJoining('new-pane', null);
    expect(from('new-pane').list('stripe')).toHaveLength(1);
  });

  it('keeps a deleted group\'s secret from everyone, and a renamed group\'s working', async () => {
    sessionGroupStore(dir).update(shop.id, { name: 'Shopfront' });
    expect(await from('shop-tab-less', 'shop-tab').read('stripe', 'LIVE_KEY')).toBe(VALUE);
    sessionGroupStore(dir).delete(shop.id);
    await expect(from('shop-pane', 'shop-tab').read('stripe', 'LIVE_KEY')).rejects.toMatchObject({ message: expect.stringContaining('works in no group now') });
    expect(secrets.groupsOf('stripe', 'LIVE_KEY')).toEqual([shop.id]);
  });

  it('says why and what to do, without the value', () => {
    const refusal = (paneId: string) => {
      try {
        from(paneId).check('stripe', ['LIVE_KEY']);
      } catch (error) {
        if (error instanceof PaneError) return error;
      }
      throw new Error('expected a refusal');
    };
    expect(refusal('clinic-worker').message).toBe('stripe/LIVE_KEY works only in Storefront, and this Session is in Clinic. Nothing was run or changed.');
    expect(refusal('clinic-worker').next).toContain('runpane secrets request --project stripe --name LIVE_KEY');
    expect(refusal('loose-worker').message).toContain('this Session is in no group');
    expect(refusal('plain-pane').message).toContain('this tab is in no Session');
  });

  it('lets a group in on the person\'s yes, and refuses one deleted since', async () => {
    expect(from('clinic-worker').askFor('stripe', 'LIVE_KEY')).toMatchObject({ group: { name: 'Clinic' }, session: { name: 'The clinic work' }, worksIn: ['Storefront'] });
    expect(from('shop-worker').askFor('stripe', 'LIVE_KEY')).toBeNull();
    expect(() => from('loose-worker').askFor('stripe', 'LIVE_KEY')).toThrow(expect.objectContaining({ code: 'SECRET_NOT_IN_GROUP' }));
    await allowSecretInGroup('stripe', 'LIVE_KEY', clinic.id, secrets);
    expect(await from('clinic-worker').read('stripe', 'LIVE_KEY')).toBe(VALUE);
    expect(await from('shop-worker').read('stripe', 'LIVE_KEY')).toBe(VALUE);
    sessionGroupStore(dir).delete(clinic.id);
    await expect(allowSecretInGroup('stripe', 'SHARED', clinic.id, secrets)).rejects.toMatchObject({ code: 'ERR_GROUP_NOT_FOUND' });
  });
});

describe('every way in', () => {
  function channels() {
    const registry = new PaneCommandRegistry();
    const leases = new SecretLeaseStore({ directory: dir, values: keychainSecretBackend(new FakeKeychain(), 'Pane') });
    registerPaneSecretHandlers({ handle: vi.fn() }, registry, () => secrets, () => leases, () => null, { ...memoryConfig(), on: vi.fn() });
    const call = (paneId: string, channel: string, request: PaneCommandValue) =>
      registry.invokeConnected(channel, [request], new AbortController().signal, { paneId });
    return { registry, call };
  }

  it('running a command: nothing runs with a secret of another group, named or by project', async () => {
    const { registry, call } = channels();
    await expect(call('shop-worker', 'runpane:secrets:resolve', { project: 'stripe' })).resolves.toMatchObject({ values: { LIVE_KEY: VALUE, SHARED: 'for-everyone' } });
    await expect(call('clinic-worker', 'runpane:secrets:resolve', { project: 'stripe', names: ['SHARED', 'LIVE_KEY'] })).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
    await expect(call('clinic-worker', 'runpane:secrets:resolve', { project: 'stripe' })).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP', next: expect.stringContaining('--only SHARED') });
    await expect(call('clinic-worker', 'runpane:secrets:resolve', { project: 'stripe', names: ['SHARED'] })).resolves.toMatchObject({ values: { SHARED: 'for-everyone' } });
    // Another computer is refused every secret, whatever its groups.
    await expect(registry.invokeRemote('runpane:secrets:resolve', [{ project: 'stripe', names: ['LIVE_KEY'] }])).rejects.toMatchObject({ code: 'SECRET_LOCAL_ONLY' });
  });

  it('listing: leaves out other groups\' secrets, and never names a group', async () => {
    const { call } = channels();
    expect(JSON.stringify(await call('clinic-worker', 'runpane:secrets:list', {}))).not.toContain('LIVE_KEY');
    const mine = JSON.stringify(await call('shop-worker', 'runpane:secrets:list', {}));
    expect(mine).toContain('LIVE_KEY');
    expect(mine).not.toContain(shop.id);
  });

  it('saving and deleting: refused outside the group, and a new value inside it keeps the limit', async () => {
    const { call } = channels();
    await expect(call('clinic-worker', 'runpane:secrets:set', { project: 'stripe', name: 'LIVE_KEY', value: 'x' })).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
    await expect(call('clinic-worker', 'runpane:secrets:delete', { project: 'stripe', name: 'LIVE_KEY' })).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
    await expect(call('shop-worker', 'runpane:secrets:delete', { project: 'stripe', name: 'LIVE_KEY' })).rejects.toMatchObject({ code: 'SECRET_IS_LIMITED' });
    await call('shop-worker', 'runpane:secrets:set', { project: 'stripe', name: 'LIVE_KEY', value: 'newer' });
    expect(await secrets.read('stripe', 'LIVE_KEY')).toBe('newer');
    expect(secrets.groupsOf('stripe', 'LIVE_KEY')).toEqual([shop.id]);
  });

  it('filling in the browser: refused outside the group', async () => {
    expect(await from('shop-worker').readLogin('stripe', 'LIVE_KEY')).toMatchObject({ value: VALUE });
    expect(() => from('clinic-worker').fillSites('stripe', 'LIVE_KEY')).toThrow(expect.objectContaining({ code: 'SECRET_NOT_IN_GROUP' }));
    await expect(from('clinic-worker').readLogin('stripe', 'LIVE_KEY')).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
  });

  it('project environment variables: a terminal outside the group starts without the value, and a command there cannot save over it', async () => {
    const db = new DatabaseService(path.join(dir, 'sessions.db'));
    db.initialize();
    try {
      const env = new ProjectEnvService(db, () => new FakeKeychain(), () => secrets, tab => new TabSecrets(tab, secrets));
      const project = db.createProject('shop', '/repos/shop');
      await env.save(project.id, [{ key: 'STRIPE', source: 'secret', project: 'stripe', name: 'LIVE_KEY' }]);
      expect(JSON.stringify(await env.resolve(project.id, null, { paneId: 'shop-worker' }))).toContain(VALUE);
      const outside = JSON.stringify(await env.resolve(project.id, null, { paneId: 'clinic-worker' }));
      expect(outside).not.toContain(VALUE);
      expect(outside).toContain('Storefront');
      const over = [{ key: 'STRIPE', source: 'secret' as const, project: 'stripe', name: 'LIVE_KEY', value: 'x' }];
      await expect(env.save(project.id, over, { agent: { paneId: 'clinic-worker' } })).rejects.toMatchObject({ code: 'SECRET_NOT_IN_GROUP' });
      await env.save(project.id, over);
      expect(secrets.groupsOf('stripe', 'LIVE_KEY')).toEqual([shop.id]);
    } finally {
      db.close();
    }
  });
});
