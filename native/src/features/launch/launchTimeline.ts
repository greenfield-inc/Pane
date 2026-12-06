/**
 * Launch D, as numbers: where every part of the first-run launch is at time `t` (seconds). Every
 * function is a worklet, so the UI thread draws each frame from the clock alone and no frame waits on
 * JavaScript. Positions are in dp from the mark's center; the mark is the splash icon's size, so the
 * first frame is the splash screen's own.
 *
 *   0 – 0.32 s  the splash's mark folds into a blinking cursor
 *   then        the cursor types "pane" and grows back into the tile; agents spiral in and settle
 *               into the P; the last one lands green as the full stop; a soft sheen crosses the mark.
 */
import { GLYPH_POINTS } from './glyphPoints';
import { DOT, LOGO_UNITS, TILE_RX } from './paneGlyph';

/** The mark's size on screen, in dp: the splash icon's `imageWidth`. */
export const MARK_SIZE = 132;
export const LOGO_SCALE = MARK_SIZE / LOGO_UNITS;
/** The tile's corner radius, in dp. */
export const TILE_RADIUS = TILE_RX * LOGO_SCALE;

/** How long the splash's mark takes to fold into the cursor before the concept's own clock starts. */
export const PRELUDE_S = 0.32;
/** When the mark is whole and the full stop has landed: the words can start arriving (as the sheen crosses). */
export const SETTLED_S = PRELUDE_S + 3.1;
/** When everything has stopped moving. */
export const DURATION_S = PRELUDE_S + 3.8;

/** The word the cursor types, and its monospace size. */
export const WORD = 'pane';
export const WORD_SIZE = 30;
/** One monospace character's advance at WORD_SIZE, in dp (0.6 em). */
export const CHAR_WIDTH = WORD_SIZE * 0.6;
const CURSOR = { width: 16, height: 32 };
const TYPE_AT = 0.45;
const TYPE_EVERY = 0.08;
const BLINK = 0.27;

function clamp(v: number, lo = 0, hi = 1): number {
  'worklet';
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, k: number): number {
  'worklet';
  return a + (b - a) * k;
}

/** 0 before `a`, 1 after `b`, linear between. */
function prog(t: number, a: number, b: number): number {
  'worklet';
  return clamp((t - a) / (b - a));
}

function easeOut(k: number): number {
  'worklet';
  return 1 - Math.pow(1 - k, 3);
}

