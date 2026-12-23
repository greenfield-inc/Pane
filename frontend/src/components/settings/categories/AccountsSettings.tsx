import { useEffect, useState, type FormEvent } from 'react';
import { Check, Lock, LogIn, MoreHorizontal, Plus } from 'lucide-react';
import { ACCOUNT_VENDOR_INFO, ACCOUNT_VENDORS, accountNameProblem, accountTitle, isOriginalAccount, type AccountVendor, type AgentAccount, type AgentAccountStatus } from '../../../../../shared/types/agentAccounts';
import { accountLabel, accountsAnswer, openAccountSignIn, orShowFailure, useAccountsStore, useThisComputer } from '../../../stores/accountsStore';
import { cn } from '../../../utils/cn';
import { afterLeavingSettings } from '../../../utils/settingsExit';
import { ConfirmDialog } from '../../ConfirmDialog';
import { RenameDialog } from '../../CompactSessionMenu';
import { AccountMark } from '../../ui/AccountMark';
import { agentIdIcon } from '../../ui/brandIconRegistry';
import { Button } from '../../ui/Button';
import { Dropdown, type DropdownItem } from '../../ui/Dropdown';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../ui/Modal';
import { settingDomId } from '../catalog';
import { SettingsPage } from '../SettingRow';

const signIn = (account: Pick<AgentAccount, 'id'>) => afterLeavingSettings(() => {
  void orShowFailure('Could not open the sign-in', openAccountSignIn(account.id));
});

/** Settings › Accounts (docs/ACCOUNTS.md): the person's Claude and ChatGPT accounts on this computer. */
export function AccountsSettings() {
  const { accounts, loaded, statuses, error } = useAccountsStore();
  const thisComputer = useThisComputer();
  const [adding, setAdding] = useState<AccountVendor | null>(null);
  const [renaming, setRenaming] = useState<AgentAccount | null>(null);
  const [removing, setRemoving] = useState<AgentAccount | null>(null);
  // Asks the tools when the page opens and when an account comes or goes; there is no timer.
  const shown = accounts.map(account => account.id).join();
  useEffect(() => { if (shown) void useAccountsStore.getState().loadStatuses(); }, [shown]);

  const change = (action: Promise<object>, failure: string) => {
    void orShowFailure(failure, action.then(() => useAccountsStore.getState().load()));
  };

  return (
    <SettingsPage title="Accounts" description={`Your Claude and ChatGPT subscriptions. Each computer signs in for itself: the vendor's own tool keeps the login on ${thisComputer}, and Pane keeps only the name.`}>
      {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      <div id={settingDomId('accounts')} data-setting-id="accounts" tabIndex={-1} className="space-y-8 outline-none">
        {loaded && !error && ACCOUNT_VENDORS.map(vendor => {
          const { label } = ACCOUNT_VENDOR_INFO[vendor];
          const own = accounts.filter(account => account.vendor === vendor);
          return (
            <section key={vendor} aria-label={`${label} accounts`}>
              <div className="flex items-center gap-2 border-b border-border-primary pb-2">
                <span className="text-text-primary">{agentIdIcon(vendor, 'h-4 w-4')}</span>
                <h3 className="text-sm font-semibold text-text-primary">{label}</h3>
                <span className="text-xs text-text-tertiary">{own.length}</span>
                <Button type="button" variant="secondary" size="sm" className="ml-auto" onClick={() => setAdding(vendor)}><Plus className="mr-1.5 h-3.5 w-3.5" />Add a {label} account</Button>
              </div>
              <div className="divide-y divide-border-primary">
                {own.map(account => <AccountRow key={account.id} account={account} status={statuses[account.id]} thisComputer={thisComputer}
                  onMakeDefault={() => change(accountsAnswer(window.electronAPI?.accounts?.setDefault(account.id)), 'Could not change the default account')}
                  onRename={() => setRenaming(account)} onRemove={() => setRemoving(account)} />)}
              </div>
            </section>
          );
        })}
      </div>
      <div className="flex gap-3 rounded-lg border border-border-primary bg-surface-secondary px-4 py-3 text-xs leading-relaxed text-text-secondary">
        <Lock className="mt-0.5 h-4 w-4 flex-none text-text-tertiary" aria-hidden="true" />
        <p><strong className="font-semibold text-text-primary">Pane never holds a login.</strong> "Sign in" opens a tab where Claude Code or Codex signs in by itself, into its own folder on {thisComputer}. Names sync to your other computers; logins never leave the computer they were made on. Pane never switches accounts by itself.</p>
      </div>
      {adding && <AddAccountDialog vendor={adding} taken={accounts.filter(account => account.vendor === adding && !account.removed).map(account => account.name)} onClose={() => setAdding(null)} />}
      {renaming && <RenameDialog noun="account" initialName={renaming.name} selectOnOpen onClose={() => setRenaming(null)}
        save={async name => { await accountsAnswer(window.electronAPI?.accounts?.rename(renaming.id, name)); await useAccountsStore.getState().load(); }} />}
      <ConfirmDialog
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => { if (removing) change(accountsAnswer(window.electronAPI?.accounts?.remove(removing.id)), 'Could not remove the account'); }}
        title={removing ? `Remove ${accountTitle(removing.vendor, removing.name)} from Pane?` : ''}
        message={removing ? [
          'It leaves the list on all your computers. Nothing is deleted or signed out: its folder and login stay on each computer.',
          `Here that is ${removing.folder}. Delete it yourself if you don't want it any more.`,
          removing.isDefault ? `New agents on ${thisComputer} will use ${accountLabel(accounts, removing.vendor, `${removing.vendor}/main`)}.` : '',
          'A Session that uses it won\'t start agents until you choose another account for it.',
        ].filter(Boolean).join('\n\n') : ''}
        confirmText="Remove from Pane"
      />
    </SettingsPage>
  );
}

