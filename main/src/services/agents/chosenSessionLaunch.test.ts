import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isAgentSessionId } from '../../../../shared/agents';
import {
  clearPanelSessionIdLog,
  extractExitSessionId,
  panelSessionIdLogPath,
  readLoggedSessionId,
  readLoggedSessionIdFromFile,
  readPanelLoggedSessionIdSync,
  resolveChosenSessionLaunch,
  resolveSessionFlagLaunch,
  takesSessionFlag,
  usesPanelSessionIdLog,
  withSessionIdLog,
} from './chosenSessionLaunch';

const ALLOCATED = '0b6a3f0e-8d1c-4f6e-9a57-3d2c1b0a9f8e';
const allocate = () => ALLOCATED;
const launch = (baseCommand: string, persistedSessionId?: string) =>
  resolveChosenSessionLaunch({ agent: 'pi', baseCommand, persistedSessionId, allocate, platform: 'linux' });

describe('Pi session ids', () => {
  it.each([ALLOCATED, 'a', 'my-session_1.2', '01a1c24e-73d0-7736-9703-bb8b6ac1bcf0'])('accepts %s', (id) => {
    expect(isAgentSessionId('pi', id)).toBe(true);
  });

  // Rules from pi 1.5.0's own error: "contain only alphanumeric characters, '-', '_', and '.', and start and end with an alphanumeric character".
  it.each(['', '-leading', 'trailing-', '.dot', 'has space', 'quote"d', 'semi;colon', 'new\nline', 'trailing-newline\n'])('rejects %j', (id) => {
    expect(isAgentSessionId('pi', id)).toBe(false);
  });
});

describe('resolveChosenSessionLaunch for pi', () => {
  it('allocates a session id for a fresh launch', () => {
    expect(launch('pi')).toEqual({ commandToRun: `pi --session-id ${ALLOCATED}`, sessionId: ALLOCATED });
  });

  it('reopens the saved session with the same command', () => {
    const saved = '6f1d2c3a-1111-4222-8333-444455556666';
    expect(launch('pi --thinking high', saved)).toEqual({ commandToRun: `pi --thinking high --session-id ${saved}`, sessionId: saved });
  });

  it('trims a saved id and replaces one pi would reject', () => {
    expect(launch('pi', ' saved-1\n')?.sessionId).toBe('saved-1');
    expect(launch('pi', 'ses_bad;id')?.sessionId).toBe(ALLOCATED);
  });

  it('refuses an allocated id pi would reject', () => {
    expect(() => resolveChosenSessionLaunch({ agent: 'pi', baseCommand: 'pi', allocate: () => '-bad' })).toThrow(/was not launched/);
  });

  it.each([
    'PI_OFFLINE=1 pi',
    'env PI_CODING_AGENT_DIR=/tmp/pi pi --model sonnet',
    '/opt/homebrew/bin/pi',
    'C:\\Users\\me\\AppData\\Roaming\\npm\\pi.cmd',
  ])('adds the id to the direct command %s', (command) => {
    expect(launch(command)?.commandToRun).toBe(`${command} --session-id ${ALLOCATED}`);
    expect(takesSessionFlag(command, 'pi', 'linux')).toBe(true);
  });

  it.each([
    'pi --continue',
    'pi -c',
    'pi --resume',
    'pi -r',
    'pi --session ~/.pi/agent/sessions/x.jsonl',
    'pi --fork abc',
    'pi --no-session',
    'pi -- "--do not read as flags"',
    'pi auth login anthropic',
    'pi update',
    'pi # my notes',
    'bash -lc pi',
    'pi && echo done',
    'npx pi',
    'pipx run something',
  ])('runs %s unchanged', (command) => {
    expect(launch(command)).toEqual({ commandToRun: command, sessionId: undefined });
    expect(takesSessionFlag(command, 'pi', 'linux')).toBe(false);
  });

  it('records the id a command chooses itself', () => {
    expect(launch('pi --session-id mine-1')).toEqual({ commandToRun: 'pi --session-id mine-1', sessionId: 'mine-1' });
    expect(launch('pi --session-id=mine-2')?.sessionId).toBe('mine-2');
    expect(launch('pi -- --session-id mine-3')?.sessionId).toBeUndefined();
  });

  // #1124: the id goes through agentIdWord, as a resume id does. Pi's id shape only lets through
  // ids every shell reads literally, so they stay bare; shellWord.test.ts covers quoting and refusal.
  it.each(['bash', 'zsh', 'fish', 'powershell', 'pwsh.exe', 'cmd.exe', undefined])('leaves a saved or allocated id bare for %s', (shellType) => {
    const at = (persistedSessionId?: string) =>
      resolveChosenSessionLaunch({ agent: 'pi', baseCommand: 'pi', persistedSessionId, allocate, platform: 'linux', panelId: 'panel-1', shellType });
    expect(at()?.commandToRun).toBe(`pi --session-id ${ALLOCATED}`);
    expect(at('my-session_1.2')?.commandToRun).toBe('pi --session-id my-session_1.2');
    // An id outside pi's shape is replaced before it reaches the shell, never quoted onto the line.
    expect(at('has space')?.commandToRun).toBe(`pi --session-id ${ALLOCATED}`);
    expect(at('quote"d')?.commandToRun).toBe(`pi --session-id ${ALLOCATED}`);
  });

  it('leaves agents without a Pane-chosen session to their own launch', () => {
    expect(resolveChosenSessionLaunch({ agent: 'opencode', baseCommand: 'opencode', allocate })).toBeUndefined();
    expect(resolveChosenSessionLaunch({ agent: 'agy', baseCommand: 'agy --dangerously-skip-permissions', allocate })).toBeUndefined();
  });
});

