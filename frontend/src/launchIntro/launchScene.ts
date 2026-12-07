/**
 * Launch D for a desktop window: the phone's first-run launch (native/src/features/launch/), drawn
 * on a canvas from one clock. `drawLaunchScene(ctx, t, layout, swarm)` draws the moment `t` seconds
 * in, so any frame can be drawn on its own (the clips step it frame by frame).
 *
 *   0 – 0.45 s  a cursor blinks on the dark ground
 *   then        it types "pane" and grows into the tile; agents spiral in and settle into the P; the
 *               last one lands green as the full stop; a soft sheen crosses the mark (done at 3.75 s).
 *
 * The timings and colours are the phone's (launchTimeline.ts, without its 0.32 s splash prelude: the
 * desktop has no splash mark to fold away). The composition is the window's: the mark sits at the
 * window's centre and scales with it, and the swarm and the last agent come from past its edges.
 */
import { LAUNCH_COLORS as C } from '../../../shared/constants/launchIntro';

/** The phone's mark size (dp); every phone measure below is scaled by `unit` = mark size / this. */
const PHONE_MARK = 132;
/** Half the diagonal of the phone the swarm's distances were set on (390 × 844). */
const PHONE_REACH = Math.hypot(390, 844) / 2;
const LOGO = 512;
const TILE_RX = 100;
const BAR = 'M158 120h8c12 0 20 8 20 20v218c0 18-15 33-33 33h-3c-11 0-20-9-20-20V148c0-16 12-28 28-28Z';
const BOWL = 'M201 120h88c49 0 85 33 85 77s-36 78-85 78h-88c-4 0-6-3-6-7v-38c0-4 2-7 6-7h88c19 0 30-10 30-26s-11-25-30-25h-88c-4 0-6-3-6-7v-38c0-4 2-7 6-7Z';
const DOT = { x: 374, y: 346, r: 45 } as const;
/** Where the last agent sets off on the phone, from the mark's centre: 40 dp past a 390 dp screen's edge. */
const DOT_FROM_X = 390 / 2 + 40;

/** When the mark is whole and still: the sheen has crossed. */
export const SCENE_END_S = 3.8;
const WORD = 'pane';
const TYPE_AT = 0.45;
const TYPE_EVERY = 0.08;
const BLINK = 0.27;
const MONO = '"SF Mono", ui-monospace, Menlo, Consolas, "Cascadia Mono", monospace';

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface LaunchLayout {
  width: number;
  height: number;
  /** The mark's size, in CSS px. */
  size: number;
  cx: number;
  cy: number;
  /** Phone dp → CSS px. */
  unit: number;
  /** How far past the centre the swarm starts, against the phone's. */
  reach: number;
}

/**
 * The mark is 15% of the window's short side, between 104 px (a small window) and 288 px (a 4K
 * full screen), at the window's optical centre (a little above the middle).
 */
export function launchLayout(width: number, height: number): LaunchLayout {
  const size = Math.round(clamp(Math.min(width, height) * 0.15, 104, 288));
  return {
    width,
    height,
    size,
    cx: width / 2,
    cy: height * 0.47,
    unit: size / PHONE_MARK,
    reach: Math.max(1, Math.hypot(width, height) / 2 / PHONE_REACH),
  };
}

export function clamp(v: number, lo = 0, hi = 1): number {
  return Math.max(lo, Math.min(hi, v));
}
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** 0 before `a`, 1 after `b`, linear between. */
export const prog = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
export const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);
const easeInOut = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

/** A spring released at t = 0 from 0 toward 1: `response` in seconds, damping ratio `z`. */
function spring(t: number, response: number, z: number): number {
  if (t <= 0) return 0;
  const w = (2 * Math.PI) / response;
  if (z >= 1) return 1 - (1 + w * t) * Math.exp(-w * t);
  const wd = w * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
}

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mix(c1: string, c2: string, k: number): string {
  const parse = (c: string) => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  const a = parse(c1);
  const b = parse(c2);
  return `rgb(${a.map((v, i) => Math.round(lerp(v, b[i], k))).join(',')})`;
}

const SWARM_COLORS = [C.blue, C.blue, C.green, C.amber, C.violet] as const;

