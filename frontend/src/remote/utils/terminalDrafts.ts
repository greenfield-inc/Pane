/**
 * What is typed in each terminal's box and not sent, kept in this browser: another Pane, a reload and a
 * page the phone dropped take the box away. By saved computer, so removing one or signing out deletes its own.
 */
const PREFIX = 'pane.remote.terminal-draft.';

const prefixOf = (computer: string) => `${PREFIX}${JSON.stringify(computer)}.`;

export function terminalDraft(computer: string, panelId: string): string {
  try {
    return window.localStorage.getItem(prefixOf(computer) + panelId) ?? '';
  } catch {
    return '';
  }
}

/** Computers forgotten in another tab of this browser, for as long as this one is open. */
const notKept = new Set<string>();
export function stopKeepingTerminalDrafts(computer: string): void {
  notKept.add(computer);
  forgetTerminalDrafts(computer);
}

export function keepTerminalDraft(computer: string, panelId: string, text: string): void {
  if (notKept.has(computer)) return;
  try {
    if (text) window.localStorage.setItem(prefixOf(computer) + panelId, text);
    else window.localStorage.removeItem(prefixOf(computer) + panelId);
  } catch {
    // A full or blocked store only means the text is not kept.
  }
}

export function forgetTerminalDrafts(computer: string): void {
  try {
    for (const key of Object.keys(window.localStorage)) if (key.startsWith(prefixOf(computer))) window.localStorage.removeItem(key);
  } catch {
    // Blocked storage kept nothing.
  }
}

/** A tab moved to a Pane of its own is deleted and created again at once: its text goes only when it stays closed. */
const CLOSED_AFTER_MS = 500;
const closing = new Map<string, ReturnType<typeof setTimeout>>();

export function terminalClosed(computer: string, panelId: string): void {
  terminalOpened(panelId);
  closing.set(panelId, setTimeout(() => { closing.delete(panelId); keepTerminalDraft(computer, panelId, ''); }, CLOSED_AFTER_MS));
}

export function terminalOpened(panelId: string): void {
  clearTimeout(closing.get(panelId));
  closing.delete(panelId);
}
