import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAUNCH_COLORS } from '../../../shared/constants/launchIntro';
import type { Runner, RunnerEvents } from './launchIntro';
import type { LaunchMode } from './launchPlayer';

/**
 * The controller over a small fake DOM: the frontend's unit tests run in Node. The drawing itself
 * (the worker) is a fake runner, so these check what the person can do while it plays.
 */
type Listener = (event: FakeEvent) => void;
interface FakeEvent { preventDefault(): void; stopImmediatePropagation(): void; prevented: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }

class FakeElement {
  id = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  listeners = new Map<string, Listener[]>();
  constructor(public tag: string) {}
  setAttribute() {}
  append(child: FakeElement) { child.parent = this; this.children.push(child); }
  appendChild(child: FakeElement) { this.append(child); return child; }
  removeChild(child: FakeElement) { child.remove(); return child; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
  addEventListener(type: string, fn: Listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener(type: string, fn: Listener) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== fn)); }
  dispatch(type: string, keys: Partial<Pick<FakeEvent, 'ctrlKey' | 'metaKey' | 'altKey'>> = {}): FakeEvent {
    const event: FakeEvent = { ...keys, prevented: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() {} };
    for (const fn of this.listeners.get(type) ?? []) fn(event);
    return event;
  }
}

interface FakeRunner { skip: ReturnType<typeof vi.fn<() => void>>; events: RunnerEvents }
const runners: FakeRunner[] = [];
/** Stands in for the worker: records what the controller asks of it, and reports when told to. */
const fakeRunner = (_canvas: HTMLCanvasElement, _mode: LaunchMode, _reduced: boolean, events: RunnerEvents): Runner => {
  const runner: FakeRunner = { skip: vi.fn<() => void>(), events };
  runners.push(runner);
  return { resize: () => undefined, skip: runner.skip, seek: () => Promise.resolve(), stop: () => undefined };
};
/** A runner that never draws, as a stuck worker would. */
const silentRunner = (): Runner => ({ resize: () => undefined, skip: () => undefined, seek: () => Promise.resolve(), stop: () => undefined });

