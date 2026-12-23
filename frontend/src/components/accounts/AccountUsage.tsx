import { accountUsage, canUseAccount, type AccountUsage } from '../../../../shared/accountLimits';
import type { AgentAccount, AgentAccountStatus } from '../../../../shared/types/agentAccounts';
import { cn } from '../../utils/cn';

/** "3 PM" today, "Fri" later this week, "Jan 2" from a week on. Tonight's reset after midnight has both: "Wed 2 AM". */
function untilText(until: number, now: number): string {
  const [date, today] = [new Date(until), new Date(now)];
  const clock = date.toLocaleTimeString('en-US', date.getMinutes() === 0 ? { hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return clock;
  // Counted in calendar days: a week from today has today's name.
  if (until >= new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7).getTime()) return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const day = date.toLocaleDateString('en-US', { weekday: 'short' });
  return until - now < 12 * 3_600_000 ? `${day} ${clock}` : day;
}

/** "62% left" is of the week; `alone` says so, where no account name stands before it. */
export function usageText(usage: AccountUsage, now: number, alone = false): string {
  if (usage.state === 'blocked') return usage.until === undefined ? 'Blocked' : `Blocked until ${untilText(usage.until, now)}`;
  return `${usage.percent}% ${alone ? 'of the week ' : ''}left`;
}

export const usageTone = (usage: AccountUsage) => usage.state === 'blocked' ? 'text-status-error' : usage.low ? 'font-medium text-status-warning' : 'text-text-secondary';

/** One account in a list: its name, and at the right what is left, or why it can't be used. */
export function AccountRow({ account, status, best, now }: { account: AgentAccount; status: AgentAccountStatus | undefined; best: boolean; now: number }) {
  const usage = accountUsage(status, now);
  const usable = canUseAccount(account, status);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
      <span className={cn('min-w-0 truncate', usable && usage?.state !== 'blocked' ? 'text-text-primary' : 'text-text-tertiary')} title={account.name}>{account.name}</span>
      {best && <span className="flex-none text-[11px] text-text-tertiary">has the most</span>}
      <span className={cn('ml-auto flex-none whitespace-nowrap pl-2 text-xs tabular-nums', usage ? usageTone(usage) : 'text-text-tertiary')}>
        {usage ? usageText(usage, now) : usable ? null : account.removed ? 'Removed' : status?.state === 'signed-out' ? 'Not signed in' : 'Not used'}
      </span>
    </span>
  );
}
