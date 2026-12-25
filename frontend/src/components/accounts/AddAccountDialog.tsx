import { useState, type FormEvent } from 'react';
import { ACCOUNT_VENDOR_INFO, ACCOUNT_VENDORS, accountNameProblem, type AccountId, type AccountVendor } from '../../../../shared/types/agentAccounts';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { accountsOn, type AccountsAccess, type AccountsComputer } from '../../stores/computerAccountsStore';
import { cn } from '../../utils/cn';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { MachineMark } from '../machines/MachineMark';
import { SegmentedControl } from '../settings/SettingsControls';
import { agentIdIcon } from '../ui/brandIconRegistry';
import { Button } from '../ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { ThisComputerNote } from './ThisComputerNote';

/** Why a computer can't be ticked. */
const NOT_NOW = {
  loading: 'Checking…', offline: 'Offline. Sign in when it’s back', older: 'Update Pane there first', view: 'View only',
  'not-mine': 'Not marked as yours', refused: 'Doesn’t know this computer as yours', failed: 'Not reached',
} satisfies Record<Exclude<AccountsAccess, 'full'>, string>;

/** Names an account once, for every computer, and says which computers to sign in on now. */
export function AddAccountDialog({ computers, onAdded, onClose }: {
  computers: readonly AccountsComputer[]; onAdded: (account: { id: AccountId; name: string }, on: string[]) => void; onClose: () => void;
}) {
  const [vendor, setVendor] = useState<AccountVendor>(ACCOUNT_VENDORS[0]);
  const [name, setName] = useState('');
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { label } = ACCOUNT_VENDOR_INFO[vendor];
  const picked = computers.filter(computer => computer.access === 'full' && !left.has(computer.id)).map(computer => computer.id);
  // The name goes to every computer, so it must be free on each.
  const taken = computers.flatMap(computer => computer.accounts.filter(account => account.vendor === vendor && !account.removed).map(account => account.name));
  const problem = accountNameProblem(name, taken);
  const said = (name.trim() && problem) || failure;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || picked.length === 0) return;
    setBusy(true);
    try {
      const { id } = await accountsOn(LOCAL_MACHINE_ID).add(vendor, name);
      onAdded({ id, name: name.trim() }, picked);
    } catch (error) {
      setFailure(ipcErrorMessage(error, 'The account was not saved.'));
      setBusy(false);
    }
  };
  const toggle = (id: string) => setLeft(current => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return (
    <Modal isOpen onClose={() => { if (!busy) onClose(); }} size="md" ariaLabel="Add an account">
      <form onSubmit={event => void submit(event)}>
        <ModalHeader title="Add an account" />
        <ModalBody>
          <div className="space-y-5 text-sm text-text-secondary">
            <div className="max-w-xs">
              <SegmentedControl label="Which" value={vendor} onChange={setVendor}
                options={ACCOUNT_VENDORS.map(id => ({ id, label: <span className="inline-flex items-center gap-1.5">{agentIdIcon(id, 'h-3.5 w-3.5')}{ACCOUNT_VENDOR_INFO[id].label}</span> }))} />
            </div>
            <div>
              <label htmlFor="account-name" className="mb-1.5 block font-medium text-text-primary">Name it</label>
              <div className="flex h-9 items-center rounded-md border border-border-primary bg-surface-secondary pl-3 focus-within:ring-2 focus-within:ring-interactive">
                <span className="whitespace-pre text-text-tertiary">{label} · </span>
                <input id="account-name" autoFocus value={name} onChange={event => { setName(event.target.value); setFailure(null); }} placeholder="work" autoComplete="off" spellCheck={false}
                  aria-invalid={!!said} aria-describedby="account-name-note" className="h-full min-w-0 flex-1 bg-transparent pr-3 text-text-primary placeholder:text-text-muted focus:outline-none" />
              </div>
              <p id="account-name-note" className="mt-1.5 text-xs text-status-error empty:hidden">{said}</p>
            </div>
            {computers.length > 1 && (
              <fieldset>
                <legend className="mb-1.5 font-medium text-text-primary">Sign in on</legend>
                <div className="overflow-hidden rounded-lg border border-border-primary">
                  {computers.map(computer => {
                    const usable = computer.access === 'full';
                    return (
                      <label key={computer.id} className={cn('flex min-h-10 items-center gap-2 px-3 text-[13px]', usable ? 'cursor-pointer text-text-primary hover:bg-surface-hover' : 'text-text-tertiary')}>
                        <input type="checkbox" checked={picked.includes(computer.id)} disabled={!usable} onChange={() => toggle(computer.id)} className="h-4 w-4 flex-none accent-interactive disabled:opacity-40" />
                        <MachineMark letters={computer.letters} slot={computer.slot} size="sm" presence={usable ? 'solid' : 'dimmed'} />
                        <span className="min-w-0 truncate">{computer.name}</span><ThisComputerNote computer={computer} />
                        {computer.access !== 'full' && <span className="ml-auto flex-none text-xs">{NOT_NOW[computer.access]}</span>}
                      </label>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-xs text-text-tertiary">Each computer signs in for itself, one after another.</p>
              </fieldset>
            )}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" disabled={busy || problem !== null || picked.length === 0}>Continue to sign in</Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
