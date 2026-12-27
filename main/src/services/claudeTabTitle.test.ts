import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import { setPaneRuntime, type PaneRuntime } from '../core/runtime';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { registerPanelHandlers } from '../ipc/panels';
import type { AppServices } from '../ipc/types';
import { syncClaudeTabTitle } from './claudeTabTitle';
import { databaseService } from './database';
import { panelManager } from './panelManager';
import { TerminalStateEmulator } from './terminalStateEmulator';

function partial<T>(value: Partial<T>): T {
  // SAFETY: The fixtures implement the services used by panel creation and rename.
  return value as T;
}

describe('Claude terminal tab titles', () => {
  let sessionId: string;
  const send = vi.fn();
  const tab = (title = 'Claude Code') => panelManager.createPanel({ sessionId, type: 'terminal', title, activate: false });
  const sync = (id: string, title: string) => syncClaudeTabTitle(panelManager, id, title);

  beforeEach(() => {
    setPaneRuntime(partial<PaneRuntime>({ eventSink: { send } }));
    sessionId = randomUUID();
    databaseService.createSession({
      id: sessionId, name: sessionId, initial_prompt: '', worktree_name: sessionId,
      worktree_path: '/repo', project_id: null, tool_type: 'none',
    });
  });

  it('follows OSC 0 and 2 across reloads and broadcasts only changes to the name', async () => {
    const { id } = await tab();
    const emulator = new TerminalStateEmulator(80, 24);
    const write = async (bytes: string) => {
      emulator.write(bytes);
      await emulator.waitForIdle();
      await sync(id, emulator.getOscTitle());
    };
    try {
      await write('\x1b]0;◐ Fix login\x07');
      expect(panelManager.getPanelsForSession(sessionId)[0].title).toBe('Fix login');
      send.mockClear();
      await write('\x1b]2;◑ Fix login\x07');
      await write('\x1b]2;✳ Fix login\x07');
      await write('\x1b]0;✳ Claude Code\x07');
      expect(send).not.toHaveBeenCalled();
      await write('\x1b]2;✳ Review auth\x1b\\');
      expect(send).toHaveBeenCalledWith('panel:updated', expect.objectContaining({ id, title: 'Review auth' }));
      expect(databaseService.getPanel(id)?.title).toBe('Review auth');
    } finally {
      emulator.dispose();
    }
  });

  it('keeps the default for empty, generic and shell titles', async () => {
    const { id } = await tab();
    for (const title of ['', '✳  \t', '⠋ Claude Code', '✳ claude  code ', 'pwsh - C:\\repo']) await sync(id, title);
    expect(databaseService.getPanel(id)?.title).toBe('Claude Code');
  });

  it('removes control characters and limits the name to 80 Unicode characters', async () => {
    const { id } = await tab();
    await sync(id, '⠹  Fix\n\tlogin\u0000\u009b\u202e now  ');
    expect(databaseService.getPanel(id)?.title).toBe('Fix login now');
    await sync(id, '✳ ' + 'a'.repeat(79) + '🚀 extra');
    expect(databaseService.getPanel(id)?.title).toBe('a'.repeat(79) + '🚀');
  });

  it('leaves named worker tabs alone', async () => {
    const { id } = await tab('Review-1');
    await sync(id, '✳ Fix login');
    expect(databaseService.getPanel(id)?.title).toBe('Review-1');
  });

  it.each(['Reviewer', 'Claude Code', 'Fix login'])('keeps a rename to %s through a racing update and a stale save', async title => {
    const { id } = await tab();
    await sync(id, '✳ Fix login');
    const metadata = { ...panelManager.getPanel(id)!.metadata };
    await Promise.all([panelManager.updatePanel(id, { title }), sync(id, '✳ Next task')]);
    await panelManager.updatePanel(id, { metadata });
    panelManager.getPanelsForSession(sessionId);
    await sync(id, '✳ Another task');
    expect(databaseService.getPanel(id)?.title).toBe(title);
  });

  it('keeps a saved command named exactly like the preset', async () => {
    const registry = new PaneCommandRegistry();
    const command = { name: 'Claude Code', command: 'claude --verbose' };
    registerPanelHandlers(partial<IpcMain>({ handle: vi.fn() }), partial<AppServices>({
      configManager: partial<AppServices['configManager']>({ getConfig: () => partial({ customCommands: [command] }) }),
    }), registry);
    await registry.invoke('panels:create', [{
      sessionId, type: 'terminal', title: command.name, initialState: { customState: { initialCommand: command.command } },
    }]);
    const [panel] = panelManager.getPanelsForSession(sessionId);
    await sync(panel.id, '✳ Fix login');
    expect(databaseService.getPanel(panel.id)?.title).toBe('Claude Code');
  });
});
