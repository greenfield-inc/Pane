import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, ChevronRight, CircleUser, Settings } from 'lucide-react';
import { ACCOUNT_VENDOR_INFO, ACCOUNT_VENDORS, type AccountId, type AccountVendor, type AgentAccountStatus } from '../../../shared/types/agentAccounts';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { accountLabel, defaultAccount, orShowFailure, sessionAccount, useAccountsStore, useThisComputer } from '../stores/accountsStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { cn } from '../utils/cn';
import { requestOpenSettings } from '../utils/openSettings';
import { PopoverButton, TerminalPopover } from './terminal/TerminalPopover';
import { AccountMark } from './ui/AccountMark';

/** The vendors a Session can choose for: those with more than one account, or with a choice to undo. */
function vendorsToChoose(session: OrchestrationSessionSummary, accounts: ReturnType<typeof useAccountsStore.getState>['accounts']): AccountVendor[] {
  return ACCOUNT_VENDORS.filter(vendor => accounts.filter(account => account.vendor === vendor).length > 1 || session.accounts?.[vendor]);
}

/** Account › in a Session's menu. Someone with one login per tool never sees it. */
export function SessionAccountMenuItem({ session, onClose }: { session: OrchestrationSessionSummary; onClose: () => void }) {
  const accounts = useAccountsStore(state => state.accounts);
  const [submenu, setSubmenu] = useState<{ x: number; y: number; focus: boolean } | null>(null);
  const itemRef = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const vendors = vendorsToChoose(session, accounts);
  if (vendors.length === 0) return null;
  const chosen = vendors.flatMap(vendor => sessionAccount(session, accounts, vendor) ?? []);
  const open = (focus: boolean) => {
    const bounds = itemRef.current?.getBoundingClientRect();
    if (bounds) setSubmenu({ x: bounds.right + 4, y: bounds.top - 6, focus });
  };
  return (<>
    <PopoverButton
      ref={itemRef}
      role="menuitem"
      aria-haspopup="menu"
      aria-expanded={submenu !== null}
      data-testid="session-account"
      onClick={() => open(true)}
      onMouseEnter={() => { clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => open(false), 120); }}
      onMouseLeave={() => clearTimeout(hoverTimer.current)}
      onKeyDown={event => { if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); open(true); } }}
    >
      <span className="flex items-center gap-2">
        <CircleUser className="h-4 w-4 shrink-0" />
        <span className="flex-1">Account</span>
        <span className="min-w-0 max-w-24 truncate text-[11px] text-text-tertiary">
          {chosen.length === 1 ? accounts.find(account => account.id === chosen[0])?.name ?? chosen[0].split('/')[1] : chosen.length > 1 ? `${chosen.length} chosen` : 'default'}
        </span>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
      </span>
    </PopoverButton>
    {submenu && <AccountSubmenu session={session} vendors={vendors} {...submenu} flipY={(itemRef.current?.getBoundingClientRect().bottom ?? submenu.y) + 6}
      onBack={() => { setSubmenu(null); itemRef.current?.focus(); }} onClose={onClose} />}
  </>);
}

function statusLine(status: AgentAccountStatus | undefined, thisComputer: string): string {
  if (!status) return 'Checking…';
  switch (status.state) {
    case 'signed-out': return `Not signed in on ${thisComputer}`;
    case 'other-login': return `Not used: ${status.detail} comes first`;
    case 'unknown': return 'Could not check its sign-in';
    case 'signed-in': return status.week ? `${status.week.leftPercent}% left this week` : `Signed in on ${thisComputer}`;
  }
}

