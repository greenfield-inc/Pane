import { describe, expect, it } from 'vitest';
import { takeUnsent } from './chatDrafts';

describe('takeUnsent (#1948)', () => {
  it('puts a message the agent never received back into an empty composer, once', () => {
    const unsent = { operationId: 'op-unsent-1', text: 'are you there' };
    expect(takeUnsent(unsent, '')).toBe('are you there');
    // Every later view repeats it until the next send; it does not come back again.
    expect(takeUnsent(unsent, '')).toBeUndefined();
  });

  it('never replaces what the person has typed since', () => {
    expect(takeUnsent({ operationId: 'op-unsent-2', text: 'are you there' }, 'something new')).toBeUndefined();
  });

  it('does nothing without one', () => {
    expect(takeUnsent(undefined, '')).toBeUndefined();
  });
});
