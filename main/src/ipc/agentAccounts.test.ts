import type { IpcMain } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAccountStatus } from '../../../shared/types/agentAccounts';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { readAccountStatus, tabAccounts } from '../services/agentAccounts';
import { registerAgentAccountHandlers } from './agentAccounts';
import type { AppServices } from './types';

vi.mock('../services/agentAccounts', async importOriginal => ({ ...await importOriginal<typeof import('../services/agentAccounts')>(), readAccountStatus: vi.fn(), tabAccounts: vi.fn(() => ({ ids: {}, env: {} })) }));

describe('accounts:continue', () => {
  const continueAfterLimit = vi.fn(async (_sessionId: string, _at: string, _account: string) => undefined);
  const registry = new PaneCommandRegistry();
  const config = { agentAccounts: { 'claude/work': { name: 'work', changedAt: 1 }, 'claude/old': { name: 'old', changedAt: 1, removed: true }, 'codex/team': { name: 'team', changedAt: 1 } } };
  registerAgentAccountHandlers(
    // SAFETY: The handlers only call ipcMain.handle, and this test invokes the registry directly.
    { handle: () => undefined } as unknown as IpcMain,
    // SAFETY: Going on reads only the saved accounts and orchestrationSessionManager.continueAfterLimit.
    { configManager: { getConfig: () => config, on: () => undefined }, orchestrationSessionManager: { continueAfterLimit } } as unknown as AppServices,
    registry,
  );
  const says = (status: AgentAccountStatus) => vi.mocked(readAccountStatus).mockResolvedValue(status);
  const click = (account = 'claude/work') => [{ sessions: [{ sessionId: 'one', at: 'A' }, { sessionId: 'two', at: 'B' }], account }];

  beforeEach(() => { continueAfterLimit.mockClear(); says({ state: 'signed-in' }); });

  it('moves the Sessions of one click, and says of each what became of it', async () => {
    continueAfterLimit.mockRejectedValueOnce(new Error('It goes on already'));
    expect(await registry.invoke('accounts:continue', click())).toEqual({ success: true, data: [{ sessionId: 'one', error: 'It goes on already' }, { sessionId: 'two' }] });
    expect(continueAfterLimit.mock.calls).toEqual([['one', 'A', 'claude/work'], ['two', 'B', 'claude/work']]);
  });

  it('takes a click only from the owner: a paired device not proved to be theirs, and an agent\'s tab, move nothing', async () => {
    for (const from of [{}, { teammate: 'someone@example.com' }, { owner: 'login-off' as const }, { owner: 'own' as const, caller: { panelId: 'tab', sessionId: 'pane' } }]) {
      expect(await registry.invokeRemote('accounts:continue', click(), from)).toMatchObject({ success: false });
    }
    expect(continueAfterLimit).not.toHaveBeenCalled();
    expect(await registry.invokeRemote('accounts:continue', click(), { owner: 'own' })).toMatchObject({ success: true });
  });

  it('moves nothing to an account that was removed, is signed out or is used up too', async () => {
    expect(await registry.invoke('accounts:continue', click('claude/old'))).toMatchObject({ success: false, error: expect.stringContaining('was removed') });
    says({ state: 'signed-out' });
    expect(await registry.invoke('accounts:continue', click())).toMatchObject({ success: false, error: expect.stringContaining('isn\'t signed in') });
    says({ state: 'signed-in', limitsAt: new Date().toISOString(), week: { leftPercent: 0 } });
    expect(await registry.invoke('accounts:continue', click())).toMatchObject({ success: false, error: expect.stringContaining('is used up too') });
    expect(continueAfterLimit).not.toHaveBeenCalled();
  });

  it('gives a Session no other ChatGPT account while its own is used up, also on the way back from Claude', async () => {
    vi.mocked(tabAccounts).mockImplementation(({ orchestrationSessionId }) => ({ ids: orchestrationSessionId === 'one' ? { codex: 'codex/team' } : {}, env: {} }));
    vi.mocked(readAccountStatus).mockImplementation(async id => id === 'codex/team' ? { state: 'signed-in', limitsAt: new Date().toISOString(), week: { leftPercent: 0 } } : { state: 'signed-in' });
    expect(await registry.invoke('accounts:continue', click('codex/main'))).toEqual({ success: true, data: [{ sessionId: 'one', error: expect.stringContaining('This Session uses ChatGPT \u00b7 team, which is used up') }, { sessionId: 'two' }] });
    expect(continueAfterLimit.mock.calls).toEqual([['two', 'B', 'codex/main']]);
  });
});
