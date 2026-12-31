import { describe, expect, it } from 'vitest';
import { buildInterceptionSets, resolveTerminalActionBindings } from '../../../shared/utils/keyboardBindings';
import { chordFromKeyboardEvent, type KeyboardEventLike } from '../../../shared/utils/keyboardChords';
import {
  isAltGrAtSign,
  isFineSurfaceScrollKey,
  isPageSurfaceScrollKey,
  optionActsAsMeta,
  resolveTerminalKey,
  terminalClaimsFineSurfaceScroll,
  terminalKeyPlatform,
  terminalKeyboardSettings,
  TERMINAL_OPTION_AS_META_VALUES,
  type TerminalKeyContext,
  type TerminalKeyDecision,
  type TerminalPlatform,
} from '../../../shared/terminal/terminalKeyPolicy';

const PLATFORMS: readonly TerminalPlatform[] = ['mac', 'windows', 'linux'];

/**
 * What a key position types on each layout, for the positions these tests
 * press. `us` is the reference; a missing entry types what US does.
 */
const LAYOUTS = {
  us: {},
  // ЙЦУКЕН: no key types a Latin letter.
  russian: { KeyC: 'с', KeyV: 'м', KeyK: 'л', KeyF: 'а', KeyG: 'п', KeyB: 'и', KeyW: 'ц', KeyP: 'з', KeyM: 'ь' },
  // QWERTZ: Y and Z swap; AltGr+Q types "@".
  german: { KeyY: 'z', KeyZ: 'y' },
  // Dvorak: the letter printed on the key is typed from another position.
  dvorak: { KeyI: 'c', Period: 'v', KeyV: 'k', KeyY: 'f', KeyU: 'g', KeyN: 'b', Comma: 'w', KeyR: 'p', KeyM: 'm' },
  // AZERTY: A/Q and Z/W swap, M is on the US ";" key, and the digit row types
  // punctuation and accented letters (digits need Shift).
  azerty: {
    KeyQ: 'a', KeyA: 'q', KeyW: 'z', KeyZ: 'w', Semicolon: 'm', KeyM: ',',
    Digit1: '&', Digit2: 'é', Digit3: '"', Digit4: '\'', Digit5: '(', Digit6: '-', Digit7: 'è', Digit8: '_', Digit9: 'ç', Digit0: 'à',
  },
} satisfies Record<string, Record<string, string>>;
type Layout = keyof typeof LAYOUTS;
const LAYOUT_NAMES: readonly Layout[] = ['us', 'russian', 'german', 'dvorak', 'azerty'];

const US_KEYS = new Map([['Period', '.'], ['Comma', ','], ['Backslash', '\\'], ['Semicolon', ';']]);

/** The position that types `letter` on `layout` (the key a person would press for "Ctrl+letter"). */
function positionOf(letter: string, layout: Layout): string {
  const remapped = Object.entries<string>(LAYOUTS[layout]).find(([, typed]) => typed === letter);
  if (remapped) return remapped[0];
  // Layouts with no Latin letters are pressed by position.
  return `Key${letter.toUpperCase()}`;
}

interface Mods { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean; altGraph?: boolean }

/** A key press at `code` on `layout`, with `key` as that layout types it. */
function press(code: string, mods: Mods = {}, layout: Layout = 'us', keyOverride?: string): KeyboardEventLike {
  const named = !/^(Key[A-Z]|Digit[0-9]|Period|Comma|Backslash|Semicolon)$/.test(code);
  const table: Record<string, string> = LAYOUTS[layout];
  const base = table[code] ?? US_KEYS.get(code) ?? (code.startsWith('Key') ? code.slice(3).toLowerCase() : code.slice(-1));
  const typed = named ? code : mods.shift ? base.toUpperCase() : base;
  return {
    key: keyOverride ?? typed,
    code,
    ctrlKey: Boolean(mods.ctrl),
    metaKey: Boolean(mods.meta),
    shiftKey: Boolean(mods.shift),
    altKey: Boolean(mods.alt),
    getModifierState: modifier => modifier === 'AltGraph' && Boolean(mods.altGraph),
  };
}

/** The platform's command modifier: Command on macOS, Control elsewhere. */
function mod(platform: TerminalPlatform): Mods {
  return platform === 'mac' ? { meta: true } : { ctrl: true };
}

const interception = {
  mac: buildInterceptionSets({ keyPlatform: 'mac', sessionGroupsEnabled: true }),
  other: buildInterceptionSets({ keyPlatform: 'other', sessionGroupsEnabled: true }),
};

