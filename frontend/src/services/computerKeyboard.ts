import { create } from 'zustand';
import { computerScreens } from '../stores/computerScreens';
import { chordForEvent, isBoundChordForEvent } from '../stores/hotkeyStore';

/** Holding esc this long gives the keyboard back; a shorter press goes to the other computer. */
const HOLD_ESCAPE_MS = 500;
const NOTE_FOR_MS = 6_000;
const NOTE_SEEN_KEY = 'pane.computer-screens.key-note-seen';

/** The first key Pane also uses that went to a computer: its tab says so once, ever. */
export const useKeyNote = create<{ installId: string; keys: string } | null>(() => null);

interface Grab {
  installId: string;
  /** The picture, which has focus for as long as the computer has the keyboard. */
  surface: HTMLElement;
  held: Set<string>;
  escape: ReturnType<typeof setTimeout> | undefined;
}

let grab: Grab | null = null;
/** Where the keyboard was before, for holding esc. */
let returnTo: HTMLElement | null = null;
/** esc gave the keyboard back and is still down: Pane doesn't see the rest of that press. */
let escapeStillDown = false;

/** The picture took focus: remembers where the keyboard was. */
export function noteFocusBefore(target: EventTarget | null): void {
  if (target instanceof HTMLElement) returnTo = target;
}

/** Sends the keyboard to a computer; the returned call brings it back and lets go of every key held there. */
export function giveKeysTo(installId: string, surface: HTMLElement): () => void {
  const mine: Grab = { installId, surface, held: new Set(), escape: undefined };
  grab = mine;
  computerScreens.keys(installId, true);
  return () => {
    clearTimeout(mine.escape);
    for (const code of mine.held) press(mine, code, false);
    computerScreens.keys(installId, false);
    if (grab === mine) grab = null;
  };
}

function press(to: Grab, code: string, down: boolean): void {
  if (down) to.held.add(code);
  else to.held.delete(code);
  computerScreens.send(to.installId, { t: 'key', code, down });
}

const isPlainEscape = (event: KeyboardEvent) => event.code === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
const isModifier = (code: string) => /^(Shift|Control|Alt|Meta)(Left|Right)$/.test(code);

function noteOnce(installId: string, event: KeyboardEvent): void {
  if (!(event.metaKey || event.ctrlKey) || !isBoundChordForEvent(event) || window.localStorage.getItem(NOTE_SEEN_KEY)) return;
  window.localStorage.setItem(NOTE_SEEN_KEY, '1');
  useKeyNote.setState({ installId, keys: chordForEvent(event) }, true);
  setTimeout(() => useKeyNote.setState(null, true), NOTE_FOR_MS);
}

function onKey(event: KeyboardEvent): void {
  const down = event.type === 'keydown';
  if (escapeStillDown && event.code === 'Escape') {
    if (!down) escapeStillDown = false;
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  const to = grab;
  if (!to) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (down && isPlainEscape(event)) {
    if (event.repeat || to.escape) return;
    to.escape = setTimeout(() => {
      escapeStillDown = true;
      to.surface.blur();
      if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    }, HOLD_ESCAPE_MS);
    return;
  }
  if (!down && event.code === 'Escape' && to.escape) {
    clearTimeout(to.escape);
    to.escape = undefined;
    press(to, 'Escape', true);
    press(to, 'Escape', false);
    return;
  }
  if (down && !event.repeat) noteOnce(to.installId, event);
  if (down && event.metaKey && event.code === 'KeyV') computerScreens.paste(to.installId);
  // macOS never says a key came up while ⌘ was down, so letting go of ⌘ lets go of those too.
  if (!down && event.key === 'Meta') for (const code of [...to.held]) if (!isModifier(code)) press(to, code, false);
  press(to, event.code, down);
}

/** Watches every key before anything else in Pane does. Called once, first, as the window starts. */
export function startComputerKeyboard(): void {
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);
}
