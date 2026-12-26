/**
 * The terminal key policy: who gets a key pressed in a focused terminal.
 *
 * Every terminal view (the terminal tab, a Mission Control tile, the remote
 * web terminal) asks this one function before xterm encodes a key. The answer
 * is one of:
 *
 * - `program`: xterm encodes the key and the shell or agent receives it.
 * - `pane`: an enabled Pane command answers to the key, so the terminal
 *   leaves it for the hotkey registry.
 * - `terminal`: the terminal acts itself (copy, paste, clear, new line). Each
 *   action is a row in the command catalog, so its key can be changed or
 *   unassigned; an unassigned action's old key goes to the program.
 * - `nobody`: the key is dropped (a bare right Alt, which the OS may use).
 *
 * The function is pure. A view gathers the context (platform, settings, what
 * the hotkey registry says about the key) and carries out the decision; see
 * `frontend/src/utils/paneTerminal.ts`.
 *
 * Keys are matched as chords (shared/utils/keyboardChords.ts), so a letter is
 * the character the layout types or, when that is not ASCII, the key's US
 * position: Ctrl+V pastes on a Russian layout.
 *
 * The rules run in a fixed order, and the order is load-bearing. Each rule
 * names the fix it came from; `terminalKeyPolicy.test.ts` holds a case for
 * every one of them.
 */
import type { TerminalActionId } from '../constants/keyboardShortcuts';
import type { TerminalActionBindings } from '../utils/keyboardBindings';
import { chordFromKeyboardEvent, layoutKey, typedLetterChord, type KeyboardEventLike, type KeyPlatform } from '../utils/keyboardChords';

export type TerminalPlatform = 'mac' | 'windows' | 'linux';

/** Escape then Return: what Alt+Enter sends, which agent prompts read as a new line. */
export const TERMINAL_NEWLINE_SEQUENCE = '\x1b\r';

export type TerminalAction = 'copy' | 'paste' | 'clear' | 'newline';

export type TerminalKeyDecision =
  /** `keepFromPane`: the hotkey registry must not see the key either (it listens on window). */
  | { owner: 'program'; keepFromPane: boolean }
  | { owner: 'pane' }
  /** `clearSelection`: the copy also clears the selection, so the same key interrupts next time. */
  | { owner: 'terminal'; action: TerminalAction; clearSelection?: true }
  | { owner: 'nobody' };

/** What Pane's hotkey registry says about the key. All false where there is no registry. */
export interface PaneKeyClaims {
  /** An enabled Pane command answers to the key now, or the key starts or finishes a two-step key. */
  commandEnabled: boolean;
  /** The key is a Pane key that leaves the full-screen program this terminal runs (the catalog's `releaseInTui`). */
  releasableFromTui: boolean;
  /** A two-step key is waiting for its second step, which belongs to Pane. */
  sequencePending: boolean;
}

export interface TerminalKeyContext {
  platform: TerminalPlatform;
  /** Settings › Shortcuts › Enable Pane keyboard shortcuts. */
  shortcutsEnabled: boolean;
  /** The key each terminal action answers to now. */
  bindings: TerminalActionBindings;
  /** A full-screen program (vim, an agent's interface) owns the screen. */
  isTuiActive: boolean;
  /** The terminal runs a managed agent CLI (Claude, Codex, Cursor). */
  isCliPanel: boolean;
  /** This terminal's find bar is open. */
  findOpen: boolean;
  /** Text is selected in this terminal. */
  hasSelection: boolean;
  /** Windows: Ctrl+C copies a selection instead of interrupting (`TerminalKeyboardSettings`). */
  ctrlCCopiesSelection: boolean;
  pane: PaneKeyClaims;
}

/**
 * Which Option keys act as Meta on macOS (Option+B sends Escape b, so word
 * motion works in a shell). Off leaves Option typing the layout's characters.
 */