/**
 * A context with the default keys. As the views do, the Pane claims are
 * filled from the default catalog: a bound single chord or the first step of
 * a two-step key counts as an enabled command.
 */
function context(
  event: KeyboardEventLike,
  platform: TerminalPlatform,
  overrides: Partial<Omit<TerminalKeyContext, 'pane'>> & { pane?: Partial<TerminalKeyContext['pane']> } = {},
): TerminalKeyContext {
  const keyPlatform = terminalKeyPlatform(platform);
  const chord = chordFromKeyboardEvent(event, keyPlatform);
  const sets = interception[keyPlatform];
  const { pane, ...rest } = overrides;
  return {
    platform,
    shortcutsEnabled: true,
    bindings: resolveTerminalActionBindings({}, keyPlatform),
    isTuiActive: false,
    isCliPanel: false,
    findOpen: false,
    hasSelection: false,
    ctrlCCopiesSelection: terminalKeyboardSettings(undefined, platform).ctrlCCopiesSelection,
    ...rest,
    pane: {
      commandEnabled: Boolean(chord) && (sets.bound.has(chord) || sets.sequences.has(chord) || sets.tuiReleasable.has(chord)),
      releasableFromTui: (rest.isCliPanel ? sets.agentReleasable : sets.tuiReleasable).has(chord),
      sequencePending: false,
      ...pane,
    },
  };
}

function decide(
  event: KeyboardEventLike,
  platform: TerminalPlatform,
  overrides?: Parameters<typeof context>[2],
): TerminalKeyDecision {
  return resolveTerminalKey(event, context(event, platform, overrides));
}

const PROGRAM = { owner: 'program', keepFromPane: false };
const PROGRAM_ONLY = { owner: 'program', keepFromPane: true };
const PANE = { owner: 'pane' };
const terminal = (action: string) => ({ owner: 'terminal', action });

const plainShell = { isTuiActive: false, isCliPanel: false };
const agentTui = { isTuiActive: true, isCliPanel: true };
const otherTui = { isTuiActive: true, isCliPanel: false };

describe('Session Group keys', () => {
  it.each(PLATFORMS)('%s: a shell and an agent give them up, any other full-screen program keeps them', platform => {
    const event = press('Digit6', platform === 'mac' ? { ctrl: true } : { alt: true });
    expect(decide(event, platform, plainShell)).toEqual(PANE);
    expect(decide(event, platform, agentTui)).toEqual(PANE);
    expect(decide(event, platform, otherTui)).toEqual(PROGRAM);
    // No group at that place: its command is off, so the shell gets the key.
    expect(decide(event, platform, { ...plainShell, pane: { commandEnabled: false } })).toEqual(PROGRAM);
  });
});

