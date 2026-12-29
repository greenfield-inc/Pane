import { describe, expect, it } from 'vitest';
import { claudeProjectDirName } from '../agentTranscript/claude';
import { buildPathMap, rewriteJson, mapPath, rewriteLaunchCommand, rewriteText, snapshotArguments } from './pathMap';

const map = buildPathMap({
  sourceHome: '/Users/tylerbrown',
  targetHome: '/Users/tbrownio',
  entries: [
    { from: '/Users/tylerbrown/repos/greenfield/pane', to: '/Users/tbrownio/code/pane' },
    { from: '/Users/tylerbrown/repos/greenfield/pane/worktrees/fix-login', to: '/Users/tbrownio/elsewhere/fix-login' },
    { from: '/Users/tylerbrown/.pane/', to: '/Users/tbrownio/.pane' },
  ],
});

describe('mapPath', () => {
  it('maps a worktree through its own entry, longest prefix first', () => {
    expect(mapPath(map, '/Users/tylerbrown/repos/greenfield/pane/worktrees/fix-login/src/a.ts'))
      .toBe('/Users/tbrownio/elsewhere/fix-login/src/a.ts');
  });

  it('maps a repo path, and anything else under home through the home entry', () => {
    expect(mapPath(map, '/Users/tylerbrown/repos/greenfield/pane/README.md')).toBe('/Users/tbrownio/code/pane/README.md');
    expect(mapPath(map, '/Users/tylerbrown/notes/todo.md')).toBe('/Users/tbrownio/notes/todo.md');
    expect(mapPath(map, '/Users/tylerbrown')).toBe('/Users/tbrownio');
  });

  it('matches whole path segments only', () => {
    const short = buildPathMap({ sourceHome: '/Users/tyler', targetHome: '/home/robert-b', entries: [] });
    expect(mapPath(short, '/Users/tylerbrown/repos')).toBeNull();
    expect(mapPath(short, '/Users/tyler/repos')).toBe('/home/robert-b/repos');
  });

  it('ignores trailing slashes on entries and keeps them on the path', () => {
    expect(mapPath(map, '/Users/tylerbrown/.pane/sessions/')).toBe('/Users/tbrownio/.pane/sessions/');
  });

  it('leaves paths outside every entry alone', () => {
    expect(mapPath(map, '/opt/homebrew/bin/git')).toBeNull();
  });
});

describe('rewriteText', () => {
  it('rewrites every path in text, including file:// links', () => {
    const text = 'See /Users/tylerbrown/repos/greenfield/pane/worktrees/fix-login/a.md and [link](file:///Users/tylerbrown/.pane/sessions/x/index.html).';
    expect(rewriteText(map, text)).toBe('See /Users/tbrownio/elsewhere/fix-login/a.md and [link](file:///Users/tbrownio/.pane/sessions/x/index.html).');
  });

  it('does not rewrite a longer name that only starts like an entry', () => {
    const short = buildPathMap({ sourceHome: '/Users/tyler', targetHome: '/home/robert-b', entries: [] });
    expect(rewriteText(short, '"/Users/tylerbrown/x" "/Users/tyler/x" /Users/tyler')).toBe('"/Users/tylerbrown/x" "/home/robert-b/x" /home/robert-b');
  });

  it('does not rewrite a path nested inside another path', () => {
    expect(rewriteText(map, '/Volumes/backup/Users/tylerbrown/x')).toBe('/Volumes/backup/Users/tylerbrown/x');
  });

  it('rewrites launch command arguments', () => {
    expect(rewriteText(map, "agent-farm run greenfield/implementer:opus --arg parent=/Users/tylerbrown/.pane/sessions/s/status/a.json --settings '/Users/tylerbrown/x.json'"))
      .toBe("agent-farm run greenfield/implementer:opus --arg parent=/Users/tbrownio/.pane/sessions/s/status/a.json --settings '/Users/tbrownio/x.json'");
  });

  it("rewrites Claude's project folder names", () => {
    expect(rewriteText(map, '~/.claude/projects/-Users-tylerbrown-repos-greenfield-pane-worktrees-fix-login/abc.jsonl'))
      .toBe('~/.claude/projects/-Users-tbrownio-elsewhere-fix-login/abc.jsonl');
  });

  it("rewrites a project folder name encoded the way Claude encodes it, beyond the BMP too", () => {
    const rocket = buildPathMap({ sourceHome: '/Users/tylerbrown', targetHome: '/Users/tbrownio', entries: [{ from: '/work/🚀', to: '/Users/tbrownio/work/🚀' }] });
    expect(claudeProjectDirName('/work/🚀')).toBe('-work--');
    expect(rewriteText(rocket, `~/.claude/projects/${claudeProjectDirName('/work/🚀')}/abc.jsonl`))
      .toBe(`~/.claude/projects/${claudeProjectDirName('/Users/tbrownio/work/🚀')}/abc.jsonl`);
  });

  it('rewrites JSON value by value, so a target path with a backslash or quote stays valid JSON', () => {
    const odd = buildPathMap({ sourceHome: '/a', targetHome: 'C:\\Users\\b "q"', entries: [] });
    const state = { cwd: '/a/repo', url: 'file:///a/repo/x.html', nested: [{ path: '/a/y' }], n: 2, flag: true, none: null };
    expect(rewriteJson(odd, state)).toEqual({ cwd: 'C:\\Users\\b "q"/repo', url: 'file://C:\\Users\\b "q"/repo/x.html', nested: [{ path: 'C:\\Users\\b "q"/y' }], n: 2, flag: true, none: null });
  });
});

