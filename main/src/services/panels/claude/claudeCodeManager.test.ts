import { tmpdir } from 'os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigManager } from '../../configManager';
import type { SessionManager } from '../../sessionManager';

const spawn = vi.hoisted(() => vi.fn());

vi.mock('@lydell/node-pty', () => ({ spawn }));
vi.mock('../../../utils/claudeCodeTest', () => ({
  testClaudeCodeAvailability: async () => ({ available: true, version: '2.1.289' }),
  testClaudeCodeInDirectory: async () => ({ success: true }),
}));
vi.mock('../../../utils/shellPath', () => ({ findExecutableInPath: () => '/usr/local/bin/claude', getShellPath: () => '/usr/bin' }));
vi.mock('../../../utils/nodeFinder', () => ({ findNodeExecutable: async () => '/usr/local/bin/node', findCliNodeScript: () => null }));
vi.mock('../../../core/runtime', () => ({ getPtyHostRuntime: () => null }));
vi.mock('../../panelManager', () => ({ panelManager: { getPanel: () => undefined } }));

/** A PTY that records what is written to it and lets the test print Claude's lines. */
function fakePty() {
  let onData: (data: string) => void = () => undefined;
  const written: string[] = [];
  return {
    written,
    print: (line: string) => onData(`${line}\n`),
    pty: {
      pid: 4242,
      write: (data: string) => { written.push(data); },
      resize: () => undefined,
      kill: () => undefined,
      pause: () => undefined,
      resume: () => undefined,
      onData: (listener: (data: string) => void) => { onData = listener; return { dispose: () => undefined }; },
      onExit: () => ({ dispose: () => undefined }),
    },
  };
}

async function makeManager(options: { interactive: boolean; skipContinueNext?: boolean }) {
  const updateSession = vi.fn();
  // SAFETY: the manager reads only these members of its SessionManager on the paths under test.
  const sessionManager = {
    getDbSession: () => ({ skip_continue_next: options.skipContinueNext ?? false }),
    getProjectById: () => undefined,
    getClaudeSessionId: () => undefined,
    resolveProjectEnv: async () => ({ env: {}, warnings: [] }),
    addSessionError: () => undefined,
    updateSession,
  } as unknown as SessionManager;
  // SAFETY: likewise for its ConfigManager.
  const configManager = {
    getConfig: () => ({ useInteractiveMode: options.interactive }),
    getSystemPromptAppend: () => undefined,
    getUsePtyHost: () => false,
  } as unknown as ConfigManager;
  const { ClaudeCodeManager } = await import('./claudeCodeManager');
  const manager = new ClaudeCodeManager(sessionManager, undefined, configManager, null);
  // Spawn failures are also emitted as 'error', which throws with no listener.
  manager.on('error', () => undefined);
  return { manager, updateSession };
}

describe('ClaudeCodeManager', () => {
  beforeEach(() => {
    spawn.mockReset();
    // The paths under test are the macOS and Linux ones; Windows runs the CLI through Node.js by design.
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('sends the prompt once Claude is ready when an interactive session starts over after compaction', async () => {
    const claude = fakePty();
    spawn.mockReturnValue(claude.pty);
    const { manager, updateSession } = await makeManager({ interactive: true, skipContinueNext: true });

    const continued = manager.continueSession('s1', tmpdir(), 'Carry on from the summary', []);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
    // Interactive mode passes no -p: the prompt can only arrive over stdin.
    expect(JSON.stringify(spawn.mock.calls[0])).not.toContain('Carry on from the summary');
    expect(claude.written).toEqual([]);
    await vi.waitFor(() => {
      claude.print(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'c-1' }));
      expect(claude.written).toEqual(['Carry on from the summary']);
    });
    await continued;

    expect(updateSession).toHaveBeenCalledWith('s1', { skip_continue_next: false });
  });

  it('never runs /bin/sh through Node.js after a failed spawn, on that start or the next', async () => {
    spawn.mockImplementationOnce(() => { throw new Error('posix_spawnp failed: ENOENT (No such file or directory)'); });
    const { manager } = await makeManager({ interactive: false });

    await expect(manager.startSession('s1', tmpdir(), 'First try')).rejects.toMatchObject({ code: 'CLAUDE_SPAWN_FAILED' });
    expect(spawn).toHaveBeenCalledTimes(1);

    spawn.mockReturnValue(fakePty().pty);
    await manager.startSession('s2', tmpdir(), 'Second try');

    expect(spawn.mock.calls.map(([command]) => command)).toEqual(['/bin/sh', '/bin/sh']);
    expect(spawn.mock.calls[1][1]).toEqual(['-c', expect.stringMatching(/^exec .*\/usr\/local\/bin\/claude.*Second try/)]);
  });
});
