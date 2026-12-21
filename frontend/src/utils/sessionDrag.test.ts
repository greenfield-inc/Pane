import { describe, expect, it } from 'vitest';
import { readDraggedSessionId, readDraggedSessionIds, startSessionDrag } from './sessionDrag';

/** Enough of DataTransfer for a drag that starts and drops. */
function fakeDataTransfer(): Pick<DataTransfer, 'setData' | 'getData' | 'effectAllowed'> {
  const data = new Map<string, string>();
  return {
    setData: (type, value) => { data.set(type, value); },
    getData: type => data.get(type) ?? '',
    effectAllowed: 'none',
  };
}

describe('Session drag payload', () => {
  it('carries every selected Session, so a group takes them all, and tiling still takes the row', () => {
    const transfer = fakeDataTransfer();
    startSessionDrag(transfer, 'b', ['a', 'b', 'c']);
    expect(readDraggedSessionIds(transfer)).toEqual(['a', 'b', 'c']);
    expect(readDraggedSessionId(transfer)).toBe('b');
  });

  it('carries just the dragged Session without a selection', () => {
    const transfer = fakeDataTransfer();
    startSessionDrag(transfer, 'b');
    expect(readDraggedSessionIds(transfer)).toEqual(['b']);
  });
});
