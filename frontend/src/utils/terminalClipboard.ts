const ACCELERATOR_KEYS = new Map([
  ['ArrowUp', 'Up'], ['ArrowDown', 'Down'], ['ArrowLeft', 'Left'], ['ArrowRight', 'Right'], ['Escape', 'Esc'],
]);

/**
 * A terminal action's key as an Electron accelerator, for the right-click
 * menu's labels. Undefined when the action has no key, or a two-step one.
 */
export function terminalActionAccelerator(chord: string | null, isMac: boolean): string | undefined {
  if (!chord || chord.includes(' ')) return undefined;
  return chord.split('+').map((part) => {
    if (part === 'mod') return isMac ? 'Cmd' : 'Ctrl';
    if (part === 'ctrl') return 'Ctrl';
    if (part === 'alt') return 'Alt';
    if (part === 'shift') return 'Shift';
    return ACCELERATOR_KEYS.get(part) ?? (part.length === 1 ? part.toUpperCase() : part);
  }).join('+');
}

export async function copyTerminalText(text: string): Promise<boolean> {
  if (!text) return false;
  if (!navigator.clipboard?.writeText) {
    throw new Error('Clipboard access is unavailable');
  }
  await navigator.clipboard.writeText(text);
  return true;
}

/** What the copy key uses in a web page; `clipboard` is missing over plain http. */
export interface PageCopy {
  clipboard: { writeText?(text: string): Promise<void> } | undefined;
  /** `document.execCommand('copy')`: raises a copy event, which xterm answers with its selection. */
  execCopy(): boolean;
}

/**
 * The copy key in the remote web terminal. A page served over plain http has
 * no clipboard API, so there the browser's own copy command is run instead:
 * it raises the copy event xterm fills with the selection, which is what the
 * key did before the terminal had a key handler.
 */
export function copyTerminalSelectionInPage(text: string, page: PageCopy): void {
  if (!text) return;
  if (!page.clipboard?.writeText) {
    page.execCopy();
    return;
  }
  page.clipboard.writeText(text).catch(() => {
    page.execCopy();
  });
}

/**
 * Decodes the text of an OSC 52 clipboard write (`ESC ] 52 ; <targets> ; <base64> BEL`).
 * Returns null for clipboard reads (`?`), which Pane refuses so host programs cannot
 * see the client's clipboard, and for empty or malformed payloads.
 */
export function decodeOsc52Write(data: string): string | null {
  const separator = data.indexOf(';');
  if (separator === -1) return null;
  const payload = data.slice(separator + 1);
  if (!payload || payload === '?') return null;
  try {
    const binary = atob(payload);
    // A plain loop: `Uint8Array.from` with a callback is many times slower on a large selection.
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes) || null;
  } catch {
    return null;
  }
}
