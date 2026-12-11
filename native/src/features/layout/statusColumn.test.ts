import { describe, expect, it } from 'vitest';

import { columnWidth, hasStatusColumn, restsBesideColumn, STATUS_COLUMN_HEIGHT } from './statusColumn';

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

describe('restsBesideColumn', () => {
  it('covers the column as measured on the Duo: its pill ends at 156pt', () => {
    expect(STATUS_COLUMN_HEIGHT).toBeGreaterThan(156);
    expect(restsBesideColumn(0)).toBe(true);
    expect(restsBesideColumn(150)).toBe(true);
  });

  it('leaves what rests under the column at full width', () => {
    expect(restsBesideColumn(STATUS_COLUMN_HEIGHT)).toBe(false);
    expect(restsBesideColumn(182)).toBe(false);
  });
});