describe('terminal actions on every platform and layout', () => {
  const cases = PLATFORMS.flatMap(platform => LAYOUT_NAMES.map(layout => ({ platform, layout })));

  it.each(cases)('$platform / $layout: the copy key copies and never reaches the program (#381)', ({ platform, layout }) => {
    const copy = platform === 'mac' ? mod(platform) : { ctrl: true, shift: true };
    const event = press(positionOf('c', layout), copy, layout);
    for (const state of [plainShell, agentTui, otherTui]) {
      expect(decide(event, platform, state)).toEqual(terminal('copy'));
    }
    // Shortcuts off: copy still works.
    expect(decide(event, platform, { shortcutsEnabled: false })).toEqual(terminal('copy'));
  });

  it.each(cases)('$platform / $layout: Ctrl+C alone is the program\'s interrupt', ({ platform, layout }) => {
    const event = press(positionOf('c', layout), { ctrl: true }, layout);
    for (const state of [plainShell, agentTui, otherTui]) {
      expect(decide(event, platform, state)).toEqual(PROGRAM);
    }
  });

  it.each(cases)('$platform / $layout: the paste key pastes and never sends ^V (#68, #1805)', ({ platform, layout }) => {
    const event = press(positionOf('v', layout), mod(platform), layout);
    for (const state of [plainShell, agentTui, otherTui]) {
      expect(decide(event, platform, state)).toEqual(terminal('paste'));
    }
    // #1805: with Pane shortcuts off, Ctrl+V used to reach the shell as ^V.
    expect(decide(event, platform, { shortcutsEnabled: false })).toEqual(terminal('paste'));
  });

  it.each(cases)('$platform / $layout: the clear key clears, in a shell and over a full-screen program', ({ platform, layout }) => {
    const event = press(positionOf('k', layout), mod(platform), layout);
    for (const state of [plainShell, agentTui, otherTui]) {
      expect(decide(event, platform, state)).toEqual(terminal('clear'));
    }
  });

  it.each(cases)('$platform / $layout: a Pane command on a letter key is Pane\'s (#1805)', ({ platform, layout }) => {
    // Toggle Sidebar is mod+b by default.
    expect(decide(press(positionOf('b', layout), mod(platform), layout), platform)).toEqual(PANE);
  });

  it.each(cases)('$platform / $layout: find opens from a plain shell', ({ platform, layout }) => {
    expect(decide(press(positionOf('f', layout), mod(platform), layout), platform)).toEqual(PANE);
  });

  it('Windows and Linux paste with Ctrl+Shift+V too; macOS has no second key', () => {
    for (const platform of ['windows', 'linux'] as const) {
      expect(decide(press('KeyV', { ctrl: true, shift: true }), platform)).toEqual(terminal('paste'));
      expect(decide(press('KeyV', { ctrl: true, shift: true }, 'russian'), platform)).toEqual(terminal('paste'));
    }
    expect(decide(press('KeyV', { meta: true, shift: true }), 'mac')).toEqual(PROGRAM);
  });

  it('Dvorak: Ctrl+Shift+V pastes though V sits on the US "." key', () => {
    for (const platform of ['windows', 'linux'] as const) {
      expect(decide(press('Period', { ctrl: true, shift: true }, 'dvorak'), platform)).toEqual(terminal('paste'));
      expect(decide(press('Period', { ctrl: true }, 'dvorak'), platform)).toEqual(terminal('paste'));
    }
    // The US "." key with Shift on a US layout types ">", not a letter: no paste.
    expect(decide(press('Period', { ctrl: true, shift: true }, 'us', '>'), 'windows')).not.toEqual(terminal('paste'));
  });

  it('AZERTY: the digit row without Shift types characters, not Pane\'s digit keys', () => {
    // Ctrl+1..9 switch tabs and Ctrl+0 focuses the sidebar. AZERTY types
    // & é " ' ( - è _ ç à there, and all ten reach the program alike, as before.
    for (const digit of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']) {
      const event = press(`Digit${digit}`, { ctrl: true }, 'azerty');
      expect(chordFromKeyboardEvent(event, 'other')).not.toBe(`mod+${digit}`);
      expect(decide(event, 'windows')).toEqual(PROGRAM);
      expect(decide(event, 'windows', agentTui)).toEqual(PROGRAM);
    }
    // With Shift the row types the digit, and the tab keys leave a full-screen program.
    expect(decide(press('Digit1', { ctrl: true, shift: true }, 'azerty', '1'), 'windows', agentTui)).toEqual(PANE);
  });

  it('AZERTY: letters match what is printed on the key', () => {
    // Close Tab is mod+w: the W key is at the US Z position.
    expect(chordFromKeyboardEvent(press('KeyZ', { ctrl: true }, 'azerty'), 'other')).toBe('mod+w');
    expect(chordFromKeyboardEvent(press('KeyQ', { ctrl: true }, 'azerty'), 'other')).toBe('mod+a');
    // M is on the US ";" key: Ctrl+M is the program's (Enter), not Pane's "mod+;".
    expect(chordFromKeyboardEvent(press('Semicolon', { ctrl: true }, 'azerty'), 'other')).toBe('mod+m');
  });

  it('macOS Control+V and Control+K stay with the program (quoted insert, kill-line)', () => {
    for (const state of [plainShell, agentTui, otherTui]) {
      expect(decide(press('KeyV', { ctrl: true }), 'mac', state)).toEqual(PROGRAM);
      expect(decide(press('KeyK', { ctrl: true }), 'mac', state)).toEqual(PROGRAM);
    }
  });

  it('does not clear on Shift or Alt with the clear key', () => {
    expect(decide(press('KeyK', { meta: true, shift: true }), 'mac')).not.toEqual(terminal('clear'));
    expect(decide(press('KeyK', { ctrl: true, alt: true }), 'windows')).not.toEqual(terminal('clear'));
  });

  it('does not copy on Alt with the copy key', () => {
    expect(decide(press('KeyC', { meta: true, alt: true }), 'mac')).not.toEqual(terminal('copy'));
    expect(decide(press('KeyC', { ctrl: true, shift: true, alt: true }), 'linux')).not.toEqual(terminal('copy'));
  });
});

