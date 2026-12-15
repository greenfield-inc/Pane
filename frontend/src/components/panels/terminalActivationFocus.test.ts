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
  it('takes focus from an open dialog with Profiles off, as main does (T-63, F-3)', () => {
    expect(keepsFocusOnActivation(focused({ inDialog: true }), false, true)).toBe(false);
  });

  it('leaves an open dialog focused with Profiles on', () => {
    expect(keepsFocusOnActivation(focused({ inDialog: true }), true, true)).toBe(true);
  });

  it('never takes the sidebar cursor, and takes anything else', () => {
    for (const profilesOn of [false, true]) {
      expect(keepsFocusOnActivation(focused({ sidebarCursor: true }), profilesOn, true)).toBe(true);
      expect(keepsFocusOnActivation(focused({}), profilesOn, true)).toBe(false);
      expect(keepsFocusOnActivation(null, profilesOn, true)).toBe(false);
    }
  });

  it('leaves focus in the right sidebar only when it moved there after the terminal was shown', () => {
    expect(keepsFocusOnActivation(focused({ inRightPanel: true }), false, true)).toBe(true);
    expect(keepsFocusOnActivation(focused({ inRightPanel: true }), false, false)).toBe(false);
  });
});
