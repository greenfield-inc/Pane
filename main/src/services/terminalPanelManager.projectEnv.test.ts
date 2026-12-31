import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPaneRuntimeForTests, setPaneRuntime, type PtyHandleLike, type PtyHostRuntime } from '../core/runtime';
import type { PtyHostSpawnOpts } from '../ptyHost/types';
import type { ToolPanel } from '../../../shared/types/panels';
import { ArchiveProcessTracker } from './archiveProcessTracker';
import { ConfigManager } from './configManager';
import { databaseService } from './database';
import { panelManager as panelManagerMock } from '../test/setup';
import { inProcessEmulatorHost } from '../test/inProcessEmulatorHost';
import { syncPaneHomeSkill } from './paneHomeSkill';
import { terminalPanelManager, TerminalPanelManager } from './terminalPanelManager';
import { ProjectEnvService } from './projectEnvVars';
import { FakeKeychain } from '../test/fakeKeychain';
import { memorySecretStore } from '../test/memorySecretStore';
import { ShellDetector } from '../utils/shellDetector';
import * as wslUtils from '../utils/wslUtils';
import { SessionManager } from './sessionManager';

class FakePtyHandle implements PtyHandleLike {
  readonly pid = 4242;
  private readonly listeners = new Set<(data: string) => void>();
  onData(listener: (data: string) => void) {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }
  emit(data: string): void {
    for (const listener of this.listeners) listener(data);
  }
  onExit() { return { dispose: () => undefined }; }
  readonly writes: string[] = [];
  async write(data: string): Promise<void> { this.writes.push(data); }
  async resize(): Promise<void> {}
  async kill(): Promise<void> {}
  async pause(): Promise<void> {}
  async resume(): Promise<void> {}
}

class FakePtyHost implements PtyHostRuntime {
  readonly handles = new Map<string, FakePtyHandle>();
  readonly spawnOptions: PtyHostSpawnOpts[] = [];

  async spawn(opts: PtyHostSpawnOpts): Promise<{ ptyId: string; pid: number }> {
    this.spawnOptions.push(opts);
    const ptyId = `pty-${this.handles.size + 1}`;
    this.handles.set(ptyId, new FakePtyHandle());
    return { ptyId, pid: 4242 };
  }

  async write(): Promise<void> {}
  async resize(): Promise<void> {}
  async kill(): Promise<void> {}
  async ack(): Promise<void> {}
  async pause(): Promise<void> {}
  async resume(): Promise<void> {}
  getHandle(ptyId: string): PtyHandleLike | undefined { return this.handles.get(ptyId); }
}

