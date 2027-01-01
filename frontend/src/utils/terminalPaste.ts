/**
 * Pasting into a terminal: one set of steps for the paste key, the right-click
 * and Edit menu Paste, and anything else that raises a browser paste event
 * (voice typing, text another app injects).
 *
 * The terminal key policy decides which key pastes, so it does not depend on
 * which letter the keyboard layout types. The key then asks the app to paste
 * (`pasteFromApp`), which raises a browser paste event; every paste event is
 * read by `clipboardContentFromEvent` and ends in `pasteIntoTerminal`.
 */
import { attachTerminalPaste } from '../hooks/useHostUploads';
import { toAgentPasteInput } from '../components/terminal/agentPasteInput';

export interface ClipboardContent {
  /** An image on the clipboard, when the browser exposes one. */
  image: File | null;
  text: string;
}

export interface TerminalPasteTarget {
  /** A new terminal learns the program's paste mode from its first snapshot. */
  whenModesReady?(send: () => void): void;
  /** xterm's paste: wraps the text in bracketed-paste markers when the program asked for them. */
  paste(text: string): void;
  /** Raw input to the PTY. */
  sendInput(data: string): void;
  /** Copies files to the terminal's machine and pastes their paths. */
  pasteFiles(files: File[]): void;
  /**
   * Saves the system clipboard's image through the main process and returns
   * its path, or null when there is none. Covers WSL and the cases where
   * Chromium does not expose the bitmap.
   */
  saveClipboardImage(): Promise<string | null>;
  /** The terminal shows another computer: only this computer's clipboard text can be pasted. */
  isRemoteMode(): boolean;
  isCliPanel(): boolean;
  isTuiActive(): boolean;
  /** The program asked for bracketed paste (`?2004h`), so it can tell a paste from typing. */
  isBracketedPaste(): boolean;
  /** The host gives read-only access: nothing is pasted. */
  isReadOnly(): boolean;
  /** False once the terminal is gone; checked after each wait. */
  isLive(): boolean;
  notify(message: string): void;
}

/** The mounted terminal owns all paste routes, including while its first paint is pending. */
export function bindTerminalPaste(element: HTMLElement, panelId: string, target: TerminalPasteTarget, signal: AbortSignal) {
  // Capture before xterm pastes the "[Image]" placeholder beside a copied bitmap.
  element.addEventListener('paste', event => {
    const content = clipboardContentFromEvent(event);
    event.stopPropagation();
    event.preventDefault();
    void pasteIntoTerminal(content, target);
  }, { capture: true, signal });
  // Chromium can hide the files until drop. Allow the drop even during those drags.
  element.addEventListener('dragover', event => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = target.isReadOnly() ? 'none' : 'copy';
  }, { signal });
  element.addEventListener('drop', event => {
    event.preventDefault();
    target.pasteFiles(Array.from(event.dataTransfer?.files ?? []));
  }, { signal });
  const detach = attachTerminalPaste(panelId, text => {
    if (target.isLive()) pasteTextIntoTerminal(text, target);
  });
  signal.addEventListener('abort', detach, { once: true });
}

/** Windows puts this in text/plain beside a copied bitmap. */
function isClipboardImagePlaceholderText(text: string): boolean {
  return text.trim() === '[Image]';
}

/** The part of a paste event that is read. */
interface PasteEventLike {
  clipboardData: {
    getData(format: string): string;
    items: ArrayLike<{ type: string; getAsFile(): File | null }>;
  } | null;
}

export function clipboardContentFromEvent(event: PasteEventLike): ClipboardContent {
  const text = event.clipboardData?.getData('text') ?? '';
  for (const item of Array.from(event.clipboardData?.items ?? [])) {
    if (item.type.startsWith('image/')) return { image: item.getAsFile(), text };
  }
  return { image: null, text };
}

export const PASTE_FAILED_MESSAGE = 'Pane could not paste from the clipboard. Right-click the terminal and choose Paste.';

/**
 * The paste key: asks the app to paste the clipboard into the focused
 * terminal. That raises the same paste event as the Edit and right-click
 * menus' Paste, so the key pastes whatever they do (text, a screenshot, an
 * image file copied in Explorer or Finder) and takes the steps in
 * `pasteIntoTerminal`. `requestPaste` is the app's paste (`appPasteRequest`);
 * it is undefined where there is no app to ask (a browser), and the caller
 * then leaves the key to the browser, which raises the event itself. A paste
 * the app could not start is reported through `onFailure`.
 */
export function pasteFromApp(requestPaste: (() => Promise<void>) | undefined, onFailure: (message: string) => void): boolean {
  if (!requestPaste) return false;
  requestPaste().catch(() => {
    onFailure(PASTE_FAILED_MESSAGE);
  });
  return true;
}

/** The main process's paste into this window's focused element (main/src/ipc/app.ts), or undefined in a browser. */
export function appPasteRequest(): (() => Promise<void>) | undefined {
  const app = window.electron;
  if (!app) return undefined;
  return async () => {
    await app.invoke('clipboard:paste-focused');
  };
}

/**
 * Pastes `content` into the terminal:
 *   1. An image the browser exposed is copied to the terminal's machine and
 *      its path pasted.
 *   2. Otherwise the main process is asked for a clipboard image, whether or
 *      not there is text: Windows puts "[Image]" in text/plain beside a
 *      bitmap, so text being present does not mean there is no image.
 *   3. Otherwise the text is pasted (`pasteTextIntoTerminal`).
 *
 * Paths are pasted bare: Claude Code detects an image path and attaches it.
 */
export async function pasteIntoTerminal(content: ClipboardContent, target: TerminalPasteTarget): Promise<void> {
  if (target.isReadOnly() || !target.isLive()) return;
  if (content.image) {
    target.pasteFiles([content.image]);
    return;
  }

  const { text } = content;
  if (target.isRemoteMode()) {
    if (text && !isClipboardImagePlaceholderText(text)) {
      pasteTextIntoTerminal(text, target);
    } else {
      target.notify('Native image clipboard paste is unavailable in remote mode. Use drag and drop or browser image paste instead.');
    }
    return;
  }

  try {
    const filePath = await target.saveClipboardImage();
    if (!target.isLive()) return;
    if (filePath) {
      withPasteMode(target, () => target.paste(`${filePath}\n`));
      return;
    }
  } catch (error) {
    console.error('[terminalPaste] Clipboard image check failed:', error);
    if (!target.isLive()) return;
  }

  if (!text) return;
  pasteTextIntoTerminal(text, target);
}

function withPasteMode(target: TerminalPasteTarget, send: () => void): void {
  if (target.whenModesReady) target.whenModesReady(send);
  else send();
}

/**
 * Pastes text: the last step of every paste, and the whole of one that only
 * ever carries text (the controller's insert, scrollback pulled in with `@`).
 *
 * Multi-line text into an agent's prompt that has not asked for bracketed
 * paste is typed as lines joined by Alt+Enter, or the agent would submit it
 * line by line. An agent that asked for bracketed paste gets a real paste
 * through xterm, markers and all, even outside a full-screen interface:
 * Antigravity leaves the alternate screen and keeps `?2004h` on, and shows a
 * paste as one "[Pasted text]" badge only when the markers arrive (#1222).
 */
export function pasteTextIntoTerminal(text: string, target: TerminalPasteTarget): void {
  withPasteMode(target, () => {
    const typeAsLines = target.isCliPanel() && !target.isTuiActive() && !target.isBracketedPaste() && /[\r\n]/.test(text);
    if (typeAsLines) target.sendInput(toAgentPasteInput(text));
    else target.paste(text);
  });
}
