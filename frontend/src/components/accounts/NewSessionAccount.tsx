import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { ACCOUNT_VENDOR_INFO, accountTitle, agentAccountVendor, type AccountChoices, type AccountId, type AccountVendor, type AgentAccount, type AgentAccountStatus } from '../../../../shared/types/agentAccounts';
import type { SessionRuntimes } from '../../../../shared/types/orchestrationSession';
import { defaultAccount, useAccountsStore, useThisComputer } from '../../stores/accountsStore';
import { readAccounts, readAccountStatus } from '../../utils/newOnMachine';
import { useNow } from '../notify/useNow';
import { AccountMark } from '../ui/AccountMark';
import { Dropdown } from '../ui/Dropdown';
import { AccountLimits, AccountSuggestion } from './AccountLimits';

type Statuses = Partial<Record<AccountId, AgentAccountStatus>>;

interface MachineAccounts {
  accounts: AgentAccount[];
  statuses: Statuses;
}

const several = (accounts: readonly AgentAccount[], vendor: AccountVendor | undefined) => accounts.filter(account => account.vendor === vendor).length > 1;

/** Another computer's own accounts and their limits, over its connection; none from a Pane without accounts. */
function useOtherAccounts(id: string | undefined, name: string | undefined, vendor: AccountVendor | undefined): MachineAccounts {
  const [read, setRead] = useState<{ id: string; accounts: AgentAccount[] } | null>(null);
  const [answers, setAnswers] = useState<{ id: string; statuses: Statuses } | null>(null);
  useEffect(() => {
    if (!id || !name) return;
    let live = true;
    readAccounts({ id, name }).then(accounts => { if (live) setRead({ id, accounts }); }, () => { if (live) setRead({ id, accounts: [] }); });
    return () => { live = false; };
  }, [id, name]);
  useEffect(() => {
    if (!id || !name || read?.id !== id || !several(read.accounts, vendor)) return;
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
  isDefault: boolean;
  /** "this Mac", or the other computer's name. */
  where: string;
  /** Whether that computer's Pane takes an account with the create; undefined while it is being asked. */
  takesChoice: boolean | undefined;
  pick: (id: AccountId) => void;
  /** For the create; undefined on the computer's default. */
  choices: AccountChoices | undefined;
}

/**
 * The account a new Session's agent starts on: the computer's default until the person picks another.
 * Undefined with one account for that agent, so nothing changes for most people. `other` is the machine
 * when it isn't the one the window is on.
 */
export function useNewSessionAccount({ agent, wsl, other, runtimes }: { agent: string; wsl: boolean; other: { id: string; name: string } | undefined; runtimes: SessionRuntimes | null }): NewSessionAccount | undefined {
  // An agent in WSL keeps the login it has there.
  const vendor = wsl ? undefined : agentAccountVendor(agent);
  const here = useAccountsStore();
  const thisComputer = useThisComputer();
  const there = useOtherAccounts(other?.id, other?.name, vendor);
  const [picks, setPicks] = useState<{ on: string | undefined; choices: AccountChoices }>({ on: undefined, choices: {} });
  const { accounts, statuses } = other ? there : here;
  const askHere = !other && several(here.accounts, vendor);
  useEffect(() => { if (askHere) void useAccountsStore.getState().loadStatuses(vendor); }, [askHere, vendor]);
  if (!vendor || !several(accounts, vendor)) return undefined;
  const own = accounts.filter(account => account.vendor === vendor);
  const fallback = defaultAccount(accounts, vendor);
  const takesChoice = runtimes ? runtimes.accountChoice === true : undefined;
  const picked = takesChoice && picks.on === other?.id ? own.find(account => account.id === picks.choices[vendor] && !account.removed) : undefined;
  const used = picked ?? own.find(account => account.id === fallback) ?? own[0];
  const isDefault = used.id === fallback;
  return {
    accounts: own, statuses, used, isDefault, where: other?.name ?? thisComputer, takesChoice,
    pick: id => setPicks(current => ({ on: other?.id, choices: { ...(current.on === other?.id ? current.choices : undefined), [vendor]: id } })),
    choices: isDefault ? undefined : { [vendor]: used.id },
  };
}

/** New Session's account: which one it will use and why, what is left of it, and a better one when it is nearly out. */
export function NewSessionAccountField({ account, disabled, onOpenChange }: { account: NewSessionAccount; disabled: boolean; onOpenChange?: (open: boolean) => void }) {
  const now = useNow();
  const { accounts, statuses, used, isDefault, where, takesChoice, pick } = account;
  const { label } = ACCOUNT_VENDOR_INFO[used.vendor];
  const defaultNote = `default on ${where}`;
  return (
    <div className="space-y-2" data-testid="new-session-account">
      <Dropdown position="bottom-left" width="full" menuLabel={`${label} account`} selectedMark="check" menuClassName="new-session-accounts" selectedId={used.id} onOpenChange={onOpenChange}
        items={accounts.filter(item => !item.removed).map(item => {
          const state = statuses[item.id]?.state;
          return {
            id: item.id,
            label: <>{accountTitle(item.vendor, item.name)}{item.isDefault && <span className="text-text-tertiary"> · {defaultNote}</span>}</>,
            description: <AccountLimits account={item} status={statuses[item.id]} where={where} now={now} className="max-w-[20rem] py-0.5" />,
            disabled: state === 'signed-out' || state === 'other-login',
            onClick: () => pick(item.id),
          };
        })}
        trigger={
          <button type="button" disabled={disabled || !takesChoice} aria-label={`${label} account: ${used.name}`} data-testid="new-session-account-button"
            className="flex w-full items-center gap-3 rounded-lg border border-border-primary bg-surface-primary px-3 py-2 text-left transition-colors enabled:hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
            <AccountMark vendor={used.vendor} size="h-4 w-4" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-text-primary">{accountTitle(used.vendor, used.name)}</span>
              <span className="block truncate text-[11px] text-text-tertiary">{isDefault ? `The ${defaultNote}` : 'Chosen for this Session'}</span>
            </span>
            <AccountLimits account={used} status={statuses[used.id]} where={where} now={now} className="w-56 flex-none" />
            {takesChoice && <ChevronDown className="h-4 w-4 flex-none text-text-tertiary" aria-hidden="true" />}
          </button>
        } />
      {takesChoice === false && <p className="text-xs text-text-tertiary">Update Pane on {where} to choose another account here.</p>}
      <AccountSuggestion accounts={accounts} statuses={statuses} used={used} now={now} onUse={takesChoice && !disabled ? pick : undefined} />
    </div>
  );
}
