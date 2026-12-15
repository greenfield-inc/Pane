/**
 * Holds the person's keys while a page may have just taken the window's keyboard focus.
 *
 * An agent's click in a browser tab makes Chromium move the window's focus into that page, and
 * Pane's window gives it straight back (pageFocusGuard.ts): a few milliseconds in which the
 * person's keys would land in the page. Main sees each of those keys reach the page before the
 * page does, so it holds them, and holds the window's own keys behind them to keep their order.
 * Once the window says it gave focus back to the very element that lost it, the keys go there.
 * On any other word (the person is in the page, or went elsewhere), or none, the keys the page
 * caught are dropped: typing never lands anywhere but where it was typed. Keys that had reached
 * the window go on to the window either way.
 *
 * A key that can't be sent again as it was (a menu chord, a dead key) is dropped too while keys
 * wait: let through, Cmd+Enter would send a message its last words are missing from.
 */

import { electronKey } from './pageDriver';

export type KeyModifier = 'shift' | 'control' | 'alt' | 'meta';

export interface HeldKey {
  type: 'keyDown' | 'keyUp';
  key: string;
  code: string;
  modifiers: KeyModifier[];
}

/** Where focus settled: back where the page took it from, in the page by the person's own move, or elsewhere. */
export type FocusSettled = 'returned' | 'kept' | 'left';

export interface KeyHoldDeps {
  /** Runs `run` once after HOLD_MS; returns its cancel. */
  later(run: () => void): () => void;
  /** Sends keys to the window's focused element. */
  toWindow(keys: HeldKey[]): void;
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']);

/** Whether a key can be sent again as it was: not a menu chord (AltGr, Control+Alt, types) or a dead key. */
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

/** How long keys wait for the window's word. */
export const HOLD_MS = 400;

interface Hold { page: number; keys: { key: HeldKey; fromPage: boolean }[]; cancel: () => void }

export class KeyHold {
  private hold: Hold | undefined;
  /** The page the person put focus in: its keys are theirs and wait for nothing. */
  private kept: number | undefined;

  constructor(private readonly deps: KeyHoldDeps) {}

  /** A key reached a page; `mayHold` when an agent's click may have moved focus there. Returns whether to keep it from the page. */
  pageKey(page: number, key: HeldKey, mayHold: boolean): boolean {
    if (MODIFIER_KEYS.has(key.key)) return false;
    // Focus went on to another page: nobody can say where the first one's keys belong.
    if (this.hold && this.hold.page !== page) this.release(false);
    if (!this.hold) {
      if (key.type !== 'keyDown' || !mayHold || page === this.kept) return false;
      this.hold = { page, keys: [], cancel: this.deps.later(() => this.release(false)) };
    }
    if (canReplay(key)) this.hold.keys.push({ key, fromPage: true });
    return true;
  }

  /** A key reached the window. Returns whether it waits behind keys a page caught. */
  windowKey(key: HeldKey): boolean {
    if (!this.hold || MODIFIER_KEYS.has(key.key)) return false;
    if (canReplay(key)) this.hold.keys.push({ key, fromPage: false });
    return true;
  }

  /** The window says where focus settled after this page had it. */
  settled(page: number, where: FocusSettled): void {
    if (where === 'kept') this.kept = page;
    else if (this.kept === page) this.kept = undefined;
    if (this.hold?.page === page) this.release(where === 'returned');
  }

  private release(returned: boolean): void {
    const hold = this.hold;
    if (!hold) return;
    this.hold = undefined;
    hold.cancel();
    const keys = hold.keys.filter(held => returned || !held.fromPage).map(held => held.key);
    if (keys.length) this.deps.toWindow(keys);
  }
}
