import { describe, expect, it } from 'vitest';
import { readDraggedSessionId, readDraggedSessionIds, startSessionDrag } from './sessionDrag';

/** Enough of DataTransfer for a drag that starts and drops. */
function fakeDataTransfer(): DataTransfer {
  const data = new Map<string, string>();
  return {
    setData: (type: string, value: string) => { data.set(type, value); },
    getData: (type: string) => data.get(type) ?? '',
    get types() { return [...data.keys()]; },
    effectAllowed: 'none',
  } as unknown as DataTransfer;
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