describe('rebound and unassigned terminal actions', () => {
  it('an unassigned action\'s old key goes to the program', () => {
    const bindings = resolveTerminalActionBindings({ 'terminal-paste': null, 'terminal-paste-alternate': null, 'terminal-clear': null, 'terminal-newline': null, 'terminal-copy': null }, 'other');
    expect(decide(press('KeyV', { ctrl: true }), 'windows', { bindings })).toEqual(PROGRAM);
    expect(decide(press('KeyV', { ctrl: true }), 'windows', { bindings, ...otherTui })).toEqual(PROGRAM);
    // Ctrl+K still starts Pane's two-step keys (Ctrl+K Ctrl+S); with those off it is readline's kill-line.
    expect(decide(press('KeyK', { ctrl: true }), 'windows', { bindings })).toEqual(PANE);
    expect(decide(press('KeyK', { ctrl: true }), 'windows', { bindings, pane: { commandEnabled: false } })).toEqual(PROGRAM);
    expect(decide(press('Enter', { shift: true }), 'windows', { bindings })).toEqual(PROGRAM);
    expect(decide(press('KeyC', { ctrl: true, shift: true }), 'windows', { bindings })).toEqual(PROGRAM);
  });

  it('a stored two-step key for a terminal action is ignored: the action keeps its default key', () => {
    const bindings = resolveTerminalActionBindings({ 'terminal-paste': 'mod+k mod+p' }, 'other');
    expect(bindings['terminal-paste']).toBe('mod+v');
    expect(decide(press('KeyV', { ctrl: true }), 'windows', { bindings })).toEqual(terminal('paste'));
  });

  it('a rebound action answers to its new key only', () => {
    const bindings = resolveTerminalActionBindings({ 'terminal-clear': 'mod+shift+k', 'terminal-newline': 'alt+Enter' }, 'other');
    expect(decide(press('KeyK', { ctrl: true, shift: true }), 'linux', { bindings, pane: { commandEnabled: false } })).toEqual(terminal('clear'));
    expect(decide(press('KeyK', { ctrl: true }), 'linux', { bindings })).not.toEqual(terminal('clear'));
    expect(decide(press('Enter', { alt: true }), 'linux', { bindings })).toEqual(terminal('newline'));
    expect(decide(press('Enter', { shift: true }), 'linux', { bindings })).toEqual(PROGRAM);
  });
});

describe('Pane keyboard shortcuts switched off', () => {
  it.each(PLATFORMS)('%s: every key but copy and paste goes to the program', (platform) => {
    const off = { shortcutsEnabled: false, pane: { commandEnabled: false } };
    expect(decide(press('KeyW', mod(platform)), platform, { ...off, ...agentTui })).toEqual(PROGRAM);
    expect(decide(press('KeyK', mod(platform)), platform, off)).toEqual(PROGRAM);
    expect(decide(press('KeyF', mod(platform)), platform, off)).toEqual(PROGRAM);
    expect(decide(press('KeyF', mod(platform)), platform, { ...off, ...agentTui })).toEqual(PROGRAM);
    expect(decide(press('Enter', { shift: true }), platform, off)).toEqual(PROGRAM);
  });

  it('the Search key still reaches Pane when it was left on', () => {
    expect(decide(press('KeyP', { ctrl: true, shift: true }), 'windows', { shortcutsEnabled: false, pane: { commandEnabled: true } })).toEqual(PANE);
  });
});

describe('Shift+Enter (#91, #331, #334)', () => {
  it.each(PLATFORMS)('%s: a new line in a plain shell and in an agent, full-screen or not', (platform) => {
    const event = press('Enter', { shift: true });
    expect(decide(event, platform, plainShell)).toEqual(terminal('newline'));
    expect(decide(event, platform, { isTuiActive: false, isCliPanel: true })).toEqual(terminal('newline'));
    // #331: an agent's interface is full-screen; the new line must still be reachable.
    expect(decide(event, platform, agentTui)).toEqual(terminal('newline'));
  });

  it('other full-screen programs receive Shift+Enter itself', () => {
    expect(decide(press('Enter', { shift: true }), 'linux', otherTui)).toEqual(PROGRAM);
  });

  it('leaves Ctrl+Shift+Enter alone', () => {
    expect(decide(press('Enter', { shift: true, ctrl: true }), 'windows', agentTui)).toEqual(PROGRAM);
  });
});

