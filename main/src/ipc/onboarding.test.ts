import type { IpcMain } from 'electron';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { expect, it, vi } from 'vitest';
import type { FirstRunAgent } from '../../../shared/types/onboarding';
import * as shellPath from '../utils/shellPath';
import { registerOnboardingHandlers } from './onboarding';
import type { AppServices } from './types';

it('offers supported agents and finds their CLIs on the terminal PATH each time onboarding opens', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'first-run-'));
  const path = vi.spyOn(shellPath, 'shellPathWhenReady').mockResolvedValue(bin);
  type Handler = () => Promise<{ success: boolean; data?: FirstRunAgent[] }>;
  const handlers = new Map<string, Handler>();
  const ipc = { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) };
  // SAFETY: find-agents takes no arguments and uses no app services.
  registerOnboardingHandlers(ipc as IpcMain, {} as AppServices);
  const find = handlers.get('onboarding:find-agents');
  try {
    vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD');
    const agents = [
      { id: 'claude', found: false },
      { id: 'codex', found: false },
      ...(process.platform === 'win32' ? [] : [{ id: 'cursor', found: true }]),
      { id: 'opencode', found: true },
      { id: 'pi', found: true },
      { id: 'agy', found: true },
    ];
    expect(await find?.()).toEqual({ success: true, data: agents.map(({ id }) => ({ id, found: false })) });
    mkdirSync(join(bin, 'claude'));
    const files = process.platform === 'win32'
      ? ['cursor-agent.cmd', 'opencode.exe', 'pi.com', 'agy.cmd']
      : ['cursor-agent', 'opencode', 'pi', 'agy'];
    for (const name of files) writeFileSync(join(bin, name), '', { mode: 0o755 });
    expect(await find?.()).toEqual({ success: true, data: agents });
  } finally {
    vi.unstubAllEnvs();
    path.mockRestore();
    rmSync(bin, { recursive: true, force: true });
  }
});
