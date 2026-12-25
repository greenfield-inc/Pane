import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountsToAsk, accountsToGoOn, accountUsage, betterAccount, newestStop } from '../../../../shared/accountLimits';
import type { AgentAccount, AgentAccountStatus, StoppedSession } from '../../../../shared/types/agentAccounts';
import { usageText } from './AccountUsage';

// Tuesday, 11 AM in Los Angeles.
const NOW = Date.parse('2026-12-22T19:00:00Z');
const LATER = '2026-12-25T05:00:00Z';
const PASSED = '2026-12-22T18:59:00Z';
const account = (id: AgentAccount['id'], extra: Partial<AgentAccount> = {}): AgentAccount => ({ id, vendor: id.startsWith('claude') ? 'claude' : 'codex', name: id.split('/')[1], isDefault: false, folder: '', ...extra });
const left = (week: number | undefined, fiveHour: number | undefined, extra: Partial<AgentAccountStatus> = {}): AgentAccountStatus => ({
  state: 'signed-in', limitsAt: '2026-12-22T18:58:00Z',
  ...(week !== undefined && { week: { leftPercent: week, resetsAt: LATER } }), ...(fiveHour !== undefined && { fiveHour: { leftPercent: fiveHour, resetsAt: LATER } }), ...extra,
});
const usedUp = (resetsAt?: string) => ({ leftPercent: 0, resetsAt });
const main = account('claude/main', { isDefault: true });
const [a, b] = [account('claude/a'), account('claude/b')];
const best = (statuses: Record<string, AgentAccountStatus>, used = main, accounts = [main, a, b]) => betterAccount(accounts, statuses, used, NOW);

/** What the person reads at `now`; undefined is just the account's name. */
const reads = (status: AgentAccountStatus | undefined, now = NOW) => {
  const usage = accountUsage(status, now);
  return usage && usageText(usage, now);
};

