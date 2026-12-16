import { describe, expect, it } from 'vitest';

import { badgeCount, columnWidth, fitsAboveKeyboard, hasStatusColumn, restsBesideColumn, STATUS_COLUMN_HEIGHT, STATUS_COLUMN_TALL, STRIP_BOTTOM, STRIP_BUTTON, STRIP_TOP, STRIP_TOP_INNER, stripActionsBottom, bottomSlots, placeStripMenu, slotSource, stripBottom } from './statusColumn';

const DUO = { top: 0, left: 0, right: 84 };

describe('hasStatusColumn', () => {
  it('is the iPhone Duo: a right inset with no top or left one', () => {
    expect(hasStatusColumn(DUO)).toBe(true);
  });

  it('is not a phone held upright or on its side, nor a tablet', () => {
    expect(hasStatusColumn({ top: 62, left: 0, right: 0 })).toBe(false);
    expect(hasStatusColumn({ top: 0, left: 62, right: 62 })).toBe(false);
    expect(hasStatusColumn({ top: 24, left: 0, right: 0 })).toBe(false);
  });
});

describe('columnWidth', () => {
  it('is the right inset on the folded Duo, where screens run the full width', () => {
    expect(columnWidth(DUO, false)).toBe(84);
  });

  it('is 0 in a wide window and on a phone on its side, which keep their side padding', () => {
    expect(columnWidth(DUO, true)).toBe(0);
    expect(columnWidth({ top: 0, left: 62, right: 62 }, false)).toBe(0);
    expect(columnWidth({ top: 62, left: 0, right: 0 }, false)).toBe(0);
  });
});

describe('stripBottom', () => {
  it('is the status column alone with no controls, as tall as a Live Activity makes it', () => {
    expect(stripBottom(0)).toBe(STATUS_COLUMN_TALL);
    expect(STATUS_COLUMN_HEIGHT).toBeGreaterThan(156);
    expect(STATUS_COLUMN_TALL).toBeGreaterThan(235);
  });

  it('starts under the tall column and clears its first button', () => {
    expect(STRIP_TOP).toBeGreaterThan(235);
    expect(stripBottom(1)).toBeGreaterThan(STRIP_TOP + STRIP_BUTTON);
    expect(stripBottom(1)).toBe(316);
  });

  it('adds a button and a gap for each further control', () => {
    expect(stripBottom(2) - stripBottom(1)).toBe(56);
  });
});

describe('restsBesideColumn', () => {
  it('covers the status column and the first control under it', () => {
    expect(restsBesideColumn(0)).toBe(true);
    expect(restsBesideColumn(150)).toBe(true);
    expect(restsBesideColumn(300)).toBe(true);
  });

  it('leaves what rests under the strip at full width', () => {
    expect(restsBesideColumn(stripBottom(1))).toBe(false);
    expect(restsBesideColumn(330)).toBe(false);
  });
});

describe('stripActionsBottom', () => {
  it('rests at the bottom margin and rides just above the keyboard', () => {
    expect(stripActionsBottom(0)).toBe(STRIP_BOTTOM);
    expect(stripActionsBottom(300)).toBe(308);
  });

  it('never dips under its resting place while the keyboard starts to rise', () => {
    expect(stripActionsBottom(1)).toBe(STRIP_BOTTOM);
    expect(stripActionsBottom(STRIP_BOTTOM)).toBeGreaterThanOrEqual(STRIP_BOTTOM);
  });
});

describe('fitsAboveKeyboard', () => {
  it('has room on the cover display over an ordinary keyboard', () => {
    expect(fitsAboveKeyboard(678, 0, STRIP_TOP)).toBe(true);
    expect(fitsAboveKeyboard(678, 300, STRIP_TOP)).toBe(true);
  });

  it('has none when the button would cover the control at the top', () => {
    // Back ends 308pt down and keeps 8pt under it; the button is 48pt and rides 8pt above the keyboard: 678 - 316 - 56 = 306.
    expect(fitsAboveKeyboard(678, 306, STRIP_TOP)).toBe(true);
    expect(fitsAboveKeyboard(678, 307, STRIP_TOP)).toBe(false);
    expect(fitsAboveKeyboard(669, 400, STRIP_TOP_INNER)).toBe(false);
  });

  it('asks for a gap more room for each further button', () => {
    // Two buttons and the gap between them: 678 - 316 - 112 = 250.
    expect(fitsAboveKeyboard(678, 250, STRIP_TOP, 2)).toBe(true);
    expect(fitsAboveKeyboard(678, 251, STRIP_TOP, 2)).toBe(false);
    expect(fitsAboveKeyboard(678, 0, STRIP_TOP, 2)).toBe(true);
  });
});

