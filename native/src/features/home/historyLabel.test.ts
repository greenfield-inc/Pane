import { describe, expect, it } from 'vitest';

import { historyTabLabel } from './historyLabel';

describe('a History tab’s label', () => {
  it('shows its count once every machine has answered, zero included', () => {
    expect(historyTabLabel('Done today', 0, true)).toBe('Done today · 0');
    expect(historyTabLabel('Stale', 3, true)).toBe('Stale · 3');
  });

  it('leaves the count out while the lists are on their way', () => {
    expect(historyTabLabel('Done today', 0, false)).toBe('Done today');
  });

  it('shows what one machine already reported while another is still answering', () => {
    expect(historyTabLabel('Done today', 4, false)).toBe('Done today · 4');
  });
});
