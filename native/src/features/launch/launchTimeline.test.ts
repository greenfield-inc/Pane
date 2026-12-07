import { describe, expect, it } from 'vitest';

import {
  agentFrame,
  cursorBox,
  dotFrame,
  DURATION_S,
  glyphSolid,
  LOGO_SCALE,
  makeSwarm,
  MARK_SIZE,
  preludeGlyph,
  PRELUDE_S,
  SETTLED_S,
  sheenX,
  spring,
  tileEdge,
  TILE_RADIUS,
  typedLetters,
  WORD,
  wordState,
} from './launchTimeline';
import { DOT, LOGO_UNITS } from './paneGlyph';

const ENTER_X = 300;

describe('spring', () => {
  it('starts at rest and settles on 1', () => {
    expect(spring(0, 0.6, 0.9)).toBe(0);
    expect(spring(-1, 0.6, 0.9)).toBe(0);
    expect(spring(5, 0.6, 0.9)).toBeCloseTo(1, 4);
    expect(spring(5, 0.95, 1)).toBeCloseTo(1, 4);
  });

  it('overshoots only when underdamped', () => {
    const samples = (z: number) => Array.from({ length: 200 }, (_, i) => spring(i / 100, 0.6, z));
    expect(Math.max(...samples(1))).toBeLessThanOrEqual(1);
    expect(Math.max(...samples(0.66))).toBeGreaterThan(1);
  });
});

describe('the first frame is the splash screen', () => {
  it('draws the whole tile, its edge and the glyph, centered, at the splash size', () => {
    const box = cursorBox(0);
    expect(box).toMatchObject({ x: 0, y: 0, width: MARK_SIZE, height: MARK_SIZE, radius: TILE_RADIUS, tint: 1, on: true });
    expect(tileEdge(0)).toBe(1);
    expect(preludeGlyph(0)).toBe(1);
    expect(glyphSolid(0)).toBe(0);
  });

  it('shows nothing else: no word, no agent, no full stop, no sheen', () => {
    expect(wordState(0).opacity).toBe(0);
    expect(typedLetters(0)).toBe(0);
    for (const agent of makeSwarm()) expect(agentFrame(agent, 0).opacity).toBe(0);
    expect(dotFrame(0, ENTER_X).opacity).toBe(0);
    expect(sheenX(0)).toBeNull();
  });
});

describe('the last frame is the finished mark', () => {
  it('has the tile back at full size with the solid glyph and no prelude glyph', () => {
    const box = cursorBox(DURATION_S);
    expect(box.x).toBeCloseTo(0, 1);
    expect(box.width).toBeCloseTo(MARK_SIZE, 0);
    expect(box.radius).toBeCloseTo(TILE_RADIUS, 1);
    expect(box.tint).toBe(1);
    expect(tileEdge(DURATION_S)).toBe(1);
    expect(glyphSolid(DURATION_S)).toBe(1);
    expect(preludeGlyph(DURATION_S)).toBe(0);
    expect(wordState(DURATION_S).opacity).toBe(0);
  });

  it('lands the full stop silver on the glyph\'s dot', () => {
    const dot = dotFrame(DURATION_S, ENTER_X);
    expect(dot.x).toBeCloseTo((DOT.x - LOGO_UNITS / 2) * LOGO_SCALE, 0);
    expect(dot.y).toBeCloseTo((DOT.y - LOGO_UNITS / 2) * LOGO_SCALE, 0);
    expect(dot.silver).toBe(1);
    expect(dot.scale).toBeCloseTo(1, 5);
  });

  it('has every agent home and faded into the solid glyph', () => {
    for (const agent of makeSwarm()) {
      const f = agentFrame(agent, DURATION_S);
      expect(f.opacity).toBe(0);
      expect(f.x).toBeCloseTo(agent.tx, 0);
      expect(f.y).toBeCloseTo(agent.ty, 0);
    }
  });

  it('has the sheen cross once, after the full stop lands and before everything stops', () => {
    const crossing = Array.from({ length: 500 }, (_, i) => i / 100).filter(t => sheenX(t) !== null);
    expect(crossing.length).toBeGreaterThan(0);
    expect(Math.min(...crossing)).toBeGreaterThan(PRELUDE_S + 2.9);
    expect(Math.max(...crossing)).toBeLessThan(DURATION_S);
    expect(Math.min(...crossing)).toBeLessThan(SETTLED_S);
    expect(sheenX(DURATION_S)).toBeNull();
  });
});

describe('the story in between', () => {
  it('folds the splash mark into a small cursor before typing', () => {
    const folded = cursorBox(PRELUDE_S - 0.001);
    expect(folded.width).toBeLessThan(24);
    expect(folded.height).toBeLessThan(40);
    expect(preludeGlyph(0.2)).toBe(0);
  });

  it('types the word one letter at a time', () => {
    const counts = Array.from({ length: 200 }, (_, i) => typedLetters(i / 100));
    expect(counts[0]).toBe(0);
    expect(Math.max(...counts)).toBe(WORD.length);
    for (let i = 1; i < counts.length; i++) expect(counts[i] - counts[i - 1]).toBeGreaterThanOrEqual(0);
    expect(new Set(counts).size).toBe(WORD.length + 1);
  });

  it('sets no agent moving before the cursor starts to grow into the tile', () => {
    for (const agent of makeSwarm()) {
      expect(agentFrame(agent, PRELUDE_S + 1.0).opacity).toBe(0);
    }
  });
});

describe('the swarm', () => {
  it('is the same on every launch', () => {
    expect(makeSwarm()).toEqual(makeSwarm());
    expect(makeSwarm().length).toBe(144);
  });

  it('settles every agent inside the mark and starts it off the mark', () => {
    for (const agent of makeSwarm()) {
      expect(Math.abs(agent.tx)).toBeLessThan(MARK_SIZE / 2);
      expect(Math.abs(agent.ty)).toBeLessThan(MARK_SIZE / 2);
      expect(Math.hypot(agent.sx, agent.sy)).toBeGreaterThan(MARK_SIZE);
    }
  });
});
