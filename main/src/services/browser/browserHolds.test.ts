import { describe, expect, it } from 'vitest';
import { BrowserHolds, type BrowserHoldOptions, type ViewerReport } from './browserHolds';

const screen: ViewerReport = { kind: 'phone', onScreen: true, width: 390, height: 844 };
const alive = () => true;
const idle = () => false;
const exists = () => true;

function setup(overrides: Partial<BrowserHoldOptions> = {}) {
  let now = 0;
  const held: string[][] = [];
  const holds = new BrowserHolds({
    limit: 4,
    idleMs: 1_000,
    typedIdleMs: 10_000,
    watch: { limit: 8, graceMs: 1_000, typedGraceMs: 10_000, silentMs: 500 },
    onChange: next => held.push([...next]),
    now: () => now,
    ...overrides,
  });
  return { holds, held, advance: (ms: number) => { now += ms; } };
}

describe('BrowserHolds typed tabs', () => {
  it('keeps an agent-held typed tab until typedIdleMs, and an untyped one only until idleMs', () => {
    const { holds, advance } = setup();
    holds.begin('agent', 'plain');
    holds.end('plain');
    holds.begin('agent', 'typed');
    holds.markTyped('typed');
    holds.end('typed');

    advance(1_001);
    holds.sweep(alive, idle, exists);
    expect(holds.isHeld('plain')).toBe(false);
    expect(holds.isAsleep('plain')).toBe(true);
    expect(holds.isHeld('typed')).toBe(true);
    expect(holds.isAsleep('typed')).toBe(false);

    advance(9_000);
    holds.sweep(alive, idle, exists);
    expect(holds.isHeld('typed')).toBe(false);
    expect(holds.isAsleep('typed')).toBe(true);
    expect(holds.hasTyped('typed')).toBe(false);
  });

  it('returns a tab to the ordinary idle window when its typed mark clears', () => {
    const { holds, advance } = setup();
    holds.begin('agent', 'tab');
    holds.markTyped('tab');
    holds.end('tab');
    advance(500);
    holds.clearTyped('tab');

    advance(501);
    holds.sweep(alive, idle, exists);
    expect(holds.isHeld('tab')).toBe(false);
    expect(holds.isAsleep('tab')).toBe(true);
  });

  it('keeps a watched typed tab until typedGraceMs, and an untyped one only until graceMs', () => {
    const { holds, advance } = setup();
    holds.watch('plain', 'phone-1', screen);
    holds.unwatch('plain', 'phone-1');
    holds.watch('typed', 'phone-1', screen);
    holds.markTyped('typed');
    holds.unwatch('typed', 'phone-1');

    advance(1_001);
    holds.sweep(alive, idle, exists);
    expect(holds.isAsleep('plain')).toBe(true);
    expect(holds.held()).toContain('typed');

    advance(9_000);
    holds.sweep(alive, idle, exists);
    expect(holds.held()).not.toContain('typed');
    expect(holds.isAsleep('typed')).toBe(true);
    expect(holds.hasTyped('typed')).toBe(false);
  });

  it('puts the oldest untyped agent hold to sleep first, even when a typed tab has been idle longer', () => {
    const { holds, advance } = setup();
    for (const id of ['typed', 'second', 'third', 'fourth']) {
      holds.begin('agent', id);
      if (id === 'typed') holds.markTyped(id);
      holds.end(id);
      advance(1);
    }

    const { evicted } = holds.begin('agent', 'fifth');
    expect(evicted).toBe('second');
    expect(holds.isHeld('typed')).toBe(true);
    expect(holds.isAsleep('second')).toBe(true);
  });

  it('puts the oldest typed agent hold to sleep when every evictable tab is typed', () => {
    const { holds, advance } = setup();
    for (const id of ['first', 'second', 'third', 'fourth']) {
      holds.begin('agent', id);
      holds.markTyped(id);
      holds.end(id);
      advance(1);
    }

    const { evicted } = holds.begin('agent', 'fifth');
    expect(evicted).toBe('first');
    expect(holds.isAsleep('first')).toBe(true);
    expect(holds.hasTyped('first')).toBe(false);
  });

  it('puts the oldest untyped watched tab to sleep first, even when a typed tab has been off screen longer', () => {
    const { holds, advance } = setup({ watch: { limit: 2, graceMs: 1_000, typedGraceMs: 10_000, silentMs: 500 } });
    holds.watch('typed', 'phone-1', screen);
    holds.markTyped('typed');
    holds.unwatch('typed', 'phone-1');
    advance(1);
    holds.watch('plain', 'phone-1', screen);
    holds.unwatch('plain', 'phone-1');
    advance(1);
    holds.watch('on-screen', 'phone-1', screen);

    expect(holds.isAsleep('plain')).toBe(true);
    expect(holds.held()).toContain('typed');
  });

  it('puts the oldest typed watched tab to sleep when every evictable tab is typed', () => {
    const { holds, advance } = setup({ watch: { limit: 2, graceMs: 1_000, typedGraceMs: 10_000, silentMs: 500 } });
    for (const id of ['first', 'second']) {
      holds.watch(id, 'phone-1', screen);
      holds.markTyped(id);
      holds.unwatch(id, 'phone-1');
      advance(1);
    }
    holds.watch('on-screen', 'phone-1', screen);

    expect(holds.isAsleep('first')).toBe(true);
    expect(holds.held()).toContain('second');
  });

  it('forgets the typed mark when a tab closes or is forgotten', () => {
    const { holds } = setup();
    holds.begin('agent', 'closed');
    holds.markTyped('closed');
    holds.sweep(alive, idle, id => id !== 'closed');
    expect(holds.hasTyped('closed')).toBe(false);

    holds.begin('agent', 'forgotten');
    holds.markTyped('forgotten');
    holds.forget('forgotten');
    expect(holds.hasTyped('forgotten')).toBe(false);
  });

  it('starts the idle clock again when the person types in an agent-held tab', () => {
    const { holds, advance } = setup();
    holds.begin('agent', 'tab');
    holds.end('tab');
    advance(9_000);

    holds.markTyped('tab');
    advance(1_001);
    holds.sweep(alive, idle, exists);

    expect(holds.isHeld('tab')).toBe(true);
    expect(holds.hasTyped('tab')).toBe(true);
  });
});

