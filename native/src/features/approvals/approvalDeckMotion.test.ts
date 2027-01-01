import { describe, expect, it } from 'vitest';

import { arrivalOpacity, assignSlots, criticalSpring, DECK, DECK_SLOTS, deckStep, dragPoses, enterPose, exitPose, flickAllowed, flickOutcome, PARKED_X, pressStepsFromJs, SETTLE_SHIELD_MS, settlesOnFinalize, stackOrder, stepTarget, TAP_SHIELD_MS } from './approvalDeckMotion';

/** The response (seconds) of a critically damped spring, back from its stiffness. */
const responseOf = ({ stiffness }: { stiffness: number }) => (2 * Math.PI) / Math.sqrt(stiffness);

describe('Deck timing (D-12: about 30 % faster than the prototype)', () => {
  it('runs every spring and fade at 0.7× the prototype, critically damped', () => {
    expect(responseOf(DECK.enter)).toBeCloseTo(0.16 * 0.7, 3);
    expect(responseOf(DECK.exit)).toBeCloseTo(0.13 * 0.7, 3);
    // The prototype's settle-back spring: stiffness 900, damping 60.
    expect(responseOf(DECK.back)).toBeCloseTo(responseOf({ stiffness: 900 }) * 0.7, 3);
    for (const spring of [DECK.enter, DECK.exit, DECK.back]) expect(spring.damping / (2 * Math.sqrt(spring.stiffness))).toBeCloseTo(1, 2);
    expect([DECK.fadeIn, DECK.fadeOut, DECK.flickFade, DECK.doneFade, DECK.clear, DECK.reduced]).toEqual([91, 63, 112, 119, 42, 84]);
  });

  it('keeps the prototype\'s shape: the same distances, scale and depth', () => {
    expect([DECK.travel, DECK.underScale, DECK.underDrop, DECK.underOpacity]).toEqual([0.4, 0.95, 10, 0.4]);
    expect(criticalSpring(0.16)).toEqual({ stiffness: 1542, damping: 78.5, mass: 1 });
  });
});

describe('poses', () => {
  it('Next: the card on top slides off left over the next, which rises from under it', () => {
    expect(enterPose(1, 400, false)).toEqual({ x: 0, y: 10, s: 0.95, o: 0.4 });
    expect(exitPose(1, 400, false, false)).toEqual({ x: -160, y: 0, s: 1 });
    // The card leaving (index 1) draws over the one arriving (index 2).
    expect(stackOrder(1, 5)).toBeGreaterThan(stackOrder(2, 5));
  });

  it('Previous: the earlier card drops on top from the left while this one tucks behind', () => {
    expect(enterPose(-1, 400, false)).toEqual({ x: -160, y: 0, s: 1, o: 0 });
    expect(exitPose(-1, 400, false, false)).toEqual({ x: 0, y: 10, s: 0.95 });
    // The card arriving (index 1) draws over the one leaving (index 2); one no longer listed is on top of all.
    expect(stackOrder(1, 5)).toBeGreaterThan(stackOrder(2, 5));
    expect(stackOrder(-1, 5)).toBeGreaterThan(stackOrder(0, 5));
  });

  it('a flick sends the card all the way off, at the finger\'s speed, the way it was thrown', () => {
    expect(exitPose(1, 400, true, false)).toEqual({ x: -400, y: 0, s: 1 });
    expect(exitPose(-1, 400, true, false)).toEqual({ x: 400, y: 0, s: 1 });
  });

  it('reduce motion: a crossfade in place, nothing travels', () => {
    expect(enterPose(1, 400, true)).toEqual({ x: 0, y: 0, s: 1, o: 0 });
    expect(enterPose(-1, 400, true)).toEqual({ x: 0, y: 0, s: 1, o: 0 });
    expect(exitPose(1, 400, true, true)).toBeNull();
  });
});

