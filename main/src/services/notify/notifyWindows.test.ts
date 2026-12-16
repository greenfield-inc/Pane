import { describe, expect, it } from 'vitest';
import { shelfBounds } from './notifyWindows';

describe('the shelf window', () => {
  it('sits at the bottom center of the work area, above a Dock on the left, at its full size', () => {
    // A 1496x967 Retina screen with the menu bar and a Dock on the left, as macOS reports it.
    expect(shelfBounds({ x: 53, y: 29, width: 1443, height: 938 })).toEqual({ x: 155, y: 287, width: 1240, height: 680 });
  });

  it('keeps 24 px free on each side and never grows past the work area on a small screen', () => {
    expect(shelfBounds({ x: 0, y: 0, width: 1024, height: 600 })).toEqual({ x: 24, y: 0, width: 976, height: 600 });
  });

  it('places itself on a main screen that is not at the origin', () => {
    expect(shelfBounds({ x: -1920, y: 0, width: 1920, height: 1040 })).toEqual({ x: -1580, y: 360, width: 1240, height: 680 });
  });
});
