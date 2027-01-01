import { describe, expect, it } from 'vitest';
import { keepsFocusOnActivation, type FocusedElement } from './terminalActivationFocus';

/** The two DOM questions the check asks, answered as a focused element would. */
function focused({ sidebarCursor = false, inDialog = false, inRightPanel = false }: { sidebarCursor?: boolean; inDialog?: boolean; inRightPanel?: boolean }): FocusedElement {
  const element: FocusedElement = {
    matches: (selector: string) => sidebarCursor && selector === '[data-sidebar-item]:focus-visible',
    closest: (selector: string) => ((inDialog && selector === '[aria-modal="true"]') || (inRightPanel && selector === '[data-focus-region="right-panel"]') ? element : null),
  };
  return element;
}

describe('terminal activation focus', () => {
  it('leaves an open dialog focused, whenever focus moved there', () => {
    expect(keepsFocusOnActivation(focused({ inDialog: true }), true)).toBe(true);
    expect(keepsFocusOnActivation(focused({ inDialog: true }), false)).toBe(true);
  });

  it('never takes the sidebar cursor, and takes anything else', () => {
    expect(keepsFocusOnActivation(focused({ sidebarCursor: true }), true)).toBe(true);
    expect(keepsFocusOnActivation(focused({}), true)).toBe(false);
    expect(keepsFocusOnActivation(null, true)).toBe(false);
  });

  it('leaves focus in the right sidebar only when it moved there after the terminal was shown', () => {
    expect(keepsFocusOnActivation(focused({ inRightPanel: true }), true)).toBe(true);
    expect(keepsFocusOnActivation(focused({ inRightPanel: true }), false)).toBe(false);
  });
});