// T-110 review F-11: a link-line tab's stored --snapshot wins over Agent Farm's record when the tab is
// restored ('{command} --resume <id>'), so a move must point it at the moved snapshot, quoted for there.
describe('rewriteLaunchCommand', () => {
  const map = buildPathMap({ sourceHome: '/Users/a', targetHome: '/Users/Jo B', entries: [{ from: '/Users/a/.pane/sessions/s', to: '/Users/Jo B/.pane/sessions/s' }] });
  it('points --snapshot at the moved snapshot as one quoted word, and rewrites the other paths as before', () => {
    expect(rewriteLaunchCommand(map, 'agent-farm run greenfield/planner --parent greenfield/orchestrator@af-1 --snapshot /Users/a/.pane/sessions/s/.agent-farm/snapshots/d1'))
      .toBe("agent-farm run greenfield/planner --parent greenfield/orchestrator@af-1 --snapshot '/Users/Jo B/.pane/sessions/s/.agent-farm/snapshots/d1'");
    expect(rewriteLaunchCommand(map, "agent-farm run x --snapshot='/Users/a/.pane/sessions/s/.agent-farm/snapshots/d1' --arg k=v"))
      .toBe("agent-farm run x --snapshot='/Users/Jo B/.pane/sessions/s/.agent-farm/snapshots/d1' --arg k=v");
  });

  it('leaves a word unquoted when the moved path needs no quoting', () => {
    const plain = buildPathMap({ sourceHome: '/Users/a', targetHome: '/home/b', entries: [{ from: '/Users/a/.pane/sessions/s', to: '/home/b/.pane/sessions/s' }] });
    expect(rewriteLaunchCommand(plain, 'agent-farm run x --snapshot "/Users/a/.pane/sessions/s/.agent-farm/snapshots/d1"')).toBe('agent-farm run x --snapshot /home/b/.pane/sessions/s/.agent-farm/snapshots/d1');
    expect(rewriteLaunchCommand(plain, 'cd /Users/a/x && FOO=/Users/a/y claude --settings $HOME/x:/Users/a/z.json; ls')).toBe('cd /home/b/x && FOO=/home/b/y claude --settings $HOME/x:/home/b/z.json; ls');
  });

  it('keeps every moved path one word for the shell, whatever this machine\'s folders are called', () => {
    expect(rewriteLaunchCommand(map, 'claude --settings /Users/a/x.json')).toBe("claude --settings '/Users/Jo B/x.json'");
    const named = (folder: string) => buildPathMap({ sourceHome: '/a', targetHome: '/home/b', entries: [{ from: '/a/worktrees/p1', to: `/home/b/worktrees/${folder}` }] });
    for (const [folder, word] of [
      ['Design & QA', "'/home/b/worktrees/Design & QA/f'"],
      ['Plan; draft', "'/home/b/worktrees/Plan; draft/f'"],
      ["Sam's notes", "'/home/b/worktrees/Sam'\\''s notes/f'"],
      ['Budget $5', "'/home/b/worktrees/Budget $5/f'"],
    ]) {
      const command = (path: string) => `cd ${path} && DIR=${path} claude --add-dir=${path} "$HOME" | tee /tmp/log`;
      for (const written of ['/a/worktrees/p1/f', "'/a/worktrees/p1/f'", '"/a/worktrees/p1/f"', '/a/worktrees/p1\\/f']) {
        expect(rewriteLaunchCommand(named(folder), command(written))).toBe(command(word));
      }
    }
  });

  it('preserves literal backslashes in double quotes and removes escaped line breaks', () => {
    expect(rewriteLaunchCommand(map, 'cat "/Users/a/Project\\notes"')).toBe("cat '/Users/Jo B/Project\\notes'");
    expect(rewriteLaunchCommand(map, 'cat "/Users/a/Pro\\\nject/\\$5"')).toBe("cat '/Users/Jo B/Project/$5'");
  });

  it('leaves a word the shell expands as it was when the moved path would need quotes', () => {
    const unsafe = buildPathMap({ sourceHome: '/a', targetHome: '/home/b', entries: [{ from: '/a/p1', to: '/home/b/Jo B' }] });
    for (const word of ['$X:/a/p1', '"$X /a/p1"', '/a/p1/*', "'/a/p1 never closed"]) {
      expect(rewriteLaunchCommand(unsafe, `claude ${word}`)).toBe(`claude ${word}`);
    }
  });
});

