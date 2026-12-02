import { describe, expect, it, vi } from 'vitest';

import { machineFileName, type SavedStateFiles } from '@/daemon/savedState';
import type { MachineSnapshot } from '@/features/allMachines/allMachinesList';

import { errorKind, oneAtATime, refreshWidgets, type WidgetProfile, type WidgetRefreshDeps } from './widgetRefresh';
import type { WidgetSnapshot } from './widgetSnapshot';

const NOW = Date.parse('2026-11-30T10:24:00Z');

function memoryFiles(): SavedStateFiles & { all: Map<string, string> } {
  const all = new Map<string, string>();
  return {
    all,
    read: name => all.get(name) ?? null,
    write: (name, text) => void all.set(name, text),
    remove: name => void all.delete(name),
    list: () => [...all.keys()],
  };
}

const lists = (paneName: string): MachineSnapshot => ({
  projects: [{ id: 1, name: 'Pane', sessions: [{ id: 'p1', name: paneName, createdAt: new Date(NOW - 60_000).toISOString(), isFavorite: true }] }] as MachineSnapshot['projects'],
});

const devbox: WidgetProfile = { id: 'devbox', name: 'Parsa-DevBox', color: { light: '#7c3aed', dark: '#c4b5fd' } };
const macbook: WidgetProfile = { id: 'macbook', name: 'Parsas-MacBook-Pro', color: { light: '#0e7490', dark: '#67e8f9' } };

function setup(over: Partial<WidgetRefreshDeps<WidgetProfile>> = {}) {
  const files = memoryFiles();
  const written: WidgetSnapshot[] = [];
  let now = NOW;
  const deps: WidgetRefreshDeps<WidgetProfile> = {
    profiles: [devbox, macbook],
    read: async profile => ({ snapshot: lists(`on-${profile.id}`), history: null }),
    files,
    now: () => now,
    clock: at => new Date(at).toISOString().slice(11, 16),
    write: async json => void written.push(JSON.parse(json) as WidgetSnapshot),
    ...over,
  };
  return { deps, files, written, setNow: (next: number) => { now = next; } };
}

describe('refreshWidgets', () => {
  it('reads every saved computer, keeps one entry per computer and writes one snapshot', async () => {
    const { deps, files, written } = setup();
    const snapshot = await refreshWidgets(deps);
    expect(written).toEqual([snapshot]);
    expect(snapshot).toMatchObject({ state: 'ready', updatedAt: NOW, unreachable: null });
    expect(snapshot.pinned.map(row => row.name).sort()).toEqual(['on-devbox', 'on-macbook']);
    expect([...files.all.keys()].sort()).toEqual([machineFileName('devbox'), machineFileName('macbook')].sort());
  });

  it('keeps a computer\'s last answer when it stops answering, drawn as from then', async () => {
    const { deps, written, setNow } = setup();
    await refreshWidgets(deps);
    setNow(NOW + 30 * 60_000);
    await refreshWidgets({ ...deps, read: async profile => {
      if (profile.id === 'macbook') throw new Error('timed out');
      return { snapshot: lists('on-devbox'), history: null };
    } });
    const snapshot = written[1];
    expect(snapshot?.updatedAt).toBe(NOW + 30 * 60_000);
    expect(snapshot?.pinned.find(row => row.name === 'on-macbook')).toMatchObject({ faded: true, detail: 'Offline since 10:24' });
    expect(snapshot?.machines.map(machine => machine.reachable)).toEqual([true, false]);
  });

  it('counts freshness from the last answer when no computer answers', async () => {
    const { deps, written, setNow } = setup({ profiles: [devbox] });
    await refreshWidgets(deps);
    setNow(NOW + 2 * 60 * 60_000);
    await refreshWidgets({ ...deps, read: async () => { throw new Error('offline'); } });
    expect(written[1]).toMatchObject({ state: 'ready', updatedAt: NOW, unreachable: { name: 'Parsa-DevBox', since: '10:24' } });
  });

  it('hands a computer\'s last lists to the next read, for its Ready memory', async () => {
    const seen: Array<MachineSnapshot | undefined> = [];
    const { deps } = setup({ profiles: [devbox] });
    const read: typeof deps.read = async (_profile, previous) => {
      seen.push(previous);
      return { snapshot: lists('on-devbox'), history: null };
    };
    await refreshWidgets({ ...deps, read });
    await refreshWidgets({ ...deps, read });
    expect(seen[0]).toBeUndefined();
    expect(seen[1]?.projects[0]?.name).toBe('Pane');
  });

  it('is loading while a new computer has never answered, and unpaired with none saved', async () => {
    const { deps, written } = setup({ read: async () => { throw new Error('offline'); } });
    await refreshWidgets(deps);
    await refreshWidgets({ ...deps, profiles: [] });
    expect(written.map(snapshot => snapshot.state)).toEqual(['loading', 'unpaired']);
  });

  it('deletes the entry of a computer that is no longer saved', async () => {
    const { deps, files } = setup();
    await refreshWidgets(deps);
    await refreshWidgets({ ...deps, profiles: [devbox] });
    expect([...files.all.keys()]).toEqual([machineFileName('devbox')]);
  });

  it('reads a file it cannot use as missing', async () => {
    const { deps, files, written } = setup({ profiles: [devbox], read: async () => { throw new Error('offline'); } });
    files.write(machineFileName('devbox'), '{"version":0}');
    await refreshWidgets(deps);
    files.write(machineFileName('devbox'), 'not json');
    await refreshWidgets(deps);
    expect(written.map(snapshot => snapshot.state)).toEqual(['loading', 'loading']);
  });
});

