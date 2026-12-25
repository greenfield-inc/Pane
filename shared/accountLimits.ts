import { ACCOUNT_VENDOR_INFO, type AccountId, type AccountLimit, type AgentAccount, type AgentAccountStatus, type StoppedSession } from './types/agentAccounts';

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
  const candidates = accounts.filter(account => account.vendor === used.vendor && account.id !== used.id && !account.removed && weekLeft(statuses[account.id], now) > floor);
  return candidates.sort(mostLeftFirst(statuses, now))[0]?.id;
}

/** What is left of the week, in percent; below zero when Pane doesn't know or the account is used up. */
function weekLeft(status: Status, now: number): number {
  const usage = accountUsage(status, now);
  return usage?.state === 'left' ? usage.percent : -1;
}

/** Equal weeks: the most of its 5 hours left, then this computer's default, then the list's order. */
const mostLeftFirst = (statuses: AccountStatuses, now: number) => (left: AgentAccount, right: AgentAccount): number =>
  weekLeft(statuses[right.id], now) - weekLeft(statuses[left.id], now)
  || (statuses[right.id]?.fiveHour?.leftPercent ?? 0) - (statuses[left.id]?.fiveHour?.leftPercent ?? 0)
  || Number(right.isDefault) - Number(left.isDefault);

/**
 * The stopped Sessions one notice speaks for: those of the account that stopped last. A limit that has reset
 * since stops nothing.
 */
export function newestStop(stopped: readonly StoppedSession[], now: number): StoppedSession[] {
  const holding = stopped.filter(session => session.resetsAt === undefined || Date.parse(session.resetsAt) > now);
  const newest = holding.reduce<StoppedSession | undefined>((latest, session) => !latest || session.at > latest.at ? session : latest, undefined);
  return holding.filter(session => session.account === newest?.account);
}

/**
 * The person's accounts that could take over from `used`: the other vendor's, with `otherAgent`, and the
 * vendor's own others. Beside a vendor's default, only where its terms allow another account (`anotherAtLimit`).
 */
export function accountsToAsk(accounts: readonly AgentAccount[], used: Pick<AgentAccount, 'id' | 'vendor'>, otherAgent: boolean): AgentAccount[] {
  return accounts.filter(account => !account.removed && account.id !== used.id
    && (account.vendor === used.vendor || otherAgent)
    && (ACCOUNT_VENDOR_INFO[account.vendor].anotherAtLimit || (account.vendor !== used.vendor && account.isDefault)));
}

/**
 * Those of them that can go on now, the other agent first and its default before its others, then by what is
 * left of their week: only accounts signed in and not known to be used up. Pane offers them; the person picks.
 */
export function accountsToGoOn(asked: readonly AgentAccount[], statuses: AccountStatuses, used: Pick<AgentAccount, 'vendor'>, now: number): AgentAccount[] {
  return asked.filter(account => statuses[account.id]?.state === 'signed-in' && accountUsage(statuses[account.id], now)?.state !== 'blocked')
    // An account that doesn't say what is left comes after those that do.
    .sort((left, right) => Number(left.vendor === used.vendor) - Number(right.vendor === used.vendor)
      || (left.vendor === used.vendor ? 0 : Number(right.isDefault) - Number(left.isDefault))
      || mostLeftFirst(statuses, now)(left, right));
}