describe('full-screen programs (#367)', () => {
  it('Ctrl+C reaches the program', () => {
    expect(decide(press('KeyC', { ctrl: true }), 'windows', agentTui)).toEqual(PROGRAM);
  });

  it.each([
    ['focus groups', press('ArrowRight', { ctrl: true, alt: true })],
    ['switch Panes', press('Tab', { ctrl: true })],
    ['switch tabs', press('Digit1', { ctrl: true, shift: true }, 'us', '!')],
    ['add tools', press('Digit1', { ctrl: true, alt: true })],
    ['split', press('Backslash', { ctrl: true })],
    ['focus the sidebar', press('Digit0', { ctrl: true })],
    ['cycle regions', press('F6')],
    ['minimize', press('KeyM', { ctrl: true, shift: true })],
    ['switch machines', press('KeyO', { ctrl: true, alt: true })],
    ['cycle tabs', press('PageDown', { ctrl: true })],
    ['toggle the right panel', press('KeyB', { ctrl: true, alt: true })],
  ])('the keys flagged to leave a full-screen program reach Pane: %s', (_label, event) => {
    expect(decide(event, 'windows', agentTui)).toEqual(PANE);
  });

  it('the minimize key leaves a full-screen program on a Russian layout too', () => {
    expect(decide(press('KeyM', { ctrl: true, shift: true }, 'russian'), 'windows', agentTui)).toEqual(PANE);
  });

  // #167, #755: these belong to the shell and to full-screen programs.
  it.each(['a', 'b', 'd', 'e', 'k', 'w', 'q'])('macOS Control+%s stays with a full-screen program', (letter) => {
    expect(decide(press(`Key${letter.toUpperCase()}`, { ctrl: true }), 'mac', agentTui)).toEqual(PROGRAM);
  });

  it.each(['a', 'd', 'w', 'p', 'n', 'b', 'f'])('Windows Ctrl+%s stays with a full-screen program', (letter) => {
    expect(decide(press(`Key${letter.toUpperCase()}`, { ctrl: true }), 'windows', agentTui)).toEqual(PROGRAM);
  });

  it('a Pane command that is bound but not flagged stays with the program', () => {
    // Toggle Sidebar (mod+b) does not leave a full-screen program.
    expect(decide(press('KeyB', { ctrl: true }), 'linux', otherTui)).toEqual(PROGRAM);
  });

  it('macOS needs Command, not Control, for Pane keys', () => {
    expect(decide(press('ArrowRight', { ctrl: true, alt: true }), 'mac', agentTui)).toEqual(PROGRAM);
    expect(decide(press('ArrowRight', { meta: true, alt: true }), 'mac', agentTui)).toEqual(PANE);
  });

  it('does not take navigation-like chords with an extra modifier', () => {
    expect(decide(press('ArrowRight', { ctrl: true, alt: true, shift: true }), 'windows', agentTui)).toEqual(PROGRAM);
  });
});

describe('plain shells (#368, #755, #1279)', () => {
  it('a key bound to an enabled Pane command is Pane\'s', () => {
    expect(decide(press('KeyW', { ctrl: true }), 'windows', { pane: { commandEnabled: true } })).toEqual(PANE);
    expect(decide(press('Digit1', { meta: true }), 'mac')).toEqual(PANE);
  });

  it('a key whose command is unbound or disabled is the program\'s', () => {
    // #368, #755: Ctrl+W deletes a word, Ctrl+A/D/Q are readline's, once Pane does not claim them.
    for (const letter of ['W', 'A', 'D', 'Q']) {
      expect(decide(press(`Key${letter}`, { ctrl: true }), 'windows', { pane: { commandEnabled: false } })).toEqual(PROGRAM);
    }
  });

  it('macOS Control+letter is never a Pane key', () => {
    for (const letter of ['A', 'B', 'D', 'E', 'W']) {
      expect(decide(press(`Key${letter}`, { ctrl: true }), 'mac')).toEqual(PROGRAM);
    }
  });

  it('macOS Control+Backslash is SIGQUIT and is kept from Pane; Command+Backslash splits', () => {
    expect(decide(press('Backslash', { ctrl: true }), 'mac')).toEqual(PROGRAM_ONLY);
    expect(decide(press('Backslash', { ctrl: true }), 'mac', agentTui)).toEqual(PROGRAM_ONLY);
    expect(decide(press('Backslash', { meta: true }), 'mac', agentTui)).toEqual(PANE);
  });

  it('plain typing goes to the program', () => {
    for (const layout of LAYOUT_NAMES) {
      expect(decide(press('KeyC', {}, layout), 'windows')).toEqual(PROGRAM);
      expect(decide(press('KeyC', { shift: true }, layout), 'mac')).toEqual(PROGRAM);
    }
  });

  it('a bare right Alt is dropped; a letter typed with it is not', () => {
    expect(decide(press('AltRight', { alt: true }, 'us', 'Alt'), 'windows')).toEqual({ owner: 'nobody' });
    expect(decide(press('KeyP', { alt: true }), 'windows')).toEqual(PROGRAM);
  });
});

