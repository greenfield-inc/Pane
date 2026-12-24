import { useEffect, useState, type FormEvent } from 'react';
import { Check, MoreHorizontal, Plus } from 'lucide-react';
import { betterAccount, canUseAccount } from '../../../../../shared/accountLimits';
import { ACCOUNT_VENDOR_INFO, ACCOUNT_VENDORS, accountNameProblem, accountTitle, isOriginalAccount, type AccountVendor, type AgentAccount, type AgentAccountStatus } from '../../../../../shared/types/agentAccounts';
import { accountLabel, accountsAnswer, announceAccountSwitch, orShowFailure, startAccountSignIn, useAccountsStore, useThisComputer } from '../../../stores/accountsStore';
import { cn } from '../../../utils/cn';
import { AccountRow } from '../../accounts/AccountUsage';
import { ConfirmDialog } from '../../ConfirmDialog';
import { RenameDialog } from '../../CompactSessionMenu';
import { agentIdIcon } from '../../ui/brandIconRegistry';
import { useNow } from '../../notify/useNow';
import { Button } from '../../ui/Button';
import { Dropdown, type DropdownItem } from '../../ui/Dropdown';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../ui/Modal';
import { settingDomId } from '../catalog';
import { SettingsPage } from '../SettingRow';

/** Settings › Accounts (docs/ACCOUNTS.md): the person's Claude and ChatGPT accounts on this computer. */
export function AccountsSettings() {
  const { accounts, loaded, statuses, error } = useAccountsStore();
  const thisComputer = useThisComputer();
  const now = useNow();
  const [adding, setAdding] = useState<AccountVendor | null>(null);
  const [renaming, setRenaming] = useState<AgentAccount | null>(null);
  const [removing, setRemoving] = useState<AgentAccount | null>(null);
  // Asks the tools when the page opens and when an account comes or goes; there is no timer.
  const shown = accounts.map(account => account.id).join();
  useEffect(() => { if (shown) void useAccountsStore.getState().loadStatuses(); }, [shown]);

  const change = (action: Promise<object>, failure: string) => {
    void orShowFailure(failure, action.then(() => useAccountsStore.getState().load()));
  };
  const setDefault = async (account: AgentAccount) => {
    await accountsAnswer(window.electronAPI?.accounts?.setDefault(account.id));
    await useAccountsStore.getState().load();
  };
  const makeDefault = (account: AgentAccount, previous: AgentAccount | undefined) => {
    void orShowFailure('Could not change the default account', setDefault(account).then(() => announceAccountSwitch(account, () => {
      if (previous) void orShowFailure('Could not change the default account back', setDefault(previous));
    })));
  };

  return (
    <SettingsPage title="Accounts" description={`Each computer signs in for itself. The ticked account is the default on ${thisComputer}.`}>
      {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      <div id={settingDomId('accounts')} data-setting-id="accounts" tabIndex={-1} className="space-y-8 outline-none">
        {loaded && !error && ACCOUNT_VENDORS.map(vendor => {
          const { label } = ACCOUNT_VENDOR_INFO[vendor];
          const own = accounts.filter(account => account.vendor === vendor);
          const current = own.find(account => account.isDefault);
          const better = current && betterAccount(own, statuses, current, now);
          return (
            <section key={vendor} aria-label={`${label} accounts`}>
              <div className="flex items-center gap-2 pb-2">
                <span className="text-text-primary">{agentIdIcon(vendor, 'h-4 w-4')}</span>
                <h3 className="text-sm font-semibold text-text-primary">{label}</h3>
                <Button type="button" variant="ghost" size="sm" className="ml-auto" aria-label={`Add account to ${label}`} onClick={() => setAdding(vendor)}><Plus className="mr-1.5 h-3.5 w-3.5" />Add account</Button>
              </div>
              <div className="overflow-hidden rounded-lg border border-border-primary">
                {own.map(account => <SettingsAccount key={account.id} account={account} status={statuses[account.id]} thisComputer={thisComputer} best={account.id === better} now={now}
                  onMakeDefault={() => makeDefault(account, current)} onRename={() => setRenaming(account)} onRemove={() => setRemoving(account)} />)}
              </div>
            </section>
          );
        })}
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

function SettingsAccount({ account, status, thisComputer, best, now, onMakeDefault, onRename, onRemove }: {
  account: AgentAccount; status: AgentAccountStatus | undefined; thisComputer: string; best: boolean; now: number; onMakeDefault: () => void; onRename: () => void; onRemove: () => void;
}) {
  const title = accountTitle(account.vendor, account.name);
  const signedOut = status?.state === 'signed-out' && !account.removed;
  const note = useProblem(account, status);
  const items: DropdownItem[] = [
    { id: 'rename', label: 'Rename…', onClick: onRename },
    ...(account.removed ? [] : [{ id: 'sign-in', label: status?.state === 'signed-in' ? 'Sign in again…' : 'Sign in…', onClick: () => startAccountSignIn(account.id) }]),
    ...(isOriginalAccount(account.id) || account.removed ? [] : [{ id: 'remove', label: 'Remove from Pane…', variant: 'danger' as const, separatorBefore: true, onClick: onRemove }]),
  ];
  return (
    <div className="flex items-center gap-1 pr-2" data-testid="account-row" data-account={account.id}>
      <button type="button" aria-pressed={account.isDefault} title={account.isDefault ? `The default on ${thisComputer}` : `Make default on ${thisComputer}`} disabled={!canUseAccount(account, status)}
        onClick={() => { if (!account.isDefault) onMakeDefault(); }}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left enabled:hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive">
        <span className="flex h-4 w-4 flex-none items-center justify-center">{account.isDefault && <Check className="h-3.5 w-3.5 text-interactive" aria-hidden="true" />}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          {/* Signed out, the button beside it says so. */}
          <AccountRow account={account} status={signedOut ? undefined : status} said={!signedOut} best={best} now={now} />
          {note && <span className="text-xs text-text-tertiary">{note}</span>}
        </span>
      </button>
      {signedOut && <Button type="button" variant="secondary" size="sm" aria-label={`Sign in to ${account.name}`} onClick={() => startAccountSignIn(account.id)}>Sign in</Button>}
      <Dropdown trigger={<Button type="button" variant="ghost" size="sm" aria-label={`Actions for ${title}`}><MoreHorizontal className="h-4 w-4" /></Button>} items={items} position="bottom-right" width="sm" />
    </div>
  );
}

/** What the person has to know or fix about an account; undefined for one that works. */
function useProblem(account: AgentAccount, status: AgentAccountStatus | undefined): string | undefined {
  const cancelled = useAccountsStore(state => state.cancelled === account.id);
  if (account.removed) return 'Removed on another computer. Agents won\'t start until you make another account the default.';
  if (status?.state === 'other-login') return `${ACCOUNT_VENDOR_INFO[account.vendor].tool} uses ${status.detail}, not this login`;
  if (status?.state === 'unknown') return status.detail;
  return cancelled && status?.state === 'signed-out' ? 'Sign-in cancelled' : undefined;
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
      startAccountSignIn(account.id);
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
              <li>{tool}'s own sign-in starts there. You finish in your browser.</li>
              <li>Your default account stays the default.</li>
            </ol>
          </div>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" disabled={busy || accountNameProblem(name, taken) !== null}>Continue to sign in</Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