export const TERMINAL_OPTION_AS_META_VALUES = ['off', 'both', 'left', 'right'] as const;
export type TerminalOptionAsMeta = typeof TERMINAL_OPTION_AS_META_VALUES[number];

/** Keyboard settings every terminal view applies to xterm the same way. */
export interface TerminalKeyboardSettings {
  /** Lets a program ask for the kitty keyboard protocol. */
  kittyKeyboard: boolean;
  /** Always 'off' except on macOS: see `terminalKeyboardSettings`. */
  optionAsMeta: TerminalOptionAsMeta;
  /**
   * Ctrl+C with text selected copies it and clears the selection; with none it
   * interrupts. Always false except on Windows, where it is on unless turned off.
   */
  ctrlCCopiesSelection: boolean;
}

/** The saved settings a terminal's keyboard reads; each is absent until the person changes it. */
export interface TerminalKeyboardConfig {
  kittyKeyboardEnabled?: boolean;
  terminalOptionAsMeta?: TerminalOptionAsMeta;
  terminalCtrlCCopiesSelection?: boolean;
}

/**
 * The keyboard settings in force on `platform`; with no `config` (the remote
 * web terminal, which has no settings) they are the defaults. Option as Meta
 * is a macOS setting and Ctrl+C copying a selection a Windows one: a value
 * saved on one platform and carried to another computer does nothing there.
 */
export function terminalKeyboardSettings(
  config: TerminalKeyboardConfig | null | undefined,
  platform: TerminalPlatform,
): TerminalKeyboardSettings {
  // A hand-edited value outside the four is Off, not whatever falls out of reading it.
  const saved = TERMINAL_OPTION_AS_META_VALUES.find(value => value === config?.terminalOptionAsMeta);
  return {
    kittyKeyboard: config?.kittyKeyboardEnabled !== false,
    optionAsMeta: platform === 'mac' ? saved ?? 'off' : 'off',
    ctrlCCopiesSelection: platform === 'windows' && config?.terminalCtrlCCopiesSelection !== false,
  };
}

/** Which Option keys are held, as far as the terminal has seen. */
export interface OptionKeysHeld {
  left: boolean;
  right: boolean;
}

export const NO_OPTION_KEYS: OptionKeysHeld = { left: false, right: false };

/**
 * Follows the Option keys through a terminal's key events. A key event says
 * that Option is held but not which one, so the side comes from the Option
 * key's own press (`code` AltLeft or AltRight). An Option key pressed before
 * the terminal had focus is not seen: it counts as neither side. Nor is one
 * released after focus left, so the caller forgets the held keys whenever
 * focus moves (`paneTerminal.ts`).
 */
export function trackOptionKeys(
  held: OptionKeysHeld,
  event: Pick<KeyboardEventLike, 'altKey' | 'code'> & { type: string },
): OptionKeysHeld {
  const down = event.type !== 'keyup';
  // After one Option key's release, `altKey` says whether the other is still held.
  if (event.code === 'AltLeft') return { left: down, right: held.right && event.altKey };
  if (event.code === 'AltRight') return { left: held.left && event.altKey, right: down };
  return event.altKey ? held : NO_OPTION_KEYS;
}

/** Whether Option acts as Meta for the key being pressed now. */
export function optionActsAsMeta(setting: TerminalOptionAsMeta, held: OptionKeysHeld): boolean {
  switch (setting) {
    case 'off': return false;
    case 'both': return true;
    case 'left': return held.left;
    case 'right': return held.right;
  }
}

export const NO_PANE_CLAIMS: PaneKeyClaims = { commandEnabled: false, releasableFromTui: false, sequencePending: false };

const PROGRAM: TerminalKeyDecision = { owner: 'program', keepFromPane: false };
const PROGRAM_ONLY: TerminalKeyDecision = { owner: 'program', keepFromPane: true };
const PANE: TerminalKeyDecision = { owner: 'pane' };
const NOBODY: TerminalKeyDecision = { owner: 'nobody' };

