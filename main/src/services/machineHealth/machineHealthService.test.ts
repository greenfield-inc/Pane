import { describe, expect, it } from 'vitest';
import type { HealthLevel, LeakWarning, StorageInventory } from '../../../../shared/types/machineHealth';
import type { ResourceSnapshot } from '../../../../shared/types/resourceMonitor';
import { MachineHealthService, type LevelChange, type MachineHealthDeps } from './machineHealthService';

const GB = 1024 ** 3;
const MIN = 60_000;
const STARTED = 'Sun Nov 15 00:00:00 2026';
const T0 = Date.parse(STARTED);

function harness(extra: Partial<MachineHealthDeps> = {}) {
  const memory: HealthLevel = 'ok';
  const state = { now: T0, freeGB: 100, memory, rssMB: 100, processReadFails: false };
  const processes = async (): Promise<ResourceSnapshot> => {
    if (state.processReadFails) throw new Error('ps timed out');
    return {
    timestamp: state.now, cpuReady: true, totalCpuPercent: 0, totalMemoryMB: 0, electronProcesses: [],
    sessions: [{
      sessionId: 'A', sessionName: 'homepage', totalCpuPercent: 0, totalMemoryMB: state.rssMB,
      children: [{ pid: 42, name: 'vite', cpuPercent: 1, memoryMB: state.rssMB, started: STARTED, panelId: 'A1', escaped: false }],
    }],
    };
  };
  const service = new MachineHealthService({
    now: () => state.now,
    settings: () => ({ leakWindowMinutes: 5, leakSliceMinutes: 1, leakMinRssMB: 0, leakMinGrowthMB: 150, leakMinGrowthPercent: 50, leakMinAgeMinutes: 0 }),
    volumePaths: () => [],
    readDisk: async () => [{ path: '/data', roles: ['pane-data'], totalBytes: 500 * GB, freeBytes: state.freeGB * GB }],
    readMemory: async () => ({ level: state.memory, source: 'macos-pressure', detail: '' }),
    readSwap: async () => null,
    memory: () => ({ totalBytes: 32 * GB, freeBytes: 8 * GB }),
    cpuTimes: () => ({ idle: 0, total: 0 }),
    processes,
    scanInventory: async () => { throw new Error('not scanned in these tests'); },
    ...extra,
  });
  const changes: LevelChange[] = [];
  const leaks: LeakWarning[] = [];
  service.on('level-changed', change => changes.push(change));
  service.on('leak', leak => leaks.push(leak));
  return { state, service, changes, leaks };
}

