/** The part of the focused element that is read. */
interface FocusedElement {
  matches(selector: string): boolean;
  closest(selector: string): { getAttribute(name: string): string | null } | null;
}

/** Marks the element around a terminal view with the panel it shows. */
const TERMINAL_PANEL_ID_ATTRIBUTE = 'data-terminal-panel-id';

/**
 * The panel of the terminal being typed into: focus is in xterm's text area,
 * inside a terminal view (a terminal tab, or a Mission Control tile that has
 * the keyboard). Undefined when focus is anywhere else, so text meant for a
 * terminal never lands in one the person is not typing into.
 */
export function focusedTerminalPanelId(focused: FocusedElement | null): string | undefined {
  if (!focused?.matches('.xterm-helper-textarea')) return undefined;
  return focused.closest(`[${TERMINAL_PANEL_ID_ATTRIBUTE}]`)?.getAttribute(TERMINAL_PANEL_ID_ATTRIBUTE) ?? undefined;
}
