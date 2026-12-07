import { describe, expect, it } from 'vitest';
import { focusedTerminalPanelId } from './focusedTerminal';

/** A focused element with the given classes, inside a terminal view for `panelId` (or none). */
function element(className: string, panelId: string | null) {
  return {
    matches: (selector: string) => selector === `.${className}`,
    closest: () => (panelId === null ? null : { getAttribute: () => panelId }),
  };
}

describe('focusedTerminalPanelId (#804)', () => {
  it('names the panel whose terminal is typed into', () => {
    expect(focusedTerminalPanelId(element('xterm-helper-textarea', 'panel-1'))).toBe('panel-1');
  });

  it('is undefined when focus is in another field, even inside a terminal view', () => {
    expect(focusedTerminalPanelId(element('search-input', 'panel-1'))).toBeUndefined();
  });

  it('is undefined for an xterm outside a terminal view, and when nothing has focus', () => {
    expect(focusedTerminalPanelId(element('xterm-helper-textarea', null))).toBeUndefined();
    expect(focusedTerminalPanelId(null)).toBeUndefined();
  });
});
