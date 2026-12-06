import { describe, expect, it } from 'vitest';
import { giveKeyBack, restoreKey, terminalTakenKeys, type TerminalTakenKeysInput } from './terminalTakenKeys';
import { buildInterceptionSets } from '../../../shared/utils/keyboardBindings';
import { defaultChordFor, KEYBOARD_SHORTCUT_CATALOG } from '../../../shared/constants/keyboardShortcuts';

function keys(input: Partial<TerminalTakenKeysInput> = {}) {
  return terminalTakenKeys({
    environment: 'win32',
    keyPlatform: 'other',
    shortcutsEnabled: true,
    searchShortcutEnabled: true,
    ...input,
  });
}

describe('terminalTakenKeys', () => {
  it('lists every key the terminal key policy gives to Pane, and no other', () => {
    for (const [keyPlatform, environment] of [['mac', 'darwin'], ['other', 'win32'], ['other', 'linux']] as const) {
      const sets = buildInterceptionSets({ keyPlatform, platform: environment });
      // The policy's sets hold a key for each of the four custom-command slots, so fill them.
      const customCommands = ['a', 'b', 'c', 'd'].map(name => ({ name, command: name }));
      const listed = new Set(keys({ keyPlatform, environment, customCommands }).taken.map(key => key.chord));
      const policy = new Set([...sets.bound, ...sets.tuiReleasable]);
      for (const [first, seconds] of sets.sequences) for (const second of seconds) policy.add(`${first} ${second}`);
      // A command this platform does not have (an agent with no Windows build) is never enabled, so its key stays the program's.
      for (const entry of KEYBOARD_SHORTCUT_CATALOG) {
        if (entry.platforms && !entry.platforms.includes(environment)) policy.delete(defaultChordFor(entry, keyPlatform) ?? '');
      }
      expect([...policy].filter(chord => !listed.has(chord))).toEqual([]);
      expect([...listed].filter(chord => !policy.has(chord))).toEqual([]);
    }
  });

  it('marks the keys Pane also takes from a full-screen program', () => {
    const { taken } = keys();
    expect(taken.find(key => key.id === 'add-tool-terminal')).toMatchObject({ inFullScreenPrograms: true, canGiveBack: true });
    expect(taken.find(key => key.id === 'open-settings')).toMatchObject({ inFullScreenPrograms: false });
  });

  it('shows the key in force: a changed key, not the default', () => {
    const { taken } = keys({ overridesRaw: { 'toggle-sidebar': 'mod+alt+b' } });
    expect(taken.find(key => key.id === 'toggle-sidebar')?.chord).toBe('mod+alt+b');
  });

  it('leaves out the terminal\'s own actions and commands whose key never leaves a terminal', () => {
    const ids = keys().taken.map(key => key.id);
    expect(ids).not.toContain('terminal-copy');
    expect(ids).not.toContain('terminal-paste');
    expect(ids).not.toContain('send-approval');
  });

  it('lists an enabled snippet, which is turned off in Shortcuts rather than given back', () => {
    const { taken } = keys({ terminalShortcuts: [{ id: 's1', label: 'Lint', key: 'l', text: 'pnpm lint', enabled: true }] });
    expect(taken.find(key => key.id === 'terminal-shortcut-s1')).toMatchObject({ chord: 'mod+alt+l', canGiveBack: false });
  });

  it('a key given back leaves the list and can be restored to its default', () => {
    const given = giveKeyBack({}, 'toggle-sidebar');
    expect(given).toEqual({ 'toggle-sidebar': null });
    const { taken, givenBack } = keys({ overridesRaw: given });
    expect(taken.map(key => key.id)).not.toContain('toggle-sidebar');
    expect(givenBack).toEqual([{ id: 'toggle-sidebar', label: 'Toggle Sidebar', defaultChord: 'mod+b', canRestore: true }]);

    expect(restoreKey(given, 'toggle-sidebar')).toEqual({});
    expect(keys({ overridesRaw: restoreKey(given, 'toggle-sidebar') }).givenBack).toEqual([]);
  });

  it('giving back and restoring keep the person\'s other changed keys', () => {
    const overrides = { 'open-settings': 'mod+alt+s', 'toggle-sidebar': null };
    expect(giveKeyBack(overrides, 'new-pane')).toEqual({ ...overrides, 'new-pane': null });
    expect(restoreKey(overrides, 'toggle-sidebar')).toEqual({ 'open-settings': 'mod+alt+s' });
  });

  it('cannot restore a key another command has taken since', () => {
    const { givenBack } = keys({ overridesRaw: { 'toggle-sidebar': null, 'open-settings': 'mod+b' } });
    expect(givenBack.find(key => key.id === 'toggle-sidebar')).toMatchObject({ canRestore: false });
  });

  it('with Pane shortcuts off, only the Search key is taken, if it was left on', () => {
    expect(keys({ shortcutsEnabled: false }).taken.map(key => key.id)).toEqual(['open-command-palette']);
    expect(keys({ shortcutsEnabled: false, searchShortcutEnabled: false }).taken).toEqual([]);
  });
});
