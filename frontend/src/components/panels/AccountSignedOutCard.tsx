import { useEffect, useState, type ReactNode } from 'react';
import { ChevronsUpDown, LogIn } from 'lucide-react';
import { ACCOUNT_VENDOR_INFO, accountVendor, type AccountId } from '../../../../shared/types/agentAccounts';
import type { ToolPanel } from '../../../../shared/types/panels';
import { useCommittedRef } from '../../hooks/useCommittedRef';
import { accountLabel, accountsAnswer, orShowFailure, startAccountSignIn, useAccountsStore, useThisComputer } from '../../stores/accountsStore';
import { useShownComputer } from '../../stores/computerAccountsStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { requestOpenSettings } from '../../utils/openSettings';
import { AccountMark } from '../ui/AccountMark';
import { Button } from '../ui/Button';
import { Dropdown, type DropdownItem } from '../ui/Dropdown';

/** In place of an agent that wasn't started because its account is signed out. The agent starts by itself once that changes. `fallback` shows when Pane can't tell which account it is. */
export function AccountSignedOutCard({ panel, fallback, onRetry }: { panel: ToolPanel; fallback: ReactNode; onRetry: () => void }) {
  const accounts = useAccountsStore(state => state.accounts);
  const session = useOrchestrationSessionStore(state => state.sessions.find(item => item.internalSessionId === panel.sessionId));
  const thisComputer = useThisComputer();
  const computer = useShownComputer();
  const [id, setId] = useState<AccountId | null>();
  useEffect(() => {
    let current = true;
    void accountsAnswer(window.electronAPI?.accounts?.forTab(panel.id)).then(answer => answer.id ?? null, () => null).then(found => { if (current) setId(found); });
    return () => { current = false; };
  }, [panel.id]);
  const retry = useCommittedRef(onRetry);
  useEffect(() => window.electronAPI?.events?.onAccountsChanged?.(() => retry.current()), [retry]);
  if (!id) return id === null ? fallback : null;
  const vendor = accountVendor(id);
  const { tool } = ACCOUNT_VENDOR_INFO[vendor];
  const manage: DropdownItem = { id: 'manage', label: 'Manage accounts…', separatorBefore: true, onClick: () => requestOpenSettings({ category: 'accounts', machine: computer?.id }) };
  const others = accounts.filter(account => account.vendor === vendor && account.id !== id && !account.removed).map((account): DropdownItem => ({
    id: account.id,
    label: accountLabel(accounts, vendor, account.id),
    onClick: () => void orShowFailure('Could not change the Session\'s account',
      useOrchestrationSessionStore.getState().update({ sessionId: session?.id ?? '' }, { accounts: { ...session?.accounts, [vendor]: account.id } }).then(onRetry)),
  }));
  const another = <Button type="button" variant="secondary" onClick={session ? undefined : manage.onClick}><ChevronsUpDown className="mr-1.5 h-3.5 w-3.5" />Use another account</Button>;
  return (
    <div className="flex h-full items-start justify-center overflow-auto p-4 pt-[10vh]">
      <section role="alert" data-testid="account-signed-out" className="flex w-full max-w-xl gap-4 rounded-xl border border-border-primary bg-surface-primary p-5 text-sm text-text-secondary">
        <span className="flex h-8 w-8 flex-none items-center justify-center rounded-lg border border-border-primary bg-surface-secondary text-text-primary"><AccountMark vendor={vendor} size="h-4 w-4" /></span>
        <div className="min-w-0">
          <p className="font-semibold text-text-primary">{accountLabel(accounts, vendor, id)} isn't signed in on {thisComputer}</p>
          <p className="mt-1">{session ? `This Session uses it, so ${tool} hasn't started.` : `This tab uses it, so ${tool} hasn't started.`} Pane won't move it to another account by itself.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button type="button" onClick={() => startAccountSignIn(id)}><LogIn className="mr-1.5 h-3.5 w-3.5" />Sign in…</Button>
            {session ? <Dropdown trigger={another} items={[...others, manage]} position="bottom-left" /> : another}
            <Button type="button" variant="ghost" onClick={onRetry}>Retry</Button>
          </div>
        </div>
      </section>
    </div>
  );
}
