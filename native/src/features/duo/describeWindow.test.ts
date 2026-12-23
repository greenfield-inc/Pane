import { describe, expect, it } from 'vitest';

import { describeWindow } from './duoLayout';

describe('describeWindow', () => {
  it('names the unfolded Duo on its side', () => {
    expect(describeWindow({ width: 951, height: 669 }, { width: 951, height: 669 }, 3, { top: 0, left: 0, right: 84, bottom: 20 }, true))
      .toBe('window 951×669 @3x · screen 951×669 · insets t0 l0 r84 b20 · wide yes · status column yes · Duo on its side yes');
  });

  it('says why a window that is not the whole display keeps the phone layout', () => {
    expect(describeWindow({ width: 363.33, height: 669 }, { width: 951, height: 669 }, 3, { top: 24, left: 0, right: 0, bottom: 20 }, false))
      .toBe('window 363.3×669 @3x · screen 951×669 · insets t24 l0 r0 b20 · wide no · status column no · Duo on its side no');
  });
});
