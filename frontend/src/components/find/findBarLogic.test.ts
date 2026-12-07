import { describe, expect, it } from 'vitest';
import { findBarKeyAction } from './findBarLogic';

describe('the find bar\'s keys', () => {
  it('Enter and ⇧↩ step through matches; Esc closes', () => {
    expect(findBarKeyAction({ key: 'Enter', shiftKey: false, isComposing: false })).toBe('next');
    expect(findBarKeyAction({ key: 'Enter', shiftKey: true, isComposing: false })).toBe('prev');
    expect(findBarKeyAction({ key: 'Escape', shiftKey: false, isComposing: false })).toBe('close');
  });

  it('leaves ⌘⇧↩ and other ⌘/Ctrl+Enter chords to Pane (Expand or Collapse Tab)', () => {
    expect(findBarKeyAction({ key: 'Enter', shiftKey: true, metaKey: true, isComposing: false })).toBeNull();
    expect(findBarKeyAction({ key: 'Enter', shiftKey: true, ctrlKey: true, isComposing: false })).toBeNull();
  });
});
