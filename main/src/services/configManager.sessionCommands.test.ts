import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigManager } from './configManager';

describe('ConfigManager per-agent Session launch commands (#2023)', () => {
  let paneDir: string;
  let configPath: string;

  beforeEach(async () => {
    paneDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-session-commands-'));
    vi.stubEnv('PANE_DIR', paneDir);
    configPath = path.join(paneDir, 'config.json');
    vi.clearAllMocks();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(paneDir, { recursive: true, force: true });
  });

  it('reads a legacy Session command into the agent it runs, and no other agent', async () => {
    await fs.writeFile(configPath, JSON.stringify({ defaultSessionCommand: 'claude --model default' }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().defaultSessionCommands).toEqual({ claude: 'claude --model default' });
    expect(manager.getConfig().defaultSessionCommand).toBeUndefined();
    // Startup persists the migration, so the legacy key leaves the file for the agents Pane names.
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    expect(saved.defaultSessionCommands).toEqual({ claude: 'claude --model default' });
    expect(saved.defaultSessionCommand).toBeUndefined();
  });

  it('names the agent through the resume template when the command is a wrapper', async () => {
    const resume = { mode: 'claude', initialTemplate: '{command} {sessionId}', resumeTemplate: '{command} --resume {sessionId}' };
    await fs.writeFile(configPath, JSON.stringify({ defaultSessionCommand: 'agent-farm run acme/orchestrator', defaultSessionResume: resume }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().defaultSessionCommands).toEqual({ claude: 'agent-farm run acme/orchestrator' });
    expect(manager.getConfig().defaultSessionCommand).toBeUndefined();
    expect(manager.getConfig().defaultSessionResume).toEqual(resume);
  });

  it('keeps a legacy command no agent can be named for, unchanged', async () => {
    await fs.writeFile(configPath, JSON.stringify({ defaultSessionCommand: 'agent-farm run acme/orchestrator' }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().defaultSessionCommand).toBe('agent-farm run acme/orchestrator');
    expect(manager.getConfig().defaultSessionCommands).toBeUndefined();
    // No migration was persisted, so the file is untouched.
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).defaultSessionCommand).toBe('agent-farm run acme/orchestrator');
  });

  it('round-trips per-agent commands through save and reload, clearing one agent only', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    const saved = await manager.updateConfig({ defaultSessionCommands: { claude: 'claude --x', codex: 'codex --y' } });
    expect(saved.defaultSessionCommands).toEqual({ claude: 'claude --x', codex: 'codex --y' });

    await manager.updateConfig({ defaultSessionCommands: { codex: 'codex --y' } });
    expect(manager.getConfig().defaultSessionCommands).toEqual({ codex: 'codex --y' });

    const restarted = new ConfigManager();
    await restarted.initialize();
    expect(restarted.getConfig().defaultSessionCommands).toEqual({ codex: 'codex --y' });
    expect(restarted.getConfig().defaultSessionCommand).toBeUndefined();
  });

  it('reads a legacy command an update still names into the agent it runs', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    const saved = await manager.updateConfig({ defaultSessionCommand: 'codex --yolo' });
    expect(saved.defaultSessionCommands).toEqual({ codex: 'codex --yolo' });
    expect(saved.defaultSessionCommand).toBeUndefined();

    const restarted = new ConfigManager();
    await restarted.initialize();
    expect(restarted.getConfig().defaultSessionCommands).toEqual({ codex: 'codex --yolo' });
  });

  it('keeps a malformed hand-edited map from hanging the defaults over every agent', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await fs.writeFile(configPath, JSON.stringify({ defaultSessionCommand: 'claude --model default', defaultSessionCommands: 'nonsense' }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().defaultSessionCommands).toEqual({ claude: 'claude --model default' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('defaultSessionCommands: ignored a malformed value'));
    warn.mockRestore();
  });

  it('loads a non-string legacy Session command without throwing or blocking saves', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await fs.writeFile(configPath, JSON.stringify({ defaultSessionCommand: 123 }));
    const manager = new ConfigManager();
    await expect(manager.initialize()).resolves.toBeUndefined();
    expect(manager.getConfig().defaultSessionCommand).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('defaultSessionCommand: ignored a malformed value'));

    const saved = await manager.updateConfig({ defaultModel: 'opus' });
    expect(saved.defaultModel).toBe('opus');
    const onDisk = JSON.parse(await fs.readFile(configPath, 'utf8'));
    expect(onDisk.defaultSessionCommand).toBeUndefined();
    expect(onDisk.defaultModel).toBe('opus');
    warn.mockRestore();
  });

  it('clears the saved wrapper without touching the agent the resume template names', async () => {
    const resume = { mode: 'claude', initialTemplate: '{command} {sessionId}', resumeTemplate: '{command} --resume {sessionId}' };
    await fs.writeFile(configPath, JSON.stringify({ defaultSessionCommand: 'agent-farm run acme/orchestrator', defaultSessionCommands: { claude: 'claude --x' } }));
    const manager = new ConfigManager();
    await manager.initialize();
    const saved = await manager.updateConfig({ defaultSessionCommand: '', defaultSessionResume: resume });
    expect(saved.defaultSessionCommand ?? '').toBe('');
    expect(saved.defaultSessionCommands).toEqual({ claude: 'claude --x' });
  });

  it('files a legacy command under its own agent when the update explicitly clears the saved resume', async () => {
    const resume = { mode: 'claude', initialTemplate: '{command} {sessionId}', resumeTemplate: '{command} --resume {sessionId}' };
    const manager = new ConfigManager();
    await manager.initialize();
    await manager.updateConfig({ defaultSessionCommand: 'agent-farm run acme/orchestrator', defaultSessionResume: resume });
    expect(manager.getConfig().defaultSessionCommands).toEqual({ claude: 'agent-farm run acme/orchestrator' });

    const saved = await manager.updateConfig({ defaultSessionCommand: 'codex --yolo', defaultSessionResume: null });
    expect(saved.defaultSessionCommands).toEqual({ claude: 'agent-farm run acme/orchestrator', codex: 'codex --yolo' });
    expect(saved.defaultSessionResume).toBeNull();
  });
});