describe('two-step keys (D-250)', () => {
  it('while one waits, the second step is Pane\'s and the clear key does not clear', () => {
    const waiting = { pane: { sequencePending: true, commandEnabled: true } };
    expect(decide(press('KeyM', { meta: true }), 'mac', { ...agentTui, ...waiting })).toEqual(PANE);
    expect(decide(press('KeyK', { meta: true }), 'mac', waiting)).toEqual(PANE);
    expect(decide(press('KeyM', { meta: true }), 'mac', { ...agentTui, pane: { commandEnabled: false } })).toEqual(PROGRAM);
  });

  it('a waiting key that completes nothing goes to the program', () => {
    expect(decide(press('KeyX', { ctrl: true }), 'windows', { pane: { sequencePending: true, commandEnabled: false } })).toEqual(PROGRAM);
  });
});

describe('AltGr (#37)', () => {
  it('a German AltGr+Q "@" is typing, in a shell and a full-screen program', () => {
    const event = press('KeyQ', { ctrl: true, alt: true, altGraph: true }, 'german', '@');
    expect(isAltGrAtSign(event)).toBe(true);
    expect(decide(event, 'windows')).toEqual(PROGRAM);
    expect(decide(event, 'windows', agentTui)).toEqual(PROGRAM);
  });

  it('AltGr with a digit is typing, not Add Terminal (Ctrl+Alt+1)', () => {
    const reported = press('Digit1', { ctrl: true, alt: true, altGraph: true });
    expect(decide(reported, 'windows', agentTui)).toEqual(PROGRAM);
    // Some systems report no AltGraph state: the typed character differs from the digit.
    const unreported = press('Digit2', { ctrl: true, alt: true }, 'german', '@');
    expect(decide(unreported, 'windows', agentTui)).toEqual(PROGRAM);
    expect(decide(unreported, 'windows', { pane: { sequencePending: true, commandEnabled: true } })).toEqual(PROGRAM);
    // In a plain shell too: Ctrl+Alt+2 is Show Files, and AltGr+2 must not open it.
    expect(decide(unreported, 'windows', plainShell)).toEqual(PROGRAM);
  });

  it('an "@" typed without AltGr is not flagged', () => {
    expect(isAltGrAtSign(press('Digit2', { shift: true }, 'us', '@'))).toBe(false);
  });
});

describe('scroll keys', () => {
  const shifted = (name: string) => press(name, { shift: true });

  it('recognizes only unmodified Shift+Arrow and Shift+Page', () => {
    expect(isFineSurfaceScrollKey(shifted('ArrowUp'))).toBe(true);
    expect(isPageSurfaceScrollKey(shifted('PageDown'))).toBe(true);
    expect(isFineSurfaceScrollKey(press('ArrowUp', { shift: true, ctrl: true }))).toBe(false);
  });

  it('a full-screen program that is not an agent keeps Shift+Arrow', () => {
    expect(terminalClaimsFineSurfaceScroll(shifted('ArrowDown'), otherTui)).toBe(true);
    expect(terminalClaimsFineSurfaceScroll(shifted('ArrowDown'), agentTui)).toBe(false);
    expect(terminalClaimsFineSurfaceScroll(shifted('ArrowDown'), plainShell)).toBe(false);
    expect(terminalClaimsFineSurfaceScroll(shifted('PageUp'), otherTui)).toBe(false);
    expect(decide(shifted('ArrowDown'), 'linux', otherTui)).toEqual(PROGRAM_ONLY);
  });

  it('elsewhere Pane scrolls while its scroll command is enabled, else the program gets the key', () => {
    expect(decide(shifted('ArrowUp'), 'mac', { ...agentTui, pane: { commandEnabled: true } })).toEqual(PANE);
    expect(decide(shifted('PageUp'), 'windows', { ...otherTui, pane: { commandEnabled: true } })).toEqual(PANE);
    expect(decide(shifted('ArrowUp'), 'windows', { pane: { commandEnabled: false } })).toEqual(PROGRAM);
  });
});