function AccountSubmenu({ session, vendors, x, y, flipY, focus, onBack, onClose }: {
  session: OrchestrationSessionSummary; vendors: AccountVendor[]; x: number; y: number; flipY: number; focus: boolean; onBack: () => void; onClose: () => void;
}) {
  const { accounts, statuses } = useAccountsStore();
  const thisComputer = useThisComputer();
  const listRef = useRef<HTMLDivElement>(null);
  const items = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
  useEffect(() => { void useAccountsStore.getState().loadStatuses(); }, []);
  useEffect(() => { if (focus) listRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus(); }, [focus]);

  const pick = (vendor: AccountVendor, id: AccountId | null) => {
    const { [vendor]: _previous, ...others } = session.accounts ?? {};
    onClose();
    void orShowFailure('Could not change the Session\'s account', useOrchestrationSessionStore.getState().update({ sessionId: session.id }, { accounts: id ? { ...others, [vendor]: id } : others }));
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const index = list.findIndex(item => item === document.activeElement);
    if (event.key === 'ArrowDown') { event.preventDefault(); list[(index + 1) % list.length]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); list[(index - 1 + list.length) % list.length]?.focus(); }
    else if (event.key === 'ArrowLeft' || event.key === 'Escape') { event.preventDefault(); onBack(); }
    // Every key stays in the submenu: the Session menu under it moves its own focus on arrows.
    event.stopPropagation();
  };

  return (
    <TerminalPopover visible submenu x={x} y={y} flipY={flipY} onClose={onBack} className="w-[300px]">
      <div ref={listRef} role="menu" aria-label="Account" data-testid="session-account-menu" onKeyDown={handleKeyDown}>
        {vendors.map(vendor => {
          const { label } = ACCOUNT_VENDOR_INFO[vendor];
          const fallback = defaultAccount(accounts, vendor);
          const chosen = session.accounts?.[vendor];
          const left = statuses[fallback]?.week?.leftPercent;
          return (
            <div key={vendor} role="group" aria-label={`${label} for this Session`}>
              <div className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-text-tertiary">{label} for this Session</div>
              <Choice checked={!chosen} title={thisComputer === 'this Mac' ? 'Mac default' : 'Computer default'}
                detail={`${accountLabel(accounts, vendor, fallback)}${left === undefined ? '' : ` · ${left}% left`}`} onPick={() => pick(vendor, null)} />
              {accounts.filter(account => account.vendor === vendor && !account.removed && (account.id !== fallback || account.id === chosen)).map(account => {
                const status = statuses[account.id];
                return <Choice key={account.id} checked={chosen === account.id} title={accountLabel(accounts, vendor, account.id)} detail={statusLine(status, thisComputer)}
                  unavailable={status?.state === 'signed-out' || status?.state === 'other-login'} onPick={() => pick(vendor, account.id)} />;
              })}
              {chosen && !accounts.some(account => account.id === chosen && !account.removed)
                && <Choice checked title={accountLabel(accounts, vendor, chosen)} detail="Removed from Pane. Choose another account." unavailable onPick={() => undefined} />}
            </div>
          );
        })}
        <div role="separator" className="my-1 border-t border-border-primary" />
        <p className="px-3 py-1.5 pl-9 text-[12px] leading-snug text-text-tertiary">Its orchestrator and every worker it starts use this account. Takes effect as each agent starts.</p>
        <div role="separator" className="my-1 border-t border-border-primary" />
        <PopoverButton role="menuitem" onClick={() => { onClose(); requestOpenSettings({ category: 'accounts' }); }}>
          <span className="flex items-center gap-2 pl-6"><Settings className="h-4 w-4" />Manage accounts…</span>
        </PopoverButton>
      </div>
    </TerminalPopover>
  );
}

function Choice({ checked, title, detail, unavailable = false, onPick }: { checked: boolean; title: string; detail: string; unavailable?: boolean; onPick: () => void }) {
  return (
    <PopoverButton
      role="menuitemradio"
      aria-checked={checked}
      // Focusable while unavailable, so arrow keys reach it and its reason is announced.
      aria-disabled={unavailable || undefined}
      title={detail}
      className={cn('py-1.5', unavailable && 'cursor-not-allowed')}
      onClick={() => { if (!unavailable) onPick(); }}
    >
      <span className="flex items-center gap-2">
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">{checked && <Check className="h-3.5 w-3.5 text-interactive" aria-hidden="true" />}</span>
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className={cn('truncate text-[13px]', unavailable && 'text-text-tertiary')}>{title}</span>
          <span className="truncate text-[11px] text-text-tertiary">{detail}</span>
        </span>
      </span>
    </PopoverButton>
  );
}

/** Title-bar chips for the accounts a Session uses in place of the computer's defaults. */
export function SessionAccountChips({ session }: { session: Pick<OrchestrationSessionSummary, 'accounts'> }) {
  const accounts = useAccountsStore(state => state.accounts);
  return ACCOUNT_VENDORS.map(vendor => {
    const id = sessionAccount(session, accounts, vendor);
    if (!id) return null;
    const label = accountLabel(accounts, vendor, id);
    return (
      <span key={vendor} data-testid="session-account-chip" title={`This Session's ${ACCOUNT_VENDOR_INFO[vendor].label} agents use ${label}`}
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-border-primary bg-surface-primary px-2 text-[11px] leading-[18px] text-text-secondary">
        <AccountMark vendor={vendor} size="h-3 w-3" /><span className="max-w-40 truncate">{label}</span>
      </span>
    );
  });
}
