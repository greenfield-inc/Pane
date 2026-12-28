/**
 * The one way Pane builds an xterm terminal for a PTY.
 *
 * The terminal tab, a Mission Control tile and the remote web terminal all
 * call `createPaneTerminal`, so each gets the same keyboard options and the
 * same key handler: the terminal key policy
 * (shared/terminal/terminalKeyPolicy.ts) decides who gets a key, and this
 * module carries the decision out. A view supplies a `PaneTerminalHost`: what
 * it knows (settings, whether a full-screen program is running) and how it
 * copies, pastes, clears and sends input.
 *
 * This module imports no store, so the remote web app can use it. The desktop
 * app's host pieces are in `paneTerminalDesktop.ts`.
 */
import { Terminal, type ITerminalInitOnlyOptions, type ITerminalOptions } from '@xterm/xterm';
import type { TerminalActionBindings } from '../../../shared/utils/keyboardBindings';
import type { KeyboardEventLike } from '../../../shared/utils/keyboardChords';
import {
  NO_OPTION_KEYS,
  NO_PANE_CLAIMS,
  TERMINAL_NEWLINE_SEQUENCE,
  optionActsAsMeta,
  resolveTerminalKey,
  trackOptionKeys,
  type OptionKeysHeld,
  type TerminalAction,
  type TerminalKeyDecision,
  type TerminalKeyboardSettings,
  type TerminalPlatform,
} from '../../../shared/terminal/terminalKeyPolicy';
import { terminalCapabilityOptions } from './terminalCapabilities';

