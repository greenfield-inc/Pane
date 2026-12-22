import { describe, expect, it } from 'vitest';
import { betterAccount, shortLimit } from '../../../../shared/accountLimits';
import type { AgentAccount, AgentAccountStatus } from '../../../../shared/types/agentAccounts';

const NOW = Date.parse('2026-12-22T20:00:00Z');
const LATER = '2026-12-25T05:00:00Z';
const PASSED = '2026-12-22T19:59:00Z';
const account = (id: AgentAccount['id'], extra: Partial<AgentAccount> = {}): AgentAccount => ({ id, vendor: id.startsWith('claude') ? 'claude' : 'codex', name: id.split('/')[1], isDefault: false, folder: '', ...extra });
const left = (week: number | undefined, fiveHour: number | undefined, extra: Partial<AgentAccountStatus> = {}): AgentAccountStatus => ({
  state: 'signed-in', limitsAt: '2026-12-22T19:58:00Z',
  ...(week !== undefined && { week: { leftPercent: week, resetsAt: LATER } }), ...(fiveHour !== undefined && { fiveHour: { leftPercent: fiveHour, resetsAt: LATER } }), ...extra,
});
const main = account('claude/main', { isDefault: true });
const [a, b] = [account('claude/a'), account('claude/b')];
const best = (statuses: Record<string, AgentAccountStatus>, used = main, accounts = [main, a, b]) => betterAccount(accounts, statuses, used, NOW)?.account.id;

describe('when the account in use is nearly out', () => {
  it('starts under 10% of the week, or once the 5 hours are used up', () => {
    expect(shortLimit(left(10, 1), NOW)).toBeUndefined();
    expect(shortLimit(left(9, 80), NOW)?.kind).toBe('week');
    expect(shortLimit(left(50, 0), NOW)?.kind).toBe('fiveHour');
    expect(shortLimit(undefined, NOW)).toBeUndefined();
    expect(shortLimit(left(undefined, undefined), NOW)).toBeUndefined();
  });

  it('drops a number once its reset has passed, and keeps an old low one until then', () => {
    expect(shortLimit(left(0, 0, { week: { leftPercent: 0, resetsAt: PASSED }, fiveHour: { leftPercent: 0, resetsAt: PASSED } }), NOW)).toBeUndefined();
    expect(shortLimit(left(4, 50, { limitsAt: '2026-12-22T09:00:00Z' }), NOW)?.kind).toBe('week');
    // An older Pane sends no reset time to check, so its number counts only while fresh.
    expect(shortLimit({ state: 'signed-in', week: { leftPercent: 4, resets: 'Dec 25, 9pm' } }, NOW)).toBeUndefined();
  });
});

describe('the account to use instead', () => {
  it('is the signed-in one with the most of its week left', () => {
    expect(best({ 'claude/main': left(4, 50), 'claude/a': left(30, 90), 'claude/b': left(62, 20) })).toBe('claude/b');
  });

  it('is none while the one in use is fine, or when nothing is better', () => {
    expect(best({ 'claude/main': left(10, 50), 'claude/a': left(90, 90) })).toBeUndefined();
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
    ['out of its 5 hours', left(90, 0)],
    ['known only from an old answer', left(90, 90, { limitsAt: '2026-12-22T19:00:00Z' })],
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
