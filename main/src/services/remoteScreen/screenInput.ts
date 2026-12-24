import type { RemoteScreenClientMessage } from '../../../../shared/types/remoteScreen';

/** The main display in macOS points, as the helper reports it. */
export interface DisplayBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What the helper (screen-helper/main.swift) understands. Points are global macOS points. */
export type HelperCommand =
  | { t: 'start' | 'set'; sharpness: 'full' | 'half' }
  | { t: 'ack'; seq: number }
  | { t: 'ping'; c: number }
  | { t: 'mouse'; kind: 'move' | 'down' | 'up'; x: number; y: number; button: 'left' | 'right'; count: number }
  | { t: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { t: 'key'; keycode: number; down: boolean; flags: number }
  | { t: 'text'; text: string }
  | { t: 'keys'; on: boolean }
  | { t: 'clipboard'; text: string };

/** Longest text one message may type: a pasted page, not a book. */
const MAX_TEXT_LENGTH = 20_000;

/** macOS virtual key codes (Carbon `kVK_*`) for the browser's `KeyboardEvent.code`. */
const KEYCODES = new Map(Object.entries({
  KeyA: 0x00, KeyS: 0x01, KeyD: 0x02, KeyF: 0x03, KeyH: 0x04, KeyG: 0x05, KeyZ: 0x06, KeyX: 0x07, KeyC: 0x08, KeyV: 0x09,
  KeyB: 0x0b, KeyQ: 0x0c, KeyW: 0x0d, KeyE: 0x0e, KeyR: 0x0f, KeyY: 0x10, KeyT: 0x11, KeyO: 0x1f, KeyU: 0x20, KeyI: 0x22,
  KeyP: 0x23, KeyL: 0x25, KeyJ: 0x26, KeyK: 0x28, KeyN: 0x2d, KeyM: 0x2e,
  Digit1: 0x12, Digit2: 0x13, Digit3: 0x14, Digit4: 0x15, Digit6: 0x16, Digit5: 0x17, Digit9: 0x19, Digit7: 0x1a, Digit8: 0x1c, Digit0: 0x1d,
  Equal: 0x18, Minus: 0x1b, BracketRight: 0x1e, BracketLeft: 0x21, Quote: 0x27, Semicolon: 0x29, Backslash: 0x2a, Comma: 0x2b,
  Slash: 0x2c, Period: 0x2f, Backquote: 0x32, IntlBackslash: 0x0a,
  Enter: 0x24, NumpadEnter: 0x4c, Tab: 0x30, Space: 0x31, Backspace: 0x33, Escape: 0x35, Delete: 0x75,
  Home: 0x73, End: 0x77, PageUp: 0x74, PageDown: 0x79, ArrowLeft: 0x7b, ArrowRight: 0x7c, ArrowDown: 0x7d, ArrowUp: 0x7e,
  F1: 0x7a, F2: 0x78, F3: 0x63, F4: 0x76, F5: 0x60, F6: 0x61, F7: 0x62, F8: 0x64, F9: 0x65, F10: 0x6d, F11: 0x67, F12: 0x6f,
  CapsLock: 0x39, ShiftLeft: 0x38, ShiftRight: 0x3c, ControlLeft: 0x3b, ControlRight: 0x3e, AltLeft: 0x3a, AltRight: 0x3d,
  MetaLeft: 0x37, MetaRight: 0x36,
}));

/** `CGEventFlags` each held modifier adds. */
const MODIFIER_FLAGS = new Map(Object.entries({
  ShiftLeft: 0x20000, ShiftRight: 0x20000,
  ControlLeft: 0x40000, ControlRight: 0x40000,
  AltLeft: 0x80000, AltRight: 0x80000,
  MetaLeft: 0x100000, MetaRight: 0x100000,
}));
/** macOS marks arrow and navigation keys as keypad and fn keys; some apps read those flags. */
const NAVIGATION_FLAGS = 0x200000 | 0x800000;
const NAVIGATION_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp', 'PageDown', 'Delete']);

const fraction = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Turns one phone's messages into helper commands for the display at `bounds`. It keeps which
 * modifier keys the phone holds, so Command-C from a paired keyboard arrives as Command-C.
 * Returns no commands for a message that means nothing here (an unknown key, a NaN point).
 */
export class ScreenInput {
  private readonly held = new Set<string>();
  /** Mouse buttons the phone pressed and hasn't let go (a drag), and where the pointer last was. */
  private readonly buttons = new Set<'left' | 'right'>();
  private pointer = { x: 0, y: 0 };

  constructor(private bounds: DisplayBounds) {}

  setBounds(bounds: DisplayBounds): void {
    this.bounds = bounds;
  }

  map(message: RemoteScreenClientMessage): HelperCommand[] {
    switch (message.t) {
      case 'ack': return Number.isSafeInteger(message.seq) && message.seq >= 0 ? [{ t: 'ack', seq: message.seq }] : [];
      case 'ping': return Number.isFinite(message.c) ? [{ t: 'ping', c: message.c }] : [];
      case 'set': return [{ t: 'set', sharpness: message.sharpness }];
      case 'move':
      case 'down':
      case 'up':
      case 'click': {
        const at = this.point(message.x, message.y);
        if (!at) return [];
        this.pointer = at;
        if (message.t === 'down') this.buttons.add(message.button);
        if (message.t === 'up') this.buttons.delete(message.button);
        if (message.t === 'move') return [{ t: 'mouse', kind: 'move', ...at, button: 'left', count: 1 }];
        const count = message.count !== undefined && Number.isFinite(message.count) ? Math.min(3, Math.max(1, Math.round(message.count))) : 1;
        if (message.t !== 'click') return [{ t: 'mouse', kind: message.t, ...at, button: message.button, count }];
        return [
          { t: 'mouse', kind: 'down', ...at, button: message.button, count },
          { t: 'mouse', kind: 'up', ...at, button: message.button, count },
        ];
      }
      case 'scroll': {
        const at = this.point(message.x, message.y);
        if (!at || !Number.isFinite(message.dx) || !Number.isFinite(message.dy)) return [];
        // A finger's move, as a share of the picture's height, scrolls the content by the same distance on the Mac.
        const scale = this.bounds.h;
        return [{ t: 'scroll', ...at, dx: Math.round(message.dx * scale), dy: Math.round(message.dy * scale) }];
      }
      case 'key': {
        const keycode = KEYCODES.get(message.code);
        if (keycode === undefined) return [];
        if (MODIFIER_FLAGS.has(message.code)) {
          if (message.down) this.held.add(message.code);
          else this.held.delete(message.code);
        }
        // Each flag is its own bit, and left and right share one, so adding the distinct ones sets them.
        const bits = new Set([...this.held].map(code => MODIFIER_FLAGS.get(code) ?? 0));
        if (NAVIGATION_KEYS.has(message.code)) bits.add(NAVIGATION_FLAGS);
        const flags = [...bits].reduce((sum, bit) => sum + bit, 0);
        return [{ t: 'key', keycode, down: message.down, flags }];
      }
      case 'keys':
      case 'clipboard': return [message];
      case 'text': return message.text.length > 0 && message.text.length <= MAX_TEXT_LENGTH ? [{ t: 'text', text: message.text }] : [];
    }
  }

  /** Lets go of every button and key the phone still held, for when it leaves mid-drag or mid-press. */
  release(): HelperCommand[] {
    const buttons: HelperCommand[] = [...this.buttons].map(button => ({ t: 'mouse', kind: 'up', ...this.pointer, button, count: 1 }));
    const keys: HelperCommand[] = [...this.held].map(code => ({ t: 'key', keycode: KEYCODES.get(code) ?? 0, down: false, flags: 0 }));
    this.buttons.clear();
    this.held.clear();
    return [...buttons, ...keys];
  }

  private point(x: number, y: number): { x: number; y: number } | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const { bounds } = this;
    return { x: bounds.x + fraction(x) * bounds.w, y: bounds.y + fraction(y) * bounds.h };
  }
}