/** The part of a DOM key event the terminal reads: xterm passes keydown, keypress and keyup. */
export interface TerminalKeyEvent extends KeyboardEventLike {
  type: string;
  /** The key is held down and repeating. */
  repeat?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

/** Pane's hotkey registry, as the terminal needs it. */
export interface PaneKeyRegistry {
  /** An enabled Pane command answers to the key now, or the key starts or finishes a two-step key. */
  isCommandEnabled(event: KeyboardEventLike): boolean;
  /** The key is a Pane key that leaves a full-screen program. */
  isReleasableFromTui(event: KeyboardEventLike, inAgent: boolean): boolean;
  isSequencePending(): boolean;
  /** The key is the first step of an enabled two-step key. */
  startsSequence(event: KeyboardEventLike): boolean;
  /** Waits for the second step; `onUnmatched` runs when none comes. */
  armSequence(event: KeyboardEventLike, onUnmatched: () => void): void;
}

interface PaneTerminalState {
  shortcutsEnabled: boolean;
  isTuiActive: boolean;
  isCliPanel: boolean;
  findOpen: boolean;
}

export interface PaneTerminalHost {
  platform: TerminalPlatform;
  /** Null where there is no hotkey registry (the remote web app): no key is Pane's. */
  registry: PaneKeyRegistry | null;
  /** The key each terminal action answers to now. */
  bindings(): TerminalActionBindings;
  state(): PaneTerminalState;
  copySelection(text: string): void;
  /**
   * Pastes the clipboard (the desktop app asks the main process to paste,
   * which raises a paste event on the terminal). Returns false when the view
   * cannot start a paste itself; the key is then left to the browser, whose
   * paste event xterm (or the view's paste listener) handles.
   */
  paste(): boolean;
  clear(): void;
  sendInput(data: string): void;
  /**
   * The view's own rule, asked before the policy. True gives the key to
   * xterm, false withholds it, undefined defers to the policy.
   */
  intercept?(event: TerminalKeyEvent): boolean | undefined;
  /** Sees every decision the policy makes, before it is carried out. */
  onDecision?(event: TerminalKeyEvent, decision: TerminalKeyDecision): void;
}

export type PaneTerminalKeyboard = TerminalKeyboardSettings;

type KeyboardOptions = Pick<ITerminalOptions, 'allowProposedApi' | 'vtExtensions' | 'macOptionIsMeta'>;

/**
 * The xterm options the keyboard settings decide. xterm has one switch for
 * Option as Meta, so "left only" and "right only" start with it off and
 * `syncOptionAsMeta` sets it for each key.
 */
export function paneTerminalKeyboardOptions(keyboard: PaneTerminalKeyboard): KeyboardOptions {
  return {
    ...terminalCapabilityOptions(keyboard.kittyKeyboard),
    macOptionIsMeta: optionActsAsMeta(keyboard.optionAsMeta, NO_OPTION_KEYS),
  };
}

/** What a terminal's key handler remembers between keys. */
interface KeyboardState {
  keyboard: PaneTerminalKeyboard;
  optionKeys: OptionKeysHeld;
  /** `focusMoves` when `optionKeys` was last noted. */
  focusMovesSeen: number;
}

/**
 * How many times focus has left an element or the window. An Option key
 * released while focus is elsewhere (in a launcher opened with Option+Space,
 * or in another terminal) is never seen by this terminal, so what it knew
 * about the Option keys is dropped whenever focus has moved since.
 */
let focusMoves = 0;
let watchingFocus = false;

/** Notes that focus moved. Exported for tests; the page's listeners call it. */
export function noteFocusMoved(): void {
  focusMoves += 1;
}

function watchFocus(): void {
  // No page in unit tests, which call `noteFocusMoved` themselves.
  if (watchingFocus || !('document' in globalThis)) return;
  watchingFocus = true;
  document.addEventListener('focusout', noteFocusMoved, true);
  document.addEventListener('visibilitychange', noteFocusMoved);
  window.addEventListener('blur', noteFocusMoved);
}

type KeyboardTarget = Pick<Terminal, 'options'>;
type SelectionSource = Pick<Terminal, 'hasSelection' | 'getSelection' | 'clearSelection'>;
/** A terminal, as much of it as a caller holds. */
type TrackedTerminal = KeyboardTarget | SelectionSource;

/** By terminal. The key handler looks its terminal up here for the settings in force. */
const keyboardStates = new WeakMap<TrackedTerminal, KeyboardState>();

/** Applies changed keyboard settings to a terminal that is already open; the next key uses them. */
export function applyPaneTerminalKeyboard(terminal: KeyboardTarget, keyboard: PaneTerminalKeyboard): void {
  const state = keyboardStates.get(terminal);
  if (state) state.keyboard = keyboard;
  const { vtExtensions } = paneTerminalKeyboardOptions(keyboard);
  terminal.options.vtExtensions = { ...terminal.options.vtExtensions, ...vtExtensions };
  setOptionIsMeta(terminal, optionActsAsMeta(keyboard.optionAsMeta, state?.optionKeys ?? NO_OPTION_KEYS));
}

function setOptionIsMeta(terminal: KeyboardTarget, value: boolean): void {
  // Assigning an xterm option notifies its listeners: skip the keys that change nothing.
  if (terminal.options.macOptionIsMeta !== value) terminal.options.macOptionIsMeta = value;
}

/**
 * Runs before xterm encodes a key: notes which Option keys are held and sets
 * xterm's switch to what the setting says for them. Exported for tests.
 */
export function syncOptionAsMeta(terminal: KeyboardTarget, event: Pick<TerminalKeyEvent, 'altKey' | 'code' | 'type'>): void {
  const state = keyboardStates.get(terminal);
  if (!state) return;
  const held = state.focusMovesSeen === focusMoves ? state.optionKeys : NO_OPTION_KEYS;
  state.focusMovesSeen = focusMoves;
  state.optionKeys = trackOptionKeys(held, event);
  setOptionIsMeta(terminal, optionActsAsMeta(state.keyboard.optionAsMeta, state.optionKeys));
}

/** The key (`code`) whose press copied and cleared each terminal's selection, until it is released or pressed again. */
const copiedWithKey = new WeakMap<SelectionSource, string>();

function runAction(action: TerminalAction, terminal: SelectionSource, host: PaneTerminalHost, clearSelection = false): void {
  switch (action) {
    case 'copy':
      if (!terminal.hasSelection()) return;
      host.copySelection(terminal.getSelection());
      if (clearSelection) terminal.clearSelection();
      return;
    case 'paste':
      host.paste();
      return;
    case 'clear':
      host.clear();
      return;
    case 'newline':
      host.sendInput(TERMINAL_NEWLINE_SEQUENCE);
  }
}

/**
 * xterm's custom key handler: true lets xterm encode the key for the program,
 * false withholds it. Exported for tests; views get it from `createPaneTerminal`.
 */
export function handleTerminalKey(event: TerminalKeyEvent, terminal: SelectionSource, host: PaneTerminalHost): boolean {
  const own = host.intercept?.(event);
  if (own !== undefined) return own;

  // The press that copied the selection (Windows Ctrl+C) also cleared it, so
  // its auto-repeat and its release would read as a Ctrl+C with nothing
  // selected: an interrupt for the program the text was copied from, and a
  // release with no press. Both are withheld until the key is pressed again.
  if (event.code === copiedWithKey.get(terminal)) {
    if (event.type === 'keydown' && event.repeat) {
      event.preventDefault();
      return false;
    }
    copiedWithKey.delete(terminal);
    if (event.type === 'keyup') return false;
  }

  const { registry } = host;
  const state = host.state();
  const decision = resolveTerminalKey(event, {
    platform: host.platform,
    bindings: host.bindings(),
    ...state,
    hasSelection: terminal.hasSelection(),
    ctrlCCopiesSelection: keyboardStates.get(terminal)?.keyboard.ctrlCCopiesSelection ?? false,
    pane: registry
      ? {
        commandEnabled: registry.isCommandEnabled(event),
        releasableFromTui: registry.isReleasableFromTui(event, state.isCliPanel),
        sequencePending: registry.isSequencePending(),
      }
      : NO_PANE_CLAIMS,
  });
  host.onDecision?.(event, decision);

  if (decision.owner === 'program') {
    if (decision.keepFromPane) event.stopPropagation();
    return true;
  }
  if (decision.owner !== 'terminal' || event.type !== 'keydown') return false;

  const { action } = decision;
  // The action's key may also start a two-step key (⌘K ⌘M beside ⌘K to
  // clear): wait for the second step, and act only when none comes (D-250).
  if (registry?.startsSequence(event)) {
    event.preventDefault();
    event.stopPropagation();
    registry.armSequence(event, () => runAction(action, terminal, host));
    return false;
  }
  if (action === 'paste') {
    // Preventing the default stops the browser's own paste event, which would paste a second time.
    if (host.paste()) event.preventDefault();
    return false;
  }
  event.preventDefault();
  if (decision.clearSelection) copiedWithKey.set(terminal, event.code);
  runAction(action, terminal, host, decision.clearSelection);
  return false;
}

/** Starts following a terminal's keyboard settings and Option keys. `createPaneTerminal` calls it; exported for tests. */
export function trackPaneTerminalKeyboard(terminal: TrackedTerminal, keyboard: PaneTerminalKeyboard): void {
  keyboardStates.set(terminal, { keyboard, optionKeys: NO_OPTION_KEYS, focusMovesSeen: focusMoves });
  watchFocus();
}

/**
 * Builds a terminal with Pane's keyboard options and key handler. `options`
 * are the view's own (font, theme, size); the keyboard options win over them.
 */
export function createPaneTerminal(
  options: ITerminalOptions & ITerminalInitOnlyOptions,
  keyboard: PaneTerminalKeyboard,
  host: PaneTerminalHost,
): Terminal {
  const terminal = new Terminal({ ...options, ...paneTerminalKeyboardOptions(keyboard) });
  attachPaneTerminalKeys(terminal, keyboard, host);
  return terminal;
}

/**
 * Gives a terminal Pane's key handler and starts following its keyboard
 * settings. `createPaneTerminal` calls it; exported so a test can attach the
 * same handler to an xterm it loaded itself.
 */
export function attachPaneTerminalKeys(terminal: Terminal, keyboard: PaneTerminalKeyboard, host: PaneTerminalHost): void {
  trackPaneTerminalKeyboard(terminal, keyboard);
  const composingKeys = new Set<string>();
  terminal.attachCustomKeyEventHandler(event => {
    // A key like Enter can accept a prediction and come up after composition
    // ends. Neither half should reach the program as a separate key record.
    const key = event.code || event.key;
    if (event.type === 'keydown') {
      if (event.isComposing || event.keyCode === 229) {
        composingKeys.add(key);
        // xterm uses 229 keydown to read edits like punctuation from the textarea.
        return event.keyCode === 229;
      }
      composingKeys.delete(key);
    } else if (event.type === 'keyup' && (composingKeys.delete(key) || event.keyCode === 229)) {
      return false;
    }
    if (event.isComposing) return false;
    syncOptionAsMeta(terminal, event);
    return handleTerminalKey(event, terminal, host);
  });
}
