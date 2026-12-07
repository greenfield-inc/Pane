/**
 * Runs the launch on one canvas: the clock (launchPlayer.ts) and the drawing (launchScene.ts), on
 * whatever thread owns the canvas. The worker (launchIntro.worker.ts) runs it off the main thread so
 * the app loading underneath never stalls a frame; launchIntro.ts runs it on the main thread when
 * a worker or OffscreenCanvas isn't available.
 */
import { LAUNCH_COLORS } from '../../../shared/constants/launchIntro';
import { launchFrame, type LaunchClock, type LaunchMode } from './launchPlayer';
import { drawLaunchScene, launchLayout, makeSwarm, type Agent, type Ctx2D, type LaunchLayout } from './launchScene';

/** Seconds on a clock both threads share (a worker's `performance.now()` starts at its own origin). */
const wallSeconds = () => (performance.timeOrigin + performance.now()) / 1000;

export interface SurfaceSize {
  width: number;
  height: number;
  dpr: number;
}

export interface SurfaceEvents {
  /** The first frame is on the canvas. */
  onFirstFrame(): void;
  /** The launch has faded past half: the app is mostly showing. */
  onLeaving(): void;
  onDone(): void;
}

type FrameScheduler = (callback: () => void) => void;

export class LaunchSurface {
  private readonly swarm: Agent[];
  private layout: LaunchLayout;
  private dpr = 1;
  private clock: LaunchClock;
  /** While seeking (tests and clip capture), the clock is held here instead of following the wall. */
  private heldAt: number | null = null;
  private drawnOnce = false;
  private leaving = false;
  private finished = false;
  private looping = false;

  constructor(
    private readonly ctx: Ctx2D,
    size: SurfaceSize,
    mode: LaunchMode,
    reducedMotion: boolean,
    private readonly schedule: FrameScheduler,
    private readonly events: SurfaceEvents,
  ) {
    this.swarm = makeSwarm((path, x, y) => ctx.isPointInPath(path, x, y));
    this.layout = launchLayout(size.width, size.height);
    // The clock starts on the first frame actually drawn, not now: a window still hidden draws nothing.
    this.clock = { mode, reducedMotion, startedAt: Number.NaN, skippedAt: null };
    this.resize(size);
  }

  resize({ width, height, dpr }: SurfaceSize): void {
    // A 4K window at 2x is 33 million pixels: cap the backing store, the ground is flat anyway.
    this.dpr = Math.min(dpr, Math.sqrt(16_000_000 / Math.max(1, width * height)), 3);
    this.ctx.canvas.width = Math.max(1, Math.round(width * this.dpr));
    this.ctx.canvas.height = Math.max(1, Math.round(height * this.dpr));
    this.layout = launchLayout(width, height);
    if (this.drawnOnce) this.paint();
  }

  start(): void {
    if (this.looping) return;
    this.looping = true;
    const tick = () => {
      if (this.finished || this.heldAt !== null) {
        this.looping = false;
        return;
      }
      this.paint();
      if (!this.finished) this.schedule(tick);
      else this.looping = false;
    };
    this.schedule(tick);
  }

  skip(): void {
    if (this.clock.skippedAt !== null || this.finished) return;
    if (Number.isNaN(this.clock.startedAt)) this.clock.startedAt = this.now();
    this.clock.skippedAt = this.now();
    if (this.heldAt !== null) this.paint();
  }

  /** Holds the clock `elapsed` seconds after the start and draws that frame (clip capture). */
  seek(elapsed: number): void {
    if (Number.isNaN(this.clock.startedAt)) this.clock.startedAt = wallSeconds();
    this.heldAt = this.clock.startedAt + elapsed;
    this.paint();
  }

  private now(): number {
    return this.heldAt ?? wallSeconds();
  }

  private paint(): void {
    if (this.finished) return;
    if (Number.isNaN(this.clock.startedAt)) this.clock.startedAt = this.now();
    const frame = launchFrame(this.clock, this.now());
    const { ctx } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    drawLaunchScene(ctx, frame.t, this.layout, this.swarm);
    if (frame.markAlpha < 1) {
      // Fade everything drawn toward the app at the mark's pace, then put back as much of the
      // ground behind it as its own, slower fade still shows (markAlpha + under × (1 − markAlpha) = alpha).
      const { width, height } = ctx.canvas;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = `rgba(0,0,0,${frame.markAlpha})`;
      ctx.fillRect(0, 0, width, height);
      const under = frame.alpha > frame.markAlpha ? (frame.alpha - frame.markAlpha) / (1 - frame.markAlpha) : 0;
      if (under > 0) {
        ctx.globalCompositeOperation = 'destination-over';
        ctx.globalAlpha = under;
        ctx.fillStyle = LAUNCH_COLORS.background;
        ctx.fillRect(0, 0, width, height);
        ctx.globalAlpha = 1;
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    if (!this.drawnOnce) {
      this.drawnOnce = true;
      this.events.onFirstFrame();
    }
    if (frame.exit >= 0.5 && !this.leaving) {
      this.leaving = true;
      this.events.onLeaving();
    }
    if (frame.done) {
      this.finished = true;
      this.events.onDone();
    }
  }
}
