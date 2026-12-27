import { useEffect, useState } from 'react';
import { ChevronDown, CircleUser } from 'lucide-react';
import { accountUsage, betterAccount, canUseAccount, type AccountStatuses, type AccountUsage } from '../../../../shared/accountLimits';
import { ACCOUNT_VENDOR_INFO, agentAccountVendor, type AccountChoices, type AccountId, type AccountVendor, type AgentAccount, type AgentAccountStatus } from '../../../../shared/types/agentAccounts';
import type { SessionRuntimes } from '../../../../shared/types/orchestrationSession';
import { defaultAccount, useAccountsStore, useGroupAccounts, useThisComputer } from '../../stores/accountsStore';
import { useChosenGroupId } from '../../stores/sessionGroupsStore';
import { readAccounts, readAccountStatus } from '../../utils/newOnMachine';
import { cn } from '../../utils/cn';
import { useNow } from '../notify/useNow';
import { Dropdown } from '../ui/Dropdown';
import { AccountRow, usageText, usageTone } from './AccountUsage';

interface MachineAccounts {
  accounts: AgentAccount[];
  statuses: AccountStatuses;
}

/** Another computer's own accounts and their limits, over its connection; none from a Pane without accounts. */
function useOtherAccounts(id: string | undefined, name: string | undefined, vendor: AccountVendor | undefined): MachineAccounts {
  const [read, setRead] = useState<{ id: string; accounts: AgentAccount[] } | null>(null);
  const [answers, setAnswers] = useState<{ id: string; statuses: AccountStatuses } | null>(null);
  useEffect(() => {
    if (!id || !name) return;
    let live = true;
    readAccounts({ id, name }).then(accounts => { if (live) setRead({ id, accounts }); }, () => { if (live) setRead({ id, accounts: [] }); });
    return () => { live = false; };
  }, [id, name]);
  useEffect(() => {
    if (!id || !name || read?.id !== id) return;
    let live = true;
    for (const account of read.accounts.filter(item => item.vendor === vendor && !item.removed)) {
      const answer = (status: AgentAccountStatus) => {
        if (live) setAnswers(current => ({ id, statuses: { ...(current?.id === id ? current.statuses : undefined), [account.id]: status } }));
      };
      readAccountStatus({ id, name }, account.id).then(answer, () => answer({ state: 'unknown' }));
    }
    return () => { live = false; };
  }, [id, name, read, vendor]);
  return { accounts: read && read.id === id ? read.accounts : [], statuses: answers && answers.id === id ? answers.statuses : {} };
}

interface NewSessionAccount extends MachineAccounts {
  used: AgentAccount;
  usage: AccountUsage | undefined;
  now: number;
  /** "this Mac", or the other computer's name. */
  where: string;
  /** Whether that computer's Pane takes an account with the create; undefined while it is being asked. */
  takesChoice: boolean | undefined;
  pick: (id: AccountId) => void;
  /** For the create; undefined on what it uses without a choice. */
  choices: AccountChoices | undefined;
}

/**
 * The account a new Session's agent starts on: its group's, else the computer's default, until the person picks another.
 * Undefined when there is nothing to say: no account for that agent, or only one and Pane doesn't know what
 * is left of it. `other` is the machine when it isn't the one the window is on.
 */