describe('terminal panels and project environment variables', () => {
  let tempDir: string;
  let ptyHost: FakePtyHost;
  let configManager: ConfigManager;
  let managers: TerminalPanelManager[];
  let curaId: number;
  let lastManager: TerminalPanelManager | undefined;
  let keychain: FakeKeychain;
  let projectEnv: ProjectEnvService;

  beforeEach(async () => {
    vi.spyOn(wslUtils, 'listWSLDistributions').mockResolvedValue(['Ubuntu']);
    // The fake PTY pid may belong to a real process here: never snapshot or reap it when a terminal closes.
    vi.spyOn(ArchiveProcessTracker.prototype, 'capture').mockResolvedValue();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-terminal-project-env-'));
    ptyHost = new FakePtyHost();
    managers = [];
    keychain = new FakeKeychain();
    const secrets = memorySecretStore(keychain);
    projectEnv = new ProjectEnvService(databaseService, () => keychain, () => secrets);
    configManager = new ConfigManager();
    vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(true);
    setPaneRuntime({
      eventSink: {
        send: () => {},
      },
      getConfigManager: () => configManager,
      getPtyHostRuntime: () => ptyHost,
      getWebviewContextMap: () => new Map(),
    });
    panelManagerMock.updatePanel.mockResolvedValue(undefined);

    const suffix = path.basename(tempDir);
    const cura = databaseService.createProject(`cura-${suffix}`, path.join(tempDir, 'cura'));
    const other = databaseService.createProject(`other-${suffix}`, path.join(tempDir, 'other'));
    curaId = cura.id;
    for (const [id, projectId] of [[`cura-pane-${suffix}`, cura.id], [`other-pane-${suffix}`, other.id]] as const) {
      databaseService.createSession({ id, name: id, initial_prompt: '', worktree_name: id, worktree_path: path.join(tempDir, id), project_id: projectId, tool_type: 'none' });
    }
    await projectEnv.save(cura.id, [
      { key: 'UIVERIFY_API_KEY', source: 'secret', project: 'cura', name: 'UIVERIFY', value: 'sk-test-secret' },
      { key: 'NODE_ENV', source: 'plain', value: 'development' },
    ]);
  });

  afterEach(async () => {
    for (const manager of managers) {
      for (const panelId of manager.getActiveTerminals()) await manager.destroyTerminal(panelId);
    }
    panelManagerMock.updatePanel.mockReset();
    panelManagerMock.getPanel.mockReset();
    resetPaneRuntimeForTests();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function panelIn(pane: 'cura' | 'other', id: string, customState: ToolPanel['state']['customState'] = {}): ToolPanel {
    return {
      id: `${id}-${path.basename(tempDir)}`,
      sessionId: `${pane}-pane-${path.basename(tempDir)}`,
      type: 'terminal',
      title: 'Terminal',
      state: { isActive: false, hasBeenViewed: true, customState },
      metadata: { createdAt: '2026-10-13T00:00:00.000Z', lastActiveAt: '2026-10-13T00:00:00.000Z', position: 0 },
    };
  }

  async function start(panel: ToolPanel, wslContext?: wslUtils.WSLContext | null, cwd = wslContext?.linuxPath ?? tempDir): Promise<PtyHostSpawnOpts> {
    const manager = new TerminalPanelManager(inProcessEmulatorHost, undefined, undefined, projectEnv);
    managers.push(manager);
    lastManager = manager;
    panelManagerMock.getPanel.mockReturnValue(panel);
    databaseService.createPanel({ id: panel.id, sessionId: panel.sessionId, type: 'terminal', title: panel.title, state: panel.state });
    await manager.initializeTerminal(panel, cwd, wslContext);
    const spawned = ptyHost.spawnOptions.at(-1);
    if (!spawned) throw new Error('no PTY was spawned');
    return spawned;
  }

  it('sets the project\'s variables in its terminal and agent panels', async () => {
    const terminal = await start(panelIn('cura', 'terminal'));
    const agent = await start(panelIn('cura', 'agent', { agentType: 'claude', initialCommand: 'claude' }));

    for (const spawned of [terminal, agent]) {
      expect(spawned.env.UIVERIFY_API_KEY).toBe('sk-test-secret');
      expect(spawned.env.NODE_ENV).toBe('development');
    }
  });

  it('starts a teammate\'s terminal without secret variables, also when no request of theirs is running', async () => {
    const panel = panelIn('cura', 'terminal');
    panel.metadata.teammate = 'bob@example.com';

    const spawned = await start(panel);

    expect(spawned.env.UIVERIFY_API_KEY).toBeUndefined();
    expect(spawned.env.NODE_ENV).toBe('development');
  });

  it('does not give another project\'s Pane the variables', async () => {
    const spawned = await start(panelIn('other', 'terminal'));

    expect(spawned.env.UIVERIFY_API_KEY).toBeUndefined();
    expect(spawned.env.NODE_ENV).toBe(process.env.NODE_ENV);
  });

  it('keeps Pane\'s own variables when a stored project variable collides with one', async () => {
    databaseService.replaceProjectEnvVars(curaId, [{ key: 'PANE_PANEL_ID', source: 'plain', value: 'spoofed' }]);
    const panel = panelIn('cura', 'terminal');

    const spawned = await start(panel);

    expect(spawned.env.PANE_PANEL_ID).toBe(panel.id);
    // Asks Agent Farm for its host-neutral session ID line (D-403).
    expect(spawned.env.AGENT_FARM_REPORT_SESSION_ID).toBe('1');
  });

  it('opens the terminal without a variable whose secret cannot be read, and says so in the pane', async () => {
    keychain.fail('Pane', 'secret:cura/UIVERIFY', 'User interaction is not allowed.');

    const panel = panelIn('cura', 'terminal');
    const spawned = await start(panel);

    expect(spawned.env.UIVERIFY_API_KEY).toBeUndefined();
    expect(spawned.env.NODE_ENV).toBe('development');
    // Shown after the shell's first prompt, once the panel's viewer is listening.
    Array.from(ptyHost.handles.values()).at(-1)?.emit('$ ');
    await vi.waitFor(() => expect(lastManager?.getTerminalSnapshot(panel.id)?.scrollbackBuffer).toContain('UIVERIFY_API_KEY'));
    const shown = lastManager?.getTerminalSnapshot(panel.id)?.scrollbackBuffer ?? '';
    expect(shown).toContain('User interaction is not allowed');
    expect(shown).not.toContain('sk-test-secret');
  });

  it('resumes an interrupted agent in its WSL worktree even with no Windows tools on PATH', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.stubEnv('SystemRoot', 'D:\\Windows');
    vi.stubEnv('PATH', '');
    const panel = panelIn('cura', 'interrupted', {
      agentType: 'claude', initialCommand: 'claude', wasInterrupted: true,
      agentSessionId: '22222222-2222-4222-8222-222222222222', hasClaudeSessionId: true,
    });
    databaseService.updateProject(curaId, { path: '/repos/cura', wsl_enabled: true, wsl_distribution: 'Ubuntu' });
    databaseService.updateSession(panel.sessionId, { status: 'interrupted', worktree_path: '/repos/cura/worktrees/fix one' });
    databaseService.createPanel(panel);
    panelManagerMock.getPanel.mockImplementation((id: string) => databaseService.getPanel(id));
    const manager = new TerminalPanelManager(inProcessEmulatorHost, undefined, undefined, projectEnv);
    managers.push(manager);
    vi.spyOn(terminalPanelManager, 'initializeTerminal').mockImplementation(manager.initializeTerminal.bind(manager));

    await new SessionManager(databaseService).resumeInterruptedSessions([panel.sessionId]);

    expect(ptyHost.spawnOptions[0]).toMatchObject({
      shell: 'D:\\Windows\\System32\\wsl.exe', cwd: undefined,
      args: ['-d', 'Ubuntu', '--exec', 'bash', '-c', expect.stringContaining("cd '/repos/cura/worktrees/fix one' &&")],
    });
  });

  it('keeps a WSL repo with no saved distribution out of the Windows shell', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    databaseService.updateProject(curaId, { path: '/repos/unconfigured', wsl_enabled: true, wsl_distribution: null });
    const panel = panelIn('cura', 'agent', { initialCommand: 'claude' });
    const context = new SessionManager(databaseService).getProjectContext(panel.sessionId);
    await expect(start(panel, context?.commandRunner.wslContext, '/repos/unconfigured/worktrees/fix')).rejects.toMatchObject({
      code: 'ERR_WSL_UNAVAILABLE', message: expect.stringContaining('no WSL distribution configured'),
    });
    expect(ptyHost.spawnOptions).toHaveLength(0);
  });

  it.each(['ETIMEDOUT', 'EIO'])('still starts the WSL agent when listing distributions fails with %s', async code => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    const error = Object.assign(new Error('listing failed'), { code });
    vi.mocked(wslUtils.listWSLDistributions).mockRejectedValue(error);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const spawned = await start(panelIn('cura', 'agent', { initialCommand: 'claude' }), {
      enabled: true, distribution: 'Ubuntu', linuxPath: '/repos/cura',
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Ubuntu'), error);
    expect(spawned.args).toEqual(['-d', 'Ubuntu', '--exec', 'bash', '-c', expect.stringContaining("cd '/repos/cura' &&")]);
  });

  describe('while the Pane skill is still being copied into WSL', () => {
    const wsl = { enabled: true, distribution: 'Ubuntu', linuxPath: '/repos/cura' };
    const claude = { agentType: 'claude' as const, initialCommand: 'claude' };
    let finishCopy: () => Promise<void>;

    beforeEach(() => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
      vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '');
      // The WSL half starts by reading its distro record; with no distro listed it never reaches WSL.
      const record = Promise.withResolvers<string>();
      const readFile = fs.promises.readFile;
      vi.spyOn(fs.promises, 'readFile').mockImplementation((file, options) =>
        String(file).endsWith('wsl-distros.json') ? record.promise : readFile(file, options));
      const sync = syncPaneHomeSkill({}, [], []);
      finishCopy = async () => { record.resolve('[]'); await sync; };
    });
    afterEach(async () => {
      vi.useRealTimers();
      await finishCopy();
    });

    it.each([
      { name: 'launched', state: claude },
      { name: 'typed by the person and resumed', state: { programResume: { argv: ['claude', '--resume', 'x'], pid: 1, time: 1, user: os.userInfo().username } } },
    ])('holds an agent $name in WSL until the copy ends', async ({ state }) => {
      const started = start(panelIn('cura', 'agent', state), wsl);
      // More tabs than Pane starts at once: a waiting agent must not hold up the others.
      for (let i = 0; i < 6; i++) await start(panelIn('cura', `shell-${i}`), wsl);
      vi.spyOn(ShellDetector, 'getDefaultShell').mockReturnValue({ path: 'cmd.exe', name: 'cmd', args: [] });
      await start(panelIn('cura', 'windows-agent', claude), null, 'C:\\repos\\cura');
      expect(ptyHost.spawnOptions).toHaveLength(7);

      await finishCopy();
      await started;
      expect(ptyHost.spawnOptions).toHaveLength(8);
    });

    it('starts the agent after 5 seconds when the copy hangs', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const started = start(panelIn('cura', 'agent', claude), wsl);
      while (vi.getTimerCount() === 0) await new Promise(resolve => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(4_999);
      expect(ptyHost.spawnOptions).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      vi.useRealTimers();
      await started;
      expect(ptyHost.spawnOptions).toHaveLength(1);
    });
  });

  it.each([
    { distribution: 'Ubuntu', launcherMissing: true, message: 'wsl.exe' },
    { distribution: '', launcherMissing: false, message: 'no WSL distribution configured' },
    { distribution: 'Debian', launcherMissing: false, message: "'Debian' is not installed" },
  ])('explains $message before starting a PTY', async ({ distribution, launcherMissing, message }) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    if (launcherMissing) {
      vi.mocked(wslUtils.listWSLDistributions).mockRejectedValue(Object.assign(new Error('spawn failed'), { code: 'ENOENT' }));
    }
    await expect(start(panelIn('cura', 'agent', { initialCommand: 'claude' }), {
      enabled: true, distribution, linuxPath: '/repos/cura',
    })).rejects.toMatchObject({
      code: 'ERR_WSL_UNAVAILABLE', message: expect.stringContaining(message), next: expect.stringContaining('wsl.exe --list'),
    });
    expect(ptyHost.spawnOptions).toHaveLength(0);
  });

  it('applies the repository permission mode on a built-in Claude launch and resume in WSL', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    databaseService.updateProject(curaId, { default_permission_mode: 'auto' });
    const panel = panelIn('cura', 'agent', { agentType: 'claude', initialCommand: 'claude --dangerously-skip-permissions' });
    await start(panel, { enabled: true, distribution: 'Ubuntu', linuxPath: '/home/u/cura' });
    const first = ptyHost.handles.get('pty-1')!;
    first.emit('$ ');
    await vi.waitFor(() => expect(first.writes.join('')).toMatch(/^claude --permission-mode auto --session-id /));
    const id = first.writes.join('').trim().split(' ').at(-1);
    await lastManager!.respawnAll();
    const second = ptyHost.handles.get('pty-2')!;
    second.emit('$ ');
    await vi.waitFor(() => expect(second.writes.join('').trim()).toBe(`claude --permission-mode auto --resume "${id}"`));
  });

  it('leaves a custom Claude command with its own settings intact under Auto', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.spyOn(configManager, 'getConfig').mockReturnValue({ defaultPermissionMode: 'auto' });
    const initialCommand = 'claude --dangerously-skip-permissions --settings mine.json';
    await start(panelIn('cura', 'custom', { initialCommand }), { enabled: true, distribution: 'Ubuntu', linuxPath: '/home/u/cura' });
    const handle = ptyHost.handles.get('pty-1')!;
    handle.emit('$ ');
    await vi.waitFor(() => expect(handle.writes.join('')).toContain(`${initialCommand} --session-id`));
  });

  it('rebuilds WSLENV from populated variables at launch and after a supervisor restart', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.stubEnv('WSLENV', 'MY_PATH/p:GIT_COMMITTER_NAME');
    vi.stubEnv('GIT_COMMITTER_NAME', undefined);
    vi.stubEnv('GIT_COMMITTER_EMAIL', '');
    const config = vi.spyOn(configManager, 'getConfig').mockReturnValue({ gitAttributionEnabled: false });
    const first = await start(panelIn('cura', 'terminal'), { enabled: true, distribution: 'Ubuntu', linuxPath: '/home/u/cura' });
    const names = first.env.WSLENV.split(':');
    expect(names).toEqual(expect.arrayContaining(['MY_PATH/p', 'PANE_PANEL_ID', 'NODE_ENV']));
    expect(names).not.toContain('GIT_COMMITTER_NAME');
    expect(names).not.toContain('GIT_COMMITTER_EMAIL');
    expect(names).not.toContain('PANE_UPDATE_RESUME_NONCE');

    config.mockReturnValue({ gitAttributionEnabled: true });
    await lastManager!.respawnAll();
    const second = ptyHost.spawnOptions[1];
    expect(second.args).toContain('Ubuntu');
    expect(second.env.WSLENV.split(':')).toEqual(expect.arrayContaining(['GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']));
    expect(second.env.GIT_COMMITTER_NAME).toBe('Pane');

    config.mockReturnValue({ gitAttributionEnabled: false });
    await lastManager!.respawnAll();
    expect(ptyHost.spawnOptions[2].env.WSLENV).not.toContain('GIT_COMMITTER_');
  });

  it('forwards the project\'s variables into a WSL shell', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');

    const spawned = await start(panelIn('cura', 'terminal'), { enabled: true, distribution: 'Ubuntu', linuxPath: '/home/u/cura' });

    expect(spawned.env.UIVERIFY_API_KEY).toBe('sk-test-secret');
    expect(spawned.env.WSLENV?.split(':')).toEqual(expect.arrayContaining(['UIVERIFY_API_KEY', 'NODE_ENV']));
  });
});
