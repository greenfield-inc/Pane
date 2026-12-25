import { expect, it, vi } from 'vitest';
import type { AgentAccount, StoppedSession } from '../../../shared/types/agentAccounts';

// docs/ACCOUNTS.md: the notice offers only accounts that aren't used up, so a number from before a stop must not outlive it.
it('asks an account\'s tool again once a chat stops at its limit, once for chats that stop together', async () => {
  vi.resetModules();
  const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  const status = vi.fn(async (_id: string) => ({ success: true, data: { state: 'signed-in' } }));
  let stops: StoppedSession[] = [];
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { localStorage: storage, electronAPI: { accounts: { status, stopped: async () => ({ success: true, data: stops }) } } });
  const { useAccountsStore } = await import('./accountsStore');
  const account = (slug: string): AgentAccount => ({ id: `claude/${slug}`, vendor: 'claude', name: slug, folder: '', isDefault: slug === 'main' });
  const stop = (id: AgentAccount['id'], seconds: number): StoppedSession => ({ sessionId: 'shop', name: 'Shop launch', vendor: 'claude', account: id, at: new Date(Date.now() + seconds * 1000).toISOString() });
  useAccountsStore.setState({ accounts: [account('main'), account('work'), account('side')] });
  await useAccountsStore.getState().loadStatuses(({ id }) => id !== 'claude/side');
  status.mockClear();

  // Asked a moment ago for a chat that stopped with this one; and an account nothing shows isn't asked for this.
  stops = [stop('claude/main', 5), stop('claude/side', 90)];
  await useAccountsStore.getState().loadStopped();
  expect(status).not.toHaveBeenCalled();

  stops = [stop('claude/main', 90), stop('claude/main', 91)];
  await useAccountsStore.getState().loadStopped();
  expect(status.mock.calls).toEqual([['claude/main']]);
  vi.unstubAllGlobals();
});