describe('Antigravity session launch and exit capture', () => {
  const agyLaunch = (baseCommand: string, persistedSessionId?: string) =>
    resolveSessionFlagLaunch({ agent: 'agy', baseCommand, persistedSessionId, allocate, platform: 'darwin' });

  it.each([
    ALLOCATED,
    '9185c7d9-2fb6-4d7c-b961-60653809aee6',
    'E99FD591-681E-4D96-9191-4B7A786D5E25',
  ])('accepts conversation UUID %s', (id) => {
    expect(isAgentSessionId('agy', id)).toBe(true);
  });

  it.each(['', 'latest', 'interactive', 'ses_123', 'not-a-uuid', '9185c7d9-2fb6-4d7c-b961-60653809aee6;ls'])('rejects %j', (id) => {
    expect(isAgentSessionId('agy', id)).toBe(false);
  });

  it('starts a fresh launch bare without allocating a synthetic UUID', () => {
    expect(agyLaunch('agy --dangerously-skip-permissions')).toEqual({
      commandToRun: 'agy --dangerously-skip-permissions',
      sessionId: undefined,
    });
    expect(agyLaunch('agy --dangerously-skip-permissions', 'not-a-uuid')).toEqual({
      commandToRun: 'agy --dangerously-skip-permissions',
      sessionId: undefined,
    });
  });

  it.each(['bash', 'powershell', 'cmd.exe'])('reopens a captured conversation UUID bare for %s', (shellType) => {
    const saved = '9185c7d9-2fb6-4d7c-b961-60653809aee6';
    expect(resolveSessionFlagLaunch({ agent: 'agy', baseCommand: 'agy', persistedSessionId: saved, allocate, platform: 'win32', shellType })?.commandToRun)
      .toBe(`agy --conversation ${saved}`);
  });

  it('reopens a captured conversation UUID on relaunch', () => {
    const saved = '9185c7d9-2fb6-4d7c-b961-60653809aee6';
    expect(agyLaunch('agy --dangerously-skip-permissions', ` ${saved}\n`)).toEqual({
      commandToRun: `agy --dangerously-skip-permissions --conversation ${saved}`,
      sessionId: saved,
    });
  });

  it.each([
    'GEMINI_API_KEY=k agy --dangerously-skip-permissions',
    '/Users/dev/.local/bin/agy --model gemini-4-neon-high',
  ])('extends direct command %s once a conversation id is known', (command) => {
    expect(agyLaunch(command, ALLOCATED)?.commandToRun).toBe(`${command} --conversation ${ALLOCATED}`);
    expect(takesSessionFlag(command, 'agy', 'darwin')).toBe(true);
  });

  it.each([
    'agy --continue',
    'agy -c',
    `agy --resume ${ALLOCATED}`,
    `agy -r ${ALLOCATED}`,
    `agy --conversation=${ALLOCATED}`,
    'agy -i "fix build"',
    'agy --prompt-interactive "fix build"',
    'agy -p "summarize"',
    'agy --print "summarize"',
    'agy --remote-agent',
    'agy acp',
    'agy models',
    'agy -- --continue',
    'agy # comment',
    'bash -lc "agy --dangerously-skip-permissions"',
  ])('runs %s unchanged', (command) => {
    expect(agyLaunch(command, '9185c7d9-2fb6-4d7c-b961-60653809aee6')?.commandToRun).toBe(command);
    expect(takesSessionFlag(command, 'agy', 'darwin')).toBe(false);
  });

  it.each([
    [`agy --conversation ${ALLOCATED}`, ALLOCATED],
    [`agy --conversation=${ALLOCATED}`, ALLOCATED],
    [`agy --resume ${ALLOCATED}`, ALLOCATED],
    [`agy -r=${ALLOCATED}`, ALLOCATED],
    ['agy --resume not-a-uuid', undefined],
  ] as const)('extracts explicit command conversation id from %s', (command, expected) => {
    expect(agyLaunch(command)?.sessionId).toBe(expected);
  });

  it('extracts the latest exit resume block at column 0 and ignores indented TUI text', () => {
    const first = '11111111-1111-4111-8111-111111111111';
    const second = 'e99fd591-681e-4d96-9191-4b7a786d5e25';
    const spoofed = '22222222-2222-4222-8222-222222222222';
    const transcript = [
      `Resume with -c (or command below):\r\nagy --conversation=${first}\r\n`,
      `Resume with -c (or command below):          \r\nagy --conversation=${second}      \r\n`,
      `  Resume with -c (or command below):\r\n  agy --conversation=${spoofed}\r\n`,
    ].join('\n');
    expect(extractExitSessionId('agy', transcript)).toBe(second);
    expect(extractExitSessionId('agy', `  Resume with -c (or command below):\n  agy --conversation=${spoofed}\n`)).toBeUndefined();
    expect(extractExitSessionId('claude', transcript)).toBeUndefined();
  });
});

