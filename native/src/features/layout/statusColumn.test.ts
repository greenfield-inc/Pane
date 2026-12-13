import { describe, expect, it } from 'vitest';

import { columnWidth, hasStatusColumn, restsBesideColumn, STATUS_COLUMN_HEIGHT, stripBottom } from './statusColumn';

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
  it('is the status column alone with no controls: its pill ends at 156pt', () => {
    expect(stripBottom(0)).toBe(STATUS_COLUMN_HEIGHT);
    expect(STATUS_COLUMN_HEIGHT).toBeGreaterThan(156);
  });

  it('clears the native Back button, which ends at 222pt on the Duo', () => {
    expect(stripBottom(1)).toBeGreaterThan(222);
    expect(stripBottom(1)).toBe(230);
  });

  it('adds a button and a gap for each further control', () => {
    expect(stripBottom(2) - stripBottom(1)).toBe(56);
  });
});

describe('restsBesideColumn', () => {
  it('covers the status column and the first control under it', () => {
    expect(restsBesideColumn(0)).toBe(true);
    expect(restsBesideColumn(150)).toBe(true);
    expect(restsBesideColumn(222)).toBe(true);
  });

  it('leaves what rests under the strip at full width', () => {
    expect(restsBesideColumn(stripBottom(1))).toBe(false);
    expect(restsBesideColumn(260)).toBe(false);
  });
});