export function useNewSessionAccount({ agent, wsl, other, runtimes }: { agent: string; wsl: boolean; other: { id: string; name: string } | undefined; runtimes: SessionRuntimes | null }): NewSessionAccount | undefined {
  // An agent in WSL keeps the login it has there.
  const vendor = wsl ? undefined : agentAccountVendor(agent);
  const here = useAccountsStore();
  const group = useGroupAccounts(useChosenGroupId());
  const thisComputer = useThisComputer();
  const there = useOtherAccounts(other?.id, other?.name, vendor);
  const [picks, setPicks] = useState<{ on: string | undefined; choices: AccountChoices }>({ on: undefined, choices: {} });
  const { accounts, statuses } = other ? there : here;
  const now = useNow();
  const askHere = !other && here.loaded;
  useEffect(() => { if (askHere && vendor) void useAccountsStore.getState().loadStatuses(account => account.vendor === vendor); }, [askHere, vendor]);
  if (!vendor || !accounts.some(account => account.vendor === vendor)) return undefined;
  const fallback = group?.[vendor] ?? defaultAccount(accounts, vendor);
  const listed = accounts.filter(account => account.vendor === vendor);
  // The group's account may not be on that computer. It is still what the Session would start on, and be refused for.
  const own = listed.some(account => account.id === fallback) ? listed
    : [...listed, { id: fallback, vendor, name: fallback.split('/')[1], isDefault: false, folder: '', removed: true as const }];
  const takesChoice = runtimes ? runtimes.accountChoice === true : undefined;
  const picked = takesChoice && picks.on === other?.id ? own.find(account => account.id === picks.choices[vendor] && !account.removed) : undefined;
  const used = picked ?? own.find(account => account.id === fallback) ?? own[0];
  const usage = accountUsage(statuses[used.id], now);
  if (own.length === 1 && !usage) return undefined;
  return {
    accounts: own, statuses, used, usage, now, where: other?.name ?? thisComputer, takesChoice,
    pick: id => setPicks(current => ({ on: other?.id, choices: { ...(current.on === other?.id ? current.choices : undefined), [vendor]: id } })),
    choices: used.id === fallback ? undefined : { [vendor]: used.id },
  };
}

/** New Session's account, in the line under the message: its name and what is left of it. A list to choose from, unless there is nothing to choose. */
export function NewSessionAccountField({ account, disabled, onOpenChange }: { account: NewSessionAccount; disabled: boolean; onOpenChange?: (open: boolean) => void }) {
  const { accounts, statuses, used, usage, now, where, takesChoice, pick } = account;
  const label = `${ACCOUNT_VENDOR_INFO[used.vendor].label} account`;
  const alone = accounts.length === 1;
  const text = usage && usageText(usage, now, alone);
  const inside = (
    <>
      <CircleUser className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
      {!alone && <span className="min-w-0 max-w-48 truncate">{used.name}</span>}
      {!alone && usage && <span aria-hidden="true" className="-mx-0.5 text-text-tertiary">·</span>}
      {usage && <span className={cn('flex-none whitespace-nowrap tabular-nums', usageTone(usage))}>{text}</span>}
    </>
  );
  const look = 'inline-flex h-8 min-w-0 max-w-full items-center gap-2 rounded-lg px-2 text-[13px] text-text-secondary';
  if (alone || takesChoice === false) {
    const update = alone ? undefined : `Update Pane on ${where} to choose another account here.`;
    return <span className={look} title={update} data-testid="new-session-account"><span className="sr-only">{label}: </span>{inside}{update && <span className="sr-only">. {update}</span>}</span>;
  }
  const better = betterAccount(accounts, statuses, used, now);
  return (
    <Dropdown className="composer-picker min-w-0" position="bottom-left" width="auto" menuLabel={label} selectedMark="check-first" menuClassName="new-session-accounts min-w-[min(19rem,calc(100vw-1rem))] max-w-[min(24rem,calc(100vw-1rem))]"
      itemClassName="py-1.5" selectedId={used.id} onOpenChange={onOpenChange}
      items={accounts.filter(item => !item.removed).map(item => ({
        id: item.id,
        label: <AccountRow account={item} status={statuses[item.id]} best={item.id === better} now={now} />,
        disabled: !canUseAccount(item, statuses[item.id]),
        onClick: () => pick(item.id),
      }))}
      trigger={
        <button type="button" disabled={disabled || !takesChoice} aria-label={`${label}: ${used.name}${text ? `, ${text}` : ''}`} title={used.name} data-testid="new-session-account"
          className={cn(look, 'transition-colors enabled:hover:bg-surface-hover enabled:hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive aria-expanded:bg-surface-hover aria-expanded:text-text-primary')}>
          {inside}
          <ChevronDown className="composer-chevron h-3.5 w-3.5 flex-none" aria-hidden="true" />
        </button>
      } />
  );
}
