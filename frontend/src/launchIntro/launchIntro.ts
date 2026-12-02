/**
 * Plays Launch D over the window: on the first launch (`launch`, over the app while it loads) and
 * when the Pane mark is clicked (`replay`, the easter egg). It never holds the app back:
 *
 * - It is an overlay. The app loads and mounts underneath, and stays exactly as it was.
 * - A click, Esc or any key skips it at once: the key or click is the launch's, and from that moment
 *   the window takes input again while a short fade finishes.
 * - It draws in a worker on an OffscreenCanvas, so the app's own work never stalls a frame; on the
 *   main thread only when a worker can't be had.
 *
 * On the first launch the window's first frame is already its dark ground (frontend/index.html adds
 * `#pane-launch-intro` before any of this code loads; main makes the window that colour), and on
 * Windows and Linux the title bar's button plate wears the same dark until the launch fades.
 */
import { LAUNCH_COLORS } from '../../../shared/constants/launchIntro';
import { isWindowControlsOverlayEnabled, readTitleBarOverlayColors } from '../utils/titleBarOverlay';
import { setLaunchIntroPlaying } from './launchIntroState';
import { launchDuration, SKIP_EXIT_S, type LaunchMode } from './launchPlayer';
import LaunchWorker from './launchIntro.worker?worker&inline';
import { LaunchSurface, type SurfaceSize } from './launchSurface';
import type { LaunchWorkerInput, LaunchWorkerOutput } from './launchWorkerProtocol';

/** The element index.html puts up for the first launch, before the app's code runs. */
const LAUNCH_INTRO_ID = 'pane-launch-intro';
/** Above the launch outline (index.html) and every layer of the app. */
const LAYER = '2147483600';
/** A launch that hasn't drawn by now never will (no canvas, a stuck worker): the app shows. */
const FIRST_FRAME_CAP_MS = 4_000;
/** Past its own length, a launch still up is stuck: it goes. */
const OVERRUN_MS = 2_000;

export interface LaunchIntroHandle {
  /** Holds the launch `elapsed` seconds in and draws that frame; resolves once it is on screen. */
  seek(elapsed: number): Promise<void>;
  skip(): void;
  /** Resolves when the launch has gone. */
  finished: Promise<void>;
}

declare global {
  interface Window {
    /** The launch playing now, for clip capture and tests (tests/launch-intro.spec.ts). */
    __paneLaunchIntro?: LaunchIntroHandle | null;
  }
}

/** What the launch's moment-to-moment drawing reports back. */
export interface RunnerEvents {
  onFirstFrame(): void;
  onLeaving(): void;
  onDone(): void;
}

/** Whatever draws the launch: the worker, or the surface on this thread. */
export interface Runner {
  resize(size: SurfaceSize): void;
  skip(): void;
  seek(elapsed: number): Promise<void>;
  stop(): void;
}

let playing: LaunchIntroHandle | null = null;

function prefersReducedMotion(): boolean {
  return 'matchMedia' in window && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const windowSize = (): SurfaceSize => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 });

function setPlate(colors: { color: string; symbolColor: string } | null): void {
  if (!colors || !isWindowControlsOverlayEnabled()) return;
  void window.electronAPI?.setTitleBarOverlay(colors).catch(() => undefined);
}

/**
 * Starts the launch, unless one is already on screen (then returns that one). `launch` uses the
 * ground index.html put up; without it (a reload, or no Electron bridge) there is nothing to do.
 */
