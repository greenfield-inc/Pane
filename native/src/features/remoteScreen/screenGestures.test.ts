import { describe, expect, it } from 'vitest';

import { createScreenGestures, HOLD_MS, type GestureOut, type View } from './screenGestures';

/** A 1000×500 picture shown whole at half size in a 500×250 window. */
function setup() {
  let view: View = { scale: 0.5, x: 0, y: 0 };
  let time = 0;
  const sent: GestureOut[] = [];
  const gestures = createScreenGestures({
    view: () => view,
    picture: () => ({ w: 1000, h: 500 }),
    setView: next => { view = { ...next, scale: Math.max(0.5, next.scale) }; },
    zoomed: () => view.scale > 0.5,
    out: message => sent.push(message),
  }, () => time);
  return {
    sent, gestures,
    view: () => view,
    setView: (next: View) => { view = next; },
    at: (ms: number) => { time = ms; },
    touch: (...points: Array<[number, number]>) => gestures.update(points.map(([x, y], id) => ({ id, x, y }))),
  };
}

describe('screen gestures, like a touchscreen', () => {
  it('clicks exactly where a tap lands, and double-clicks on a second tap there', () => {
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

  it('clicks where a zoomed-in tap lands', () => {
    const t = setup();
    t.setView({ scale: 1, x: -250, y: -100 });
    t.touch([250, 100]);
    t.touch();
    expect(t.sent).toEqual([{ t: 'click', x: 0.5, y: 0.4, button: 'left', count: 1 }]);
  });

  it('scrolls what is under a sliding finger at the whole screen, and never moves a pointer', () => {
    const t = setup();
    t.touch([250, 100]);
    t.touch([250, 125]);
    t.touch();
    expect(t.sent).toEqual([{ t: 'scroll', x: 0.5, y: 0.5, dx: 0, dy: 0.1 }]);
  });

  it('pans the picture with a sliding finger while zoomed in, sending nothing to the computer', () => {
    const t = setup();
    t.setView({ scale: 1, x: -250, y: -100 });
    t.touch([300, 100]);
    t.touch([280, 90]);
    t.touch([200, 80]);
    t.touch();
    expect(t.view()).toEqual({ scale: 1, x: -350, y: -120 });
    expect(t.sent).toEqual([]);
  });

  it('drags from under a finger held still first, at the whole screen and zoomed in', () => {
    for (const view of [{ scale: 0.5, x: 0, y: 0 }, { scale: 1, x: -250, y: -100 }]) {
      const t = setup();
      t.setView(view);
      t.touch([100, 50]);
      t.at(HOLD_MS + 10);
      t.touch([120, 50]);
      t.touch();
      const from = { x: (100 - view.x) / (1000 * view.scale), y: (50 - view.y) / (500 * view.scale) };
      const to = { x: (120 - view.x) / (1000 * view.scale), y: from.y };
      expect(t.sent).toEqual([
        { t: 'down', ...from, button: 'left' },
        { t: 'move', ...to },
        { t: 'up', ...to, button: 'left' },
      ]);
      expect(t.view()).toEqual(view);
    }
  });

  it('clicks once for a finger held still and lifted', () => {
    const t = setup();
    t.touch([250, 125]);
    t.at(HOLD_MS * 3);
    t.touch();
    expect(t.sent).toEqual([{ t: 'click', x: 0.5, y: 0.5, button: 'left', count: 1 }]);
  });

  it('right-clicks between two fingers on a quick two-finger tap, not after a slow one', () => {
    const t = setup();
    t.touch([200, 100], [300, 100]);
    t.touch();
    expect(t.sent).toEqual([{ t: 'click', x: 0.5, y: 0.4, button: 'right', count: 1 }]);
    t.sent.length = 0;
    t.touch([200, 100], [300, 100]);
    t.at(1_000);
    t.touch();
    expect(t.sent).toEqual([]);
  });

  it('right-clicks on a two-finger tap whose fingers lift 100 ms apart, unless the last one slides first', () => {
    const t = setup();
    t.touch([200, 100], [300, 100]);
    t.at(60);
    t.touch([300, 100]);
    t.at(160);
    t.touch();
    expect(t.sent).toEqual([{ t: 'click', x: 0.5, y: 0.4, button: 'right', count: 1 }]);
    t.sent.length = 0;
    t.at(1000);
    t.touch([200, 100], [300, 100]);
    t.at(1060);
    t.touch([300, 100]);
    t.touch([300, 160]);
    t.at(1100);
    t.touch();
    expect(t.sent).toEqual([]);
  });

  it('never clicks after a pinch, even when its fingers lift apart', () => {
    const t = setup();
    t.touch([200, 100], [300, 100]);
    t.touch([150, 100], [350, 100]);
    t.touch([350, 100]);
    t.touch();
    expect(t.sent).toEqual([]);
  });

  it('never right-clicks when a second finger brushes the screen during a scroll', () => {
    const t = setup();
    t.touch([150, 100]);
    t.touch([150, 120]);
    t.touch([150, 120], [200, 120]);
    t.at(30);
    t.touch();
    expect(t.sent.filter(message => message.t === 'click')).toEqual([]);
  });

  it('lets the button up when a second finger lands mid-drag, and sends nothing after', () => {
    const t = setup();
    t.touch([100, 100]);
    t.at(HOLD_MS);
    t.touch([150, 100]);
    t.touch([150, 100], [300, 100]);
    t.touch([300, 100]);
    t.touch([300, 150]);
    t.touch();
    expect(t.sent).toEqual([
      { t: 'down', x: 0.2, y: 0.4, button: 'left' },
      { t: 'move', x: 0.3, y: 0.4 },
      { t: 'up', x: 0.3, y: 0.4, button: 'left' },
    ]);
  });

  it('lets the button up when the drag is cancelled (Minimize)', () => {
    const t = setup();
    t.touch([100, 100]);
    t.at(HOLD_MS);
    t.touch([150, 100]);
    t.gestures.cancel();
    t.touch();
    expect(t.sent).toEqual([
      { t: 'down', x: 0.2, y: 0.4, button: 'left' },
      { t: 'move', x: 0.3, y: 0.4 },
      { t: 'up', x: 0.3, y: 0.4, button: 'left' },
    ]);
  });

  it('zooms around the fingers, never below the whole screen, and sends nothing to the computer', () => {
    const t = setup();
    t.touch([200, 100], [300, 100]);
    t.touch([150, 100], [350, 100]);
    expect(t.view()).toEqual({ scale: 1, x: -250, y: -100 });
    t.touch([240, 100], [260, 100]);
    expect(t.view().scale).toBe(0.5);
    t.touch([260, 100]);
    t.touch();
    expect(t.sent).toEqual([]);
  });

  it('right-clicks from the menu where the last touch landed', () => {
    const t = setup();
    t.touch([100, 50]);
    t.touch();
    t.sent.length = 0;
    t.gestures.rightClickAtLastTouch();
    expect(t.sent).toEqual([{ t: 'click', x: 0.2, y: 0.2, button: 'right', count: 1 }]);
  });
});
