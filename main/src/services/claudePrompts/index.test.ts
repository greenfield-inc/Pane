import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFY_SETTINGS } from '../../../../shared/types/notify';
import { NotifyQueue } from '../notify/notifyQueue';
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
    setClaudePromptBridge(bridge);
  });
  afterEach(async () => {
    setClaudePromptBridge(undefined);
    await bridge.stop();
    vi.unstubAllEnvs();
  });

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

  it('refreshes release hooks when a tab restarts with its previous settings file', async () => {
    const custom = { hooks: [{ type: 'command', command: 'echo done' }] };
    const command = withClaudePromptHooks('panel-1', 'claude --session-id abc', os.tmpdir(), 'bash', {
      hooks: { PostToolUse: [custom] },
    });
    const folder = path.join(appDirectory, 'claude-prompts');
    const file = path.join(folder, readdirSync(folder)[0]);
    const readHooks = () => JSON.parse(readFileSync(file, 'utf8')).hooks;
    const stop = ({ url, headers }: { url: string; headers: Record<string, string> }) => {
      return fetch(url, { method: 'POST', headers, body: JSON.stringify({ hook_event_name: 'Stop', session_id: 'abc' }) });
    };
    const first = readHooks().Stop[0].hooks[0];
    expect((await stop(first)).status).toBe(200);
    bridge.forgetPanel('panel-1');
    withClaudePromptHooks('panel-1', command ?? '', os.tmpdir(), 'bash');
    const restarted = readHooks();
    expect(restarted.Stop).toHaveLength(1);
    expect(restarted.PostToolUse).toHaveLength(2);
    expect(restarted.PostToolUse).toContainEqual(custom);
    expect((await stop(restarted.Stop[0].hooks[0])).status).toBe(200);
    expect((await stop(first)).status).toBe(403);
  });

  it('launches without the hooks when their settings file cannot be written', () => {
    // A file where the settings folder belongs: creating the folder fails with EEXIST.
    writeFileSync(path.join(appDirectory, 'claude-prompts'), '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(withClaudePromptHooks('panel-1', 'claude', os.tmpdir(), 'bash')).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/launches without Pane's prompt hooks.*could not be written/));
    warn.mockRestore();
  });
});