export function playLaunchIntro(
  mode: LaunchMode,
  start: (canvas: HTMLCanvasElement, mode: LaunchMode, reducedMotion: boolean, events: RunnerEvents) => Runner = startRunner,
): LaunchIntroHandle | null {
  if (playing) return playing;
  const reducedMotion = prefersReducedMotion();
  let host = document.getElementById(LAUNCH_INTRO_ID);
  if (mode === 'launch' && !host) return null;
  if (!host) {
    host = document.createElement('div');
    host.id = LAUNCH_INTRO_ID;
    document.body.append(host);
  }
  const ground = host;
  Object.assign(ground.style, { position: 'fixed', inset: '0', zIndex: LAYER, cursor: 'default', contain: 'strict' });
  ground.setAttribute('aria-hidden', 'true');
  ground.dataset.mode = mode;
  const canvas = document.createElement('canvas');
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block' });
  ground.append(canvas);

  let resolveFinished: () => void = () => undefined;
  const finished = new Promise<void>(resolve => { resolveFinished = resolve; });
  let skipped = false;
  let ended = false;
  let drawn = false;
  let plateRestored = false;
  const restorePlate = () => {
    if (plateRestored) return;
    plateRestored = true;
    setPlate(readTitleBarOverlayColors());
  };

  // Caps, so nothing can leave the launch over the app. Seeking (clip capture) holds the clock, so it lifts them.
  let cap = window.setTimeout(() => end(), FIRST_FRAME_CAP_MS);
  const events = {
    onFirstFrame: () => {
      drawn = true;
      if (skipped) return;
      window.clearTimeout(cap);
      cap = window.setTimeout(() => end(), launchDuration(mode, reducedMotion) * 1000 + OVERRUN_MS);
      // The canvas now draws the ground; the element's own colour would hide the closing fade.
      // Two frames on, so the canvas's first frame is on screen before the colour goes.
      requestAnimationFrame(() => requestAnimationFrame(() => { ground.style.background = 'transparent'; }));
    },
    onLeaving: restorePlate,
    onDone: () => end(),
  };

  let runner: Runner;
  try {
    runner = start(canvas, mode, reducedMotion, events);
  } catch (error) {
    // No canvas to draw on: the app shows as it would have without the launch.
    console.warn('[launch] The launch could not start.', error);
    window.clearTimeout(cap);
    ground.remove();
    return null;
  }

  const onKey = (event: KeyboardEvent) => {
    // A plain key is the launch's; a shortcut (quit, close, devtools) still does its job as it skips.
    if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    skip();
  };
  const onPointerDown = (event: PointerEvent) => {
    // Keeps focus where it was: the press is the launch's.
    event.preventDefault();
    skip();
  };
  const onResize = () => runner.resize(windowSize());

  function skip(): void {
    if (skipped || ended) return;
    skipped = true;
    window.removeEventListener('keydown', onKey, true);
    // From here the window takes input again; the fade underneath is only paint.
    ground.style.pointerEvents = 'none';
    if (drawn) {
      runner.skip();
      return;
    }
    // Nothing drawn yet (the worker is still starting): the ground itself fades, as the skip would.
    window.clearTimeout(cap);
    ground.style.transition = reducedMotion ? 'none' : `opacity ${SKIP_EXIT_S}s ease-out`;
    ground.style.opacity = '0';
    restorePlate();
    cap = window.setTimeout(() => end(), reducedMotion ? 0 : SKIP_EXIT_S * 1000);
  }

  function end(): void {
    if (ended) return;
    ended = true;
    window.clearTimeout(cap);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    ground.removeEventListener('pointerdown', onPointerDown);
    runner.stop();
    ground.remove();
    // Always, even if the plate went back as it began to leave: the theme may have changed since.
    setPlate(readTitleBarOverlayColors());
    playing = null;
    setLaunchIntroPlaying(false);
    if (window.__paneLaunchIntro === handle) window.__paneLaunchIntro = null;
    resolveFinished();
  }

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  ground.addEventListener('pointerdown', onPointerDown);
  setPlate({ color: LAUNCH_COLORS.background, symbolColor: LAUNCH_COLORS.text });

  const handle: LaunchIntroHandle = {
    seek: elapsed => {
      if (ended) return Promise.resolve();
      window.clearTimeout(cap);
      return runner.seek(elapsed);
    },
    skip,
    finished,
  };
  playing = handle;
  setLaunchIntroPlaying(true);
  window.__paneLaunchIntro = handle;
  return handle;
}

/** The worker when it can be had, else the same surface on this thread. */
function startRunner(
  canvas: HTMLCanvasElement,
  mode: LaunchMode,
  reducedMotion: boolean,
  events: RunnerEvents,
): Runner {
  if ('transferControlToOffscreen' in canvas && 'Worker' in window) {
    try {
      return startWorker(canvas, mode, reducedMotion, events);
    } catch (error) {
      console.warn('[launch] Drawing on the main thread: no worker.', error);
    }
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D context on the launch canvas');
  const surface = new LaunchSurface(ctx, windowSize(), mode, reducedMotion, callback => requestAnimationFrame(callback), events);
  surface.start();
  return {
    resize: size => surface.resize(size),
    skip: () => { surface.skip(); surface.start(); },
    seek: async elapsed => {
      surface.seek(elapsed);
      await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
    },
    stop: () => undefined,
  };
}

function startWorker(
  canvas: HTMLCanvasElement,
  mode: LaunchMode,
  reducedMotion: boolean,
  events: RunnerEvents,
): Runner {
  const worker = new LaunchWorker();
  let offscreen: OffscreenCanvas;
  try {
    offscreen = canvas.transferControlToOffscreen();
  } catch (error) {
    worker.terminate();
    throw error;
  }
  const sought = new Map<number, () => void>();
  const post = (message: LaunchWorkerInput, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  worker.onmessage = ({ data }: MessageEvent<LaunchWorkerOutput>) => {
    switch (data.type) {
      case 'first-frame': events.onFirstFrame(); break;
      case 'leaving': events.onLeaving(); break;
      case 'done': events.onDone(); break;
      case 'sought':
        sought.get(data.elapsed)?.();
        sought.delete(data.elapsed);
        break;
      case 'error':
        // A launch that can't draw must not cover the app.
        console.error('[launch] The launch could not draw:', data.message);
        events.onDone();
        break;
    }
  };
  worker.onerror = event => {
    console.error('[launch] The launch worker failed:', event.message);
    events.onDone();
  };
  post({ type: 'start', canvas: offscreen, size: windowSize(), mode, reducedMotion }, [offscreen]);
  return {
    resize: size => post({ type: 'resize', size }),
    skip: () => post({ type: 'skip' }),
    seek: elapsed => new Promise<void>(resolve => {
      sought.set(elapsed, resolve);
      post({ type: 'seek', elapsed });
    }),
    stop: () => {
      // A seek onto the last frame ends the launch before the worker answers it.
      for (const resolve of sought.values()) resolve();
      sought.clear();
      worker.terminate();
    },
  };
}
