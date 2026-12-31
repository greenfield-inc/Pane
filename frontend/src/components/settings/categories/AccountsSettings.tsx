import { useEffect, useState, type ReactNode } from 'react';
import { Check, MoreHorizontal, Plus } from 'lucide-react';
import { betterAccount, canUseAccount } from '../../../../../shared/accountLimits';
import { ACCOUNT_VENDOR_INFO, ACCOUNT_VENDORS, accountTitle, isOriginalAccount, originalAccount, type AccountId, type AgentAccount, type AgentAccountStatus } from '../../../../../shared/types/agentAccounts';
import { accountLabel, orShowFailure, sayAccountSwitch, startAccountSignIn, useAccountsStore } from '../../../stores/accountsStore';
import { accountsOn, loadStatuses, useAccountsComputers, useComputerAccountsRefresh, type AccountsComputer } from '../../../stores/computerAccountsStore';
import { cn } from '../../../utils/cn';
import { isMac } from '../../../utils/platformUtils';
import { AccountRow } from '../../accounts/AccountUsage';
import { AddAccountDialog } from '../../accounts/AddAccountDialog';
import { SignInOnComputersDialog, type ComputersSignIn } from '../../accounts/SignInOnComputersDialog';
import { ThisComputerNote } from '../../accounts/ThisComputerNote';
import { ConfirmDialog } from '../../ConfirmDialog';
import { RenameDialog } from '../../CompactSessionMenu';
import { MachineMark } from '../../machines/MachineMark';
import { agentIdIcon } from '../../ui/brandIconRegistry';
import { useNow } from '../../notify/useNow';
import { Button } from '../../ui/Button';
import { Dropdown, type DropdownItem } from '../../ui/Dropdown';
import { settingDomId } from '../catalog';
import { SettingsPage } from '../SettingRow';

/** How long the computer the page was opened at stays outlined. */
const OUTLINE_MS = 2_500;

interface Picked { computer: AccountsComputer; account: AgentAccount }