// Review F-6: one reader for a command's --snapshot, shared by the move's rewrite and its check, reading POSIX quoting.
describe('snapshotArguments', () => {
  it('reads the folder of each --snapshot, bare, quoted or with =, as the shell would', () => {
    const folders = (command: string) => snapshotArguments(command).map(argument => argument.folder);
    expect(folders('agent-farm run x --snapshot /s/d1')).toEqual(['/s/d1']);
    expect(folders("agent-farm run x --snapshot '/Jo B/d1' --arg k=v")).toEqual(['/Jo B/d1']);
    expect(folders('agent-farm run x --snapshot="/Jo B/d1"')).toEqual(['/Jo B/d1']);
    expect(folders("agent-farm run x --snapshot '/Users/o'\\''brien/d1'")).toEqual(["/Users/o'brien/d1"]);
    expect(folders('agent-farm run x --snapshots /s/d1 --no-snapshot')).toEqual([]);
  });

  it('gives the span it read, so the word can be replaced in place', () => {
    const command = "agent-farm run x --snapshot '/a b/d1' --arg k=v";
    const [argument] = snapshotArguments(command);
    expect(command.slice(argument.start, argument.end)).toBe("--snapshot '/a b/d1'");
  });

  it('moves a folder with an apostrophe and reads it back on a second move', () => {
    const first = buildPathMap({ sourceHome: '/Users/a', targetHome: "/Users/o'brien", entries: [{ from: '/Users/a/.pane/sessions/s', to: "/Users/o'brien/.pane/sessions/s" }] });
    const moved = rewriteLaunchCommand(first, 'agent-farm run x --snapshot /Users/a/.pane/sessions/s/.agent-farm/snapshots/d1');
    expect(snapshotArguments(moved).map(argument => argument.folder)).toEqual(["/Users/o'brien/.pane/sessions/s/.agent-farm/snapshots/d1"]);
    const second = buildPathMap({ sourceHome: "/Users/o'brien", targetHome: '/home/c', entries: [{ from: "/Users/o'brien/.pane/sessions/s", to: '/home/c/.pane/sessions/s' }] });
    expect(rewriteLaunchCommand(second, moved)).toBe('agent-farm run x --snapshot /home/c/.pane/sessions/s/.agent-farm/snapshots/d1');
  });
});
