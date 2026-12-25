import { describe, expect, it } from 'vitest';

import { readOnlyToken } from '@shared/types/accessLevel';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { addHost, addHosts, EMPTY_HOSTS, loadHosts, removeHost, saveHosts, type KeyValueStore } from './hosts';

function profile(label: string, baseUrl: string, token: string): RemotePaneConnectionProfile {
  return { id: `${label}:${baseUrl}:${token.slice(-8)}`, label, baseUrl, token, transport: 'http+sse' };
}

const office = profile('Office', 'https://office.tail1234.ts.net', 'token-office-aaaaaaaa');
const laptop = profile('Laptop', 'http://127.0.0.1:42137', 'token-laptop-bbbbbbbb');

function memoryStore(): KeyValueStore & { keys(): string[] } {
  const values = new Map<string, string>();
  return {
    getItem: async key => values.get(key) ?? null,
    setItem: async (key, value) => { values.set(key, value); },
    deleteItem: async key => { values.delete(key); },
    keys: () => [...values.keys()].sort(),
  };
}

describe('saved hosts', () => {
  it('never replaces full access with a read-only pairing, scanned or linked, and does upgrade the other way', () => {
    const full = { id: 'relay:a', label: 'A', baseUrl: 'https://a.runpane.net', token: 'full', transport: 'http+sse' as const };
    const read = { ...full, token: readOnlyToken('a') };
    const hosts = { profiles: [full], activeId: full.id, signedOut: [] };
    expect(addHosts(hosts, [], read).profiles).toEqual([full]);
    expect(addHosts(hosts, [read]).profiles).toEqual([full]);
    const fresh = { ...read, token: 'fresh' };
    expect(addHosts({ profiles: [read], activeId: read.id, signedOut: [] }, [fresh]).profiles).toEqual([fresh]);
    expect(addHosts({ profiles: [read], activeId: read.id, signedOut: [] }, [], full).profiles).toEqual([full]);
  });

  it('never saves the demo computer as a host, whatever code names it', () => {
    expect(() => addHost(EMPTY_HOSTS, profile('studio-mac', 'https://studio-mac.demo.invalid', 'invented-token'))).toThrow(/demo/);
  });

  it('makes a newly paired host the active one', () => {
    const hosts = addHost(addHost(EMPTY_HOSTS, office), laptop);
    expect(hosts.profiles.map(p => p.label)).toEqual(['Office', 'Laptop']);
    expect(hosts.activeId).toBe(laptop.id);
  });

  it('replaces the old pairing when the same host is paired again', () => {
    const repaired = profile('Office', 'https://office.tail1234.ts.net', 'token-office-cccccccc');
    const hosts = addHost(addHost(EMPTY_HOSTS, office), repaired);
    expect(hosts.profiles).toEqual([repaired]);
    expect(hosts.activeId).toBe(repaired.id);
  });

  it('adds the computers a pairing brings along without replacing ones the phone already saved', () => {
    const relay = (id: string, token: string, fingerprint: string): RemotePaneConnectionProfile => ({
      id: `relay:${id}`, label: id, baseUrl: `https://${id}.runpane.net`, token, transport: 'http+sse', relay: { computerId: id, fingerprint },
    });
    const workMac = relay('workmac', 'token-mine', 'fp-mine');
    const saved = addHost(EMPTY_HOSTS, workMac);
    const scanned = relay('stranger', 'token-stranger', 'fp-stranger');

    const hosts = addHosts(saved, [relay('workmac', 'token-from-stranger', 'fp-attacker'), relay('buildbox', 'token-build', 'fp-build')], scanned);

    expect(hosts.profiles.find(p => p.id === 'relay:workmac')).toEqual(workMac);
    expect(hosts.profiles.map(p => p.id).sort()).toEqual(['relay:buildbox', 'relay:stranger', 'relay:workmac']);
    expect(hosts.activeId).toBe('relay:stranger');
  });

  it('replaces a saved computer when its own code is scanned again', () => {
    const before: RemotePaneConnectionProfile = { id: 'relay:workmac', label: 'Work Mac', baseUrl: 'https://workmac.runpane.net', token: 'old', transport: 'http+sse' };
    const after = { ...before, token: 'new' };
    expect(addHosts(addHost(EMPTY_HOSTS, before), [], after).profiles).toEqual([after]);
  });

  it('leaves a computer it signed out of out, across restarts, until its own code is scanned', async () => {
    const relay = (id: string, token: string): RemotePaneConnectionProfile => ({
      id: `relay:${id}`, label: id, baseUrl: `https://${id}.runpane.net`, token, transport: 'http+sse', relay: { computerId: id, fingerprint: 'fp' },
    });
    const store = memoryStore();
    await saveHosts(store, removeHost(addHosts(EMPTY_HOSTS, [relay('laptop', 'first')], relay('studio', 't')), 'relay:laptop'), EMPTY_HOSTS);
    const after = await loadHosts(store);
    expect(after.signedOut).toEqual(['laptop']);

    // The studio's list, and a code of another computer that brings the laptop along.
    expect(addHosts(after, [relay('laptop', 'again')]).profiles.map(p => p.id)).toEqual(['relay:studio']);
    expect(addHosts(after, [relay('laptop', 'again')], relay('mini', 't')).profiles.map(p => p.id)).toEqual(['relay:studio', 'relay:mini']);

    const scanned = addHosts(after, [], relay('laptop', 'scanned'));
    expect(scanned.profiles.map(p => p.token)).toEqual(['t', 'scanned']);
    expect(scanned.signedOut).toEqual([]);
  });

  it('falls back to the next host when the active one is removed', () => {
    const both = addHost(addHost(EMPTY_HOSTS, office), laptop);
    const afterRemove = removeHost(both, laptop.id);
    expect(afterRemove).toEqual({ profiles: [office], activeId: office.id, signedOut: [] });
    expect(removeHost(afterRemove, office.id)).toEqual(EMPTY_HOSTS);
  });

  it('keeps the active host when another one is removed', () => {
    const both = addHost(addHost(EMPTY_HOSTS, office), laptop);
    expect(removeHost(both, office.id).activeId).toBe(laptop.id);
  });

  it('round-trips through storage and deletes a removed host token', async () => {
    const store = memoryStore();
    const both = addHost(addHost(EMPTY_HOSTS, office), laptop);
    await saveHosts(store, both, EMPTY_HOSTS);
    expect(await loadHosts(store)).toEqual(both);

    const onlyOffice = removeHost(both, laptop.id);
    await saveHosts(store, onlyOffice, both);
    expect(await loadHosts(store)).toEqual(onlyOffice);
    const stored = await Promise.all(store.keys().map(key => store.getItem(key)));
    expect(stored.join('\n')).not.toContain(laptop.token);
  });

  it('stores every key in the character set SecureStore accepts', async () => {
    const store = memoryStore();
    await saveHosts(store, addHost(EMPTY_HOSTS, office), EMPTY_HOSTS);
    for (const key of store.keys()) {
      expect(key).toMatch(/^[\w.-]+$/);
    }
  });

  it('ignores corrupt stored data', async () => {
    const store = memoryStore();
    await store.setItem('pane.hosts.index', '{not json');
    expect(await loadHosts(store)).toEqual(EMPTY_HOSTS);
  });
});