describe('bottomSlots', () => {
  it('stacks the group on the bottom margin and the button above it a gap higher', () => {
    const slots = bottomSlots(4);
    expect(slots.group.map(slot => slot.offset)).toEqual([STRIP_BOTTOM + 144, STRIP_BOTTOM + 96, STRIP_BOTTOM + 48, STRIP_BOTTOM]);
    expect(slots.more).toEqual({ edge: 'bottom', offset: STRIP_BOTTOM + 192 + 8 });
  });

  it('rests the button on the bottom margin when there is no group', () => {
    expect(bottomSlots(0)).toEqual({ more: { edge: 'bottom', offset: STRIP_BOTTOM }, group: [] });
  });
});

describe('slotSource', () => {
  it('measures a top control from the top and a bottom action from the bottom', () => {
    expect(slotSource(678, { edge: 'top', offset: STRIP_TOP })).toEqual({ top: STRIP_TOP, bottom: STRIP_TOP + STRIP_BUTTON });
    expect(slotSource(678, { edge: 'bottom', offset: STRIP_BOTTOM })).toEqual({ top: 678 - STRIP_BOTTOM - STRIP_BUTTON, bottom: 678 - STRIP_BOTTOM });
  });
});

describe('placeStripMenu', () => {
  const COVER = 678;

  it('drops a menu from a button at the top, growing from the button', () => {
    const place = placeStripMenu(COVER, slotSource(COVER, { edge: 'top', offset: STRIP_TOP }), 280);
    expect(place).toEqual({ top: STRIP_TOP, maxHeight: COVER - STRIP_BOTTOM - STRIP_TOP, originY: STRIP_BUTTON / 2, down: true });
  });

  it('raises a menu from a button at the bottom, its bottom edge on the button’s', () => {
    const source = slotSource(COVER, { edge: 'bottom', offset: STRIP_BOTTOM });
    const place = placeStripMenu(COVER, source, 148);
    expect(place.down).toBe(false);
    expect(place.top + 148).toBe(source.bottom);
    expect(place.originY).toBe(148 - STRIP_BUTTON / 2);
  });

  it('slides a menu down from its button instead of going under the status column', () => {
    // Home's Autopilot button above a group of four: a six-row menu rising from it would reach 173pt.
    const source = slotSource(COVER, bottomSlots(4).more);
    const place = placeStripMenu(COVER, source, 280);
    expect(place.top).toBe(STATUS_COLUMN_TALL);
    // It still grows from the button, which is now inside the card.
    expect(place.top + place.originY).toBe((source.top + source.bottom) / 2);
  });

  it('caps a menu taller than its room, so its rows scroll', () => {
    const place = placeStripMenu(COVER, slotSource(COVER, { edge: 'bottom', offset: STRIP_BOTTOM }), 900);
    expect(place.maxHeight).toBe(COVER - STRIP_BOTTOM - STATUS_COLUMN_TALL);
    expect(place.top).toBe(STATUS_COLUMN_TALL);
  });

  it('keeps the origin on the card and two rows of room in a window too short for it', () => {
    const place = placeStripMenu(300, { top: 260, bottom: 308 }, 200);
    expect(place.maxHeight).toBeGreaterThanOrEqual(88);
    expect(place.originY).toBeGreaterThanOrEqual(0);
    expect(place.originY).toBeLessThanOrEqual(200);
  });
});

describe('badgeCount', () => {
  it('shows nothing for none, the count, and 99+ past two digits', () => {
    expect(badgeCount(0)).toBeUndefined();
    expect(badgeCount(7)).toBe('7');
    expect(badgeCount(99)).toBe('99');
    expect(badgeCount(100)).toBe('99+');
  });
});