export interface Agent {
  /** Where it settles, in logo units. */
  lx: number;
  ly: number;
  /** Which way it starts from the centre (radians) and how far, in phone dp. */
  angle: number;
  distance: number;
  delay: number;
  spin: number;
  color: string;
  /** Radius at rest, in phone dp. */
  size: number;
}

/**
 * One agent for each point of a 10-unit grid inside the glyph (bar and bowl), jittered, from the
 * concept's seed: the same swarm on every launch. `inside` tests a point against the glyph's paths.
 */
export function makeSwarm(inside: (path: Path2D, x: number, y: number) => boolean): Agent[] {
  const r = rng(7);
  const bar = new Path2D(BAR);
  const bowl = new Path2D(BOWL);
  const points: Array<[number, number]> = [];
  for (let y = 112; y < 400; y += 10) {
    for (let x = 120; x < 384; x += 10) {
      const jx = x + (r() - 0.5) * 4;
      const jy = y + (r() - 0.5) * 4;
      if (inside(bar, jx, jy) || inside(bowl, jx, jy)) points.push([jx, jy]);
    }
  }
  return points.map(([lx, ly]) => ({
    lx,
    ly,
    angle: r() * Math.PI * 2,
    distance: 480 + r() * 360,
    // They answer the cursor: nobody moves until it starts to grow, then they come in waves.
    delay: 1.05 + r() * 0.45,
    spin: (r() < 0.5 ? -1 : 1) * (1.4 + r() * 1.2),
    color: SWARM_COLORS[Math.floor(r() * SWARM_COLORS.length)],
    size: 1.3 + r() * 1.2,
  }));
}

/** How many letters of the word show at `t`. */
export function typedLetters(t: number): number {
  if (t < TYPE_AT) return 0;
  return clamp(Math.floor((t - TYPE_AT) / TYPE_EVERY) + 1, 0, WORD.length);
}

interface Paths { bar: Path2D; bowl: Path2D }
let paths: Paths | null = null;
const glyphPaths = (): Paths => (paths ??= { bar: new Path2D(BAR), bowl: new Path2D(BOWL) });

