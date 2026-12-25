import { describe, expect, it } from 'vitest';
import { keepsFocusOnActivation, type FocusedElement } from './terminalActivationFocus';

/** The DOM questions the check asks, answered as a focused element would. */
function focused({ sidebarCursor = false, field = false, inDialog = false, inRightPanel = false }: { sidebarCursor?: boolean; field?: boolean; inDialog?: boolean; inRightPanel?: boolean }): FocusedElement {
  const element: FocusedElement = {
    matches: (selector: string) => (selector === '[data-sidebar-item]:focus-visible' ? sidebarCursor : field && selector.split(', ').includes('input')),
    closest: (selector: string) => ((inDialog && selector === '[aria-modal="true"]') || (inRightPanel && selector === '[data-focus-region="right-panel"]') ? element : null),
  };
  return element;
}

describe('terminal activation focus', () => {
  it('leaves an open dialog and the sidebar cursor focused, whenever focus moved there', () => {
    for (const movedSinceShown of [false, true]) {
      expect(keepsFocusOnActivation(focused({ inDialog: true }), movedSinceShown)).toBe(true);
      expect(keepsFocusOnActivation(focused({ sidebarCursor: true }), movedSinceShown)).toBe(true);
    }
  });

  it('leaves focus in a field or in the right sidebar only when it moved there after the terminal was shown', () => {
    for (const place of [{ field: true }, { inRightPanel: true }]) {
      expect(keepsFocusOnActivation(focused(place), true)).toBe(true);
      expect(keepsFocusOnActivation(focused(place), false)).toBe(false);
    }
  });

  it('takes focus from anything else', () => {
    expect(keepsFocusOnActivation(focused({}), true)).toBe(false);
    expect(keepsFocusOnActivation(null, true)).toBe(false);
  });
});
