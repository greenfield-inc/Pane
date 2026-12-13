import { EventEmitter } from 'events';
import { describe, expect, it } from 'vitest';
import { nextZoom, pinchFactor, BROWSER_ZOOM_STEPS } from '../../../../shared/utils/zoomSteps';
import { PageZoomer, type ZoomableContents } from './pageZoom';

/** A 1200×800 page whose enlarged view answers the debugger and the zoom scripts as Chromium's does. */
function zoomablePage({ limited = true, rounds = false } = {}) {
  const view = { scale: 1, left: 0, top: 0 };
  const calls = { read: 0, limits: 0 };
  let maximum = limited ? 1 : 8;
  let pinch: { factor: number; x: number; y: number } | null = null;
  const clamp = (value: number, most: number) => Math.min(Math.max(value, 0), most);
  const page: ZoomableContents & EventEmitter = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    setVisualZoomLevelLimits: async (_minimum: number, most: number) => { calls.limits += 1; maximum = most; },
    executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: { code: string }[]) => {
      if (code.includes('__paneZoom')) { const taken = pinch; pinch = null; return taken; }
      calls.read += 1;
      return { ...view, width: 1200 / view.scale, height: 800 / view.scale };
    },
    debugger: Object.assign(new EventEmitter(), {
      attach: () => undefined,
      isAttached: () => true,
      detach: () => undefined,
      sendCommand: async (method: string, params?: { pageScaleFactor?: number; expression?: string }) => {
        if (method === 'Emulation.setPageScaleFactor') view.scale = Math.min(params?.pageScaleFactor ?? 1, maximum);
        const box = /"left":"([-\d.]+)px","top":"([-\d.]+)px"/.exec(params?.expression ?? '');
        if (box) { view.left = Number(box[1]); view.top = Number(box[2]); }
        view.left = clamp(view.left, 1200 - 1200 / view.scale);
        view.top = clamp(view.top, 800 - 800 / view.scale);
        if (rounds) { view.left = Math.floor(view.left); view.top = Math.floor(view.top); }
        return {};
      },
    }),
  });
  return { page, view, calls, pinchTo: (next: typeof pinch) => { pinch = next; } };
}

