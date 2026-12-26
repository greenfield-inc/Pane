import type { ReactNode } from 'react';
import { LogIn } from 'lucide-react';
import { ACCOUNT_VENDOR_INFO, accountVendor, type AccountId } from '../../../../shared/types/agentAccounts';
import type { ToolPanel } from '../../../../shared/types/panels';
import { panelApi } from '../../services/panelApi';
import { accountLabel, orShowFailure, useAccountsStore, useThisComputer } from '../../stores/accountsStore';
import { Button } from '../ui/Button';

/** A sign-in tab: the vendor's own sign-in under a bar saying whose it is. Pane closes the tab once the tool says it is signed in. */
export function AccountSignInView({ panel, account, children }: { panel: ToolPanel; account: AccountId; children: ReactNode }) {
  const accounts = useAccountsStore(state => state.accounts);
  const thisComputer = useThisComputer();
  const vendor = accountVendor(account);
  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-testid="account-sign-in">
      <div className="flex flex-none items-center gap-3 border-b border-interactive/30 bg-interactive/10 px-4 py-2 text-xs text-text-secondary">
        <LogIn className="h-4 w-4 flex-none text-interactive" aria-hidden="true" />
        <p className="min-w-0 flex-1"><strong className="font-semibold text-text-primary">Signing in {accountLabel(accounts, vendor, account)} on {thisComputer}.</strong> This is {ACCOUNT_VENDOR_INFO[vendor].tool}'s own sign-in. It keeps the login in its own folder; Pane only records the name.</p>
        <Button type="button" variant="secondary" size="sm" onClick={() => void orShowFailure('Could not close the sign-in', panelApi.deletePanel(panel.id))}>Cancel</Button>
      </div>
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  );
}
