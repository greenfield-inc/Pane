/** The two questions the check asks of the focused element. */
export interface FocusedElement {
  matches(selector: string): boolean;
  closest(selector: string): FocusedElement | null;
}

/** Where a person types, other than a terminal. */
const TYPING_FIELD = 'input, textarea:not(.xterm-helper-textarea), [contenteditable="true"]';

/**
 * Whether a terminal's activation refresh leaves focus where it is instead of taking it for xterm.
 * The refresh can end seconds after the terminal was shown, and taking focus then sends the next
 * keys to the terminal's agent. So it never takes focus from an open dialog or from the sidebar
 * cursor, which is DOM focus.
 * `movedSinceShown`: focus moved after the terminal was shown. Moved into a field the person types in
 * (renaming a tool in the Add tool menu) or into the right sidebar, it stays there, or the second key
 * of ⌘K ⌘M would go to the terminal.
 */
export function keepsFocusOnActivation(active: FocusedElement | null, movedSinceShown: boolean): boolean {
  if (!active) return false;
  if (active.closest('[aria-modal="true"]') !== null || active.matches('[data-sidebar-item]:focus-visible')) return true;
  return movedSinceShown && (active.closest('[data-focus-region="right-panel"]') !== null || active.matches(TYPING_FIELD));
}