describe('dragging', () => {
  it('left: the top card follows the finger and the next card is already there under it', () => {
    const poses = dragPoses(-100, 400, true, true);
    expect(poses.front).toMatchObject({ x: -100, o: 1 });
    expect(poses.next?.o).toBeCloseTo(0.55);
    expect(poses.next?.s).toBeCloseTo(0.9625);
    expect(poses.previous).toBeNull();
  });

  it('right: this card follows the finger, with the earlier card on its left edge', () => {
    const poses = dragPoses(100, 400, true, true);
    expect(poses.front).toEqual({ x: 100, y: 0, s: 1, o: 1 });
    expect(poses.previous).toEqual({ x: -300, y: 0, s: 1, o: 1 });
    expect(poses.next).toBeNull();
  });

  it('with nothing that way, the card drags stiffly and nothing peeks', () => {
    expect(dragPoses(-100, 400, false, true)).toEqual({ front: { x: -25, y: 0, s: 1, o: 1 }, next: null, previous: null });
  });

  it('Reduce Motion: the card still follows the finger, and its neighbours wait for the crossfade', () => {
    expect(dragPoses(-100, 400, true, true, true)).toEqual({ front: { x: -100, y: 0, s: 1, o: 1 }, next: null, previous: null });
    expect(dragPoses(100, 400, true, true, true)).toEqual({ front: { x: 100, y: 0, s: 1, o: 1 }, next: null, previous: null });
  });

  it('the next card never shows blank: at the end of a full drag it is fully drawn', () => {
    expect(dragPoses(-400, 400, true, false).next).toEqual({ x: 0, y: 0, s: 1, o: 1 });
  });
});

describe('quick presses retarget and never queue', () => {
  it('three quick Nexts each move one card at once, and stop at the end', () => {
    let at = 0;
    const landed: number[] = [];
    for (let press = 0; press < 4; press += 1) {
      const to = stepTarget(at, 1, 3);
      if (to !== null) {
        at = to;
        landed.push(to);
      }
    }
    expect(landed).toEqual([1, 2]);
    expect(stepTarget(0, -1, 3)).toBeNull();
    expect(stepTarget(-1, 1, 3)).toBeNull();
  });

  it('a step goes only to a card that is drawn: a third quick press past what is mounted does nothing, never a blank (F-3)', () => {
    // Mounted at rest: the card on screen (index 4) and two either side.
    const mounted = [4, 5, 6, 2, 3, -1];
    expect(deckStep(4, 1, 10, mounted)).toEqual({ to: 5, slot: 1 });
    expect(deckStep(5, 1, 10, mounted)).toEqual({ to: 6, slot: 2 });
    // Index 7 isn't mounted yet: the press is dropped, the card on screen stays.
    expect(deckStep(6, 1, 10, mounted)).toBeNull();
    expect(deckStep(2, -1, 10, mounted)).toBeNull();
    expect(deckStep(9, 1, 10, [9, -1, -1, -1, -1, -1])).toBeNull();
  });

  it('a press plays once: the touch-down steps, and the same press arriving later from JavaScript does not (F-5)', () => {
    // However long the finger rests on Next before lifting.
    expect(pressStepsFromJs({ playedOnTouch: true })).toBe(false);
    // A screen reader, a controller or a keyboard press has no touch-down, so it steps.
    expect(pressStepsFromJs({ playedOnTouch: false })).toBe(true);
  });

  it('only the card on screen can take a tap: a card out of sight is parked off the deck, and taps are held while a card leaves (F-1)', () => {
    expect(PARKED_X).toBeGreaterThan(10_000);
    // The shield outlasts every way a card leaves, so once it drops the leaving card is gone and parked.
    for (const fade of [DECK.fadeOut, DECK.flickFade, DECK.doneFade, DECK.reduced, DECK.clear]) expect(TAP_SHIELD_MS).toBeGreaterThan(fade);
    // And it is short: under a fifth of a second.
    expect(TAP_SHIELD_MS).toBeLessThan(200);
  });

  it('a drag let go short of a flip holds taps while its neighbours fade away (N-2)', () => {
    // settleBack fades the next card over DECK.fadeIn and the previous over twice that.
    expect(SETTLE_SHIELD_MS).toBeGreaterThan(DECK.fadeIn * 2);
    expect(SETTLE_SHIELD_MS).toBeLessThan(250);
  });

  it('a pan that never started settles nothing when it ends, so a plain tap raises no shield (N-2)', () => {
    expect(settlesOnFinalize({ started: false, success: false })).toBe(false);
    expect(settlesOnFinalize({ started: true, success: false })).toBe(true);
    // A pan that ended normally already settled in onEnd.
    expect(settlesOnFinalize({ started: true, success: true })).toBe(false);
  });

  it('a card arriving mid-flight starts at least half drawn', () => {
    expect(arrivalOpacity(0, true)).toBe(0.5);
    expect(arrivalOpacity(0.4, true)).toBe(0.5);
    expect(arrivalOpacity(0.4, false)).toBe(0.4);
  });
});

