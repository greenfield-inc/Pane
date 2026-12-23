import type { AccountId, AccountLimit, AgentAccount, AgentAccountStatus } from './types/agentAccounts';

/**
 * What Pane shows of an account's limits, and which other account has the most left
 * (docs/ACCOUNTS.md). Pane only suggests; it never switches by itself.
 */

/** Under this much of the week left, an account is low. */
const LOW_WEEK_PERCENT = 10;
/** Pane asks at most every five minutes, so an answer older than this is one it could not refresh. */
const FRESH_MS = 10 * 60_000;

type Status = AgentAccountStatus | undefined;
export type AccountStatuses = Partial<Record<AccountId, AgentAccountStatus>>;

/** What is left of the week, or blocked: a limit is used up. `until` is absent when Pane couldn't read when it resets. */
export type AccountUsage = { state: 'left'; percent: number; low: boolean } | { state: 'blocked'; until?: number };

/** Undefined when Pane doesn't know, and once the numbers are old or have reset since. */
export function accountUsage(status: Status, now: number): AccountUsage | undefined {
  if (status?.state !== 'signed-in' || status.limitsAt === undefined || now - Date.parse(status.limitsAt) > FRESH_MS) return undefined;
  const holds = (limit: AccountLimit | undefined) => limit && !(limit.resetsAt !== undefined && Date.parse(limit.resetsAt) <= now) ? limit : undefined;
  const week = holds(status.week);
  const usedUp = [week, holds(status.fiveHour)].filter(limit => limit !== undefined && limit.leftPercent <= 0);
  if (usedUp.length > 0) {
    // The account works again once the last of them has reset.
    const resets = usedUp.map(limit => limit?.resetsAt === undefined ? undefined : Date.parse(limit.resetsAt)).filter(at => at !== undefined);
    return resets.length === usedUp.length ? { state: 'blocked', until: Math.max(...resets) } : { state: 'blocked' };
  }
  return week && { state: 'left', percent: week.leftPercent, low: week.leftPercent < LOW_WEEK_PERCENT };
}

/** Low or blocked: the time to say which other account has the most left. */
export const isShort = (usage: AccountUsage | undefined): boolean => usage?.state === 'blocked' || usage?.low === true;

/** Whether agents can start on the account, as far as Pane knows. */
export const canUseAccount = (account: AgentAccount, status: Status): boolean => !account.removed && status?.state !== 'signed-out' && status?.state !== 'other-login';

/**
 * The account with the most of its week left, once `used` is low or blocked: of the same vendor and usable
 * now. Undefined while `used` is fine, or when no account is known to be better.
 */
export function betterAccount(accounts: readonly AgentAccount[], statuses: AccountStatuses, used: AgentAccount, now: number): AccountId | undefined {
  const own = accountUsage(statuses[used.id], now);
  if (!own || !isShort(own)) return undefined;
  const floor = own.state === 'left' ? own.percent : 0;
  const candidates = accounts.flatMap(account => {
    const usage = accountUsage(statuses[account.id], now);
    if (account.vendor !== used.vendor || account.id === used.id || account.removed || usage?.state !== 'left' || usage.percent <= floor) return [];
    return [{ account, percent: usage.percent, fiveHourLeft: statuses[account.id]?.fiveHour?.leftPercent ?? 0 }];
  });
  // Equal weeks: the most of its 5 hours left, then this computer's default, then the list's order.
  candidates.sort((left, right) => right.percent - left.percent || right.fiveHourLeft - left.fiveHourLeft || Number(right.account.isDefault) - Number(left.account.isDefault));
  return candidates[0]?.account.id;
}
