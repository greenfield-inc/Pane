/**
 * Pasting into a terminal: one set of steps for the paste key, the right-click
 * and Edit menu Paste, and anything else that raises a browser paste event
 * (voice typing, text another app injects).
 *
 * The paste key reads the clipboard itself (`readClipboardContent`) instead of
 * waiting for the browser to raise a paste event, so it does not depend on
 * which letter the keyboard layout types or on focus landing in xterm's hidden
 * text area. A paste event carries the same content (`clipboardContentFromEvent`).
 * Both end in `pasteIntoTerminal`.
 */
import { toAgentPasteInput } from '../components/terminal/agentPasteInput';

export interface ClipboardContent {
  /** An image on the clipboard, when the browser exposes one. */
  image: File | null;
  text: string;
}

export interface TerminalPasteTarget {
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
  /** The host gives read-only access: nothing is pasted. */
  isReadOnly(): boolean;
  /** False once the terminal is gone; checked after each wait. */
  isLive(): boolean;
  notify(message: string): void;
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

/** The part of `navigator.clipboard` that is read; either method may be missing (plain http, older browsers). */
export interface ClipboardReader {
  read?(): Promise<ReadonlyArray<{ types: readonly string[]; getType(type: string): Promise<Blob> }>>;
  readText?(): Promise<string>;
}

/** Whether the paste key can read the clipboard itself here. */
export function canReadClipboard(clipboard: ClipboardReader | undefined = navigator.clipboard): boolean {
  return Boolean(clipboard?.read || clipboard?.readText);
}

/**
 * Reads the clipboard's image (if the browser exposes one) and text. Never
 * rejects: a clipboard that cannot be read is an empty one, and the caller
 * still asks the main process for an image.
 */
export async function readClipboardContent(
  clipboard: ClipboardReader | undefined = navigator.clipboard,
): Promise<ClipboardContent> {
  let image: File | null = null;
  let text: string | null = null;
  if (clipboard?.read) {
    try {
      for (const item of await clipboard.read()) {
        const imageType = item.types.find(type => type.startsWith('image/'));
        if (imageType && !image) {
          const blob = await item.getType(imageType);
          image = new File([blob], `image.${imageType.slice('image/'.length).split('+')[0]}`, { type: imageType });
        }
        if (text === null && item.types.includes('text/plain')) {
          text = await (await item.getType('text/plain')).text();
        }
      }
    } catch {
      // Empty clipboard, a type the browser will not hand over, or no permission: try plain text below.
    }
  }
  if (text === null && !image && clipboard?.readText) {
    try {
      text = await clipboard.readText();
    } catch {
      text = null;
    }
  }
  return { image, text: text ?? '' };
}

/**
 * Pastes `content` into the terminal:
 *   1. An image the browser exposed is copied to the terminal's machine and
 *      its path pasted.
 *   2. Otherwise the main process is asked for a clipboard image, whether or
 *      not there is text: Windows puts "[Image]" in text/plain beside a
 *      bitmap, so text being present does not mean there is no image.
 *   3. Otherwise the text is pasted. Multi-line text into an agent's prompt
 *      is typed as lines joined by Alt+Enter, so it is not submitted line by
 *      line; everything else goes through xterm's (bracketed) paste.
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
      target.paste(text);
    } else {
      target.notify('Native image clipboard paste is unavailable in remote mode. Use drag and drop or browser image paste instead.');
    }
    return;
  }

  try {
    const filePath = await target.saveClipboardImage();
    if (!target.isLive()) return;
    if (filePath) {
      target.paste(`${filePath}\n`);
      return;
    }
  } catch (error) {
    console.error('[terminalPaste] Clipboard image check failed:', error);
    if (!target.isLive()) return;
  }

  if (!text) return;
  if (target.isCliPanel() && !target.isTuiActive() && /[\r\n]/.test(text)) {
    target.sendInput(toAgentPasteInput(text));
    return;
  }
  target.paste(text);
}
