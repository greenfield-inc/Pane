import type { AccountLimit, AgentAccount, AgentAccountStatus } from './types/agentAccounts';

/**
 * Which account to use: when the one in use is nearly out, and which other one has the most left
 * (docs/ACCOUNTS.md). Pane only suggests; it never switches by itself.
 */

/** Under this much of the week left, an account is nearly out. */
const LOW_WEEK_PERCENT = 10;
/** Pane asks at most every five minutes, so an answer older than this is one it could not refresh. */
const FRESH_MS = 10 * 60_000;

export type LimitKind = 'fiveHour' | 'week';
type Status = AgentAccountStatus | undefined;

export const limitHasReset = (limit: AccountLimit, now: number): boolean => limit.resetsAt !== undefined && Date.parse(limit.resetsAt) <= now;

export function limitsAreOld(status: Status, now: number): boolean {
  return status?.limitsAt === undefined || now - Date.parse(status.limitsAt) > FRESH_MS;
}

/** A limit whose number still holds; undefined when the tool gave none, or it has reset since. */
function knownLimit(status: Status, kind: LimitKind, now: number): AccountLimit | undefined {
  const limit = status?.state === 'signed-in' ? status[kind] : undefined;
  return limit && !limitHasReset(limit, now) ? limit : undefined;
}

/** The limit an account is nearly out of. What is left only falls until the reset, so an old low number still counts when the reset is known. */
export function shortLimit(status: Status, now: number): { kind: LimitKind; limit: AccountLimit } | undefined {
  const holds = (limit: AccountLimit | undefined) => limit && (limit.resetsAt !== undefined || !limitsAreOld(status, now)) ? limit : undefined;
  const week = holds(knownLimit(status, 'week', now));
  if (week && week.leftPercent < LOW_WEEK_PERCENT) return { kind: 'week', limit: week };
  const fiveHour = holds(knownLimit(status, 'fiveHour', now));
  return fiveHour && fiveHour.leftPercent <= 0 ? { kind: 'fiveHour', limit: fiveHour } : undefined;
}

/**
 * The account to suggest in place of `used`: signed in, of the same vendor, usable now, with the most of
 * its week left. Undefined while `used` is fine, or when no account is known to be better.
 */
export function betterAccount(accounts: readonly AgentAccount[], statuses: Partial<Record<string, AgentAccountStatus>>, used: AgentAccount, now: number): { account: AgentAccount; weekLeft: number } | undefined {
  const short = shortLimit(statuses[used.id], now);
  if (!short) return undefined;
  const floor = short.kind === 'week' ? short.limit.leftPercent : 0;
  const candidates = accounts.flatMap(account => {
    const status = statuses[account.id];
    const week = knownLimit(status, 'week', now);
    if (account.vendor !== used.vendor || account.id === used.id || account.removed || !week || limitsAreOld(status, now) || week.leftPercent <= floor) return [];
    const fiveHour = knownLimit(status, 'fiveHour', now);
    return fiveHour && fiveHour.leftPercent <= 0 ? [] : [{ account, weekLeft: week.leftPercent, fiveHourLeft: fiveHour?.leftPercent ?? 0 }];
  });
  // Equal weeks: the most of its 5 hours left, then this computer's default, then the list's order.
  candidates.sort((left, right) => right.weekLeft - left.weekLeft || right.fiveHourLeft - left.fiveHourLeft || Number(right.account.isDefault) - Number(left.account.isDefault));
  return candidates[0] && { account: candidates[0].account, weekLeft: candidates[0].weekLeft };
}