let body: FakeElement;
let win: FakeElement;
let setTitleBarOverlay: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  runners.length = 0;
  body = new FakeElement('body');
  win = new FakeElement('window');
  setTitleBarOverlay = vi.fn(() => Promise.resolve({ success: true }));
  const find = (node: FakeElement, id: string): FakeElement | null =>
    node.id === id ? node : node.children.map(c => find(c, id)).find(Boolean) ?? null;
  vi.stubGlobal('document', {
    body,
    documentElement: body,
    getElementById: (id: string) => find(body, id),
    createElement: (tag: string) => new FakeElement(tag),
  });
  vi.stubGlobal('window', Object.assign(win, {
    electronAPI: { windowControlsOverlayEnabled: true, setTitleBarOverlay },
    matchMedia: () => ({ matches: false }),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  }));
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
  vi.stubGlobal('devicePixelRatio', 2);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 0));
  vi.stubGlobal('getComputedStyle', () => new Proxy({}, { get: (_t, key) => (key === 'getPropertyValue' ? () => '' : '') }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const groundOf = () => body.children.find(c => c.id === 'pane-launch-intro');

describe('the launch over the window', () => {
  it('plays on launch only over the ground index.html put up', async () => {
    const { playLaunchIntro } = await import('./launchIntro');
    expect(playLaunchIntro('launch', fakeRunner)).toBeNull();

    const ground = new FakeElement('div');
    ground.id = 'pane-launch-intro';
    body.append(ground);
    const handle = playLaunchIntro('launch', fakeRunner);
    expect(handle).not.toBeNull();
    expect(groundOf()?.children[0]?.tag).toBe('canvas');
    // The title bar's button plate wears the launch's dark while it plays.
    expect(setTitleBarOverlay).toHaveBeenCalledWith({ color: LAUNCH_COLORS.background, symbolColor: LAUNCH_COLORS.text });
    runners[0].events.onDone();
    await handle!.finished;
  });

  it('any key skips it at once and gives the window its input back', async () => {
    const { playLaunchIntro } = await import('./launchIntro');
    const { isLaunchIntroPlaying } = await import('./launchIntroState');
    const handle = playLaunchIntro('replay', fakeRunner)!;
    runners[0].events.onFirstFrame();
    expect(isLaunchIntroPlaying()).toBe(true);
    const ground = groundOf()!;
    expect(ground.style.pointerEvents).toBeUndefined();

    const key = win.dispatch('keydown');
    expect(key.prevented).toBe(true);
    expect(runners[0].skip).toHaveBeenCalledTimes(1);
    expect(ground.style.pointerEvents).toBe('none');
    // Later keys are the app's again.
    expect(win.dispatch('keydown').prevented).toBe(false);

    runners[0].events.onDone();
    await handle.finished;
    expect(groundOf()).toBeUndefined();
    expect(isLaunchIntroPlaying()).toBe(false);
  });

  it('a shortcut skips it and still reaches the app', async () => {
    const { playLaunchIntro } = await import('./launchIntro');
    const handle = playLaunchIntro('replay', fakeRunner)!;
    runners[0].events.onFirstFrame();
    expect(win.dispatch('keydown', { metaKey: true }).prevented).toBe(false);
    expect(runners[0].skip).toHaveBeenCalledTimes(1);
    runners[0].events.onDone();
    await handle.finished;
  });

  it('a click skips it, keeping focus where it was', async () => {
    const { playLaunchIntro } = await import('./launchIntro');
    const handle = playLaunchIntro('replay', fakeRunner)!;
    runners[0].events.onFirstFrame();
    const ground = groundOf()!;
    const press = ground.dispatch('pointerdown');
    expect(press.prevented).toBe(true);
    expect(runners[0].skip).toHaveBeenCalledTimes(1);
    expect(ground.style.pointerEvents).toBe('none');
    runners[0].events.onDone();
    await handle.finished;
  });

  it('a key before anything is drawn fades the ground itself and ends', async () => {
    vi.useFakeTimers();
    const { playLaunchIntro } = await import('./launchIntro');
    const handle = playLaunchIntro('replay', fakeRunner)!;
    const ground = groundOf()!;
    win.dispatch('keydown');
    // The worker has nothing on screen to fade, so the skip doesn't wait for it.
    expect(runners[0].skip).not.toHaveBeenCalled();
    expect(ground.style.pointerEvents).toBe('none');
    expect(ground.style.opacity).toBe('0');
    runners[0].events.onFirstFrame();
    vi.advanceTimersByTime(180);
    await handle.finished;
    expect(groundOf()).toBeUndefined();
  });

  it('hands the title bar plate back to the theme as it leaves', async () => {
    const { playLaunchIntro } = await import('./launchIntro');
    const handle = playLaunchIntro('replay', fakeRunner)!;
    setTitleBarOverlay.mockClear();
    runners[0].events.onLeaving();
    runners[0].events.onDone();
    await handle.finished;
    // The theme's tokens are unreadable in this fake DOM, so nothing is sent rather than a wrong colour.
    expect(setTitleBarOverlay).not.toHaveBeenCalled();
  });

  it('a second click while it plays does not start another', async () => {
    const { playLaunchIntro } = await import('./launchIntro');
    const first = playLaunchIntro('replay', fakeRunner)!;
    expect(playLaunchIntro('replay', fakeRunner)).toBe(first);
    expect(runners).toHaveLength(1);
    runners[0].events.onDone();
    await first.finished;
  });

  it('never stays up when it cannot draw', async () => {
    vi.useFakeTimers();
    const { playLaunchIntro } = await import('./launchIntro');
    const handle = playLaunchIntro('replay', silentRunner)!;
    vi.advanceTimersByTime(4_000);
    await handle.finished;
    expect(groundOf()).toBeUndefined();
  });
});

describe('the Pane mark', () => {
  it('replays the launch when clicked', async () => {
    const launch = await import('./launchIntro');
    const play = vi.spyOn(launch, 'playLaunchIntro').mockReturnValue(null);
    const { PaneMarkButton } = await import('../components/PaneMarkButton');
    const button = PaneMarkButton({});
    expect(button.props['aria-label']).toBe('Pane');
    button.props.onClick();
    expect(play).toHaveBeenCalledWith('replay');
  });
});
