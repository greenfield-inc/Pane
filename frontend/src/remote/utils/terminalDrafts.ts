import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { KEPT_MS } from '../../components/chatTab/chatDraftStorage';

/**
 * What is typed in each terminal's box and not sent, kept in this browser: another Pane, a reload and a
 * page the phone dropped take the box away. By saved computer, so removing one or signing out deletes its own.
 * With its date: a tab closed while this page was not open leaves its text behind, which goes in the end.
 */
const PREFIX = 'pane.remote.terminal-draft.';

const prefixOf = (computer: string) => `${PREFIX}${JSON.stringify(computer)}.`;

const draftSchema = boundary.object({ text: boundary.string, at: boundary.number });

/** The text kept under `key`; empty for none, for one that can't be read and for one nobody touched for too long. */
function read(key: string): string {
  try {
    const { text, at } = decodeBoundary(JSON.parse(window.localStorage.getItem(key) ?? ''), draftSchema);
    return Date.now() - at <= KEPT_MS ? text : '';
  } catch {
    return '';
  }
}

export function terminalDraft(computer: string, panelId: string): string {
  return read(prefixOf(computer) + panelId);
}

// As the page loads: text of tabs that no screen may ever show again.
try {
  for (const key of Object.keys(window.localStorage)) if (key.startsWith(PREFIX) && !read(key)) window.localStorage.removeItem(key);
} catch {
  // Blocked storage kept nothing.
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
    if (text) window.localStorage.setItem(prefixOf(computer) + panelId, JSON.stringify({ text, at: Date.now() }));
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