describe('readLoggedSessionId', () => {
  // Lines as agy 1.5.18 writes them to ~/.gemini/antigravity-cli/log/cli-<time>.log.
  const logFor = (pid: number, ...conversationLines: string[]) => [
    `I1122 15:24:10.205943      82 server.go:2650] Starting language server process with pid ${pid}`,
    'I1122 15:24:10.206799      82 server.go:2709] Language server version: 1.5.18',
    ...conversationLines,
  ].join('\n');
  const created = (id: string) => `I1122 15:24:23.282096     979 server.go:1265] Created conversation ${id} (backend=BACKEND_TYPE_UNSPECIFIED)`;
  const forwarded = (id: string) => `I1122 15:31:02.101233     979 conversation_manager.go:142] Forwarding user message to conversation ${id}`;
  const streaming = (id: string) => `I1122 15:31:02.204512     980 conversation_manager.go:210] Streaming conversation ${id}`;
  const subagentStream = (id: string) => `I1122 15:32:10.440112    1024 server.go:1283] Starting conversation update stream for ${id}`;
  const first = '50743b39-f68c-4af7-86f5-e7aefd052f5f';
  const second = 'b99b1be7-0c4e-4d1a-9f3e-2a6c8d7e5f10';
  const third = 'c41d8a22-91b3-4e07-8a11-7b3c9d0e1f22';
  const subagent = 'eddf6250-6b1e-4892-86d2-7857dfd9c089';

  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'agy-log-'));
    const dir = path.join(home, '.gemini/antigravity-cli/log');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'cli-20261122_152410.log'), logFor(92970, created(first), subagentStream(subagent)));
    await writeFile(path.join(dir, 'cli-20261122_153000.log'), logFor(93001, created(first), streaming(second), subagentStream(subagent)));
    await writeFile(path.join(dir, 'cli-20261122_153015.log'), logFor(93005, created(first), streaming(second)));
    await writeFile(path.join(dir, 'cli-20261122_153030.log'), logFor(93003, created(first), streaming(second), forwarded(third)));
    await writeFile(
      path.join(dir, 'cli-20261122_153045.log'),
      `stderr chunk without newlineI1122 15:24:10.205943      82 server.go:2650] Starting language server process with pid 93004\npartial write${created(first)}\nanother write${forwarded(second)}\n`,
    );
    await writeFile(path.join(dir, 'cli-20261122_153100.log'), logFor(93002));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('reads the root conversation without letting subagent update streams overwrite it', async () => {
    await expect(readLoggedSessionId('agy', 92970, { home })).resolves.toBe(first);
  });

  it('reads conversations switched via /resume from conversation_manager.go lines', async () => {
    await expect(readLoggedSessionId('agy', 93005, { home })).resolves.toBe(second);
    await expect(readLoggedSessionId('agy', 93001, { home })).resolves.toBe(second);
    await expect(readLoggedSessionId('agy', 93003, { home })).resolves.toBe(third);
  });

  it('matches pid and conversation lines when concurrent Go writes omit a leading newline', async () => {
    await expect(readLoggedSessionId('agy', 93004, { home })).resolves.toBe(second);
  });

  it('reads the latest conversation from the tail when a long session grows the log past 4 MiB, or from earlier chunks when one turn logs >512 KiB', async () => {
    const dir = path.join(home, '.gemini/antigravity-cli/log');
    const filler = `${'I1122 15:25:00.000000     979 runner.go:100] tool output line\n'.repeat(80_000)}`;
    await writeFile(path.join(dir, 'cli-20261122_154000.log'), logFor(94001, created(first), filler, streaming(third)));
    await expect(readLoggedSessionId('agy', 94001, { home })).resolves.toBe(third);

    await writeFile(path.join(dir, 'cli-20261122_154100.log'), logFor(94002, created(first), filler));
    await expect(readLoggedSessionId('agy', 94002, { home })).resolves.toBe(first);
  });

  it('finds nothing before the first message, for an unknown pid, or for an agent without a log', async () => {
    await expect(readLoggedSessionId('agy', 93002, { home })).resolves.toBeUndefined();
    await expect(readLoggedSessionId('agy', 1234, { home })).resolves.toBeUndefined();
    await expect(readLoggedSessionId('claude', 92970, { home })).resolves.toBeUndefined();
  });

  it('handles missing, empty, UTF-8 boundary, cmd quoting, and unwritable folder edge cases for panel id logs', async () => {
    const appDirectory = await mkdtemp(path.join(os.tmpdir(), 'agy-app-dir-'));
    try {
      expect(usesPanelSessionIdLog('agy --dangerously-skip-permissions', 'agy', 'win32')).toBe(true);
      expect(usesPanelSessionIdLog('agy --log-file=custom.log', 'agy', 'win32')).toBe(false);
      expect(usesPanelSessionIdLog('agy -log-file custom.log', 'agy', 'win32')).toBe(false);
      expect(usesPanelSessionIdLog('agy --continue', 'agy', 'win32')).toBe(false);
      expect(usesPanelSessionIdLog('claude', 'claude', 'darwin')).toBe(false);

      // Missing and 0-byte log files return undefined cleanly.
      expect(readPanelLoggedSessionIdSync('agy', 'panel-empty', { appDirectory })).toBeUndefined();
      const logFile = panelSessionIdLogPath('panel-empty', appDirectory);
      await mkdir(path.dirname(logFile), { recursive: true });
      await writeFile(logFile, '');
      expect(readPanelLoggedSessionIdSync('agy', 'panel-empty', { appDirectory })).toBeUndefined();
      await expect(readLoggedSessionIdFromFile('agy', logFile)).resolves.toBeUndefined();

      // Multi-byte UTF-8 codepoint split across the 512 KiB tail boundary + >512 KiB file size.
      const boundaryFiller = `${'🚀'.repeat(200_000)}\n`;
      await writeFile(logFile, `${created(first)}\n${boundaryFiller}${streaming(second)}\n`);
      expect(readPanelLoggedSessionIdSync('agy', 'panel-empty', { appDirectory })).toBe(second);
      await expect(readLoggedSessionIdFromFile('agy', logFile)).resolves.toBe(second);

      // Single-turn >512 KiB log without later conversation lines, plus a conversation line split across size - 512 KiB.
      await writeFile(logFile, `${created(first)}\n${boundaryFiller}`);
      expect(readPanelLoggedSessionIdSync('agy', 'panel-empty', { appDirectory })).toBe(first);
      await expect(readLoggedSessionIdFromFile('agy', logFile)).resolves.toBe(first);

      const exactBoundaryTail = `${'x'.repeat(512 * 1024 - 24)}\n`;
      await writeFile(logFile, `${created(second)}\n${exactBoundaryTail}`);
      expect(readPanelLoggedSessionIdSync('agy', 'panel-empty', { appDirectory })).toBe(second);
      await expect(readLoggedSessionIdFromFile('agy', logFile)).resolves.toBe(second);

      // Preparing a new launch truncates the previous launch's log so shell startup never reads stale ids.
      expect(withSessionIdLog('panel-empty', 'agy', 'agy', 'bash', { appDirectory }).logFile).toBe(logFile);
      expect(readPanelLoggedSessionIdSync('agy', 'panel-empty', { appDirectory })).toBeUndefined();
      await writeFile(logFile, `${created(first)}\n`);
      clearPanelSessionIdLog('panel-empty', { appDirectory });
      expect(readPanelLoggedSessionIdSync('agy', 'panel-empty', { appDirectory })).toBeUndefined();

      // A directory where the panel's log file itself belongs falls back without --log-file.
      const dirCollisionLog = panelSessionIdLogPath('panel-dir-collision', appDirectory);
      await mkdir(dirCollisionLog, { recursive: true });
      expect(withSessionIdLog('panel-dir-collision', 'agy', 'agy', 'bash', { appDirectory })).toEqual({
        commandToRun: 'agy',
      });

      // cmd cannot safely quote `%` in a path: leaves the command unchanged.
      expect(withSessionIdLog('panel-cmd', 'agy', 'agy', 'cmd', { appDirectory: 'C:\\Users\\%bad%\\.pane' })).toEqual({
        commandToRun: 'agy',
      });

      // A regular file where `agent-id-logs` belongs falls back to launching without --log-file.
      const blockedAppDir = await mkdtemp(path.join(os.tmpdir(), 'agy-blocked-dir-'));
      try {
        await writeFile(path.join(blockedAppDir, 'agent-id-logs'), 'not a directory');
        expect(withSessionIdLog('panel-blocked', 'agy', 'agy', 'bash', { appDirectory: blockedAppDir })).toEqual({
          commandToRun: 'agy',
        });
      } finally {
        await rm(blockedAppDir, { recursive: true, force: true });
      }
    } finally {
      await rm(appDirectory, { recursive: true, force: true });
    }
  });
});
