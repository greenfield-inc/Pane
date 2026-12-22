import { TriangleAlert } from 'lucide-react';
import { betterAccount, limitHasReset, limitsAreOld, shortLimit, type LimitKind } from '../../../../shared/accountLimits';
import { ACCOUNT_VENDOR_INFO, accountTitle, type AccountId, type AccountLimit, type AgentAccount, type AgentAccountStatus } from '../../../../shared/types/agentAccounts';
import { cn } from '../../utils/cn';

const KINDS = [['fiveHour', '5 hours'], ['week', 'Week']] as const satisfies ReadonlyArray<readonly [LimitKind, string]>;

const clock = (at: string) => {
  const date = new Date(at);
  return date.toLocaleTimeString('en-US', date.getMinutes() === 0 ? { hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' });
};

/** "4:10 PM", or "Thu 9 PM" for the week's; the tool's own words when Pane couldn't read them. */
function resetText(limit: AccountLimit, kind: LimitKind): string | undefined {
  if (!limit.resetsAt) return limit.resets;
  return kind === 'week' ? `${new Date(limit.resetsAt).toLocaleDateString('en-US', { weekday: 'short' })} ${clock(limit.resetsAt)}` : clock(limit.resetsAt);
}

/** An account's sign-in in words, for any state but signed in with limits. */
function stateText(account: AgentAccount, status: AgentAccountStatus | undefined, where: string): string | undefined {
  if (account.removed) return 'Removed on another computer. Choose another account.';
  if (!status) return 'Checking…';
  switch (status.state) {
    case 'signed-out': return `Not signed in on ${where}`;
    case 'other-login': return `Not used: ${status.detail} comes first`;
    case 'unknown': return 'Could not check its sign-in';
    case 'signed-in': return status.week || status.fiveHour ? undefined : `Limits unknown: ${ACCOUNT_VENDOR_INFO[account.vendor].tool} gave no number Pane can read`;
  }
}

/** What is left of an account's 5 hours and week and when each resets, or why that isn't known. */
export function AccountLimits({ account, status, where, now, className }: { account: AgentAccount; status: AgentAccountStatus | undefined; where: string; now: number; className?: string }) {
  const text = stateText(account, status, where);
  if (text) return <span className={cn('block whitespace-normal text-[11px] leading-snug text-text-tertiary', className)}>{text}</span>;
  const short = shortLimit(status, now);
  return (
    <span className={cn('block text-[11px] leading-snug', className)} data-testid="account-limits">
      <span className="grid grid-cols-2 gap-3">
        {KINDS.map(([kind, label]) => {
          const limit = status?.[kind];
          const reset = limit && resetText(limit, kind);
          const known = limit && !limitHasReset(limit, now) ? limit : undefined;
          return (
            <span key={kind} className="block min-w-0">
              <span className="flex justify-between gap-2 text-text-secondary">
                <span>{label}</span>
                {known ? <span className={cn('font-medium', short?.kind === kind ? 'text-status-error' : 'text-text-primary')}>{known.leftPercent}% left</span> : <span className="text-text-tertiary">unknown</span>}
              </span>
              <span className="my-0.5 block h-1 overflow-hidden rounded-full bg-surface-tertiary">
                {known && <span className={cn('block h-full rounded-full', short?.kind === kind ? 'bg-status-error' : 'bg-status-success')} style={{ width: `${known.leftPercent}%` }} />}
              </span>
              <span className="block truncate text-text-tertiary">{!limit ? 'No number given' : !reset ? 'No reset time given' : known ? `Resets ${reset}` : `Reset ${reset}`}</span>
            </span>
          );
        })}
      </span>
      {status?.limitsAt && limitsAreOld(status, now) && <span className="mt-0.5 block text-text-tertiary">Old numbers, from {resetText({ leftPercent: 0, resetsAt: status.limitsAt }, 'week')}</span>}
    </span>
  );
}

/** One line when the account in use is nearly out, with the account to use instead when one is known to be better. */
export function AccountSuggestion({ accounts, statuses, used, now, onUse, inMenu = false }: {
  accounts: readonly AgentAccount[]; statuses: Partial<Record<AccountId, AgentAccountStatus>>; used: AgentAccount | undefined; now: number;
  /** Chooses the account; absent where this Pane can't. */
  onUse?: (id: AccountId) => void;
  inMenu?: boolean;
}) {
  const short = used && shortLimit(statuses[used.id], now);
  if (!short) return null;
  const better = betterAccount(accounts, statuses, used, now);
  const reset = resetText(short.limit, short.kind);
  return (
    <div role={inMenu ? undefined : 'status'} data-testid="account-suggestion" className={cn('flex gap-x-3 gap-y-2 rounded-lg border border-status-warning/30 bg-status-warning/10 px-3 py-2 text-xs leading-snug text-text-secondary', inMenu ? 'flex-wrap' : 'items-center')}>
      <TriangleAlert className="h-4 w-4 flex-none text-status-warning" aria-hidden="true" />
      <p className={cn('min-w-0 flex-1', inMenu && 'basis-[calc(100%-1.75rem)]')}>
        <strong className="font-semibold text-text-primary">{used.name}: {short.kind === 'week' ? `${short.limit.leftPercent}% of the week left` : '5 hours used up'}</strong>{reset ? ` until ${reset}` : ''}.
        {better && ` ${better.account.name} has the most left to use now (${better.weekLeft}% of the week).`}
      </p>
      {better && onUse && (
        <button type="button" role={inMenu ? 'menuitem' : undefined} onClick={() => onUse(better.account.id)}
          className={cn(inMenu ? 'ml-7 max-w-full' : 'max-w-40', 'flex-none truncate rounded-md border border-border-primary bg-surface-primary px-2.5 py-1.5 text-xs font-medium text-text-primary hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive')}>
          Use {accountTitle(better.account.vendor, better.account.name)}
        </button>
      )}
    </div>
  );
}