describe('find keys (D-9)', () => {
  const cmd = (code: string, shift = false) => press(code, { meta: true, shift });
  const ctrl = (code: string, shift = false) => press(code, { ctrl: true, shift });

  it.each([
    ['Cmd+F', cmd('KeyF')],
    ['Cmd+G', cmd('KeyG')],
    ['Shift+Cmd+G', cmd('KeyG', true)],
  ])('macOS %s opens Pane find in a shell and over a full-screen program', (_label, event) => {
    expect(decide(event, 'mac', plainShell)).toEqual(PANE);
    expect(decide(event, 'mac', otherTui)).toEqual(PANE);
    expect(decide(event, 'mac', agentTui)).toEqual(PANE);
  });

  it('macOS Control+F and Control+G stay with the terminal (readline, vim, less)', () => {
    expect(decide(ctrl('KeyF'), 'mac', plainShell)).toEqual(PROGRAM);
    expect(decide(ctrl('KeyF'), 'mac', otherTui)).toEqual(PROGRAM);
    expect(decide(ctrl('KeyG'), 'mac', { findOpen: true })).toEqual(PROGRAM);
  });

  it.each(['windows', 'linux'] as const)('%s: a full-screen program gets Ctrl+F first', (platform) => {
    expect(decide(ctrl('KeyF'), platform, plainShell)).toEqual(PANE);
    expect(decide(ctrl('KeyF'), platform, otherTui)).toEqual(PROGRAM);
    expect(decide(ctrl('KeyF'), platform, agentTui)).toEqual(PROGRAM);
  });

  it.each(['windows', 'linux'] as const)('%s: Ctrl+G moves through matches only while the find bar is open', (platform) => {
    expect(decide(ctrl('KeyG'), platform, plainShell)).toEqual(PROGRAM);
    expect(decide(ctrl('KeyG'), platform, { findOpen: true })).toEqual(PANE);
    expect(decide(ctrl('KeyG', true), platform, { findOpen: true })).toEqual(PANE);
    expect(decide(ctrl('KeyG'), platform, { ...otherTui, findOpen: true })).toEqual(PROGRAM);
  });

  it('find on a Russian layout follows the same rules', () => {
    expect(decide(press('KeyF', { ctrl: true }, 'russian'), 'windows', plainShell)).toEqual(PANE);
    expect(decide(press('KeyF', { ctrl: true }, 'russian'), 'windows', otherTui)).toEqual(PROGRAM);
    expect(decide(press('KeyG', { ctrl: true }, 'russian'), 'linux', plainShell)).toEqual(PROGRAM);
  });

  it('Shift+Cmd+F and Alt combinations are not find keys', () => {
    expect(decide(cmd('KeyF', true), 'mac', { pane: { commandEnabled: false } })).toEqual(PROGRAM);
    expect(decide(press('KeyF', { ctrl: true, alt: true }), 'windows', { pane: { commandEnabled: false } })).toEqual(PROGRAM);
  });
});

describe('keyboard settings by platform', () => {
  it('uses the defaults when nothing is saved', () => {
    for (const platform of PLATFORMS) {
      const defaults = { kittyKeyboard: true, optionAsMeta: 'off', ctrlCCopiesSelection: platform === 'windows' };
      expect(terminalKeyboardSettings(undefined, platform)).toEqual(defaults);
      expect(terminalKeyboardSettings({}, platform)).toEqual(defaults);
    }
  });

  it.each(TERMINAL_OPTION_AS_META_VALUES)('Option as Meta "%s" applies on macOS only', (terminalOptionAsMeta) => {
    expect(terminalKeyboardSettings({ terminalOptionAsMeta }, 'mac').optionAsMeta).toBe(terminalOptionAsMeta);
    expect(terminalKeyboardSettings({ terminalOptionAsMeta }, 'windows').optionAsMeta).toBe('off');
    expect(terminalKeyboardSettings({ terminalOptionAsMeta }, 'linux').optionAsMeta).toBe('off');
  });

  it('the kitty keyboard setting applies everywhere', () => {
    for (const platform of PLATFORMS) {
      expect(terminalKeyboardSettings({ kittyKeyboardEnabled: false }, platform).kittyKeyboard).toBe(false);
    }
  });

  it.each([
    ['off', false, false, false, false],
    ['both', true, true, true, true],
    ['left', false, true, false, true],
    ['right', false, false, true, true],
  ] as const)('"%s": no Option key %s, left %s, right %s, both %s', (setting, none, left, right, both) => {
    expect(optionActsAsMeta(setting, { left: false, right: false })).toBe(none);
    expect(optionActsAsMeta(setting, { left: true, right: false })).toBe(left);
    expect(optionActsAsMeta(setting, { left: false, right: true })).toBe(right);
    expect(optionActsAsMeta(setting, { left: true, right: true })).toBe(both);
  });
});

