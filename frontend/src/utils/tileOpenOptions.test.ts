import { describe, expect, it } from 'vitest';
import { tileOpenOptions } from './tileOpenOptions';

describe('a tile opening the Session it shows (#1781 review F-2)', () => {
  it('opens a quiet Session with resume: false, so main keeps its paused chat paused', () => {
    expect(tileOpenOptions('b', 'b')).toEqual({ resume: false });
  });

  it('opens any other Session as before, resuming its chat', () => {
    expect(tileOpenOptions('b', 'a')).toEqual({ resume: true });
    expect(tileOpenOptions('b', undefined)).toEqual({ resume: true });
  });
});