describe('MachineHealthService', () => {
  it('reports disk levels against the default 20 GB warning and 5 GB critical thresholds', async () => {
    const { state, service, changes } = harness();
    await service.sample();
    state.freeGB = 21;
    await service.sample();
    state.freeGB = 19;
    const warning = await service.sample();
    state.freeGB = 4;
    await service.sample();
    expect(warning.disk).toMatchObject({ level: 'warning', volumes: [{ path: '/data', roles: ['pane-data'], freeBytes: 19 * GB, totalBytes: 500 * GB }] });
    expect(changes).toEqual([
      { kind: 'disk', level: 'warning', previous: 'ok' },
      { kind: 'disk', level: 'critical', previous: 'warning' },
    ]);
  });

  it('reports unavailable until the first disk reading and still warns on low space', async () => {
    let available = false;
    const { service, changes } = harness({
      readDisk: async () => available ? [{ path: '/data', roles: ['pane-data'], totalBytes: 500 * GB, freeBytes: 2 * GB }] : [],
    });
    expect((await service.sample()).disk).toEqual({ level: 'unavailable', volumes: [] });
    expect(changes).toEqual([]);
    available = true;
    expect((await service.sample()).disk.level).toBe('critical');
    expect(changes).toMatchObject([{ kind: 'disk', level: 'critical' }]);
  });

  it('keeps the last critical disk reading until a successful sample shows recovery', async () => {
    let free = 2;
    const { service, changes } = harness({
      readDisk: async () => free < 0 ? [] : [{ path: '/data', roles: ['pane-data'], totalBytes: 500 * GB, freeBytes: free * GB }],
    });
    await service.sample();
    free = -1;
    expect((await service.sample()).disk).toMatchObject({ level: 'critical', volumes: [{ freeBytes: 2 * GB }] });
    expect(changes).toEqual([{ kind: 'disk', previous: 'ok', level: 'critical' }]);
    free = 50;
    expect((await service.sample()).disk.level).toBe('ok');
    expect(changes.at(-1)).toEqual({ kind: 'disk', previous: 'critical', level: 'ok' });
  });

  it('keeps the processes and a standing leak warning through a failed process read', async () => {
    const { state, service, leaks } = harness();
    for (let m = 0; m <= 7; m++) {
      state.now = T0 + m * MIN;
      state.rssMB = 200 + m * 40;
      await service.sample();
    }
    expect(leaks).toHaveLength(1);
    state.now = T0 + 8 * MIN;
    state.processReadFails = true;
    const failed = await service.sample();
    expect(failed.leaks).toHaveLength(1);
    expect(failed.panes.map(pane => pane.sessionId)).toEqual(['A']);
  });

  it('reports memory pressure only after two samples', async () => {
    const { state, service, changes } = harness();
    await service.sample();
    state.memory = 'warning';
    await service.sample();
    expect(changes).toEqual([]);
    await service.sample();
    expect(changes).toEqual([{ kind: 'memory', level: 'warning', previous: 'ok' }]);
  });

  it('warns once about a process that keeps climbing, and not after Ignore', async () => {
    const { state, service, leaks } = harness();
    for (let m = 0; m <= 7; m++) {
      state.now = T0 + m * MIN;
      state.rssMB = 200 + m * 40;
      await service.sample();
    }
    expect(leaks).toHaveLength(1);
    expect(leaks[0]).toMatchObject({ pid: 42, name: 'vite', sessionId: 'A', panelId: 'A1', growthMB: 200, memoryMB: 400, series: [200, 240, 280, 320, 360, 400] });
    expect((await service.getSnapshot()).leaks).toHaveLength(1);

    service.ignoreLeak(42, STARTED);
    state.now = T0 + 8 * MIN;
    state.rssMB = 520;
    expect((await service.sample()).leaks).toEqual([]);
  });

  it('on macOS reads the footprint once a slice, so a leak shows while swapping keeps RSS flat', async () => {
    let footprintMB = 200;
    let reads = 0;
    const { state, service, leaks } = harness({ readFootprints: async () => { reads++; return new Map([[42, footprintMB]]); } });
    state.rssMB = 60;
    for (let s = 0; s <= 14; s++) {
      state.now = T0 + s * 30_000;
      footprintMB = 200 + Math.floor(s / 2) * 40;
      await service.sample();
    }
    expect(reads).toBe(8);
    expect(leaks).toHaveLength(1);
    expect(leaks[0]).toMatchObject({ memoryMB: 400, growthMB: 200, series: [200, 240, 280, 320, 360, 400] });
    // Between footprint reads the warning stands.
    state.now += 30_000;
    expect((await service.sample()).leaks).toHaveLength(1);
  });
  it('answers the inventory read at once, with null until the background scan it starts has finished', async () => {
    let scans = 0;
    let finish = (_inventory: StorageInventory) => {};
    let passes = 0;
    const { service } = harness({ scanInventory: () => { scans++; return new Promise(resolve => { finish = resolve; }); } });
    service.setScheduledCleanup(async () => { passes++; });
    expect(service.getInventory()).toBeNull();
    expect(service.getInventory()).toBeNull();
    expect(scans).toBe(1);
    const inventory: StorageInventory = { scannedAt: T0, durationMs: 0, items: [], panes: [], buckets: { paneWorktrees: 0, dependencies: 0, qaAndScratch: 0, agentTemp: 0, paneData: 0 } };
    finish(inventory);
    await new Promise(resolve => setImmediate(resolve));
    expect(service.getInventory()).toBe(inventory);
    expect(scans).toBe(1);
    // Reading never deletes: the cleanup pass runs only after a scheduled scan or an explicit refresh.
    expect(passes).toBe(0);
  });

  it('shares refreshes during both the scan and cleanup, then measures the result once', async () => {
    let scans = 0;
    let passes = 0;
    const { service } = harness({ scanInventory: async () => ({
      scannedAt: ++scans, durationMs: 0, items: [], panes: [],
      buckets: { paneWorktrees: 0, dependencies: 0, qaAndScratch: 0, agentTemp: 0, paneData: 0 },
    }) });
    service.setScheduledCleanup(async () => {
      if (++passes === 1) service.getInventory(true);
    });
    service.getInventory(true);
    service.getInventory(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(passes).toBe(1);
    expect(service.cachedInventory()?.scannedAt).toBe(2);
  });

  it('rescans on a disk warning only when the last scan is over an hour old', async () => {
    let scans = 0;
    const { state, service } = harness({
      scanInventory: async () => {
        scans++;
        return { scannedAt: state.now, durationMs: 0, items: [], panes: [], buckets: { paneWorktrees: 0, dependencies: 0, qaAndScratch: 0, agentTemp: 0, paneData: 0 } };
      },
    });
    service.start();
    try {
      await service.sample();
      await service.scanInventory();
      const flap = async () => {
        state.freeGB = 19;
        await service.sample();
        state.freeGB = 21;
        await service.sample();
        await new Promise(resolve => setImmediate(resolve));
      };
      await flap();
      await flap();
      expect(scans).toBe(1);
      state.now += 61 * MIN;
      await flap();
      expect(scans).toBe(2);
    } finally {
      service.stop();
    }
  });
});
