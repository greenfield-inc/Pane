import { describe, expect, it } from 'vitest';
import { ScreenInput } from './screenInput';

const display = { x: 0, y: 0, w: 1512, h: 982 };

describe('ScreenInput', () => {
  it('maps a point on the picture to the display, wherever the display sits', () => {
    const input = new ScreenInput({ x: -1440, y: 100, w: 1440, h: 900 });
    expect(input.map({ t: 'move', x: 0.5, y: 0.25 })).toEqual([{ t: 'mouse', kind: 'move', x: -720, y: 325, button: 'left', count: 1 }]);
  });

  it('keeps a point that strays off the picture on the display, and drops one that is not a number', () => {
    const input = new ScreenInput(display);
    expect(input.map({ t: 'move', x: 1.4, y: -0.2 })).toEqual([{ t: 'mouse', kind: 'move', x: 1512, y: 0, button: 'left', count: 1 }]);
    expect(input.map({ t: 'move', x: Number.NaN, y: 0 })).toEqual([]);
  });

  it('turns a tap into a press and a release at one point, with the click count macOS reads for double-clicks', () => {
    const input = new ScreenInput(display);
    expect(input.map({ t: 'click', x: 0.5, y: 0.5, button: 'right', count: 2 })).toEqual([
      { t: 'mouse', kind: 'down', x: 756, y: 491, button: 'right', count: 2 },
      { t: 'mouse', kind: 'up', x: 756, y: 491, button: 'right', count: 2 },
    ]);
    expect(input.map({ t: 'click', x: 0, y: 0, button: 'left', count: 9 })[0]).toMatchObject({ count: 3 });
  });

  it('keeps the click count a computer’s mouse gives a press and a release', () => {
    const input = new ScreenInput(display);
    expect(input.map({ t: 'down', x: 0, y: 0, button: 'left', count: 2 })[0]).toMatchObject({ kind: 'down', count: 2 });
    expect(input.map({ t: 'up', x: 0, y: 0, button: 'left' })[0]).toMatchObject({ kind: 'up', count: 1 });
  });

  it('scrolls by the finger’s move in display points', () => {
    const input = new ScreenInput(display);
    expect(input.map({ t: 'scroll', x: 0.5, y: 0.5, dx: 0, dy: -0.1 })).toEqual([{ t: 'scroll', x: 756, y: 491, dx: 0, dy: -98 }]);
  });

  it('sends a paired keyboard’s keys as Mac keys, with the modifiers it holds', () => {
    const input = new ScreenInput(display);
    expect(input.map({ t: 'key', code: 'MetaLeft', down: true })).toEqual([{ t: 'key', keycode: 0x37, down: true, flags: 0x100000 }]);
    expect(input.map({ t: 'key', code: 'KeyC', down: true })).toEqual([{ t: 'key', keycode: 0x08, down: true, flags: 0x100000 }]);
    input.map({ t: 'key', code: 'MetaLeft', down: false });
    expect(input.map({ t: 'key', code: 'KeyC', down: false })).toEqual([{ t: 'key', keycode: 0x08, down: false, flags: 0 }]);
    expect(input.map({ t: 'key', code: 'ArrowUp', down: true })[0]).toMatchObject({ keycode: 0x7e, flags: 0xa00000 });
    expect(input.map({ t: 'key', code: 'LaunchMail', down: true })).toEqual([]);
  });

  it('lets go of held keys when the phone leaves', () => {
    const input = new ScreenInput(display);
    input.map({ t: 'key', code: 'ShiftLeft', down: true });
    input.map({ t: 'key', code: 'ArrowDown', down: true });
    expect(input.release()).toEqual([{ t: 'key', keycode: 0x38, down: false, flags: 0 }, { t: 'key', keycode: 0x7d, down: false, flags: 0 }]);
    expect(input.release()).toEqual([]);
  });

  it('types text as it is, and refuses an empty or huge one', () => {
    const input = new ScreenInput(display);
    expect(input.map({ t: 'text', text: 'SPRING\n' })).toEqual([{ t: 'text', text: 'SPRING\n' }]);
    expect(input.map({ t: 'text', text: '' })).toEqual([]);
    expect(input.map({ t: 'text', text: 'x'.repeat(20_001) })).toEqual([]);
  });
});
