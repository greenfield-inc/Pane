import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, ChevronDown, ChevronRight, CircleUser } from 'lucide-react';
import { ACCOUNT_VENDOR_INFO, ACCOUNT_VENDORS, chosenAccount, type AccountChoices, type AccountVendor, type AgentAccount } from '../../../shared/types/agentAccounts';
import { accountUsage, betterAccount, canUseAccount, isShort, type AccountUsage } from '../../../shared/accountLimits';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { announceAccountSwitch, defaultAccount, orShowFailure, sessionAccount, useAccountsStore, useFreshStatuses, useGroupAccounts } from '../stores/accountsStore';
import { useShownComputer } from '../stores/computerAccountsStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { cn } from '../utils/cn';
import { requestOpenSettings } from '../utils/openSettings';
import { AccountRow, usageText } from './accounts/AccountUsage';
import { ThisComputerNote } from './accounts/ThisComputerNote';
import { MachineMark } from './machines/MachineMark';
import { useNow } from './notify/useNow';
import { PopoverButton, TerminalPopover } from './terminal/TerminalPopover';
import { AccountMark } from './ui/AccountMark';

/** The vendors a Session can choose for: those with more than one account, or with a choice to undo. */
function vendorsToChoose(session: OrchestrationSessionSummary, group: AccountChoices | undefined, accounts: ReturnType<typeof useAccountsStore.getState>['accounts']): AccountVendor[] {
  return ACCOUNT_VENDORS.filter(vendor => accounts.filter(account => account.vendor === vendor).length > 1 || chosenAccount(vendor, session.accounts, group));
}

