import { describe, expect, it } from 'vitest';

import { pagerShowsLabels } from './pagerLayout';

describe('pagerShowsLabels', () => {
  it('shows arrows alone on a phone, whatever its width', () => {
    for (const barWidth of [320, 360, 393, 411, 852, null]) {
      expect(pagerShowsLabels({ wide: false, barWidth, textScale: 1 })).toBe(false);
    }
  });

  it('spells Previous and Next out in a wide window with room for them', () => {
    expect(pagerShowsLabels({ wide: true, barWidth: 541, textScale: 1 })).toBe(true);
    expect(pagerShowsLabels({ wide: true, barWidth: 420, textScale: 1 })).toBe(true);
  });

  it('shows arrows alone beside a Home column that leaves the bar too narrow', () => {
    // A 600 dp window with Home at 280 dp leaves the open screen 320 dp.
    expect(pagerShowsLabels({ wide: true, barWidth: 320, textScale: 1 })).toBe(false);
    expect(pagerShowsLabels({ wide: true, barWidth: 419, textScale: 1 })).toBe(false);
  });

  it('needs more room for larger text', () => {
    expect(pagerShowsLabels({ wide: true, barWidth: 541, textScale: 1.5 })).toBe(false);
    expect(pagerShowsLabels({ wide: true, barWidth: 630, textScale: 1.5 })).toBe(true);
  });

  it('never needs less room for smaller text', () => {
    expect(pagerShowsLabels({ wide: true, barWidth: 400, textScale: 0.8 })).toBe(false);
  });

  it('goes by the window until the bar is measured', () => {
    expect(pagerShowsLabels({ wide: true, barWidth: null, textScale: 1 })).toBe(true);
  });
});
