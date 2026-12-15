/**
 * Holds the person's keys while a page may have just taken the window's keyboard focus.
 *
 * An agent's click in a browser tab makes Chromium move the window's focus into that page, and
 * Pane's window gives it straight back (pageFocusGuard.ts): a few milliseconds in which the
 * person's keys would land in the page. Main sees each of those keys reach the page before the
 * page does, so it holds them, and holds the window's own keys behind them to keep their order.
 * When the window says where focus settled, the keys go there: back to the window (its chat,
 * terminal or reply box has focus again) or on to the page (the person put focus there). With no
 * word, the person was already in the page, and the keys go on to it.
 *
 * Only keys that can be sent again are held. Menu chords (Cmd+C, Ctrl+C) are not: macOS runs them
 * from the menu, which a sent key never reaches. Nor are dead keys and bare modifiers.
 */

import { electronKey } from './pageDriver';

export type KeyModifier = 'shift' | 'control' | 'alt' | 'meta';

export interface HeldKey {
  type: 'keyDown' | 'keyUp';
  key: string;
  code: string;
  modifiers: KeyModifier[];
}

export interface KeyHoldDeps {
  /** Runs `run` once after HOLD_MS; returns its cancel. */
  later(run: () => void): () => void;
  /** Sends keys to the window's focused element. */
  toWindow(keys: HeldKey[]): void;
  /** Sends keys to a page. */
  toPage(webContentsId: number, keys: HeldKey[]): void;
}

/** Whether a key can be sent again as it was: not a menu chord (AltGr, Control+Alt, types), dead key or bare modifier. */
function canReplay(key: HeldKey): boolean {
  const has = (name: KeyModifier) => key.modifiers.includes(name);
  return electronKey(key.key) !== undefined && !has('meta') && (!has('control') || has('alt'));
}

/** Electron input events that send a held key on, as the keyboard sent it. */
export function replayEvents(key: HeldKey): ({ type: 'keyDown' | 'keyUp' | 'char'; keyCode: string; modifiers: KeyModifier[] })[] {
  const named = electronKey(key.key);
  if (!named) return [];
  const press = { type: key.type, keyCode: named.electron, modifiers: key.modifiers };
  return key.type === 'keyDown' && named.text ? [press, { type: 'char', keyCode: named.text, modifiers: key.modifiers }] : [press];
}

/** How long keys wait for the window's word before going on to the page. */
export const HOLD_MS = 400;

interface Hold { page: number; keys: HeldKey[]; cancel: () => void }

export class KeyHold {
  private hold: Hold | undefined;
  /** The page the person put focus in: its keys are theirs and wait for nothing. */
  private kept: number | undefined;
  /** True while replayed keys go out: Electron reports each one again before the send returns. */
  private replaying = false;

  constructor(private readonly deps: KeyHoldDeps) {}

  /** A key reached a page; `mayHold` when a click may just have moved focus there. Returns whether it is held. */
  pageKey(page: number, key: HeldKey, mayHold: boolean): boolean {
    if (this.replaying || !canReplay(key)) return false;
    if (this.hold) {
      this.hold.keys.push(key);
      return true;
    }
    if (!mayHold || page === this.kept) return false;
    this.hold = { page, keys: [key], cancel: this.deps.later(() => this.release(page, false)) };
    return true;
  }

  /** A key reached the window. Returns whether it is held behind keys a page caught. */
  windowKey(key: HeldKey): boolean {
    if (this.replaying || !this.hold || !canReplay(key)) return false;
    this.hold.keys.push(key);
    return true;
  }

  /** The window settled focus after a page took it, or left the page: `returned` when the window has it. */
  settled(page: number, returned: boolean): void {
    if (!returned) this.kept = page;
    else if (this.kept === page) this.kept = undefined;
    this.release(page, returned);
  }

  private release(page: number, toWindow: boolean): void {
    const hold = this.hold;
    if (!hold || hold.page !== page) return;
    this.hold = undefined;
    hold.cancel();
    this.replaying = true;
    try {
      if (toWindow) this.deps.toWindow(hold.keys);
      else this.deps.toPage(page, hold.keys);
    } finally {
      this.replaying = false;
    }
  }
}