describe('what an account shows', () => {
  beforeEach(() => { vi.stubEnv('TZ', 'America/Los_Angeles'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('is what is left of the week, low under 10%', () => {
    expect(reads(left(62, 1))).toBe('62% left');
    expect(accountUsage(left(10, 1), NOW)).toMatchObject({ low: false });
    expect(accountUsage(left(9, 80), NOW)).toMatchObject({ low: true });
  });

  it('is blocked until whichever used-up limit resets last', () => {
    expect(reads(left(41, 0, { fiveHour: usedUp('2026-12-22T23:00:00Z') }))).toBe('Blocked until 3 PM');
    expect(reads(left(0, 30))).toBe('Blocked until Thu');
    expect(reads(left(0, 0, { fiveHour: usedUp('2026-12-22T23:00:00Z') }))).toBe('Blocked until Thu');
    expect(reads(left(0, 0, { week: usedUp('2026-12-22T21:10:00Z'), fiveHour: usedUp('2026-12-22T23:00:00Z') }))).toBe('Blocked until 3 PM');
    // One of the two can't be read, so no time would be true.
    expect(reads(left(0, 0, { fiveHour: usedUp() }))).toBe('Blocked');
  });

  it('is only its name for a number Pane doesn\'t have, or no longer trusts', () => {
    for (const status of [undefined, left(undefined, 50), left(62, 50, { state: 'signed-out' }), left(62, 50, { limitsAt: undefined }),
      left(62, 50, { limitsAt: '2026-12-22T18:49:00Z' }), left(0, 0, { limitsAt: '2026-12-22T18:49:00Z' }),
      left(0, 50, { week: usedUp(PASSED) })]) expect(reads(status)).toBeUndefined();
    // The 5 hours have reset since; the week still holds.
    expect(reads(left(62, 0, { fiveHour: usedUp(PASSED) }))).toBe('62% left');
  });

  it('names the time today, the day this week, and the date from a week on', () => {
    const until = (at: string, now = NOW) => usageText({ state: 'blocked', until: Date.parse(at) }, now);
    expect(until('2026-12-23T00:10:00Z')).toBe('Blocked until 4:10 PM');
    expect(until('2026-12-24T05:00:00Z')).toBe('Blocked until Wed');
    expect(until('2026-12-29T07:00:00Z')).toBe('Blocked until Mon');
    // A week from today is a Tuesday too.
    expect(until('2026-12-29T17:00:00Z')).toBe('Blocked until Dec 29');
    expect(until('2027-01-03T05:00:00Z')).toBe('Blocked until Jan 2');
    // 11 PM, with a reset at 2 AM.
    expect(until('2026-12-23T10:00:00Z', Date.parse('2026-12-23T07:00:00Z'))).toBe('Blocked until Wed 2 AM');
  });

  it('is in the time zone of whoever reads it', () => {
    vi.stubEnv('TZ', 'Europe/Berlin');
    expect(reads(left(41, 0, { fiveHour: usedUp('2026-12-22T22:30:00Z') }))).toBe('Blocked until 11:30 PM');
    expect(reads(left(41, 0, { fiveHour: usedUp('2026-12-22T23:30:00Z') }))).toBe('Blocked until Wed 12:30 AM');
    expect(reads(left(0, 30, { week: usedUp('2026-12-24T23:30:00Z') }))).toBe('Blocked until Fri');
  });
});

describe('the account that has the most', () => {
  it('is the one with the most of its week left, while the one in use is low or blocked', () => {
    expect(best({ 'claude/main': left(4, 50), 'claude/a': left(30, 90), 'claude/b': left(62, 20) })).toBe('claude/b');
    expect(best({ 'claude/main': left(80, 0), 'claude/a': left(30, 90) })).toBe('claude/a');
  });

  it('is none while the one in use is fine or unknown, or when nothing is better', () => {
    expect(best({ 'claude/main': left(10, 50), 'claude/a': left(90, 90) })).toBeUndefined();
    expect(best({ 'claude/a': left(90, 90) })).toBeUndefined();
    expect(best({ 'claude/main': left(4, 50), 'claude/a': left(4, 90), 'claude/b': left(1, 90) })).toBeUndefined();
    expect(best({ 'claude/main': left(4, 50) }, main, [main])).toBeUndefined();
  });

  it('settles a tie by the 5 hours left, then the default, then the list', () => {
    expect(best({ 'claude/main': left(4, 50), 'claude/a': left(62, 20), 'claude/b': left(62, 80) })).toBe('claude/b');
    expect(best({ 'claude/a': left(4, 50), 'claude/b': left(62, 80), 'claude/main': left(62, 80) }, a, [a, b, main])).toBe('claude/main');
    expect(best({ 'claude/main': left(4, 50), 'claude/a': left(62, 80), 'claude/b': left(62, 80) })).toBe('claude/a');
  });

  it.each<[string, AgentAccountStatus]>([
    ['signed out', { ...left(90, 90), state: 'signed-out' }],
    ['running on another login', { ...left(90, 90), state: 'other-login' }],
    ['blocked by its 5 hours', left(90, 0)],
    ['known only from an old answer', left(90, 90, { limitsAt: '2026-12-22T18:00:00Z' })],
    ['past its weekly reset, so unknown', left(90, 90, { week: { leftPercent: 90, resetsAt: PASSED } })],
    ['without a weekly number', left(undefined, 90)],
  ])('is never one that is %s', (_why, status) => {
    expect(best({ 'claude/main': left(4, 50), 'claude/a': status, 'claude/b': left(12, 90) })).toBe('claude/b');
  });

  it('is of the same vendor, and never a removed one', () => {
    const [codex, team] = [account('codex/main', { isDefault: true }), account('codex/team')];
    const statuses = { 'claude/main': left(4, 50), 'claude/a': left(90, 90), 'codex/main': left(50, 0), 'codex/team': left(40, 100) };
    expect(best(statuses, codex, [main, a, codex, team])).toBe('codex/team');
    expect(best(statuses, main, [main, { ...a, removed: true }, codex, team])).toBeUndefined();
  });
});

describe('the Sessions one notice speaks for', () => {
  const stop = (sessionId: string, accountId: AgentAccount['id'], at: string, resetsAt?: string): StoppedSession => ({ sessionId, name: sessionId, vendor: accountId.startsWith('claude') ? 'claude' : 'codex', account: accountId, at, ...(resetsAt && { resetsAt }) });
  const ids = (stopped: StoppedSession[]) => newestStop(stopped, NOW).map(session => session.sessionId);

  it('are all those of the account that stopped last', () => {
    expect(ids([stop('one', 'claude/main', '2026-12-22T18:00:00Z', LATER), stop('two', 'codex/main', '2026-12-22T18:10:00Z', LATER), stop('three', 'claude/main', '2026-12-22T18:20:00Z', LATER)])).toEqual(['one', 'three']);
    expect(ids([])).toEqual([]);
  });

  it('are none once the limit has reset, and stay while the agent doesn\'t say when it does', () => {
    expect(ids([stop('one', 'claude/main', '2026-12-22T18:00:00Z', PASSED)])).toEqual([]);
    expect(ids([stop('one', 'claude/main', '2026-12-22T18:00:00Z', PASSED), stop('two', 'claude/main', '2026-12-22T17:00:00Z')])).toEqual(['two']);
    // Not for good: the agent never says that such a limit has passed.
    expect(ids([stop('one', 'claude/main', new Date(NOW - 23 * 3_600_000).toISOString()), stop('two', 'claude/main', new Date(NOW - 25 * 3_600_000).toISOString())])).toEqual(['one']);
  });
});

describe('the accounts a stopped Session can go on with', () => {
  const [codex, team] = [account('codex/main', { isDefault: true }), account('codex/team')];
  /** `own`: the other vendor's accounts that the stopped Sessions use, its default unless said. */
  const wayOn = (statuses: Record<string, AgentAccountStatus>, used = main, accounts = [main, a, b, codex, team], own = [used === codex ? main.id : codex.id], stopped: StoppedSession[] = []) => {
    const { choices, checking } = accountsToGoOn(accountsToAsk(accounts, { used, own }), statuses, stopped, { used, own }, NOW);
    return { ids: choices.map(item => item.id), checking };
  };
  const goOn = (...given: Parameters<typeof wayOn>) => wayOn(...given).ids;

  it('are the other vendor\'s default, then Claude\'s own others, most left first', () => {
    expect(goOn({ 'claude/a': left(30, 90), 'claude/b': left(62, 20), 'codex/main': left(90, 90), 'codex/team': left(99, 99) })).toEqual(['codex/main', 'claude/b', 'claude/a']);
    // Without Profiles there is no switch to the other agent.
    expect(goOn({ 'claude/b': left(62, 20), 'codex/main': left(90, 90) }, main, [main, b, codex], [])).toEqual(['claude/b']);
    // One that doesn't say what is left can still be tried, after those that do.
    expect(goOn({ 'claude/a': left(undefined, undefined), 'claude/b': left(5, 20) })).toEqual(['claude/b', 'claude/a']);
  });

  it('are Claude\'s default, then its others, after a ChatGPT limit', () => {
    expect(goOn({ 'claude/main': left(4, 50), 'claude/a': left(30, 90), 'claude/b': left(62, 20) }, codex)).toEqual(['claude/main', 'claude/b', 'claude/a']);
    expect(goOn({ 'claude/main': left(80, 0), 'claude/a': left(30, 90) }, codex)).toEqual(['claude/a']);
    expect(goOn({ 'claude/a': left(30, 90) }, codex, [main, a, codex], [])).toEqual([]);
    // The one the Session uses for Claude, where that isn't the default.
    expect(goOn({ 'claude/main': left(80, 50), 'claude/a': left(30, 90) }, codex, undefined, [a.id])).toEqual(['claude/a', 'claude/main']);
  });

  it('never another ChatGPT account: OpenAI\'s terms forbid getting around a limit', () => {
    expect(goOn({ 'codex/team': left(90, 90), 'claude/main': left(4, 50) }, codex)).toEqual(['claude/main']);
    expect(goOn({ 'codex/team': left(90, 90), 'codex/main': left(90, 0) })).toEqual([]);
    // Back from Claude, a Session gets the ChatGPT account it uses, and no other when that is used up or gives no answer.
    expect(goOn({ 'codex/team': left(90, 90), 'codex/main': left(90, 90) }, main, undefined, [team.id])).toEqual(['codex/team']);
    expect(goOn({ 'codex/team': left(90, 0), 'codex/main': left(90, 90) }, main, undefined, [team.id])).toEqual([]);
    expect(goOn({ 'codex/team': { state: 'unknown' }, 'codex/main': left(90, 90) }, main, undefined, [team.id])).toEqual([]);
  });

  it('never one where another Session stopped since its tool was asked, until that limit resets', () => {
    const stop = (at: string, resetsAt?: string): StoppedSession => ({ sessionId: 'other', name: 'Other', vendor: 'codex', account: codex.id, at, resetsAt });
    const unread: AgentAccountStatus = { state: 'signed-in' };
    const offered = (status: AgentAccountStatus, stopped: StoppedSession) => goOn({ 'codex/main': status }, main, undefined, undefined, [stopped]);
    expect(offered(unread, stop('2026-12-22T17:00:00Z', LATER))).toEqual([]);
    expect(offered(left(90, 90, { limitsAt: new Date(NOW - 120_000).toISOString() }), stop(new Date(NOW - 60_000).toISOString(), LATER))).toEqual([]);
    // Its tool has said since that there is some left, the limit has reset, or nobody knows when it does.
    expect(offered(left(90, 90), stop(new Date(NOW - 3_600_000).toISOString(), LATER))).toEqual(['codex/main']);
    expect(offered(unread, stop('2026-12-22T17:00:00Z', PASSED))).toEqual(['codex/main']);
    expect(offered(unread, stop('2026-12-22T17:00:00Z'))).toEqual(['codex/main']);
  });

  it('wait only for an answer that could change the first', () => {
    expect(wayOn({ 'codex/main': left(90, 90) })).toEqual({ ids: ['codex/main'], checking: false });
    expect(wayOn({ 'claude/a': left(90, 90) })).toEqual({ ids: ['claude/a'], checking: true });
    expect(wayOn({ 'claude/a': left(90, 90), 'codex/main': left(90, 0) })).toMatchObject({ checking: true });
    expect(wayOn({ 'claude/a': left(90, 90), 'claude/b': left(5, 5), 'codex/main': left(90, 0) })).toEqual({ ids: ['claude/a', 'claude/b'], checking: false });
    expect(wayOn({ 'claude/main': left(5, 5) }, codex)).toEqual({ ids: ['claude/main'], checking: false });
  });

  it('never the one that stopped, one used up, signed out, removed or not answered for', () => {
    expect(goOn({ 'claude/main': left(80, 80), 'claude/a': left(90, 0), 'claude/b': { ...left(90, 90), state: 'signed-out' } })).toEqual([]);
    expect(goOn({ 'claude/a': left(90, 90), 'codex/main': { state: 'unknown' } }, main, [main, { ...a, removed: true }, codex])).toEqual([]);
    expect(goOn({ 'claude/a': { ...left(90, 90), state: 'other-login' }, 'claude/main': left(20, 20) }, codex)).toEqual(['claude/main']);
  });
});
