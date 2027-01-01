import os from 'os';
import { EventEmitter } from 'events';
import type { spawn } from 'child_process';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FSWatcher, watch as nodeWatch } from 'node:fs';
import { GitFileWatcher } from '../gitFileWatcher';
import type { CommandRunner } from '../../utils/commandRunner';
import type { Logger } from '../../utils/logger';

// Typed access to the private pure logic under test (no-any policy).
interface GitFileWatcherInternals {
  isIgnoredEventPath(relPath: string, gitignoredDirs: Set<string>, isLeafDirectory?: boolean): boolean;
  getGitignoredDirs(watchPath: string): Promise<Set<string>>;
  transitionToPolling(sessionId: string, worktreePath: string, err: Error): Promise<void>;
  pollStatusSnapshot(sessionId: string): Promise<void>;
  handleWatcherFailure(sessionId: string, err: Error): void;
  handleFileChange(sessionId: string, filename: string, eventType: string): void;
  watchedSessions: Map<string, { mode: string; watcherErrorLogged: boolean; lastStatusSnapshot?: string }>;
}

function partialMock<Contract>(implementation: Partial<Contract>): Contract {
  // SAFETY: These fixtures implement every collaborator member exercised by
  // the watcher scenarios; unexpected calls fail immediately.
  return implementation as Contract;
}

function watcherInternals(watcher: GitFileWatcher): GitFileWatcherInternals {
  // SAFETY: The interface above mirrors the private pure/test seam exactly.
  return watcher as GitFileWatcherInternals;
}

function makeLogger(): Logger & { warns: string[]; errors: string[] } {
  const warns: string[] = [];
  const errors: string[] = [];
  return partialMock<Logger & { warns: string[]; errors: string[] }>({
    warns,
    errors,
    info: vi.fn(),
    verbose: vi.fn(),
    warn: (m: string) => warns.push(m),
    error: (m: string) => errors.push(m),
  });
}

function makeCommandRunner(exec: (command: string, cwd: string) => string | Promise<string>): CommandRunner {
  return partialMock<CommandRunner>({ execAsync: async (command, cwd) => ({ stdout: await exec(command, cwd), stderr: '' }), wslContext: null });
}

