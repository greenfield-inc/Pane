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
  const at = (seconds: number) => new Date(Date.parse('2026-12-24T20:00:00.000Z') + seconds * 1000);
  const stop = (id: AgentAccount['id'], seconds: number): StoppedSession => ({ sessionId: 'shop', name: 'Shop launch', vendor: 'claude', account: id, at: at(seconds).toISOString(), resetsAt: at(seconds + 3600).toISOString() });
  /** The accounts asked about once `stopped` are the Sessions that stopped, `seconds` in. */
  const askedFor = async (seconds: number, stopped: StoppedSession[]) => {
    vi.setSystemTime(at(seconds));
    stops = stopped;
    status.mockClear();
    await useAccountsStore.getState().loadStopped();
    return status.mock.calls.map(([id]) => id);
  };
  vi.useFakeTimers({ toFake: ['Date'], now: at(0) });
  try {
    useAccountsStore.setState({ accounts: [account('main'), account('work'), account('side')] });
    await useAccountsStore.getState().loadStatuses(({ id }) => id !== 'claude/side');
    // Nothing shows what the side account has left, so nothing asks.
    expect(await askedFor(6, [stop('claude/side', 5)])).toEqual([]);
    expect(await askedFor(8, [stop('claude/main', 7), stop('claude/side', 5)])).toEqual(['claude/main']);
    expect(await askedFor(10, [stop('claude/main', 7), stop('claude/main', 9)])).toEqual([]);
    // It reset and ran out again.
    expect(await askedFor(9000, [stop('claude/main', 7), stop('claude/main', 8999)])).toEqual(['claude/main']);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