describe('BrowserHolds agent limit while tabs are on screen', () => {
  const hostScreen: ViewerReport = { kind: 'host', onScreen: true, width: 1280, height: 800 };
  const ids = ['t1', 't2', 't3', 't4', 't5'];

  /** Five agent holds, each on screen: over the limit of four, and none evictable. */
  function fiveOnScreen(holds: ReturnType<typeof setup>['holds']): void {
    for (const id of ids) {
      holds.watch(id, `screen-${id}`, hostScreen);
      holds.begin('agent', id);
      holds.end(id);
    }
  }

  function agentHeld(holds: ReturnType<typeof setup>['holds']): string[] {
    return ids.filter(id => holds.isHeld(id));
  }

  it('puts a tab to sleep when a screen reports it off screen', () => {
    const { holds } = setup();
    fiveOnScreen(holds);
    expect(agentHeld(holds)).toHaveLength(5);

    holds.watch('t5', 'screen-t5', { ...hostScreen, onScreen: false });

    expect(agentHeld(holds)).toEqual(['t1', 't2', 't3', 't4']);
  });

  it('puts a tab to sleep when its last screen stops watching it', () => {
    const { holds } = setup();
    fiveOnScreen(holds);

    holds.unwatch('t5', 'screen-t5');

    expect(agentHeld(holds)).toEqual(['t1', 't2', 't3', 't4']);
  });

  it('restores the limit when screens of a kind go away, untyped tabs first', () => {
    const { holds } = setup();
    fiveOnScreen(holds);
    holds.markTyped('t1');

    holds.forgetScreensOfKind('host');

    expect(agentHeld(holds)).toEqual(['t1', 't3', 't4', 't5']);
    expect(holds.isHeld('t1')).toBe(true);
  });

  it('restores the limit when silent screens are swept', () => {
    const { holds, advance } = setup();
    fiveOnScreen(holds);

    advance(600);
    holds.sweep(alive, idle, exists);

    expect(agentHeld(holds)).toEqual(['t2', 't3', 't4', 't5']);
  });
});