describe('GitFileWatcher pure logic', () => {
  let watcher: GitFileWatcher;
  let internals: GitFileWatcherInternals;
  let logger: ReturnType<typeof makeLogger>;

  beforeEach(() => {
    vi.useFakeTimers();
    logger = makeLogger();
  });

  afterEach(() => {
    watcher?.stopAll();
    vi.useRealTimers();
  });

  function build(exec: (command: string, cwd: string) => string | Promise<string> = () => ''): void {
    watcher = new GitFileWatcher(logger, makeCommandRunner(exec));
    internals = watcherInternals(watcher);
  }

  it('does not start a watcher or invoke Git for the home directory', async () => {
    const exec = vi.fn(() => '');
    build(exec);
    watcher.startWatching('home', os.homedir());
    expect(internals.watchedSessions.size).toBe(0);
    expect(exec).not.toHaveBeenCalled();
    expect(logger.warns[0]).toContain('home directory');
  });

  it('names the files that changed, together, and says when it can\'t', async () => {
    build();
    internals.watchedSessions.set('pane', { mode: 'native', watcherErrorLogged: false });
    const changes: Array<string[] | null> = [];
    watcher.on('files-changed', (_sessionId: string, paths: string[] | null) => changes.push(paths));
    internals.handleFileChange('pane', 'src\\a.ts', 'change');
    internals.handleFileChange('pane', 'src\\a.ts', 'change');
    internals.handleFileChange('pane', 'b.md', 'rename');
    expect(changes).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    internals.handleFileChange('pane', 'b.md', 'change');
    internals.handleFileChange('pane', '', 'change');
    internals.handleFileChange('pane', 'c.md', 'change');
    await vi.advanceTimersByTimeAsync(100);
    expect(changes).toEqual([['src/a.ts', 'b.md'], null]);
  });

  describe('isIgnoredEventPath', () => {
    const none = new Set<string>();

    it('drops anything under .git (narrow watcher owns those signals)', async () => {
      build();
      expect(internals.isIgnoredEventPath('.git/index.lock', none)).toBe(true);
      expect(internals.isIgnoredEventPath('.git', none)).toBe(true);
    });

    it('drops IGNORED_DIRS at any depth, including the leaf segment', async () => {
      build();
      expect(internals.isIgnoredEventPath('node_modules/pkg/index.js', none)).toBe(true);
      expect(internals.isIgnoredEventPath('apps/web/node_modules/x', none)).toBe(true);
      expect(internals.isIgnoredEventPath('node_modules', none)).toBe(true);
    });

    it('drops gitignore-derived relative prefixes, including nested ones', async () => {
      build();
      const gitignored = new Set(['worktrees', 'main/dist']);
      expect(internals.isIgnoredEventPath('worktrees/wt1/src/a.ts', gitignored)).toBe(true);
      expect(internals.isIgnoredEventPath('main/dist/index.js', gitignored)).toBe(true);
      expect(internals.isIgnoredEventPath('main/src/index.ts', gitignored)).toBe(false);
      // "worktrees" must match as a path prefix, not a substring
      expect(internals.isIgnoredEventPath('worktrees-notes.md', gitignored)).toBe(false);
    });

    it('handles win32 backslash separators', async () => {
      build();
      expect(internals.isIgnoredEventPath('node_modules\\pkg\\x.js', none)).toBe(true);
      expect(internals.isIgnoredEventPath('src\\a.ts', none)).toBe(false);
    });

    it('applies IGNORED_FILE_PATTERNS to the leaf only when it may be a file', async () => {
      build();
      expect(internals.isIgnoredEventPath('src/.DS_Store', none)).toBe(true);
      expect(internals.isIgnoredEventPath('src/backup~', none)).toBe(true);
      // a DIRECTORY named like a temp file must not be pruned when the caller
      // knows it is a directory (chokidar registration path has stats)
      expect(internals.isIgnoredEventPath('src/backup~', none, true)).toBe(false);
      expect(internals.isIgnoredEventPath('src/regular.ts', none)).toBe(false);
    });

    it('never ignores an empty path', async () => {
      build();
      expect(internals.isIgnoredEventPath('', none)).toBe(false);
    });
  });

  describe('getGitignoredDirs', () => {
    it('keeps only trailing-slash directory lines, stripped of the slash', async () => {
      build(() => 'node_modules/\nmain/dist/\nsome-ignored-file.log\nworktrees/\n');
      const dirs = await internals.getGitignoredDirs('/repo');
      expect(dirs).toEqual(new Set(['node_modules', 'main/dist', 'worktrees']));
    });

    it('returns an empty set (hardcoded list still applies) when git fails', async () => {
      build(() => {
        throw new Error('not a git repository');
      });
      expect((await internals.getGitignoredDirs('/not-a-repo')).size).toBe(0);
    });

    it('caches per watchPath and refreshes only after the TTL', async () => {
      const exec = vi.fn(() => 'worktrees/\n');
      build(exec);
      await internals.getGitignoredDirs('/repo');
      await internals.getGitignoredDirs('/repo');
      expect(exec).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
      await internals.getGitignoredDirs('/repo');
      expect(exec).toHaveBeenCalledTimes(2);
    });
  });

  describe('native recursive watcher', () => {
    const originalPlatform = process.platform;
    afterEach(() => {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    });

    /** Starts the native watcher on a made-up folder and returns what the OS would call with each changed path. */
    async function startNative(): Promise<{ change: (filename: string | null) => void; scans: ReturnType<typeof vi.spyOn> }> {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      let change = (_filename: string | null): void => { throw new Error('Watcher not started'); };
      const watchFolder = (_path: string, _options: { recursive?: boolean }, listener: (event: 'change', filename: string | null) => void): FSWatcher => {
        change = filename => listener('change', filename);
        return partialMock<FSWatcher>(Object.assign(new EventEmitter(), { close: vi.fn() }));
      };
      watcher = new GitFileWatcher(logger, makeCommandRunner((command) => {
        if (command.startsWith('git rev-parse')) throw new Error('no metadata watcher in this test');
        return command.startsWith('git ls-files') ? 'dist/\n' : '';
      }), undefined, undefined, partialMock<typeof nodeWatch>(watchFolder));
      internals = watcherInternals(watcher);
      await watcher.startWatching('pane', '/repo');
      const scans = vi.spyOn(internals, 'getGitignoredDirs');
      return { change: filename => change(filename), scans };
    }

    it('drops changes in ignored folders before looking at .gitignore', async () => {
      const { change, scans } = await startNative();
      const refresh = vi.fn();
      watcher.on('needs-refresh', refresh);

      change('node_modules\\pkg\\index.js');
      change('apps/web/node_modules/x');
      change('.git\\index.lock');
      change('node_modules');
      await vi.advanceTimersByTimeAsync(2_000);

      expect(scans).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    });

    it('still checks .gitignore for other folders, and refreshes on tracked and unnamed changes', async () => {
      const { change, scans } = await startNative();
      const refresh = vi.fn();
      watcher.on('needs-refresh', refresh);

      // An ignored folder can stop being ignored, so its events keep that list fresh.
      change('dist\\main.js');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(scans).toHaveBeenCalledTimes(1);
      expect(refresh).not.toHaveBeenCalled();

      change('src\\node_modules_notes.md');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(refresh).toHaveBeenCalledTimes(1);

      change(null);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(refresh).toHaveBeenCalledTimes(2);
    });
  });

  it.each([null, { enabled: true, distribution: 'Ubuntu', linuxPath: '/repo' }])('polls git status without the optional index lock (WSL: %j)', async (wslContext) => {
    const execAsync = vi.fn<CommandRunner['execAsync']>().mockResolvedValue({ stdout: '', stderr: '' });
    watcher = new GitFileWatcher(logger, partialMock<CommandRunner>({ execAsync, wslContext }));
    internals = watcherInternals(watcher);
    internals.watchedSessions.set('pane', { mode: 'polling', watcherErrorLogged: false });

    await internals.pollStatusSnapshot('pane');

    expect(execAsync).toHaveBeenCalledTimes(1);
    expect(execAsync.mock.calls[0][0]).toMatch(/^git status /);
    expect(execAsync.mock.calls[0][2]?.env).toEqual({ GIT_OPTIONAL_LOCKS: '0' });
  });

  describe('transitionToPolling / handleWatcherFailure', () => {
    it('discards an in-flight poll after stop and does not emit its old snapshot', async () => {
      let finish = (_snapshot: string): void => { throw new Error('Poll not started'); };
      const pending = new Promise<string>(resolve => { finish = resolve; });
      const exec = vi.fn(() => pending);
      build(exec);
      const refresh = vi.fn();
      watcher.on('needs-refresh', refresh);

      const transition = internals.transitionToPolling('s1', '/repo', new Error('EMFILE'));
      await internals.pollStatusSnapshot('s1');
      expect(exec).toHaveBeenCalledTimes(1);
      watcher.stopWatching('s1');
      finish('M old-file.txt\n');
      await transition;

      expect(refresh).not.toHaveBeenCalled();
      expect(internals.watchedSessions.size).toBe(0);
    });

    it('does not resurrect a watcher stopped during asynchronous startup', async () => {
      let finish = (_snapshot: string): void => { throw new Error('Scan not started'); };
      const pending = new Promise<string>(resolve => { finish = resolve; });
      const exec = vi.fn(() => pending);
      build(exec);

      const start = watcher.startWatching('s1', '/repo');
      watcher.stopAll();
      finish('node_modules/\n');
      await start;

      expect(exec).toHaveBeenCalledTimes(1);
      expect(internals.watchedSessions.size).toBe(0);
    });

    it('builds a complete record with no prior session, warns once, seeds the baseline, emits once', async () => {
      const exec = vi.fn((cmd: string) => (cmd.startsWith('git status') ? 'M file.txt\n' : ''));
      build(exec);
      const emits: string[] = [];
      watcher.on('needs-refresh', (sid: string) => emits.push(sid));

      await internals.transitionToPolling('s1', '/repo', new Error('EMFILE: too many open files'));

      const record = internals.watchedSessions.get('s1');
      expect(record?.mode).toBe('polling');
      expect(record?.watcherErrorLogged).toBe(true);
      // baseline seeded before the initial reconcile event — a change in the 0-5s window diffs against it
      expect(record?.lastStatusSnapshot).toBe('M file.txt\n');
      expect(logger.warns).toHaveLength(1);
      expect(emits).toEqual(['s1']); // immediate reconcile emit, no seed emit
    });

    it('polling emits only on snapshot CHANGE, never while dirty-but-unchanged', async () => {
      let status = 'M file.txt\n';
      build((cmd: string) => (cmd.startsWith('git status') ? status : ''));
      const emits: string[] = [];
      watcher.on('needs-refresh', (sid: string) => emits.push(sid));

      await internals.transitionToPolling('s1', '/repo', new Error('EMFILE'));
      expect(emits).toHaveLength(1); // the immediate degrade emit

      await vi.advanceTimersByTimeAsync(5_000); // tick with unchanged dirty status
      await vi.advanceTimersByTimeAsync(5_000);
      expect(emits).toHaveLength(1); // no spam

      status = 'M file.txt\nM other.ts\n';
      await vi.advanceTimersByTimeAsync(5_000);
      expect(emits).toHaveLength(2); // change detected
    });

    it('handleWatcherFailure swallows repeat failures once degraded', async () => {
      build((cmd: string) => (cmd.startsWith('git status') ? '' : ''));
      await internals.transitionToPolling('s1', '/repo', new Error('EMFILE'));
      internals.handleWatcherFailure('s1', new Error('EMFILE'));
      internals.handleWatcherFailure('s1', new Error('EMFILE'));
      expect(logger.warns).toHaveLength(1);
    });

    it('handleWatcherFailure no-ops for unknown sessions', async () => {
      build();
      internals.handleWatcherFailure('ghost', new Error('EMFILE'));
      expect(logger.warns).toHaveLength(0);
      expect(internals.watchedSessions.size).toBe(0);
    });
  });

  describe('WSL native watcher', () => {
    const originalPlatform = process.platform;
    type FakeStream = EventEmitter & { setEncoding: () => void };
    let child: EventEmitter & { stdout: FakeStream; stderr: FakeStream; kill: () => void };
    let spawnMock: ReturnType<typeof vi.fn<(file: string, args: string[]) => typeof child>>;

    function makeStream(): FakeStream {
      return Object.assign(new EventEmitter(), { setEncoding: () => {} });
    }

    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      child = Object.assign(new EventEmitter(), { stdout: makeStream(), stderr: makeStream(), kill: vi.fn() });
      spawnMock = vi.fn(() => child);
    });

    afterEach(() => {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    });

    function buildWsl(exec: (command: string) => string = () => ''): void {
      const runner = partialMock<CommandRunner>({
        execAsync: async (command) => ({ stdout: exec(command), stderr: '' }),
        wslContext: { enabled: true, distribution: 'Ubuntu', linuxPath: '/home/me/repo' },
      });
      // SAFETY: the fake child implements every ChildProcess member the WSL watcher touches.
      watcher = new GitFileWatcher(logger, runner, undefined, partialMock<typeof spawn>(spawnMock));
      internals = watcherInternals(watcher);
    }

    it('execs bash directly so the script and worktree path reach it verbatim', async () => {
      buildWsl();
      await watcher.startWatching('s1', '/home/me/repo');

      // `wsl.exe -- …` re-parses the command line through the distro's login
      // shell, which expands "$1" and "$(git status …)" before our bash runs:
      // the watcher then cd's nowhere and never reports a change.
      const [file, args] = spawnMock.mock.calls[0];
      expect(file).toBe('wsl.exe');
      expect(args.slice(0, 4)).toEqual(['-d', 'Ubuntu', '--exec', 'bash']);
      expect(args).not.toContain('--');
      expect(args.slice(-2)).toEqual(['pane-wsl-watch', '/home/me/repo']);
      expect(internals.watchedSessions.get('s1')?.mode).toBe('wsl');
    });

    it('reports a change printed by the in-distro watcher', async () => {
      buildWsl((command) => (command.startsWith('git ls-files --others') ? 'new.txt\n' : ''));
      const emits: string[] = [];
      watcher.on('needs-refresh', (sid: string) => emits.push(sid));
      await watcher.startWatching('s1', '/home/me/repo');

      child.stdout.emit('data', '__PANE_WSL_POLL__\n');
      await vi.advanceTimersByTimeAsync(1_500);

      expect(emits).toEqual(['s1']);
    });

    it('asks for fresh status when a change leaves the worktree clean', async () => {
      buildWsl();
      const emits: string[] = [];
      watcher.on('needs-refresh', (sid: string) => emits.push(sid));
      await watcher.startWatching('s1', '/home/me/repo');

      child.stdout.emit('data', '__PANE_WSL_POLL__\n');
      await vi.advanceTimersByTimeAsync(1_500);

      expect(emits).toEqual(['s1']);
    });

    it('reports a fetch from the git dir, as the in-distro watcher prints it, and ignores the git dir\'s other files', async () => {
      buildWsl();
      const fetched: string[] = [];
      const emits: string[] = [];
      watcher.on('fetched', (_sid: string, fetchHeadPath: string) => fetched.push(fetchHeadPath));
      watcher.on('needs-refresh', (sid: string) => emits.push(sid));
      await watcher.startWatching('s1', '/home/me/repo');

      // A main checkout prints its git dir as ./.git; a linked worktree's by its own path.
      child.stdout.emit('data', './.git/FETCH_HEAD\n/home/me/repo/.git/worktrees/b/FETCH_HEAD\n./.git/objects/zz\n./.git/packed-refs.lock\n');
      await vi.advanceTimersByTimeAsync(1_500);

      expect(fetched).toEqual([
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo\\.git\\FETCH_HEAD',
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo\\.git\\worktrees\\b\\FETCH_HEAD',
      ]);
      expect(emits).toEqual([]);
    });

    it('keeps batches and failures with the child that produced them', async () => {
      buildWsl();
      const files = vi.fn();
      const refresh = vi.fn();
      watcher.on('files-changed', files);
      watcher.on('needs-refresh', refresh);
      await watcher.startWatching('s1', '/old');
      child.stdout.emit('data', 'old.txt\n');
      await vi.advanceTimersByTimeAsync(50);
      const next = Object.assign(new EventEmitter(), { stdout: makeStream(), stderr: makeStream(), kill: vi.fn() });
      spawnMock.mockReturnValueOnce(next);
      await watcher.startWatching('s1', '/new');
      child.emit('error', new Error('late'));
      child.stdout.emit('data', 'late.txt\n');
      next.stdout.emit('data', 'new.txt\n');
      await vi.advanceTimersByTimeAsync(50);
      expect(files).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(50);
      expect(files).toHaveBeenCalledWith('s1', ['new.txt']);
      expect(refresh).not.toHaveBeenCalled();
    });

    it('invalidates files on fallback even when the status stays unchanged', async () => {
      buildWsl(() => ' M draft.txt\n');
      const files = vi.fn();
      watcher.on('files-changed', files);
      await watcher.startWatching('s1', '/home/me/repo');
      child.stdout.emit('data', 'draft.txt\n');
      await vi.advanceTimersByTimeAsync(50);
      child.emit('exit', 1, null);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(files).toHaveBeenCalledWith('s1', null);
    });

    it('refreshes during sustained WSL writes', async () => {
      buildWsl();
      const refresh = vi.fn();
      watcher.on('needs-refresh', refresh);
      await watcher.startWatching('s1', '/home/me/repo');
      for (let i = 0; i < 5; i++) {
        child.stdout.emit('data', 'busy.txt\n');
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(refresh).toHaveBeenCalledOnce();
    });

    it.each(['exit', 'error'])('degrades to git status polling on child %s', async event => {
      let status = '';
      buildWsl((command) => (command.startsWith('git status') ? status : ''));
      const emits: string[] = [];
      watcher.on('needs-refresh', (sid: string) => emits.push(sid));
      await watcher.startWatching('s1', '/home/me/repo');

      if (event === 'error') child.emit('error', new Error('spawn failed'));
      else child.emit('exit', 1, null);
      await vi.advanceTimersByTimeAsync(0);
      expect(internals.watchedSessions.get('s1')?.mode).toBe('polling');
      expect(emits).toEqual(['s1']);

      status = '?? new.txt\n';
      await vi.advanceTimersByTimeAsync(5_000);
      expect(emits).toEqual(['s1', 's1']);
    });

    it('does not degrade when the watcher was stopped on purpose', async () => {
      buildWsl();
      await watcher.startWatching('s1', '/home/me/repo');
      watcher.stopWatching('s1');
      child.emit('exit', null, 'SIGTERM');
      await vi.advanceTimersByTimeAsync(0);
      expect(internals.watchedSessions.size).toBe(0);
    });
  });
});
