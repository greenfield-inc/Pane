/**
 * The keys Pane takes from a focused terminal, for Settings › Terminal.
 *
 * In a terminal a key reaches the program unless an enabled Pane command is
 * bound to it (shared/terminal/terminalKeyPolicy.ts). This lists those
 * commands and their keys. Giving a key back unassigns its command, so the
 * program receives the key; restoring it removes that override, which
 * returns the command to its default key.
 */
import { getCatalogEntry } from '../../../shared/constants/keyboardShortcuts';
import {
  normalizeKeyboardShortcutOverrides,
  type KeyboardShortcutOverrides,
} from '../../../shared/utils/keyboardBindings';
import { buildShortcutMap, type ShortcutMapInput } from './shortcutMap';

interface TerminalTakenKey {
  /** The command's id, or a snippet's row id. */
  id: string;
  label: string;
  chord: string;
  /** Pane takes it from a full-screen program (vim, an agent's interface) too. */
  inFullScreenPrograms: boolean;
  /** False for a terminal snippet, which is turned off in Settings › Shortcuts instead. */
  canGiveBack: boolean;
}

interface TerminalGivenBackKey {
  id: string;
  label: string;
  /** The key the command returns to when restored. */
  defaultChord: string;
  /** False when another command now uses that key: it is restored with a new key in Settings › Shortcuts. */
  canRestore: boolean;
}

interface TerminalTakenKeys {
  taken: TerminalTakenKey[];
  givenBack: TerminalGivenBackKey[];
}

export interface TerminalTakenKeysInput extends ShortcutMapInput {
  /** Settings › Shortcuts › Enable Pane keyboard shortcuts. */
  shortcutsEnabled: boolean;
  /** With shortcuts off, the Search key may stay on. */
  searchShortcutEnabled: boolean;
}

const SEARCH_COMMAND_ID = 'open-command-palette';

/** Whether a catalog command's key leaves the terminal for Pane at all. */
function leavesTerminal(id: string): { plainShell: boolean; fullScreen: boolean } | null {
  const entry = getCatalogEntry(id);
  if (!entry || (!entry.releaseFromTerminal && !entry.releaseInTui)) return null;
  return { plainShell: entry.releaseFromTerminal, fullScreen: entry.releaseInTui };
}

export function terminalTakenKeys(input: TerminalTakenKeysInput): TerminalTakenKeys {
  const { overrides } = normalizeKeyboardShortcutOverrides(input.overridesRaw);
  const taken: TerminalTakenKey[] = [];
  const givenBack: TerminalGivenBackKey[] = [];

  for (const row of buildShortcutMap(input).rows) {
    if (row.availability !== 'available') continue;
    const active = input.shortcutsEnabled || (input.searchShortcutEnabled && row.id === SEARCH_COMMAND_ID);
    if (row.origin === 'snippet') {
      if (active && row.effectiveChord) {
        taken.push({ id: row.id, label: row.label, chord: row.effectiveChord, inFullScreenPrograms: false, canGiveBack: false });
      }
      continue;
    }
    const leaves = leavesTerminal(row.id);
    if (!leaves) continue;
    if (row.effectiveChord) {
      if (active) {
        taken.push({ id: row.id, label: row.label, chord: row.effectiveChord, inFullScreenPrograms: leaves.fullScreen, canGiveBack: true });
      }
    } else if (row.state === 'unassigned' && row.defaultChord) {
      const restored = buildShortcutMap({ ...input, overridesRaw: restoreKey(overrides, row.id) });
      const conflicts = restored.rows.find(candidate => candidate.id === row.id)?.conflicts ?? [];
      givenBack.push({ id: row.id, label: row.label, defaultChord: row.defaultChord, canRestore: conflicts.length === 0 });
    }
  }
  return { taken, givenBack };
}

/** The overrides with `id` unassigned: the terminal's program receives its key. */
export function giveKeyBack(overrides: KeyboardShortcutOverrides, id: string): KeyboardShortcutOverrides {
  return { ...overrides, [id]: null };
}

/** The overrides with `id` back on its default key. */
export function restoreKey(overrides: KeyboardShortcutOverrides, id: string): KeyboardShortcutOverrides {
  return Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== id));
}