/** Draws the frame `t` seconds in, ground included, over the whole canvas (in CSS px). */
export function drawLaunchScene(ctx: Ctx2D, t: number, L: LaunchLayout, swarm: readonly Agent[]): void {
  const { cx, cy, size: S, unit: u } = L;
  const scale = S / LOGO;
  const { bar, bowl } = glyphPaths();
  const inLogo = (fn: () => void) => {
    ctx.save();
    ctx.translate(cx - S / 2, cy - S / 2);
    ctx.scale(scale, scale);
    fn();
    ctx.restore();
  };
  // Springs overshoot, so every size and radius is clamped: canvas throws on a negative radius.
  const roundRect = (x: number, y: number, w: number, h: number, rad: number) => {
    const ww = Math.max(0, w);
    const hh = Math.max(0, h);
    ctx.beginPath();
    ctx.roundRect(x, y, ww, hh, Math.max(0, Math.min(rad, ww / 2, hh / 2)));
  };
  const silver = (x0 = 0, y0 = 0, x1 = 435, y1 = 512) => {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.55, '#f5f7f9');
    g.addColorStop(1, '#d7dce1');
    return g;
  };

  ctx.fillStyle = C.background;
  ctx.fillRect(0, 0, L.width, L.height);

  // 1. A cursor blinks, then types the name.
  const typed = typedLetters(t);
  const grow = spring(t - 1.0, 0.6, 0.9);
  ctx.font = `500 ${30 * u}px ${MONO}`;
  ctx.textBaseline = 'middle';
  const wordW = ctx.measureText(WORD).width;
  const textX = cx - wordW / 2 - 8 * u;
  if (t >= TYPE_AT && grow < 0.98) {
    ctx.save();
    ctx.globalAlpha = 1 - clamp(grow * 1.6);
    ctx.fillStyle = C.text;
    ctx.textAlign = 'left';
    if (grow > 0) ctx.filter = `blur(${grow * 6 * u}px)`;
    ctx.fillText(WORD.slice(0, typed), textX - grow * 60 * u, cy);
    ctx.restore();
  }

  // 2. The cursor grows into the tile; the agents start for it as it does.
  const cw = 16 * u;
  const ch = 32 * u;
  const curX0 = textX + ctx.measureText(WORD.slice(0, typed)).width + 3 * u;
  const blinkOn = t < TYPE_AT ? Math.floor(t / BLINK) % 2 === 0 : true;
  if (blinkOn || grow > 0) {
    ctx.save();
    roundRect(lerp(curX0, cx - S / 2, grow), lerp(cy - ch / 2, cy - S / 2, grow), lerp(cw, S, grow), lerp(ch, S, grow), lerp(2 * u, TILE_RX * scale, grow));
    ctx.fillStyle = mix(C.cursor, C.tile, clamp(grow * 1.3));
    ctx.fill();
    if (grow > 0.5) {
      ctx.lineWidth = u;
      ctx.strokeStyle = `rgba(230,237,243,${0.16 * clamp((grow - 0.5) * 2.05)})`;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 3. The swarm spirals in and settles into the mark, inside the tile.
  const solid = easeOut(prog(t, 2.15, 2.55));
  if (solid < 1) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const whitenAll = prog(t, 1.8, 2.2);
    for (const a of swarm) {
      const k = spring(t - a.delay, 0.95, 1);
      if (k <= 0) continue;
      const tx = cx + (a.lx - LOGO / 2) * scale;
      const ty = cy + (a.ly - LOGO / 2) * scale;
      // Distances follow the window, not the mark: every agent starts past its edges.
      const d = a.distance * L.reach;
      const ox = cx + Math.cos(a.angle) * d - tx;
      const oy = cy + Math.sin(a.angle) * d * 1.3 - ty;
      const ang = (1 - k) * a.spin;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const f = 1 - k;
      ctx.globalAlpha = clamp(k * 3) * (1 - solid);
      ctx.fillStyle = mix(a.color, '#ffffff', clamp((k - 0.85) / 0.15) * whitenAll);
      ctx.beginPath();
      ctx.arc(tx + (ox * c - oy * s) * f, ty + (ox * s + oy * c) * f, a.size * u * (1 + (1 - k) * 0.8), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  if (solid > 0) {
    inLogo(() => {
      ctx.globalAlpha = solid;
      ctx.fillStyle = silver();
      ctx.fill(bar);
      ctx.fill(bowl);
    });
  }

  // 4. The last agent arrives green (Ready) and becomes the full stop. It takes the phone's path,
  // scaled to the mark (from just past the phone's right edge), so its spring lands the same way
  // at any window size; it fades in where a phone's edge would have hidden it.
  const late = t - 2.25;
  if (late > 0) {
    const k = spring(late, 0.6, 0.66);
    const x = lerp(cx + DOT_FROM_X * u, cx + (DOT.x - LOGO / 2) * scale, k);
    const y = lerp(cy + 260 * u, cy + (DOT.y - LOGO / 2) * scale, k) - Math.sin(clamp(k) * Math.PI) * 70 * u;
    const rad = DOT.r * scale;
    const toSilver = prog(late, 0.55, 0.9);
    ctx.save();
    ctx.globalAlpha = easeOut(prog(late, 0, 0.12));
    const glow = ctx.createRadialGradient(x, y, 0, x, y, rad * 4);
    glow.addColorStop(0, `rgba(63,185,80,${0.42 * (1 - toSilver)})`);
    glow.addColorStop(1, 'rgba(63,185,80,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, rad * 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = mix(C.green, C.dot, toSilver);
    ctx.beginPath();
    ctx.arc(x, y, rad * (1 + Math.sin(prog(late, 0.6, 0.95) * Math.PI) * 0.16), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 5. The sheen: one soft band of light across the finished mark, clipped to the tile.
  const sweep = prog(t, 3.0, 3.75);
  if (sweep > 0 && sweep < 1) {
    inLogo(() => {
      roundRect(0, 0, LOGO, LOGO, TILE_RX);
      ctx.clip();
      const sx = lerp(-380, 900, easeInOut(sweep));
      const g = ctx.createLinearGradient(sx - 150, 0, sx + 150, LOGO);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.5, 'rgba(255,255,255,.13)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, LOGO, LOGO);
    });
  }
}
