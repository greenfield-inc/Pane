import { describe, expect, it, vi } from 'vitest';
import { createKeyChangeQueue, giveKeyBack, restoreKey, terminalTakenKeys, type TerminalTakenKeysInput } from './terminalTakenKeys';
import type { KeyboardShortcutOverrides } from '../../../shared/utils/keyboardBindings';
import { buildInterceptionSets, resolveTerminalActionBindings } from '../../../shared/utils/keyboardBindings';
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
      // The terminal's own actions (copy, paste, clear, new line) are taken by the policy too.
      for (const chord of Object.values(resolveTerminalActionBindings({}, keyPlatform))) if (chord) policy.add(chord);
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

  // #1928 review S1.
  it('lists the terminal\'s own keys, each one to give back', () => {
    const windows = new Map(keys().taken.map(key => [key.id, key]));
    expect(windows.get('terminal-paste')).toMatchObject({ chord: 'mod+v', inFullScreenPrograms: true, canGiveBack: true });
    expect(windows.get('terminal-paste-alternate')).toMatchObject({ chord: 'mod+shift+v', inFullScreenPrograms: true });
    expect(windows.get('terminal-copy')).toMatchObject({ chord: 'mod+shift+c', inFullScreenPrograms: true });
    expect(windows.get('terminal-clear')).toMatchObject({ chord: 'mod+k', inFullScreenPrograms: true });
    // The new line is taken from an agent's interface only, not from every full-screen program.
    expect(windows.get('terminal-newline')).toMatchObject({ chord: 'shift+Enter', inFullScreenPrograms: false });

    const mac = new Map(keys({ keyPlatform: 'mac', environment: 'darwin' }).taken.map(key => [key.id, key]));
    expect(mac.get('terminal-copy')?.chord).toBe('mod+c');
    // macOS has no second paste key.
    expect(mac.has('terminal-paste-alternate')).toBe(false);
  });

  it('a terminal key given back goes to the program and can be restored', () => {
    const { taken, givenBack } = keys({ overridesRaw: giveKeyBack({}, 'terminal-clear') });
    expect(taken.map(key => key.id)).not.toContain('terminal-clear');
    expect(givenBack).toContainEqual({ id: 'terminal-clear', label: 'Clear Terminal', defaultChord: 'mod+k', canRestore: true });
  });

  it('leaves out commands whose key never leaves a terminal', () => {
    expect(keys().taken.map(key => key.id)).not.toContain('send-approval');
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

  // #1928 review S3.
  it('two quick clicks both persist: the second is applied to what the first saved', async () => {
    let saved: KeyboardShortcutOverrides = { 'open-settings': 'mod+alt+s' };
    const sent: KeyboardShortcutOverrides[] = [];
    const releases: Array<() => void> = [];
    const queue = createKeyChangeQueue(() => saved, overrides => {
      sent.push(overrides);
      // The save returns later, as the round trip to the main process does.
      return new Promise<boolean>(resolve => releases.push(() => { saved = overrides; resolve(true); }));
    });

    const first = queue(giveKeyBack, 'toggle-sidebar');
    const second = queue(giveKeyBack, 'new-pane');
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases[0]();
    await first;
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases[1]();
    await second;

    expect(sent).toEqual([
      { 'open-settings': 'mod+alt+s', 'toggle-sidebar': null },
      { 'open-settings': 'mod+alt+s', 'toggle-sidebar': null, 'new-pane': null },
    ]);
  });

  it('a save that fails does not stop the next change', async () => {
    const sent: KeyboardShortcutOverrides[] = [];
    const queue = createKeyChangeQueue(() => ({}), async overrides => { sent.push(overrides); return false; });
    await queue(giveKeyBack, 'toggle-sidebar');
    await queue(giveKeyBack, 'new-pane');
    expect(sent).toEqual([{ 'toggle-sidebar': null }, { 'new-pane': null }]);
  });

  it('cannot restore a key another command has taken since', () => {
    const { givenBack } = keys({ overridesRaw: { 'toggle-sidebar': null, 'open-settings': 'mod+b' } });
    expect(givenBack.find(key => key.id === 'toggle-sidebar')).toMatchObject({ canRestore: false });
  });

  it('with Pane shortcuts off, copy and paste are still taken, and the Search key if it was left on', () => {
    const clipboardKeys = ['terminal-copy', 'terminal-paste', 'terminal-paste-alternate'];
    expect(keys({ shortcutsEnabled: false }).taken.map(key => key.id).sort()).toEqual(['open-command-palette', ...clipboardKeys].sort());
    expect(keys({ shortcutsEnabled: false, searchShortcutEnabled: false }).taken.map(key => key.id).sort()).toEqual(clipboardKeys);
  });
});