function AccountRow({ account, status, thisComputer, onMakeDefault, onRename, onRemove }: {
  account: AgentAccount; status: AgentAccountStatus | undefined; thisComputer: string; onMakeDefault: () => void; onRename: () => void; onRemove: () => void;
}) {
  const title = accountTitle(account.vendor, account.name);
  const signedIn = status?.state === 'signed-in';
  const items: DropdownItem[] = [
    { id: 'rename', label: 'Rename…', onClick: onRename },
    ...(account.removed ? [] : [{ id: 'sign-in', label: signedIn ? 'Sign in again…' : 'Sign in…', onClick: () => signIn(account) }]),
    ...(isOriginalAccount(account.id) || account.removed ? [] : [{ id: 'remove', label: 'Remove from Pane…', variant: 'danger' as const, separatorBefore: true, onClick: onRemove }]),
  ];
  return (
    <div className="flex min-h-[74px] items-center gap-3 py-3" data-testid="account-row" data-account={account.id}>
      <span className="flex h-8 w-8 flex-none items-center justify-center rounded-lg border border-border-primary bg-surface-secondary text-text-primary"><AccountMark vendor={account.vendor} size="h-4 w-4" /></span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium text-text-primary" title={title}>{title}</span>
          {status?.plan && <span className="flex-none rounded-full border border-border-primary px-2 text-[11px] leading-[18px] text-text-secondary">{status.plan}</span>}
        </div>
        <StatusLine account={account} status={status} thisComputer={thisComputer} />
      </div>
      {signedIn && status.week && <WeekUsage {...status.week} />}
      <div className="flex flex-none items-center justify-end sm:min-w-36">
        {account.isDefault && !account.removed
          ? <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-interactive/30 bg-interactive/10 px-2 text-[11px] font-medium leading-5 text-interactive-on-tint"><Check className="h-3 w-3" aria-hidden="true" />Default on {thisComputer}</span>
          : status?.state === 'signed-out' ? <Button type="button" variant="secondary" size="sm" onClick={() => signIn(account)}><LogIn className="mr-1.5 h-3.5 w-3.5" />Sign in on {thisComputer}</Button>
            : signedIn ? <Button type="button" variant="ghost" size="sm" onClick={onMakeDefault}>Make default</Button> : null}
      </div>
      <Dropdown trigger={<Button type="button" variant="ghost" size="sm" aria-label={`Actions for ${title}`}><MoreHorizontal className="h-4 w-4" /></Button>} items={items} position="bottom-right" width="sm" />
    </div>
  );
}