describe('page zoom', () => {
  it('steps about the middle of the view, through Electron\'s 100% limit, and resets', async () => {
    const { page, view, calls } = zoomablePage();
    const zoomer = new PageZoomer(page);
    for (let press = 0; press < 3; press += 1) await zoomer.step('in');
    expect(view).toEqual({ scale: 2, left: 300, top: 0 });
    expect(calls.limits).toBe(1);
    expect(await zoomer.step('out')).toBe(1.5);
    expect(await zoomer.step('reset')).toBe(1);
    expect(view).toEqual({ scale: 1, left: 0, top: 0 });
  });

  it('zooms about the middle once the person has scrolled down, and stays at the top until then', async () => {
    const { page, view } = zoomablePage();
    Object.assign(view, { scale: 2, left: 300, top: 200 });
    await new PageZoomer(page).step('reset');
    Object.assign(view, { scale: 2, left: 300, top: 200 });
    await new PageZoomer(page).step('in');
    expect(view.left).toBeCloseTo(400);
    expect(view.top).toBeCloseTo(266.67, 1);
  });

  it('counts every one of several quick presses, and stops at both ends', async () => {
    const { page } = zoomablePage();
    const zoomer = new PageZoomer(page);
    const heard: number[] = [];
    zoomer.onChange(zoom => heard.push(zoom));
    await Promise.all(Array.from({ length: 12 }, () => zoomer.step('in')));
    expect(heard).toEqual(BROWSER_ZOOM_STEPS.slice(1));
    await Promise.all(Array.from({ length: 12 }, () => zoomer.step('out')));
    expect(zoomer.zoom).toBe(1);
  });

  it('keeps the point under a pinch in place', async () => {
    const { page, view, pinchTo } = zoomablePage();
    const zoomer = new PageZoomer(page);
    pinchTo({ factor: 2, x: 900, y: 200 });
    await zoomer.personPinched();
    // 900 px across at 100% is 450 + 900 / 2.
    expect(view).toEqual({ scale: 2, left: 450, top: 100 });
    pinchTo({ factor: 100, x: 0, y: 0 });
    await zoomer.personPinched();
    expect(view.scale).toBe(8);
  });

  it('follows a page that starts again at 100%, and never asks one nobody zoomed', async () => {
    const { page, view, calls } = zoomablePage({ limited: false });
    const zoomer = new PageZoomer(page);
    page.emit('did-navigate');
    await Promise.resolve();
    expect(calls.read).toBe(0);
    await zoomer.step('in');
    view.scale = 1;
    const told = new Promise<number>(resolve => { zoomer.onChange(resolve); });
    page.emit('did-navigate');
    expect(await told).toBe(1);
    expect(zoomer.zoom).toBe(1);
  });

  it('gives the page its view back after a capture that reset it', async () => {
    const { page, view } = zoomablePage();
    const zoomer = new PageZoomer(page);
    await zoomer.step('in');
    const before = { ...view };
    await zoomer.keeping(async () => { Object.assign(view, { scale: 1, left: 0, top: 0 }); });
    expect(view).toEqual(before);
  });

  it('puts back the place the person scrolled to, at the page\'s new size, but not on another page', async () => {
    const { page, view } = zoomablePage();
    const zoomer = new PageZoomer(page);
    for (let press = 0; press < 3; press += 1) await zoomer.step('in');
    Object.assign(view, { left: 100, top: 150 });
    const reset = async () => { Object.assign(view, { scale: 1, left: 0, top: 0 }); };
    await zoomer.keeping(reset);
    expect(view).toEqual({ scale: 2, left: 100, top: 150 });
    await zoomer.keeping(async () => { await reset(); page.emit('did-navigate'); });
    expect(view.scale).toBe(1);
    expect(zoomer.zoom).toBe(1);
  });

  it('asks again before input is mapped when the page could not answer', async () => {
    const { page, view } = zoomablePage();
    const zoomer = new PageZoomer(page);
    await zoomer.step('in');
    const answers = page.executeJavaScriptInIsolatedWorld;
    await zoomer.keeping(async () => { view.scale = 1; page.executeJavaScriptInIsolatedWorld = async () => { throw new Error('blocked'); }; });
    page.executeJavaScriptInIsolatedWorld = answers;
    expect(view.scale).toBe(1);
    await zoomer.settled();
    expect(view.scale).toBe(1.25);
  });

  it('keeps the pinch\'s point through many turns, though Chromium rounds each, and goes on from where the person scrolled', async () => {
    const { page, view, pinchTo } = zoomablePage({ rounds: true });
    const zoomer = new PageZoomer(page);
    const turn = async () => { pinchTo({ factor: 1.04, x: 400, y: 300 }); await zoomer.personPinched(); };
    for (let turns = 0; turns < 40; turns += 1) await turn();
    expect(Math.abs(view.left + 400 / view.scale - 400)).toBeLessThanOrEqual(1);
    expect(Math.abs(view.top + 300 / view.scale - 300)).toBeLessThanOrEqual(1);
    const under = 600 + 400 / view.scale;
    view.left = 600;
    await turn();
    expect(Math.abs(view.left + 400 / view.scale - under)).toBeLessThanOrEqual(1);
  });

  it('leaves a phone\'s layout alone', async () => {
    const { page, view } = zoomablePage({ limited: false });
    const zoomer = new PageZoomer(page);
    zoomer.hold(true);
    expect(await zoomer.step('in')).toBe(1);
    expect(view.scale).toBe(1);
  });
});

describe('zoom steps', () => {
  it('goes to the nearest step from between two, as after a pinch', () => {
    expect(nextZoom(BROWSER_ZOOM_STEPS, 1.7, 1)).toBe(2);
    expect(nextZoom(BROWSER_ZOOM_STEPS, 1.7, -1)).toBe(1.5);
    expect(nextZoom(BROWSER_ZOOM_STEPS, 8, 1)).toBe(8);
  });

  it('gives a pinch its own scale, and a mouse wheel\'s notch a small step', () => {
    expect(pinchFactor(-10) * pinchFactor(10)).toBeCloseTo(1);
    expect(pinchFactor(-120)).toBeCloseTo(1.28, 2);
  });
});