const ACTIONS = {
  'terminal-copy': 'copy',
  'terminal-paste': 'paste',
  'terminal-paste-alternate': 'paste',
  'terminal-clear': 'clear',
  'terminal-newline': 'newline',
} satisfies Record<TerminalActionId, TerminalAction>;

export function terminalKeyPlatform(platform: TerminalPlatform): KeyPlatform {
  return platform === 'mac' ? 'mac' : 'other';
}

/** The terminal action bound to `chord`, if any. */
export function terminalActionForChord(chord: string, bindings: TerminalActionBindings): TerminalAction | null {
  if (!chord) return null;
  for (const [id, action] of Object.entries(ACTIONS)) {
    // SAFETY: Object.entries widens the keys of ACTIONS, which are exactly the TerminalActionId values.
    if (bindings[id as TerminalActionId] === chord) return action;
  }
  return null;
}

type ScrollKeyLike = Pick<KeyboardEventLike, 'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'>;

function isBareShift(event: ScrollKeyLike): boolean {
  return event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
}

export function isFineSurfaceScrollKey(event: ScrollKeyLike): boolean {
  return isBareShift(event) && (event.key === 'ArrowUp' || event.key === 'ArrowDown');
}

export function isPageSurfaceScrollKey(event: ScrollKeyLike): boolean {
  return isBareShift(event) && (event.key === 'PageUp' || event.key === 'PageDown');
}

/**
 * Shift+Arrow in a full-screen program that is not a managed agent stays with
 * the program (selection in an editor); everywhere else Pane scrolls with it.
 */
export function terminalClaimsFineSurfaceScroll(
  event: ScrollKeyLike,
  state: Pick<TerminalKeyContext, 'isCliPanel' | 'isTuiActive'>,
): boolean {
  return isFineSurfaceScrollKey(event) && state.isTuiActive && !state.isCliPanel;
}

type FindKey = 'find' | 'find-next' | 'find-previous';

function terminalFindKey(event: KeyboardEventLike): FindKey | null {
  if (event.altKey) return null;
  const letter = layoutKey(event.key, event.code);
  if (letter === 'f') return event.shiftKey ? null : 'find';
  if (letter === 'g') return event.shiftKey ? 'find-previous' : 'find-next';
  return null;
}

/**
 * Who gets Cmd/Ctrl+F, Cmd/Ctrl+G and Shift+Cmd/Ctrl+G in a terminal (D-9).
 * macOS: Command is not a terminal key, so Cmd+F/G always open Pane's find,
 * even over a full-screen program with the kitty keyboard protocol on; Control
 * stays with the terminal (Ctrl+F is readline's forward-char and vim's page
 * down). Windows and Linux: a full-screen program gets Ctrl+F/G; in a plain
 * shell Ctrl+F opens find, and Ctrl+G moves through matches only while the
 * find bar is open (otherwise it stays readline's abort).
 */
function findKeyGoesToPane(event: KeyboardEventLike, context: TerminalKeyContext): boolean | null {
  const findKey = terminalFindKey(event);
  if (!findKey) return null;
  if (context.platform === 'mac') {
    if (event.metaKey && !event.ctrlKey) return true;
    if (event.ctrlKey && !event.metaKey) return false;
    return null;
  }
  if (!event.ctrlKey || event.metaKey) return null;
  if (context.isTuiActive) return false;
  return findKey === 'find' || context.findOpen;
}

/**
 * Windows and Linux report AltGr as Ctrl+Alt. When the layout's AltGr+digit
 * prints a character, `key` is that character rather than the digit, and the
 * press is typing, not a Pane key.
 */
function isUnreportedAltGrDigit(event: KeyboardEventLike, platform: TerminalPlatform): boolean {
  const digit = /^Digit([0-9])$/.exec(event.code);
  return platform !== 'mac' && event.ctrlKey && event.altKey && digit !== null && event.key !== digit[1];
}