function StatusLine({ account, status, thisComputer }: { account: AgentAccount; status: AgentAccountStatus | undefined; thisComputer: string }) {
  const { tool } = ACCOUNT_VENDOR_INFO[account.vendor];
  const text = account.removed ? 'Removed on another computer. Agents won\'t start until you make another account the default.'
    : !status ? `Checking with ${tool}…`
      : status.state === 'signed-in' ? `Signed in on ${thisComputer}`
        : status.state === 'signed-out' ? `Not signed in on ${thisComputer}`
          : status.state === 'other-login' ? `${tool} uses ${status.detail}, not this login`
            : status.detail ?? `Pane could not ask ${tool}`;
  const warns = account.removed || status?.state === 'other-login' || (account.isDefault && status?.state === 'signed-out');
  return (
    <p className={cn('mt-0.5 flex items-center gap-1.5 text-xs', warns ? 'text-status-warning' : 'text-text-tertiary')}>
      <span aria-hidden="true" className={cn('h-2 w-2 flex-none rounded-full border', !account.removed && status?.state === 'signed-in' ? 'border-status-success bg-status-success' : warns ? 'border-status-warning' : 'border-text-tertiary')} />
      <span>{text}</span>
    </p>
  );
}

function WeekUsage({ leftPercent, resets }: { leftPercent: number; resets?: string }) {
  return (
    <div className="w-44 flex-none text-xs" data-testid="account-week">
      <div className="flex justify-between text-text-secondary"><span>This week</span><span className="font-medium text-text-primary">{leftPercent}% left</span></div>
      <div className="my-1 h-1 overflow-hidden rounded-full bg-surface-tertiary"><div className={cn('h-full rounded-full', leftPercent <= 10 ? 'bg-status-error' : 'bg-status-success')} style={{ width: `${leftPercent}%` }} /></div>
      {resets && <div className="text-text-tertiary">Resets {resets}</div>}
    </div>
  );
}

function AddAccountDialog({ vendor, taken, onClose }: { vendor: AccountVendor; taken: readonly string[]; onClose: () => void }) {
  const { label, tool } = ACCOUNT_VENDOR_INFO[vendor];
  const thisComputer = useThisComputer();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const problem = name.trim() ? accountNameProblem(name, taken) : null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (accountNameProblem(name, taken)) return;
    setBusy(true);
    try {
      const account = await accountsAnswer(window.electronAPI?.accounts?.add(vendor, name));
      onClose();
      signIn(account);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'The account was not saved.');
      setBusy(false);
    }
  };
  return (
    <Modal isOpen onClose={() => { if (!busy) onClose(); }} size="md" ariaLabel={`Add a ${label} account`}>
      <form onSubmit={event => void submit(event)}>
        <ModalHeader title={`Add a ${label} account`} />
        <ModalBody>
          <div className="space-y-5 text-sm text-text-secondary">
            <div>
              <label htmlFor="account-name" className="mb-1.5 block font-medium text-text-primary">Name it</label>
              <div className="flex h-9 items-center rounded-md border border-border-primary bg-surface-secondary pl-3 focus-within:ring-2 focus-within:ring-interactive">
                <span className="whitespace-pre text-text-tertiary">{label} · </span>
                <input id="account-name" autoFocus value={name} onChange={event => { setName(event.target.value); setFailure(null); }} placeholder="work" autoComplete="off" spellCheck={false}
                  aria-invalid={problem !== null} aria-describedby="account-name-note" className="h-full min-w-0 flex-1 bg-transparent pr-3 text-text-primary placeholder:text-text-muted focus:outline-none" />
              </div>
              <p id="account-name-note" className={cn('mt-1.5 text-xs', problem || failure ? 'text-status-error' : 'text-text-tertiary')}>{problem ?? failure ?? 'The name shows on your other computers too. Each one signs in for itself.'}</p>
            </div>
            <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed">
              <li>Pane makes a folder for it on {thisComputer}, with your own {tool} setup linked in.</li>
              <li>A tab opens and runs {tool}'s own sign-in there. You finish in your browser.</li>
              <li>The tab closes once {tool} says you're signed in. Your default account stays the default.</li>
            </ol>
          </div>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" disabled={busy || accountNameProblem(name, taken) !== null}>Open sign-in tab</Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