function easeInOut(k: number): number {
  'worklet';
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

/**
 * A spring released at t = 0 from 0 toward 1, with `response` in seconds and damping ratio `z`
 * (the house springs' two knobs). Exact, so any frame can be drawn on its own.
 */
export function spring(t: number, response: number, z: number): number {
  'worklet';
  if (t <= 0) return 0;
  const w = (2 * Math.PI) / response;
  if (z >= 1) return 1 - (1 + w * t) * Math.exp(-w * t);
  const wd = w * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
}

/** Seconds on the concept's own clock: the prelude runs first. */
function conceptTime(t: number): number {
  'worklet';
  return t - PRELUDE_S;
}

/** How many letters of WORD show. */
export function typedLetters(t: number): number {
  'worklet';
  const c = conceptTime(t);
  if (c < TYPE_AT) return 0;
  return clamp(Math.floor((c - TYPE_AT) / TYPE_EVERY) + 1, 0, WORD.length);
}

/** The word's left edge, from the mark's center: the word and the cursor after it are centered. */
export const WORD_LEFT = -(WORD.length * CHAR_WIDTH) / 2 - 8;

/** How far the cursor has grown into the tile (0 a cursor, 1 the tile; a spring, so a hair past 1). */
function growth(t: number): number {
  'worklet';
  return spring(conceptTime(t) - 1.0, 0.6, 0.9);
}

export interface Box {
  /** Center, from the mark's center. */
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  /** 0 the cursor's accent, 1 the tile's black. */
  tint: number;
  /** Shown this frame (the cursor blinks before it types). */
  on: boolean;
}

/** The cursor that becomes the tile, in every phase. */
export function cursorBox(t: number): Box {
  'worklet';
  const cursorX = WORD_LEFT + typedLetters(t) * CHAR_WIDTH + 3 + CURSOR.width / 2;
  if (t < PRELUDE_S) {
    // The splash's tile folds into the cursor where the typing will start.
    const k = spring(t, 0.3, 1);
    return {
      x: lerp(0, cursorX, k),
      y: 0,
      width: lerp(MARK_SIZE, CURSOR.width, k),
      height: lerp(MARK_SIZE, CURSOR.height, k),
      radius: lerp(TILE_RADIUS, 2, k),
      tint: 1 - clamp(k * 1.3),
      on: true,
    };
  }
  const c = conceptTime(t);
  const g = growth(t);
  return {
    x: lerp(cursorX, 0, g),
    y: 0,
    width: Math.max(0, lerp(CURSOR.width, MARK_SIZE, g)),
    height: Math.max(0, lerp(CURSOR.height, MARK_SIZE, g)),
    radius: Math.max(0, lerp(2, TILE_RADIUS, g)),
    tint: clamp(g * 1.3),
    on: c >= TYPE_AT || g > 0 || Math.floor(c / BLINK) % 2 === 0,
  };
}

/** The splash icon's glyph and dot over the tile while the prelude folds it away. */
export function preludeGlyph(t: number): number {
  'worklet';
  return 1 - prog(t, 0, 0.14);
}

/** The typed word: its opacity and how far it has been swept left as the cursor grows out of it. */
export function wordState(t: number): { opacity: number; shift: number } {
  'worklet';
  const g = growth(t);
  if (conceptTime(t) < TYPE_AT || g >= 0.98) return { opacity: 0, shift: 0 };
  return { opacity: 1 - clamp(g * 1.6), shift: -g * 60 };
}

/** The glyph (bar and bowl) turning solid once the swarm has settled into it. */
export function glyphSolid(t: number): number {
  'worklet';
  return easeOut(prog(conceptTime(t), 2.15, 2.55));
}

/** The tile's hairline edge, which keeps the black tile apart from the black screen. */
export function tileEdge(t: number): number {
  'worklet';
  if (t < PRELUDE_S) return 1 - prog(t, 0, 0.1);
  // A hair of headroom, so the edge is whole while the spring is still a hair short of 1.
  return clamp((growth(t) - 0.5) * 2.05);
}

/** Status colors an agent can arrive in: two working blues, ready, waiting, Autopilot violet. */
const SWARM_COLORS = ['blue', 'blue', 'green', 'amber', 'violet'] as const;
type SwarmColor = (typeof SWARM_COLORS)[number];

export interface Agent {
  /** Where it settles, from the mark's center. */
  tx: number;
  ty: number;
  /** Where it starts, from the mark's center. */
  sx: number;
  sy: number;
  /** When it sets off, on the concept's clock. */
  delay: number;
  spin: number;
  color: SwarmColor;
  /** Its radius at rest, in dp. */
  size: number;
}

/** A seeded generator, so the swarm is the same on every launch and every test. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The swarm: one agent per point inside the glyph, each from somewhere off the mark. */
export function makeSwarm(points: readonly number[] = GLYPH_POINTS, seed = 7): Agent[] {
  const r = rng(seed);
  const agents: Agent[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const a = r() * Math.PI * 2;
    const d = 480 + r() * 360;
    agents.push({
      tx: (points[i] - LOGO_UNITS / 2) * LOGO_SCALE,
      ty: (points[i + 1] - LOGO_UNITS / 2) * LOGO_SCALE,
      sx: Math.cos(a) * d,
      sy: Math.sin(a) * d * 1.3,
      // They answer the cursor: nobody moves until it starts to grow, then they come in waves.
      delay: 1.05 + r() * 0.45,
      spin: (r() < 0.5 ? -1 : 1) * (1.4 + r() * 1.2),
      color: SWARM_COLORS[Math.floor(r() * SWARM_COLORS.length)],
      size: 1.3 + r() * 1.2,
    });
  }
  return agents;
}

export interface AgentFrame {
  x: number;
  y: number;
  opacity: number;
  scale: number;
  /** 0 its status color, 1 white: an agent warms to the mark's silver as it settles. */
  whiten: number;
}

/** One agent's frame: it spirals in, the offset from home shrinking while it turns. */
export function agentFrame(agent: Agent, t: number): AgentFrame {
  'worklet';
  const c = conceptTime(t);
  const k = spring(c - agent.delay, 0.95, 1);
  if (k <= 0) return { x: agent.sx, y: agent.sy, opacity: 0, scale: 1, whiten: 0 };
  const ox = agent.sx - agent.tx;
  const oy = agent.sy - agent.ty;
  const ang = (1 - k) * agent.spin;
  const cos = Math.cos(ang);
  const sin = Math.sin(ang);
  const f = 1 - k;
  return {
    x: agent.tx + (ox * cos - oy * sin) * f,
    y: agent.ty + (ox * sin + oy * cos) * f,
    opacity: clamp(k * 3) * (1 - glyphSolid(t)),
    scale: 1 + (1 - k) * 0.8,
    whiten: clamp((k - 0.85) / 0.15) * prog(c, 1.8, 2.2),
  };
}

export interface DotFrame {
  x: number;
  y: number;
  /** 0 Ready's green, 1 the mark's silver. */
  silver: number;
  scale: number;
  opacity: number;
}

/**
 * The last agent: it arrives from the right in an arc, green (Ready), and becomes the full stop.
 * `enterFromX` is where it starts, from the mark's center (just past the window's right edge).
 */
export function dotFrame(t: number, enterFromX: number): DotFrame {
  'worklet';
  const late = conceptTime(t) - 2.25;
  const homeX = (DOT.x - LOGO_UNITS / 2) * LOGO_SCALE;
  const homeY = (DOT.y - LOGO_UNITS / 2) * LOGO_SCALE;
  if (late <= 0) return { x: enterFromX, y: 260, silver: 0, scale: 1, opacity: 0 };
  const k = spring(late, 0.6, 0.66);
  return {
    x: lerp(enterFromX, homeX, k),
    y: lerp(260, homeY, k) - Math.sin(clamp(k) * Math.PI) * 70,
    silver: prog(late, 0.55, 0.9),
    scale: 1 + Math.sin(prog(late, 0.6, 0.95) * Math.PI) * 0.16,
    opacity: 1,
  };
}

/** The sheen's place across the tile, in logo units (its center), or null while it isn't crossing. */
export function sheenX(t: number): number | null {
  'worklet';
  const k = prog(conceptTime(t), 3.0, 3.75);
  if (k <= 0 || k >= 1) return null;
  return lerp(-380, 900, easeInOut(k));
}
