import { describe, expect, it } from 'vitest';

import { createScreenGestures, HOLD_MS, type GestureOut, type View } from './screenGestures';

/** A 1000×500 picture shown at half size from the window's corner, in a 500×250 window. */
function setup() {
  let view: View = { scale: 0.5, x: 0, y: 0 };
  let time = 0;
  const sent: GestureOut[] = [];
  const gestures = createScreenGestures({
    view: () => view,
    picture: () => ({ w: 1000, h: 500 }),
    setView: next => { view = { ...next, scale: Math.max(0.5, next.scale) }; },
    out: message => sent.push(message),
  }, () => time);
  gestures.setWindow(() => 500, () => 250);
  return {
    sent, gestures,
    view: () => view,
    at: (ms: number) => { time = ms; },
    touch: (...points: Array<[number, number]>) => gestures.update(points.map(([x, y], id) => ({ id, x, y }))),
  };
}

describe('screen gestures', () => {
  it('clicks where a tap lands, and double-clicks on a second tap there', () => {
    const t = setup();
    t.touch([250, 125]);
    t.touch();
    t.at(200);
    t.touch([252, 126]);
    t.touch();
    expect(t.sent).toEqual([
      { t: 'click', x: 0.5, y: 0.5, button: 'left', count: 1 },
      { t: 'click', x: 0.504, y: 0.504, button: 'left', count: 2 },
    ]);
  });

  it('moves the pointer faster than a sliding finger, from where it was', () => {
    const t = setup();
    t.touch([100, 100]);
    t.touch([150, 100]);
    t.touch();
    // 50 px at half size is 100 picture pixels; at 1.5 times, 150 of 1000.
    expect(t.sent).toEqual([{ t: 'move', x: 0.65, y: 0.5 }]);
  });

  it('drags from under a finger held still first', () => {
    const t = setup();
    t.touch([100, 50]);
    t.at(HOLD_MS + 10);
    t.touch([120, 50]);
    t.touch();
    expect(t.sent).toEqual([
      { t: 'down', x: 0.2, y: 0.2, button: 'left' },
      { t: 'move', x: 0.24, y: 0.2 },
      { t: 'up', x: 0.24, y: 0.2, button: 'left' },
    ]);
  });

  it('right-clicks on a quick two-finger tap, and scrolls when two fingers slide', () => {
    const t = setup();
    t.touch([200, 100], [300, 100]);
    t.touch();
    expect(t.sent).toEqual([{ t: 'click', x: 0.5, y: 0.4, button: 'right', count: 1 }]);
    t.sent.length = 0;
    t.touch([200, 100], [300, 100]);
    t.touch([200, 125], [300, 125]);
    t.touch();
    expect(t.sent).toEqual([{ t: 'scroll', x: 0.5, y: 0.5, dx: 0, dy: 0.1 }]);
  });

  it('zooms around the fingers, never below the whole screen, and sends nothing to the computer', () => {
    const t = setup();
    t.touch([200, 100], [300, 100]);
    t.touch([150, 100], [350, 100]);
    expect(t.view()).toEqual({ scale: 1, x: -250, y: -100 });
    t.touch([240, 100], [260, 100]);
    expect(t.view().scale).toBe(0.5);
    t.touch();
    expect(t.sent).toEqual([]);
  });

  it('keeps the pointer in the window while zoomed in', () => {
    const t = setup();
    t.touch([200, 100], [300, 100]);
    t.touch([150, 100], [350, 100]);
    t.touch();
    // Zoomed 2×, the window shows picture x 250 to 750; push the pointer to the right edge.
    t.touch([100, 100]);
    t.touch([400, 100]);
    t.touch();
    const pointer = t.sent.at(-1);
    expect(pointer).toEqual({ t: 'move', x: 0.95, y: 0.5 });
    expect(t.view().x + 0.95 * 1000 * t.view().scale).toBe(500 - 40);
  });
});