describe('Ctrl+C with text selected', () => {
  const COPY_AND_CLEAR = { owner: 'terminal', action: 'copy', clearSelection: true };
  const selected = { hasSelection: true };

  it.each(['us', 'russian', 'german'] as const)('Windows, %s layout: copies and clears the selection', (layout) => {
    expect(decide(press('KeyC', { ctrl: true }, layout), 'windows', selected)).toEqual(COPY_AND_CLEAR);
  });

  it('Windows, Dvorak: the key that types "c" copies, not the key at the C position', () => {
    expect(decide(press('KeyI', { ctrl: true }, 'dvorak'), 'windows', selected)).toEqual(COPY_AND_CLEAR);
    // On Dvorak the C position types "j".
    expect(decide(press('KeyC', { ctrl: true }, 'dvorak', 'j'), 'windows', selected)).toEqual(PROGRAM);
  });

  it('Windows: with nothing selected Ctrl+C interrupts', () => {
    expect(decide(press('KeyC', { ctrl: true }), 'windows')).toEqual(PROGRAM);
  });

  it('Windows: applies in a full-screen program, an agent tab, and with Pane shortcuts off', () => {
    expect(decide(press('KeyC', { ctrl: true }), 'windows', { ...selected, isTuiActive: true })).toEqual(COPY_AND_CLEAR);
    expect(decide(press('KeyC', { ctrl: true }), 'windows', { ...selected, isTuiActive: true, isCliPanel: true })).toEqual(COPY_AND_CLEAR);
    expect(decide(press('KeyC', { ctrl: true }), 'windows', { ...selected, shortcutsEnabled: false })).toEqual(COPY_AND_CLEAR);
  });

  it('Windows: the setting turned off makes Ctrl+C always interrupt', () => {
    expect(decide(press('KeyC', { ctrl: true }), 'windows', { ...selected, ctrlCCopiesSelection: false })).toEqual(PROGRAM);
  });

  it('Windows: only bare Ctrl+C; Ctrl+Alt+C and Ctrl+Shift+C keep their own meaning', () => {
    expect(decide(press('KeyC', { ctrl: true, alt: true }), 'windows', { ...selected, pane: { commandEnabled: false } })).toEqual(PROGRAM);
    expect(decide(press('KeyC', { ctrl: true, shift: true }), 'windows', selected)).toEqual({ owner: 'terminal', action: 'copy' });
  });

  it('Linux: Ctrl+C interrupts with a selection, and Ctrl+Shift+C copies', () => {
    expect(decide(press('KeyC', { ctrl: true }), 'linux', selected)).toEqual(PROGRAM);
    expect(decide(press('KeyC', { ctrl: true }), 'linux', { ...selected, ctrlCCopiesSelection: true })).toEqual(PROGRAM);
    expect(decide(press('KeyC', { ctrl: true, shift: true }), 'linux', selected)).toEqual({ owner: 'terminal', action: 'copy' });
  });

  it('macOS: Control+C interrupts with a selection, and Command+C copies', () => {
    expect(decide(press('KeyC', { ctrl: true }), 'mac', selected)).toEqual(PROGRAM);
    expect(decide(press('KeyC', { meta: true }), 'mac', selected)).toEqual({ owner: 'terminal', action: 'copy' });
  });

  it.each(PLATFORMS)('%s: the setting is in force on Windows only', (platform) => {
    expect(terminalKeyboardSettings({}, platform).ctrlCCopiesSelection).toBe(platform === 'windows');
    expect(terminalKeyboardSettings({ terminalCtrlCCopiesSelection: true }, platform).ctrlCCopiesSelection).toBe(platform === 'windows');
    expect(terminalKeyboardSettings({ terminalCtrlCCopiesSelection: false }, platform).ctrlCCopiesSelection).toBe(false);
  });
});