describe('oneAtATime', () => {
  it('follows a run with one more when it was asked for again meanwhile', async () => {
    const gates: Array<() => void> = [];
    const run = vi.fn(() => new Promise<void>(resolve => gates.push(resolve)));
    const refresh = oneAtATime(run);
    const first = refresh();
    const second = refresh();
    const third = refresh();
    expect(run).toHaveBeenCalledTimes(1);
    gates[0]?.();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    gates[1]?.();
    await Promise.all([first, second, third]);
    expect(run).toHaveBeenCalledTimes(2);
    // Nothing is left over: the next call is a run of its own.
    const next = refresh();
    gates[2]?.();
    await next;
    expect(run).toHaveBeenCalledTimes(3);
  });
});

describe('refreshWidgets, a failed read', () => {
  it('reports the error before using the last answer', async () => {
    const failure = new Error('offline');
    const seen: unknown[] = [];
    const { deps } = setup({ profiles: [devbox], read: async () => { throw failure; } });
    await refreshWidgets({ ...deps, onReadFailed: error => seen.push(error) });
    expect(seen).toEqual([failure]);
  });
});

describe('refreshWidgets, a read that answered in part', () => {
  it('reports which lists a computer did not answer, and draws it as not up to date', async () => {
    const missed: Array<[string, readonly string[]]> = [];
    const { deps, written } = setup({ read: async profile => ({ snapshot: { ...lists(`on-${profile.id}`), ...(profile.id === 'devbox' ? { missed: ['statuses', 'notify'] as const } : {}) }, history: null }) });
    await refreshWidgets({ ...deps, onPartMissed: (profile, parts) => missed.push([profile.id, parts]) });
    expect(missed).toEqual([['devbox', ['statuses', 'notify']]]);
    expect(written[0]?.machines.map(machine => machine.label)).toEqual(['Not up to date', 'Idle']);
  });
});

describe('errorKind', () => {
  it('names an error by its code or class and never by its message', () => {
    expect(errorKind(Object.assign(new Error('https://devbox.example:8443 refused'), { code: 'ERR_OFFLINE' }))).toBe('ERR_OFFLINE');
    expect(errorKind(new TypeError('https://devbox.example:8443 refused'))).toBe('TypeError');
    expect(errorKind('text')).toBe('unknown');
  });
});