describe('assignSlots', () => {
  const order = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const empty = Array.from({ length: DECK_SLOTS }, () => null);

  it('mounts the card on screen and two either side', () => {
    const slots = assignSlots(['c', ...empty.slice(1)], order, 'c', () => false);
    expect(slots[0]).toBe('c');
    expect([...slots].filter(Boolean).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('after a step, keeps every card where it was (nothing on screen remounts) and mounts the new far one', () => {
    const before = assignSlots(['c', ...empty.slice(1)], order, 'c', () => false);
    const after = assignSlots(before, order, 'd', () => false);
    for (const id of ['b', 'c', 'd', 'e']) expect(after.indexOf(id)).toBe(before.indexOf(id));
    expect(after).toContain('f');
  });

  it('keeps a card still leaving even when it is no longer listed (answered elsewhere)', () => {
    const before = assignSlots(['c', ...empty.slice(1)], order, 'c', () => false);
    const listed = order.filter(id => id !== 'c');
    const after = assignSlots(before, listed, 'd', slot => before[slot] === 'c');
    expect(after.indexOf('c')).toBe(before.indexOf('c'));
    expect(after).toContain('d');
  });

  it('returns the same slots when nothing changes', () => {
    const slots = assignSlots(['c', ...empty.slice(1)], order, 'c', () => false);
    expect(assignSlots(slots, order, 'c', () => false)).toBe(slots);
  });
});

describe('A sideways flick on the card', () => {
  const both = { previous: true, next: true };
  /** A drag released at rest unless `vx`/`vy` say otherwise; `dx` is how far the card travelled with the finger. */
  const drag = (dx: number, more: { dy?: number; vx?: number; vy?: number; width?: number } = {}) => ({ dx, dy: 0, vx: 0, vy: 0, width: 400, ...more });

  it('flips on a sideways drag or flick: left for the next card, right for the one before', () => {
    // A drag past a quarter of the card, however slow.
    expect(flickOutcome(drag(-120), both)).toBe('next');
    expect(flickOutcome(drag(120), both)).toBe('previous');
    // A short, fast flick.
    expect(flickOutcome(drag(-40, { vx: -900 }), both)).toBe('next');
    expect(flickOutcome(drag(40, { vx: 900 }), both)).toBe('previous');
    // Too short and too slow: the card springs back.
    expect(flickOutcome(drag(-40, { vx: -100 }), both)).toBe('stay');
    // A fast flick back against the drag doesn't flip.
    expect(flickOutcome(drag(-40, { vx: 900 }), both)).toBe('stay');
  });

  it('needs a quarter of a narrow card, and at least 24 points however fast', () => {
    // A 200-wide card flips at 50; a 400-wide one needs 96, not 100.
    expect(flickOutcome(drag(-50, { width: 200 }), both)).toBe('next');
    expect(flickOutcome(drag(-49, { width: 200 }), both)).toBe('stay');
    expect(flickOutcome(drag(-96), both)).toBe('next');
    expect(flickOutcome(drag(-95), both)).toBe('stay');
    // A brush: fast, but under the minimum.
    expect(flickOutcome(drag(-10, { vx: -900 }), both)).toBe('stay');
    expect(flickOutcome(drag(-24, { vx: -900 }), both)).toBe('next');
  });

  it('never flips a scroll: a drag that ends up more vertical than sideways stays, however far or fast it drifted', () => {
    // A thumb scrolls 220 points down the card, drifting 100 sideways and flung at the end.
    expect(flickOutcome(drag(-100, { dy: -220, vx: -700, vy: -1600 }), both)).toBe('stay');
    // A short drift released mid-scroll, fast sideways but faster down.
    expect(flickOutcome(drag(30, { dy: 40, vx: 800, vy: 1200 }), both)).toBe('stay');
    // A sloppy but deliberate swipe still flips: more sideways than down.
    expect(flickOutcome(drag(-150, { dy: 60, vx: -300, vy: 200 }), both)).toBe('next');
    expect(flickOutcome(drag(-40, { dy: 15, vx: -900, vy: 300 }), both)).toBe('next');
  });

  it('does not flip while the keyboard is up, when a drag is the reply box’s caret', () => {
    expect(flickAllowed({ keyboardVisible: true })).toBe(false);
    expect(flickAllowed({ keyboardVisible: false })).toBe(true);
  });

  it('refuses a flick past the first or last card', () => {
    expect(flickOutcome(drag(120), { previous: false, next: true })).toBe('refused');
    expect(flickOutcome(drag(-120), { previous: true, next: false })).toBe('refused');
    expect(flickOutcome(drag(-20), { previous: true, next: false })).toBe('stay');
  });
});
