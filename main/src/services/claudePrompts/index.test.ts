import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFY_SETTINGS } from '../../../../shared/types/notify';
import { NotifyQueue } from '../notify/notifyQueue';
import { claudeCheckBacks } from './claudeCheckBacks';
import { ClaudePromptBridge } from './claudePromptBridge';
import { CONVERSATION_HOOK, setClaudePromptBridge, withClaudePromptHooks } from '.';

describe('withClaudePromptHooks', () => {
  let appDirectory: string;
  let bridge: ClaudePromptBridge;

  beforeEach(async () => {
    appDirectory = mkdtempSync(path.join(os.tmpdir(), 'pane-claude-prompts-'));
    vi.stubEnv('PANE_DIR', appDirectory);
    const queue = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [] });
    bridge = new ClaudePromptBridge({ queue, tab: () => undefined, enabled: () => true, hookTimeoutSeconds: 600 });
    await bridge.start();
    await claudeCheckBacks.start();
    setClaudePromptBridge(bridge);
  });
  afterEach(async () => {
    setClaudePromptBridge(undefined);
    await bridge.stop();
    claudeCheckBacks.stop();
    vi.unstubAllEnvs();
  });

  function launchFile(): string {
    const folder = path.join(appDirectory, 'claude-prompts');
    return path.join(folder, readdirSync(folder)[0]);
  }

  it("writes Pane's hooks to the one --settings file the launch names", () => {
    const command = withClaudePromptHooks('panel-1', 'claude', os.tmpdir(), 'bash');

    const folder = path.join(appDirectory, 'claude-prompts');
    const [name] = readdirSync(folder);
    const file = path.join(folder, name);
    expect(command).toContain(path.basename(file));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toHaveProperty('hooks.PermissionRequest');
  });

  it('adds the conversation hook with Notify off, and only once when the command already names the file (D-269)', () => {
    setClaudePromptBridge(undefined);
    const command = withClaudePromptHooks('panel-1', 'claude', os.tmpdir(), 'bash');
    const folder = path.join(appDirectory, 'claude-prompts');
    const file = path.join(folder, readdirSync(folder)[0]);
    const written = JSON.parse(readFileSync(file, 'utf8'));
    expect(written).not.toHaveProperty('hooks.PermissionRequest');
    expect(written.hooks.SessionStart).toEqual(JSON.parse(JSON.stringify(CONVERSATION_HOOK)).hooks.SessionStart);
    expect(written.hooks.SessionStart[0].hooks[0].command).toContain('panels conversation --hook');

    // A restart resolves the same command again: the file keeps one hook, not two.
    withClaudePromptHooks('panel-1', command ?? '', os.tmpdir(), 'bash');
    expect(JSON.parse(readFileSync(file, 'utf8')).hooks.SessionStart).toHaveLength(1);
  });

  it('mints a fresh hook token when a restarted command reuses its settings file', async () => {
    const command = withClaudePromptHooks('panel-1', 'claude', os.tmpdir(), 'bash')!;
    const file = path.join(appDirectory, 'claude-prompts', readdirSync(path.join(appDirectory, 'claude-prompts'))[0]);
    const first = JSON.parse(readFileSync(file, 'utf8')).hooks.Stop[0].hooks[0];
    bridge.forgetPanel('panel-1');

    withClaudePromptHooks('panel-1', command, os.tmpdir(), 'bash');

    const settings = JSON.parse(readFileSync(file, 'utf8'));
    const restarted = settings.hooks.Stop[0].hooks[0];
    expect(restarted.headers['X-Pane-Hook-Token']).not.toBe(first.headers['X-Pane-Hook-Token']);
    for (const event of ['PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SessionEnd']) {
      const hooks = settings.hooks[event].flatMap((group: { hooks: Array<{ url: string }> }) => group.hooks);
      expect(hooks.filter(hook => /\/claude\/(prompt|release)$/.test(hook.url)), event).toHaveLength(1);
    }
    const response = await fetch(restarted.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...restarted.headers },
      body: JSON.stringify({ hook_event_name: 'Stop', session_id: 's-1' }),
    });
    expect(response.status).toBe(200);
  });

  it('renews both prompt and check-back tokens on restart without duplicating Pane hooks', async () => {
    const command = withClaudePromptHooks('panel-1', 'claude', os.tmpdir(), 'bash')!;
    const file = launchFile();
    const first = JSON.parse(readFileSync(file, 'utf8'));
    const firstPrompt = first.hooks.Stop[0].hooks[0];
    const firstCheckBack = first.hooks.PostToolUse.find((group: { matcher?: string }) => group.matcher === 'ScheduleWakeup').hooks[0];

    bridge.forgetPanel('panel-1');
    claudeCheckBacks.forgetPanel('panel-1');
    withClaudePromptHooks('panel-1', command, os.tmpdir(), 'bash');

    const settings = JSON.parse(readFileSync(file, 'utf8'));
    const prompt = settings.hooks.Stop[0].hooks[0];
    const checkBackGroups = settings.hooks.PostToolUse.filter((group: { matcher?: string }) => group.matcher === 'ScheduleWakeup');
    expect(checkBackGroups).toHaveLength(1);
    const checkBack = checkBackGroups[0].hooks[0];
    expect(prompt.headers['X-Pane-Hook-Token']).not.toBe(firstPrompt.headers['X-Pane-Hook-Token']);
    expect(checkBack.headers['X-Pane-Hook-Token']).not.toBe(firstCheckBack.headers['X-Pane-Hook-Token']);
    for (const event of ['PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SessionEnd']) {
      const urls = settings.hooks[event].flatMap((group: { hooks: Array<{ url: string }> }) => group.hooks.map(hook => hook.url));
      expect(urls.filter((url: string) => /\/claude\/(prompt|release)$/.test(url)), event).toHaveLength(1);
      expect(urls.filter((url: string) => url.endsWith('/check-back')), event).toHaveLength(event === 'PostToolUse' || event === 'SessionEnd' ? 1 : 0);
    }

    const promptResponse = await fetch(prompt.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...prompt.headers },
      body: JSON.stringify({ hook_event_name: 'Stop', session_id: 's-1' }),
    });
    const checkBackResponse = await fetch(checkBack.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...checkBack.headers },
      body: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'ScheduleWakeup', tool_input: { delaySeconds: 60 } }),
    });
    expect(promptResponse.status).toBe(200);
    expect(checkBackResponse.status).toBe(200);
  });

  it('keeps a user loopback HTTP hook on a Pane route path that has no Pane token', () => {
    const userHook = { type: 'http', url: 'http://127.0.0.1:9999/claude/release', timeout: 3 };
    const userSettings = path.join(appDirectory, 'user-settings.json');
    writeFileSync(userSettings, JSON.stringify({ hooks: { Stop: [{ hooks: [userHook] }] } }));

    withClaudePromptHooks('panel-1', `claude --settings=${userSettings.replace(/\\/g, '/')}`, os.tmpdir(), 'bash');

    const settings = JSON.parse(readFileSync(launchFile(), 'utf8'));
    const stopHooks = settings.hooks.Stop.flatMap((group: { hooks: Array<typeof userHook> }) => group.hooks);
    expect(stopHooks).toContainEqual(userHook);
  });

  it('removes stale Pane hooks when a hook service is unavailable on reuse', () => {
    const command = withClaudePromptHooks('panel-1', 'claude', os.tmpdir(), 'bash')!;
    const file = launchFile();
    expect(readFileSync(file, 'utf8')).toContain('/check-back');

    bridge.forgetPanel('panel-1');
    claudeCheckBacks.forgetPanel('panel-1');
    setClaudePromptBridge(undefined);
    claudeCheckBacks.stop();

    expect(withClaudePromptHooks('panel-1', command, os.tmpdir(), 'bash')).toBe(command);

    const settings = JSON.parse(readFileSync(file, 'utf8'));
    const written = JSON.stringify(settings);
    expect(written).not.toContain('/claude/prompt');
    expect(written).not.toContain('/claude/release');
    expect(written).not.toContain('/check-back');
    expect(settings.hooks.SessionStart[0].hooks[0].command).toContain('panels conversation --hook');
  });

  it('does not fail when a reused settings file is missing and only stale hooks would be removed', () => {
    const command = withClaudePromptHooks('panel-1', 'claude', os.tmpdir(), 'bash')!;
    const file = launchFile();
    rmSync(file);
    bridge.forgetPanel('panel-1');
    claudeCheckBacks.forgetPanel('panel-1');
    setClaudePromptBridge(undefined);
    claudeCheckBacks.stop();

    expect(withClaudePromptHooks('panel-1', command, os.tmpdir(), 'bash')).toBe(command);
    expect(existsSync(file)).toBe(false);
  });

  it('revokes newly minted hook tokens when the command settings cannot be merged', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(withClaudePromptHooks('panel-1', 'agent-farm run claude', os.tmpdir(), 'bash')).toBeUndefined();
    expect(bridge.hasToken('panel-1')).toBe(false);
    expect(claudeCheckBacks.hasToken('panel-1')).toBe(false);
    warn.mockRestore();
  });

  it('launches without the hooks when their settings file cannot be written', () => {
    // A file where the settings folder belongs: creating the folder fails with EEXIST.
    writeFileSync(path.join(appDirectory, 'claude-prompts'), '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(withClaudePromptHooks('panel-1', 'claude', os.tmpdir(), 'bash')).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/launches without Pane's prompt hooks.*could not be written/));
    expect(bridge.hasToken('panel-1')).toBe(false);
    expect(claudeCheckBacks.hasToken('panel-1')).toBe(false);
    warn.mockRestore();
  });
});

