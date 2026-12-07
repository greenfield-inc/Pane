/**
 * A key the main process took from Pane's window before the page saw it
 * (Ctrl+W and ⌘W, so the window does not close; a macOS menu key a Pane
 * command owns; an app key pressed inside a browser tab). Main cancels the
 * press and sends these fields; the preload dispatches them as a DOM keydown
 * on the focused element.
 */
export interface ForwardedKey {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

interface ForwardedKeydownInit extends ForwardedKey {
  keyCode: number;
  which: number;
  bubbles: true;
  cancelable: true;
}

/** The legacy `keyCode` of a letter or digit key, by its position; 0 for any other key. */
function legacyKeyCode(code: string | undefined): number {
  const match = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code ?? '');
  return match ? (match[1] ?? match[2]).charCodeAt(0) : 0;
}

/**
 * The keydown the preload dispatches for a forwarded key.
 *
 * It carries `keyCode`, which Electron's input event lacks: xterm encodes
 * Ctrl+letter from it. Without it a key whose Pane command has no key now
 * (Ctrl+W after Close Tab was given back to the terminal) reached xterm as a
 * key it could not encode, and the program never received it.
 */
export function forwardedKeydownInit(key: ForwardedKey): ForwardedKeydownInit {
  const keyCode = legacyKeyCode(key.code);
  return { ...key, keyCode, which: keyCode, bubbles: true, cancelable: true };
}
