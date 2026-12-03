import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOCK_EASING, DOCK_IN_MS, DOCK_OUT_MS, changeSidebarDock, dockTravel, translateXOf } from './sidebarDock';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sidebar dock timing', () => {
  it('opens in about 0.22 s and closes faster, in 0.17 s', () => {
    expect(DOCK_IN_MS).toBe(220);
    expect(DOCK_OUT_MS).toBe(170);
  });

  it('eases as a spring that starts at rest, never overshoots and lands on 1', () => {
    const samples = /^linear\((.*)\)$/.exec(DOCK_EASING)?.[1].split(', ').map(Number) ?? [];
    expect(samples[0]).toBe(0);
    expect(samples.at(-1)).toBe(1);
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1]);
      expect(samples[i]).toBeLessThanOrEqual(1);
    }
    // Most of the travel lands in the first half, so it reads as a quick response.
    expect(samples[Math.floor(samples.length / 2)]).toBeGreaterThan(0.8);
  });
});

describe('dockTravel', () => {
  it('slides in from one sidebar width to the left, and back out to it', () => {
    expect(dockTravel('opening', 304)).toEqual({ from: -304, to: 0 });
    expect(dockTravel('closing', 304)).toEqual({ from: 0, to: -304 });
  });
});

describe('translateXOf', () => {
  it('reads the x offset of a computed translation', () => {
    expect(translateXOf('none')).toBe(0);
    expect(translateXOf('matrix(1, 0, 0, 1, -152.5, 0)')).toBe(-152.5);
    expect(translateXOf('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 0, 0, 1)')).toBeNull();
  });
});

describe('changeSidebarDock', () => {
  it('applies the change at once when Reduce Motion is off', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const apply = vi.fn();
    changeSidebarDock(apply);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('crossfades the change through a view transition when Reduce Motion is on', async () => {
    const dataset: Record<string, string> = {};
    let update: (() => void) | undefined;
    let finish: () => void = () => {};
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }) });
    vi.stubGlobal('document', {
      documentElement: { dataset },
      startViewTransition: (callback: () => void) => { update = callback; return { finished }; },
    });
    const apply = vi.fn();

    changeSidebarDock(apply);
    expect(apply).not.toHaveBeenCalled();
    expect('dockCrossfade' in dataset).toBe(true);

    update?.();
    expect(apply).toHaveBeenCalledTimes(1);
    finish();
    await finished;
    await Promise.resolve();
    expect('dockCrossfade' in dataset).toBe(false);
  });

  it('applies the change at once where view transitions are missing', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    vi.stubGlobal('document', { documentElement: { dataset: {} } });
    const apply = vi.fn();
    changeSidebarDock(apply);
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