/** Account › in a Session's menu. Someone with one login per tool never sees it. */
export function SessionAccountMenuItem({ session, onClose }: { session: OrchestrationSessionSummary; onClose: () => void }) {
  const accounts = useAccountsStore(state => state.accounts);
  const [submenu, setSubmenu] = useState<{ x: number; y: number; focus: boolean } | null>(null);
  const itemRef = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const group = useGroupAccounts(session.groupId);
  const vendors = vendorsToChoose(session, group, accounts);
  if (vendors.length === 0) return null;
  const chosen = vendors.flatMap(vendor => sessionAccount(session, group, accounts, vendor) ?? []);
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

function AccountSubmenu({ session, vendors, x, y, flipY, focus, onBack, onClose }: {
  session: OrchestrationSessionSummary; vendors: AccountVendor[]; x: number; y: number; flipY: number; focus: boolean; onBack: () => void; onClose: () => void;
}) {
  const { accounts, statuses } = useAccountsStore();
  const now = useNow();
  const computer = useShownComputer();
  const group = useGroupAccounts(session.groupId);
  const listRef = useRef<HTMLDivElement>(null);
  const items = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
  useEffect(() => { void useAccountsStore.getState().loadStatuses(); }, []);
  useEffect(() => { if (focus) listRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus(); }, [focus]);

  const inherited = (vendor: AccountVendor) => group?.[vendor] ?? defaultAccount(accounts, vendor);
  const pick = (vendor: AccountVendor, to: AgentAccount) => {
    onClose();
    const previous = session.accounts ?? {};
    const { [vendor]: _previous, ...others } = previous;
    // What it uses without a choice of its own isn't saved as one, so the Session follows it when it changes.
    const chosen = to.id === inherited(vendor) ? others : { ...others, [vendor]: to.id };
    const save = (choices: typeof previous) => useOrchestrationSessionStore.getState().update({ sessionId: session.id }, { accounts: choices });
    void orShowFailure('Could not change the Session\'s account', save(chosen).then(() => announceAccountSwitch(to, () => {
      void orShowFailure('Could not change the Session\'s account back', save(previous));
    }, session.id)));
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
    <TerminalPopover visible submenu x={x} y={y} flipY={flipY} onClose={onBack} className="w-auto min-w-[19rem]">
      <div ref={listRef} role="menu" aria-label={computer ? `Accounts on ${computer.name}` : 'Account'} data-testid="session-account-menu" className="max-w-[24rem]" onKeyDown={handleKeyDown}>
        {computer && <>
          <div className="flex items-center gap-2 px-3 pb-1.5 pt-2 text-[13px] font-medium text-text-primary" data-testid="session-account-computer">
            <MachineMark letters={computer.letters} slot={computer.slot} size="row" /><span className="min-w-0 truncate">{computer.name}</span><ThisComputerNote computer={computer} />
          </div>
          <div role="separator" className="my-1 border-t border-border-primary" />
        </>}
        {vendors.map(vendor => {
          const { label } = ACCOUNT_VENDOR_INFO[vendor];
          const usedId = session.accounts?.[vendor] ?? inherited(vendor);
          const known = accounts.filter(account => account.vendor === vendor && (!account.removed || account.id === usedId));
          const used = known.find(account => account.id === usedId) ?? { id: usedId, vendor, name: usedId.split('/')[1], isDefault: false, folder: '', removed: true };
          const better = betterAccount(known, statuses, used, now);
          return (
            <div key={vendor} role="group" aria-label={label}>
              {vendors.length > 1 && <div className="px-3 pb-1 pt-1.5 text-[11px] text-text-tertiary">{label}</div>}
              {(known.includes(used) ? known : [used, ...known]).map(account => {
                const usable = canUseAccount(account, statuses[account.id]);
                return (
                  // Focusable while it can't be used, so arrow keys reach it and its reason is announced.
                  <PopoverButton key={account.id} role="menuitemradio" aria-checked={account.id === usedId} aria-disabled={!usable || undefined}
                    className={cn('flex items-center gap-2', !usable && 'cursor-not-allowed')} onClick={() => { if (!usable) return; if (account.id === usedId) onClose(); else pick(vendor, account); }}>
                    <span className="flex h-4 w-4 flex-none items-center justify-center">{account.id === usedId && <Check className="h-3.5 w-3.5 text-interactive" aria-hidden="true" />}</span>
                    <AccountRow account={account} status={statuses[account.id]} best={account.id === better} now={now} />
                  </PopoverButton>
                );
              })}
            </div>
          );
        })}
        <div role="separator" className="my-1 border-t border-border-primary" />
        <PopoverButton role="menuitem" className="pl-9 text-[13px] text-text-secondary" onClick={() => { onClose(); requestOpenSettings({ category: 'accounts', machine: computer?.id }); }}>Manage accounts…</PopoverButton>
      </div>
    </TerminalPopover>
  );
}

type ChipSession = Pick<OrchestrationSessionSummary, 'accounts' | 'agent' | 'groupId' | 'runtime'>;

interface AccountChip {
  vendor: AccountVendor;
  name: string;
  usage: AccountUsage | undefined;
  now: number;
  /** The vendor's only account: nothing to name or choose. */
  alone: boolean;
}

/**
 * The accounts the title bar shows for a Session: those it or its group uses in place of the computer's defaults, and
 * its own agent's default: always with two or more accounts, and with one once that is low or blocked.
 * It asks only about accounts it already shows.
 */
export function useSessionAccountChips(session: ChipSession | undefined): AccountChip[] {
  const { accounts, statuses } = useAccountsStore();
  const group = useGroupAccounts(session?.groupId);
  const now = useNow();
  const shown = !session ? [] : ACCOUNT_VENDORS.flatMap(vendor => {
    const chosen = sessionAccount(session, group, accounts, vendor);
    const id = chosen ?? defaultAccount(accounts, vendor);
    const usage = accountUsage(statuses[id], now);
    const several = accounts.filter(account => account.vendor === vendor && !account.removed).length > 1;
    if (!chosen && !((several || isShort(usage)) && session.agent === vendor && session.runtime !== 'wsl')) return [];
    return [{ id, vendor, usage, now, name: accounts.find(account => account.id === id)?.name ?? id.split('/')[1], alone: !chosen && accounts.filter(account => account.vendor === vendor).length === 1 }];
  });
  useFreshStatuses(shown.map(chip => chip.id));
  return shown;
}

/** Title-bar chips for a Session's accounts; a click opens Account, where there is one to choose. */
export function SessionAccountChips({ session, chips }: { session: OrchestrationSessionSummary; chips: AccountChip[] }) {
  const accounts = useAccountsStore(state => state.accounts);
  const group = useGroupAccounts(session.groupId);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return (<>
    {chips.map(({ vendor, name, usage, now, alone }) => {
      const text = usage && usageText(usage, now, alone);
      const { label } = ACCOUNT_VENDOR_INFO[vendor];
      const look = cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-[11px] leading-[18px]',
        usage?.state === 'blocked' ? 'border-status-error/30 bg-status-error/10 text-status-error-on-tint'
          : usage?.low ? 'border-status-warning/30 bg-status-warning/10 text-status-warning-on-tint' : 'border-border-primary bg-surface-primary text-text-secondary');
      const mark = <AccountMark vendor={vendor} size="h-3 w-3" />;
      const left = text && <span className={cn('tabular-nums', usage?.state === 'left' && usage.low && 'font-medium')}>{text}</span>;
      if (alone) return <span key={vendor} className={look} data-testid="session-account-chip">{mark}<span className="sr-only">{label} account: </span>{left}</span>;
      return (
        <button key={vendor} type="button" data-testid="session-account-chip" aria-haspopup="menu" aria-expanded={menu !== null}
          aria-label={`${label} account: ${name}${text ? `, ${text}` : ''}`} title={`This Session's ${label} agents use ${name}`}
          // The open menu closes on a press outside it, which would reopen it here.
          onMouseDown={event => { if (menu) event.stopPropagation(); }}
          onClick={event => { const box = event.currentTarget.getBoundingClientRect(); setMenu(current => current ? null : { x: box.left, y: box.bottom + 4 }); }}
          className={cn(look, 'focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive', !isShort(usage) && 'hover:text-text-primary')}>
          {mark}<span className="max-w-40 truncate">{name}</span>
          {left && <><span aria-hidden="true" className="-mx-0.5">·</span>{left}</>}
          <ChevronDown className="h-3 w-3" aria-hidden="true" />
        </button>
      );
    })}
    {menu && <AccountSubmenu session={session} vendors={vendorsToChoose(session, group, accounts)} {...menu} flipY={menu.y} focus onBack={() => setMenu(null)} onClose={() => setMenu(null)} />}
  </>);
}
