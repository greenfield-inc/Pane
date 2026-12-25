import { expect, it, vi } from 'vitest';
import type { AgentAccount, AgentAccountStatus, StoppedSession } from '../../../shared/types/agentAccounts';

// docs/ACCOUNTS.md: the notice offers only accounts that aren't used up, so a number from before a stop must not outlive it.
it('asks an account\'s tool again once a chat stops at its limit, once for chats that stop together', async () => {
  vi.resetModules();
  const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  const status = vi.fn(async (_id: string): Promise<{ success: boolean; data: AgentAccountStatus }> => ({ success: true, data: { state: 'signed-in' } }));
  let stops: StoppedSession[] = [];
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { localStorage: storage, electronAPI: { accounts: { status, stopped: async () => ({ success: true, data: stops }) } } });
  const { useAccountsStore } = await import('./accountsStore');
  const account = (slug: string): AgentAccount => ({ id: `claude/${slug}`, vendor: 'claude', name: slug, folder: '', isDefault: slug === 'main' });
  const at = (seconds: number) => new Date(Date.parse('2026-12-24T20:00:00.000Z') + seconds * 1000);
  const stop = (id: AgentAccount['id'], seconds: number): StoppedSession => ({ sessionId: 'shop', name: 'Shop launch', vendor: 'claude', account: id, at: at(seconds).toISOString(), resetsAt: at(seconds + 3600).toISOString() });
  const tick = () => new Promise(resolve => { setTimeout(resolve); });
  /** The accounts asked about once `stopped` are the Sessions that stopped, `seconds` in. */
  const askedFor = async (seconds: number, stopped: StoppedSession[]) => {
    await tick();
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
    // It reset and ran out again. The Session that never went on doesn't say when its limit resets.
    expect(await askedFor(9000, [{ ...stop('claude/main', 7), resetsAt: undefined }, stop('claude/main', 8999)])).toEqual(['claude/main']);
    // Again within minutes: the first stop's limit has reset, so the second is news.
    expect(await askedFor(9100, [{ ...stop('claude/main', 9050), resetsAt: at(9060).toISOString() }, stop('claude/main', 9099)])).toEqual(['claude/main']);
    // One that keeps stopping, as at a loop's messages: known to be used up, it isn't asked about again.
    status.mockResolvedValueOnce({ success: true, data: { state: 'signed-in', limitsAt: at(9200).toISOString(), week: { leftPercent: 0, resetsAt: at(20_000).toISOString() } } });
    expect(await askedFor(9200, [stop('claude/main', 9199)])).toEqual(['claude/main']);
    expect(await askedFor(9300, [stop('claude/main', 9299)])).toEqual([]);

    // Asked again while the first answer is on its way: the last ask is the one that counts.
    const answers: Array<(status: { state: 'signed-in'; plan: string }) => void> = [];
    status.mockImplementation(async () => ({ success: true, data: await new Promise<{ state: 'signed-in'; plan: string }>(resolve => { answers.push(resolve); }) }));
    vi.setSystemTime(at(9400));
    const asks = [useAccountsStore.getState().loadStatuses(({ id }) => id === 'claude/work')];
    vi.setSystemTime(at(9401));
    asks.push(useAccountsStore.getState().loadStatuses(({ id }) => id === 'claude/work'));
    answers[1]({ state: 'signed-in', plan: 'second' });
    answers[0]({ state: 'signed-in', plan: 'first' });
    await Promise.all(asks);
    expect(useAccountsStore.getState().statuses['claude/work']).toMatchObject({ plan: 'second' });

    // What stops while an account is asked because of a stop gets that answer, and the notice keeps the last one meanwhile.
    answers.length = 0;
    expect(await askedFor(9500, [stop('claude/work', 9499)])).toEqual(['claude/work']);
    expect(await askedFor(9502, [stop('claude/work', 9501)])).toEqual([]);
    expect(useAccountsStore.getState()).toMatchObject({ statuses: { 'claude/work': undefined }, answers: { 'claude/work': { plan: 'second' } } });
    answers[0]({ state: 'signed-in', plan: 'third' });
    await tick();
    expect(useAccountsStore.getState().answers['claude/work']).toMatchObject({ plan: 'third' });
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