/**
 * AltGr typing an "@" (German AltGr+Q): typing, so the terminal's @ picker
 * must not open for it. AltGr is Ctrl+Alt on Windows and Linux, or the
 * AltGraph modifier state.
 */
export function isAltGrAtSign(event: KeyboardEventLike): boolean {
  return event.key === '@' && (event.getModifierState('AltGraph') || (event.ctrlKey && event.altKey));
}

export function resolveTerminalKey(event: KeyboardEventLike, context: TerminalKeyContext): TerminalKeyDecision {
  const { pane } = context;
  const keyPlatform = terminalKeyPlatform(context.platform);
  const chord = chordFromKeyboardEvent(event, keyPlatform);
  // A terminal action also answers to the letter the layout types (Ctrl+Shift+V on Dvorak, whose V is on the "." key).
  const action = terminalActionForChord(chord, context.bindings)
    ?? terminalActionForChord(typedLetterChord(event, keyPlatform), context.bindings);
  /** Pane takes a key only while a command it is bound to is enabled (#755, #1279). */
  const paneIfBound = pane.commandEnabled ? PANE : PROGRAM;

  // Copy never reaches the program, selection or not, so it cannot interrupt (#381).
  if (action === 'copy') return { owner: 'terminal', action };

  // Windows: Ctrl+C with text selected copies it, as Windows Terminal does.
  // The selection is cleared, so pressing Ctrl+C again interrupts. Linux
  // keeps Ctrl+Shift+C: there Ctrl+C always interrupts.
  if (context.platform === 'windows' && context.ctrlCCopiesSelection && context.hasSelection && chord === 'mod+c') {
    return { owner: 'terminal', action: 'copy', clearSelection: true };
  }

  // With Pane's shortcuts off the terminal keeps its clipboard keys, and the
  // Search key if it was left on. Everything else is the program's.
  if (!context.shortcutsEnabled) {
    return action === 'paste' ? { owner: 'terminal', action } : paneIfBound;
  }

  // macOS Control+Backslash is SIGQUIT; Command owns Pane's split.
  if (context.platform === 'mac' && event.ctrlKey && !event.metaKey && !event.altKey
    && (event.code === 'Backslash' || event.code === 'IntlBackslash')) {
    return PROGRAM_ONLY;
  }

  // Shift+Arrow and Shift+Page scroll the focused surface, except in a
  // full-screen program that is not a managed agent.
  if (isFineSurfaceScrollKey(event) || isPageSurfaceScrollKey(event)) {
    return terminalClaimsFineSurfaceScroll(event, context) ? PROGRAM_ONLY : paneIfBound;
  }

  // While a two-step key waits, its second step is Pane's, not a clear (D-250).
  if (action === 'clear' && !pane.sequencePending) return { owner: 'terminal', action };

  const findToPane = findKeyGoesToPane(event, context);
  if (findToPane !== null) return findToPane ? paneIfBound : PROGRAM;

  // Before the full-screen rules: an agent's interface is full-screen too,
  // and its prompt still wants the new line (#331, #334). Other full-screen
  // programs receive the key itself.
  if (action === 'newline' && (!context.isTuiActive || context.isCliPanel)) {
    return { owner: 'terminal', action };
  }

  const altGrDigit = isUnreportedAltGrDigit(event, context.platform);
  if (pane.sequencePending && !altGrDigit) return paneIfBound;

  // A full-screen program gets every key except the ones flagged to leave it (#367).
  if (context.isTuiActive) {
    if (pane.releasableFromTui && !altGrDigit) return paneIfBound;
    return action === 'paste' ? { owner: 'terminal', action } : PROGRAM;
  }

  // A bare right Alt is left to the OS (voice typing, IME switching).
  if (event.code === 'AltRight') return NOBODY;

  // Paste never sends the raw key (^V) to the program (#68).
  if (action === 'paste') return { owner: 'terminal', action };

  // AltGr typing a character is never a Pane key, whatever Ctrl+Alt+digit is bound to.
  return altGrDigit ? PROGRAM : paneIfBound;
}