/** Settings › Accounts (docs/ACCOUNTS.md): the person's Claude and ChatGPT accounts on each of their computers. `openAt`: the computer to show first. */
export function AccountsSettings({ openAt }: { openAt?: string }) {
  useComputerAccountsRefresh();
  const computers = useAccountsComputers();
  const several = computers.length > 1;
  const thisComputer = isMac() ? 'this Mac' : 'this computer';
  const nameOf = (computer: AccountsComputer) => several ? computer.name : thisComputer;
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Picked | null>(null);
  const [removing, setRemoving] = useState<Picked | null>(null);
  const [signIn, setSignIn] = useState<ComputersSignIn | null>(null);
  const outlined = useOutlined(openAt, computers);
  // The one-computer dialog, which a stopped Session shares, closes without saying how it ended.
  const signingIn = useAccountsStore(state => state.signingIn);
  const local = computers.find(computer => computer.here);
  const localId = local?.id;
  useEffect(() => {
    if (!signingIn || !localId) return;
    return () => void loadStatuses(localId);
  }, [signingIn, localId]);

  const makeDefault = (computer: AccountsComputer, account: AgentAccount) => {
    const accounts = accountsOn(computer.id);
    const previous = computer.accounts.find(item => item.vendor === account.vendor && item.isDefault);
    void orShowFailure('Could not change the default account', accounts.setDefault(account.id).then(async () => {
      const left = await accounts.leftBehind(account.id).catch((): AccountId[] => []);
      sayAccountSwitch(account, left, computer.accounts, () => {
        if (previous) void orShowFailure('Could not change the default account back', accounts.setDefault(previous.id));
      }, several ? computer.name : undefined);
    }));
  };
  /** From one computer's row: that one, with the others listed. The first login is each computer's own, so it is never the same account elsewhere. */
  const startSignIn = (account: AgentAccount, first: string, all = false) => {
    if (!several) { startAccountSignIn(account.id); return; }
    const on = isOriginalAccount(account.id) ? [first] : computers.filter(computer => computer.access === 'full').map(computer => computer.id);
    setSignIn({ id: account.id, name: account.name, on, first, all });
  };

  return (
    <SettingsPage title="Accounts" description={several ? 'Each computer signs in for itself. The ticked account is that computer’s default.' : `The ticked account is the default on ${thisComputer}.`}
      action={<Button type="button" variant="secondary" size="sm" disabled={local?.access !== 'full'} onClick={() => setAdding(true)}><Plus className="mr-1.5 h-3.5 w-3.5" />Add account</Button>}>
      <div id={settingDomId('accounts')} data-setting-id="accounts" tabIndex={-1} className="space-y-8 outline-none">
        {computers.map(computer => (
          <section key={computer.id} aria-label={several ? `Accounts on ${computer.name}` : 'Accounts'} data-computer={computer.id}
            className={cn('rounded-lg outline-offset-8 transition-[outline-color] duration-normal', outlined === computer.id ? 'outline outline-2 outline-interactive' : 'outline-transparent')}>
            {several && (
              <div className="flex items-center gap-2 pb-2">
                <MachineMark letters={computer.letters} slot={computer.slot} size="sm" presence={computer.access === 'offline' ? 'dimmed' : 'solid'} />
                <h3 className={cn('min-w-0 truncate text-sm font-semibold', computer.access === 'offline' ? 'text-text-tertiary' : 'text-text-primary')}>{computer.name}</h3>
                <ThisComputerNote computer={computer} />
                <span className="ml-auto text-right text-xs text-text-tertiary">{headNote(computer)}</span>
              </div>
            )}
            {computer.accounts.length === 0 ? <p className="flex min-h-11 items-center rounded-lg border border-dashed border-border-primary px-3.5 py-2 text-[13px] text-text-tertiary">{withoutAccounts(computer)}</p> : (
              <div className="divide-y divide-border-primary overflow-hidden rounded-lg border border-border-primary">
                {ACCOUNT_VENDORS.map(vendor => (
                  <ComputerVendor key={vendor} computer={computer} where={nameOf(computer)} accounts={computer.accounts.filter(account => account.vendor === vendor)}
                    missingElsewhere={id => !isOriginalAccount(id) && computers.some(other => other.id !== computer.id && other.access === 'full' && other.statuses[id]?.state === 'signed-out')}
                    onMakeDefault={account => makeDefault(computer, account)} onSignIn={account => startSignIn(account, computer.id)}
                    onSignInElsewhere={account => {
                      const missing = computers.find(other => other.id !== computer.id && other.access === 'full' && other.statuses[account.id]?.state === 'signed-out');
                      if (missing) startSignIn(account, missing.id, true);
                    }}
                    onRename={account => setRenaming({ computer, account })} onRemove={account => setRemoving({ computer, account })} />
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
      {adding && <AddAccountDialog computers={computers} onClose={() => setAdding(false)} onAdded={({ id, name }, on) => {
        setAdding(false);
        if (several) setSignIn({ id, name, on, first: on[0], all: true });
        else startAccountSignIn(id);
      }} />}
      {signIn && <SignInOnComputersDialog signIn={signIn} computers={computers} onClose={() => setSignIn(null)} />}
      {renaming && <RenameDialog noun="account" initialName={renaming.account.name} selectOnOpen onClose={() => setRenaming(null)}
        save={async name => { await accountsOn(renaming.computer.id).rename(renaming.account.id, name); }} />}
      <ConfirmDialog
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => { if (removing) void orShowFailure('Could not remove the account', accountsOn(removing.computer.id).remove(removing.account.id)); }}
        title={removing ? `Remove ${accountTitle(removing.account.vendor, removing.account.name)} from Pane?` : ''}
        message={removing ? [
          'It leaves the list on all your computers. Nothing is deleted or signed out: its folder and login stay on each computer.',
          `On ${nameOf(removing.computer)} that is ${removing.account.folder}. Delete it yourself if you don't want it any more.`,
          ...computers.filter(computer => computer.accounts.some(account => account.id === removing.account.id && account.isDefault))
            .map(computer => `New agents on ${nameOf(computer)} ${computer.id === removing.computer.id
              ? `will use ${accountLabel(computer.accounts, removing.account.vendor, originalAccount(removing.account.vendor))}.` : 'won\'t start until you make another account its default.'}`),
          'A Session that uses it won\'t start agents until you choose another account for it.',
        ].join('\n\n') : ''}
        confirmText="Remove from Pane"
      />
    </SettingsPage>
  );
}

/** Outlines the computer the page was opened at for a moment, and keeps it in view meanwhile, as the lists and emails come in. */
function useOutlined(openAt: string | undefined, computers: readonly AccountsComputer[]): string | undefined {
  const [outlined, setOutlined] = useState<string>();
  const listed = computers.some(computer => computer.id === openAt);
  const loading = computers.some(computer => computer.access === 'loading');
  useEffect(() => {
    if (!openAt || !listed) return;
    setOutlined(openAt);
    const timer = setTimeout(() => setOutlined(undefined), OUTLINE_MS);
    return () => clearTimeout(timer);
  }, [openAt, listed, loading]);
  useEffect(() => {
    if (outlined) document.querySelector(`[data-computer="${CSS.escape(outlined)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [outlined, computers]);
  return outlined;
}

function headNote(computer: AccountsComputer): string | null {
  switch (computer.access) {
    case 'offline': return 'Offline';
    case 'older': return `Update Pane on ${computer.name} to change these`;
    case 'view': return 'View only';
    case 'not-mine': return 'Not marked as yours';
    default: return null;
  }
}

/** The one line in place of a computer's accounts. */
function withoutAccounts(computer: AccountsComputer): ReactNode {
  const mark = 'Settings › Remote Access › Computers';
  switch (computer.access) {
    case 'offline': return 'Its accounts show here when it’s back.';
    case 'older': return 'Its Pane is too old to show its accounts here.';
    case 'view': return 'You can only view this computer, so its accounts don’t show here.';
    case 'not-mine': return `If it is yours, turn on This is my computer for it in ${mark}.`;
    case 'refused': return `It doesn’t know this computer as yours. If both are yours: on ${computer.name}, open ${mark}, expand this computer and choose This is my computer.`;
    case 'failed': return computer.problem;
    default: return 'Checking…';
  }
}

/** One vendor's accounts on a computer, named beside the first. */
function ComputerVendor({ computer, where, accounts, missingElsewhere, onMakeDefault, onSignIn, onSignInElsewhere, onRename, onRemove }: {
  computer: AccountsComputer; where: string; accounts: readonly AgentAccount[]; missingElsewhere: (id: AccountId) => boolean;
  onMakeDefault: (account: AgentAccount) => void; onSignIn: (account: AgentAccount) => void; onSignInElsewhere: (account: AgentAccount) => void; onRename: (account: AgentAccount) => void; onRemove: (account: AgentAccount) => void;
}) {
  const now = useNow();
  const { statuses } = computer;
  const current = accounts.find(account => account.isDefault);
  const better = current && betterAccount(accounts, statuses, current, now);
  const cancelled = useAccountsStore(state => state.cancelled);
  if (accounts.length === 0) return null;
  const { label } = ACCOUNT_VENDOR_INFO[accounts[0].vendor];
  const canChange = computer.access === 'full';
  return (
    <div role="group" aria-label={label}>
      {accounts.map((account, index) => {
        const status = statuses[account.id];
        const signedOut = status?.state === 'signed-out' && !account.removed;
        const usable = canUseAccount(account, status);
        const note = problemOf(account, status) ?? (cancelled === account.id && signedOut ? 'Sign-in cancelled' : undefined);
        const items: DropdownItem[] = [
          { id: 'rename', label: 'Rename…', onClick: () => onRename(account) },
          ...(account.removed ? [] : [{ id: 'sign-in', label: status?.state === 'signed-in' ? 'Sign in again…' : 'Sign in…', onClick: () => onSignIn(account) }]),
          ...(missingElsewhere(account.id) ? [{ id: 'sign-in-elsewhere', label: 'Sign in on other computers…', onClick: () => onSignInElsewhere(account) }] : []),
          ...(isOriginalAccount(account.id) || account.removed ? [] : [{ id: 'remove', label: 'Remove from Pane…', variant: 'danger' as const, separatorBefore: true, onClick: () => onRemove(account) }]),
        ];
        return (
          <div key={account.id} className="flex items-center gap-1 pr-2" data-testid="account-row" data-account={account.id}>
            <button type="button" aria-pressed={account.isDefault} title={account.isDefault ? `The default on ${where}` : canChange ? `Make default on ${where}` : undefined} disabled={!canChange || !usable}
              onClick={() => { if (!account.isDefault) onMakeDefault(account); }}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left enabled:hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive">
              <span className="flex w-[104px] flex-none items-center gap-2 text-[13px] text-text-secondary" aria-hidden="true">{index === 0 && <><span className="text-text-primary">{agentIdIcon(account.vendor, 'h-4 w-4')}</span>{label}</>}</span>
              <span className="flex h-4 w-4 flex-none items-center justify-center">{account.isDefault && <Check className="h-3.5 w-3.5 text-interactive" aria-hidden="true" />}</span>
              {/* Signed out, the button beside it says so. */}
              <AccountRow account={account} status={signedOut && canChange ? undefined : status} said={!signedOut || !canChange} best={account.id === better} now={now} detail={<>
                {status?.login && <span className="truncate text-xs text-text-tertiary" title={status.login.email} data-testid="account-email">{status.login.email}</span>}
                {note && <span className="text-xs text-text-tertiary">{note}</span>}
              </>} />
            </button>
            {canChange && <>
              {signedOut && <Button type="button" variant="secondary" size="sm" aria-label={`Sign in to ${account.name} on ${where}`} onClick={() => onSignIn(account)}>Sign in</Button>}
              {account.id === better && <Button type="button" variant="secondary" size="sm" aria-label={`Make ${account.name} the default on ${where}`} onClick={() => onMakeDefault(account)}>Make default</Button>}
              <Dropdown trigger={<Button type="button" variant="ghost" size="sm" aria-label={`Actions for ${accountTitle(account.vendor, account.name)} on ${where}`}><MoreHorizontal className="h-4 w-4" /></Button>} items={items} position="bottom-right" width="sm" />
            </>}
          </div>
        );
      })}
    </div>
  );
}

/** What the person has to know or fix about an account; undefined for one that works. */
function problemOf(account: AgentAccount, status: AgentAccountStatus | undefined): string | undefined {
  if (account.removed) return 'Removed on another computer. Agents won\'t start until you make another account the default.';
  if (status?.state === 'other-login') return `${ACCOUNT_VENDOR_INFO[account.vendor].tool} uses ${status.detail}, not this login`;
  return status?.state === 'unknown' ? status.detail : undefined;
}
