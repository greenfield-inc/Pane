import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ChevronRight, Monitor } from 'lucide-react';
import type { ComputerPanelState } from '../../../shared/types/computerScreen';
import { computerScreens, needsSetup, recentComputers, useComputerScreens } from '../stores/computerScreens';
import { cn } from '../utils/cn';
import type { SessionToolSpec } from './SessionAddToolMenu';
import { PopoverButton, TerminalPopover } from './terminal/TerminalPopover';
import type { DropdownItem } from './ui/Dropdown';

/** This many computers list by themselves; more list the last `RECENT` used, then the rest behind "More computers". */
const LISTED = 4;
const RECENT = 3;

interface MenuComputer extends ComputerPanelState {
  machineId: string;
  offline: boolean;
}

/** The person's own other computers, by name. */
function useComputers(): MenuComputer[] {
  useEffect(() => { if (window.electronAPI?.computerScreens) computerScreens.start(); }, []);
  const machines = useComputerScreens(state => state.machines);
  return useMemo(() => {
    const byInstall = new Map<string, MenuComputer>();
    for (const machine of machines) {
      if (machine.kind !== 'remote' || !machine.mine || !machine.installId || byInstall.has(machine.installId)) continue;
      byInstall.set(machine.installId, { installId: machine.installId, name: machine.label, machineId: machine.id, offline: machine.status === 'offline' });
    }
    return [...byInstall.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [machines]);
}

function Row({ computer, setup }: { computer: MenuComputer; setup: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Monitor className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
      <span className="truncate">{computer.name}</span>
      {(computer.offline || setup) && <span className="ml-auto flex-shrink-0 pl-2 text-text-tertiary">{computer.offline ? 'Offline' : 'Set up'}</span>}
    </span>
  );
}

/** The computers in a Session's "+" menu: its items, and the submenu "More computers" opens. */
export function useComputerItems(open: boolean, onAdd: (tool: SessionToolSpec) => void) {
  const computers = useComputers();
  const [setup, setSetup] = useState<Record<string, boolean>>({});
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const moreRow = useRef<HTMLSpanElement>(null);

  // Asked each time the menu opens: what is missing changes at the other computer.
  const online = computers.filter(computer => !computer.offline).map(computer => computer.machineId).join('\n');
  useEffect(() => {
    if (!open) { setMore(null); return; }
    for (const machineId of online.split('\n').filter(Boolean)) {
      void window.electronAPI.computerScreens?.check(machineId).then(answer => setSetup(known => ({ ...known, [machineId]: needsSetup(answer) })));
    }
  }, [open, online]);

  const add = ({ installId, name }: MenuComputer) => onAdd({ type: 'computer', title: name, computer: { installId, name } });
  const recent = open && computers.length > LISTED ? recentComputers() : [];
  const rank = (computer: MenuComputer) => { const at = recent.indexOf(computer.installId); return at === -1 ? recent.length : at; };
  const listed = computers.length > LISTED ? [...computers].sort((a, b) => rank(a) - rank(b)).slice(0, RECENT) : computers;
  const showMore = () => {
    const row = moreRow.current?.closest('button')?.getBoundingClientRect();
    if (row) setMore({ x: row.right + 8, y: row.top - 4 });
  };
  const items: DropdownItem[] = listed.map((computer, index) => ({
    id: `computer-${computer.installId}`,
    groupLabel: index === 0 ? 'Computers' : undefined,
    label: <Row computer={computer} setup={setup[computer.machineId] ?? false} />,
    disabled: computer.offline,
    onClick: () => add(computer),
  }));
  if (computers.length > LISTED) {
    items.push({
      id: 'more-computers',
      label: <span ref={moreRow} onMouseEnter={showMore} className="flex items-center gap-2"><Monitor className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />More computers<ChevronRight className="ml-auto h-3.5 w-3.5" aria-hidden="true" /></span>,
      closeOnSelect: false,
      onClick: showMore,
    });
  }
  const submenu = ({ close }: { close: () => void }) => more && (
    <MoreComputers at={more} computers={computers.filter(computer => !listed.includes(computer))} setup={setup}
      onBack={() => { setMore(null); moreRow.current?.closest('button')?.focus(); }}
      onPick={computer => { close(); add(computer); }} />
  );
  return { items, submenu };
}

function MoreComputers({ at, computers, setup, onBack, onPick }: {
  at: { x: number; y: number }; computers: MenuComputer[]; setup: Record<string, boolean>; onBack: () => void; onPick: (computer: MenuComputer) => void;
}) {
  const [query, setQuery] = useState('');
  const filter = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => filter.current?.focus(), []);
  const found = computers.filter(computer => computer.name.toLowerCase().includes(query.trim().toLowerCase()));
  const onKeyDown = (event: ReactKeyboardEvent) => {
    const rows = Array.from(list.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? []);
    const index = rows.findIndex(row => row === document.activeElement);
    const inFilter = document.activeElement === filter.current;
    if (event.key === 'ArrowDown') { event.preventDefault(); (rows[index + 1] ?? rows[0])?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); if (index <= 0) filter.current?.focus(); else rows[index - 1].focus(); }
    else if (event.key === 'Escape' || (event.key === 'ArrowLeft' && !inFilter)) { event.preventDefault(); onBack(); }
    else if (event.key === 'Enter' && inFilter) {
      event.preventDefault();
      const first = found.find(computer => !computer.offline);
      if (first) onPick(first);
    }
    // The menu under it moves its own focus on these keys.
    event.stopPropagation();
  };
  return (
    <TerminalPopover visible submenu x={at.x} y={at.y} onClose={onBack} className="w-[260px]">
      <div data-testid="more-computers" onKeyDown={onKeyDown}>
        <div className="p-1">
          <input ref={filter} type="text" value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a computer" aria-label="Find a computer" autoComplete="off" spellCheck={false}
            className="h-7 w-full rounded-md border border-border-primary bg-surface-secondary px-2 text-[13px] text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-interactive" />
        </div>
        <div ref={list} role="menu" aria-label="More computers">
          {found.map(computer => (
            <PopoverButton key={computer.installId} role="menuitem" disabled={computer.offline} onClick={() => onPick(computer)} className={cn('px-2.5 py-1 text-[13px]', !computer.offline && 'text-text-secondary')}>
              <Row computer={computer} setup={setup[computer.machineId] ?? false} />
            </PopoverButton>
          ))}
          {!found.length && <p className="px-2.5 py-1.5 text-[12px] text-text-tertiary">No computer matches</p>}
        </div>
      </div>
    </TerminalPopover>
  );
}
