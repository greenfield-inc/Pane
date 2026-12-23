import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown, GripVertical, Link2, Trash2 } from 'lucide-react';
import { Button, IconButton } from '../../ui/Button';
import { Input } from '../../ui/Input';
import { Toggle } from '../../ui/Toggle';
import { MachineMark } from '../../machines/MachineMark';
import { ReadOnlyPill } from '../../machines/ReadOnlyPill';
import { RoutePillView, RoutePills } from './RoutePills';
import { BroughtChoices } from './BroughtChoices';
import type { BroughtComputer } from './broughtBy';
import { THIS_COMPUTER, type MachineEntry, type RoutePill } from '../../../utils/machineList';
import { cn } from '../../../utils/cn';
import { isOwnComputer, isUnlinkedRoute, usableRoutes, type ComputerRoute, type LinkMark, type RemoteComputer } from '../../../../../shared/types/remoteComputers';

const ROW = 'px-4 py-3';

export interface ComputerRowProps {
  machine: MachineEntry;
  expanded: boolean;
  onToggle: () => void;
  /** A switch is running somewhere. */
  disabled: boolean;
  /** This row's switch is running. */
  busy: boolean;
  /** The password being typed, while this machine's password field is open. */
  password: string | null;
  onPasswordChange: (value: string) => void;
  onPasswordCancel: () => void;
  onPick: (password?: string) => void;
  /** Opens Add a device › Computer for this computer. */
  onLink: () => void;
  onAddRoute: () => void;
  /** Saves a new route order; resolves to an error line, or null. */
  onReorder: (routeIds: string[]) => Promise<string | null>;
  /** Saves "This is my computer": on, off, or null to follow Tailscale again; resolves to an error line, or null. */
  onSetMine: (mine: boolean | null) => Promise<string | null>;
  /** Tailscale is signed out or missing here, so its owner check can't run. */
  tailscaleSignedOut?: boolean;
  /** Whether "This is my computer" covers the link it has now, which lets it change Session profiles here. */
  linkMark?: LinkMark;
  /** No saved computer is turned off, so your Tailscale login alone lets a computer change Session profiles here. */
  loginAllowed?: boolean;
  /** Computers that came in through this one, offered to unlink with it. */
  brought?: readonly BroughtComputer[];
  /** `also`: the relay ids of `brought` still ticked. */
  onUnlink: (also: string[]) => void;
  onDetails: () => void;
  /** Under the row: the active computer's last error and its fixes. */
  footer?: ReactNode;
  /** This computer's expanded content (its Public URL). */
  localDetail?: ReactNode;
}

/** One computer in Settings › Remote Access › Computers: its routes as pills, and its detail when expanded. */
export function ComputerRow({ machine, expanded, onToggle, disabled, busy, password, onPasswordChange, onPasswordCancel, onPick, onLink, onAddRoute, onReorder, onSetMine, tailscaleSignedOut = false, linkMark = 'none', loginAllowed = false, brought = [], onUnlink, onDetails, footer, localDetail }: ComputerRowProps) {
  const dimmed = machine.presence === 'dimmed';
  const computer = machine.computer;
  const detailId = `computer-detail-${machine.id}`;
  return (
    <div data-testid={`machine-${machine.name}`} data-active={machine.active || undefined}>
      <div className={cn('flex flex-wrap items-center justify-between gap-3', ROW)}>
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
          <MachineMark letters={machine.letters} slot={machine.slot} presence={machine.presence} size="md" />
          <div className="min-w-0">
            <p className={cn('flex items-center gap-2 truncate text-sm font-medium', dimmed ? 'text-text-tertiary' : 'text-text-primary')}>
              <span className="truncate">{machine.name}</span>
              {machine.readOnly && <ReadOnlyPill />}
              {machine.kind === 'local' && machine.name !== THIS_COMPUTER && (
                <span className="flex-none rounded bg-surface-secondary px-1.5 py-px text-[11px] font-medium text-text-secondary">This computer</span>
              )}
            </p>
            <p className="truncate text-xs text-text-tertiary">{rowSubtitle(machine)}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <RoutePills routes={machine.routes ?? []} />
          {password !== null ? (
            <PasswordForm name={machine.name} value={password} busy={busy} onChange={onPasswordChange} onSubmit={() => onPick(password)} onCancel={onPasswordCancel} />
          ) : machine.needsLink ? (
            <Button type="button" variant="secondary" size="sm" icon={<Link2 className="h-3.5 w-3.5" />} aria-label={`Link ${machine.name}`} onClick={onLink}>
              Link
            </Button>
          ) : machine.action !== 'none' && (
            <Button type="button" variant="secondary" size="sm" loading={busy} disabled={disabled} aria-label={pickLabel(machine)} onClick={() => onPick()}>
              {machine.action === 'retry' ? 'Retry' : machine.active ? 'Enter password' : 'Switch'}
            </Button>
          )}
          {computer || localDetail ? (
            <IconButton
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`${machine.name} routes and details`}
              aria-expanded={expanded}
              aria-controls={detailId}
              icon={<ChevronDown className={cn('h-4 w-4 transition-transform', expanded && 'rotate-180')} />}
              onClick={onToggle}
            />
          ) : machine.kind !== 'local' && <span className="h-7 w-7 flex-none" aria-hidden="true" />}
        </div>
      </div>
      {footer}
      {localDetail && expanded && <div id={detailId}>{localDetail}</div>}
      {computer && expanded && (
        <ComputerDetail id={detailId} computer={computer} readOnly={machine.readOnly === true} routes={machine.routes ?? []} onAddRoute={onAddRoute} onReorder={onReorder} onSetMine={onSetMine} tailscaleSignedOut={tailscaleSignedOut} linkMark={linkMark} loginAllowed={loginAllowed} brought={brought} onUnlink={onUnlink} onDetails={onDetails} />
      )}
    </div>
  );
}

/** This computer's row has its badge, so its subtitle says where agents run instead of "This computer". */
function rowSubtitle(machine: MachineEntry): string {
  if (machine.kind !== 'local') return machine.subtitle;
  return [machine.os, machine.active && 'Agents run here'].filter(Boolean).join(' · ');
}

/** The row's button: retry or re-enter the password of the active computer, else switch to it. */
function pickLabel(machine: MachineEntry): string {
  if (machine.action === 'retry') return `Retry ${machine.name}`;
  return machine.active ? `Enter password for ${machine.name}` : `Switch to ${machine.name}`;
}

/** "In use · found automatically": what a route is doing and how it was added. */
function routeLine(pill: RoutePill, route: ComputerRoute): string {
  const how = route.source === 'link' ? 'from the link'
    : route.source === 'found' ? 'found automatically'
      : route.source === 'ssh' ? 'over SSH from this computer'
        : 'added with a connection code';
  const state = pill.down ? 'Tailscale is signed out here' : pill.inUse ? 'In use' : null;
  return state ? `${state} · ${how}` : how.charAt(0).toUpperCase() + how.slice(1);
}

/** Who linked a computer, in one sentence. */
function linkedSentence(computer: RemoteComputer): string {
  if (computer.linkedBy && !computer.routes.some(isUnlinkedRoute)) return `By ${computer.linkedBy}, which paired with both computers`;
  const sources = new Set(usableRoutes(computer).map((route) => route.source));
  if (!sources.size) return computer.mineOverride === false ? 'Not linked. It stays here because you turned This is my computer off' : 'Not linked';
  if (sources.has('link')) return `By this computer and ${computer.label}, with a one-time link`;
  if (sources.has('ssh')) return 'Over SSH from this computer';
  if (sources.has('manual')) return 'With a connection code';
  return 'Found on Tailscale; not linked';
}

/** Whether this computer keeps the saved one's chats and lets it change Session profiles here (T-220), and why (D-500). */
function mineSentence(computer: RemoteComputer, tailscaleSignedOut: boolean, link: LinkMark): string {
  if (computer.mineOverride === true) return `This is my computer: you turned it on, so its chats are kept here to switch to at once.${link === 'marked' ? ' It can change the profiles of Sessions here.' : ' To let it change the profiles of Sessions here, link it with this computer directly, not through another device.'}`;
  if (computer.mineOverride === false) return 'You turned This is my computer off, so its chats are never kept here and it can\'t change the profiles of Sessions here. While it is off, your Tailscale login alone lets no computer change them.';
  if (computer.mine === 'tailscale') return 'Signed in to Tailscale as you, so its chats are kept here to switch to at once.';
  // No Tailscale identity here: the check can't run, which says nothing about whose computer it is.
  if (tailscaleSignedOut) return "Tailscale is signed out here, so Pane can't tell if this computer is yours, and its chats aren't kept here. Turn on This is my computer if it is yours.";
  return 'Not on your Tailscale login, so its chats are never kept here. Turn on This is my computer if it is yours.';
}

/**
 * Whether a computer's link waits for the person's answer: nothing is saved as off, and nothing marks
 * this link as theirs, so neither "on" nor "off" would be true.
 */
function awaitsAnswer(computer: RemoteComputer, link: LinkMark): boolean {
  return link === 'unconfirmed' && computer.mineOverride !== false;
}

/** What a computer whose link isn't confirmed may do now, and what confirming adds. */
function unconfirmedSentence(computer: RemoteComputer, tailscaleSignedOut: boolean, loginAllowed: boolean): string {
  const kept = isOwnComputer(computer);
  const chats = !kept ? "Its chats aren't kept here."
    : computer.mineOverride ? 'You said this computer is yours, so its chats are kept here.'
      : 'Signed in to Tailscale as you, so its chats are kept here.';
  const adds = kept ? 'Confirm its current link to let it change the profiles of Sessions here over that link.'
    : 'If it is yours, confirm it: its chats are then kept here, and it can change the profiles of Sessions here.';
  if (!loginAllowed) return `${chats} ${adds}`;
  if (computer.mine === 'tailscale') return `${chats} Your Tailscale login already lets it change the profiles of Sessions here, until you turn it off. ${adds}`;
  if (tailscaleSignedOut) return `${chats} ${adds}`;
  return `${chats} ${adds} Signed in to Tailscale as you, it can change them even unconfirmed, until you turn it off.`;
}

function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

interface ComputerDetailProps {
  id: string;
  /** This computer only watches it. */
  readOnly: boolean;
  computer: RemoteComputer;
  routes: readonly RoutePill[];
  onAddRoute: () => void;
  onReorder: (routeIds: string[]) => Promise<string | null>;
  onSetMine: (mine: boolean | null) => Promise<string | null>;
  tailscaleSignedOut: boolean;
  linkMark: LinkMark;
  loginAllowed: boolean;
  brought: readonly BroughtComputer[];
  onUnlink: (also: string[]) => void;
  onDetails: () => void;
}

/** Routes in order with drag to reorder, Add route, who linked it, and unlink. */
function ComputerDetail({ id, computer, readOnly, routes, onAddRoute, onReorder, onSetMine, tailscaleSignedOut, linkMark, loginAllowed, brought, onUnlink, onDetails }: ComputerDetailProps) {
  // The order shown while a reorder saves; the saved order replaces it once the config reloads.
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // Brought computers the owner unticked, to keep.
  const [kept, setKept] = useState<Set<string>>(() => new Set());
  const usable = usableRoutes(computer);
  const savedIds = usable.map((route) => route.id);
  const ids = order && order.length === savedIds.length && order.every((routeId) => savedIds.includes(routeId)) ? order : savedIds;
  const pills = new Map(routes.map((pill) => [pill.id, pill]));
  const byId = new Map(usable.map((route) => [route.id, route]));
  // A watched computer isn't linked with this one, so there is nothing to unlink there.
  const unlinkable = !readOnly && usable.some((route) => route.relay);

  const unanswered = awaitsAnswer(computer, linkMark);
  const yours = useRef<HTMLDListElement>(null);
  // The answer's buttons go once it saves; the keyboard then carries on from the switch that replaces them.
  const answered = useRef(false);
  useEffect(() => {
    if (unanswered || !answered.current) return;
    answered.current = false;
    yours.current?.querySelector<HTMLElement>('[role="switch"]')?.focus();
  }, [unanswered]);
  const answer = (mine: boolean) => {
    answered.current = true;
    void setMine(mine);
  };

  const setMine = async (mine: boolean | null) => {
    setError(null);
    const failure = await onSetMine(mine);
    if (!failure) return;
    answered.current = false;
    setError(failure);
  };

  const save = async (next: string[]) => {
    if (next.join('\n') === ids.join('\n')) return;
    setOrder(next);
    setError(null);
    const failure = await onReorder(next);
    if (failure) {
      setOrder(null);
      setError(failure);
    }
  };

  const onDrop = (event: DragEvent, target: string) => {
    event.preventDefault();
    if (!dragging) return;
    void save(moved(ids, ids.indexOf(dragging), ids.indexOf(target)));
    setDragging(null);
  };

  const onHandleKey = (event: KeyboardEvent, routeId: string) => {
    const from = ids.indexOf(routeId);
    const to = event.key === 'ArrowUp' ? from - 1 : event.key === 'ArrowDown' ? from + 1 : -1;
    if (to < 0 || to >= ids.length) return;
    event.preventDefault();
    void save(moved(ids, from, to));
  };

  return (
    <div id={id} className="space-y-3 pb-4 pl-[60px] pr-4">
      <ol className="space-y-1" aria-label={`${computer.label} routes in order`}>
        {ids.map((routeId) => {
          const route = byId.get(routeId);
          const pill = pills.get(routeId);
          if (!route || !pill) return null;
          return (
            <li
              key={routeId}
              draggable={ids.length > 1}
              onDragStart={(event) => { setDragging(routeId); event.dataTransfer.effectAllowed = 'move'; }}
              onDragEnd={() => setDragging(null)}
              onDragOver={(event) => { if (dragging) event.preventDefault(); }}
              onDrop={(event) => onDrop(event, routeId)}
              className={cn('grid grid-cols-[8rem_1fr_auto] items-center gap-3 rounded-md py-0.5', dragging === routeId && 'opacity-50')}
              data-testid={`route-${route.kind}`}
            >
              <span><RoutePillView route={pill} /></span>
              <span className="truncate text-xs text-text-secondary">{routeLine(pill, route)}</span>
              {ids.length > 1 ? (
                <button
                  type="button"
                  className="flex h-6 w-6 cursor-grab items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
                  aria-label={`Move ${pill.label}. Drag, or press the up and down arrows.`}
                  onKeyDown={(event) => onHandleKey(event, routeId)}
                >
                  <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : <span className="h-6 w-6" aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
      <dl ref={yours} className="grid grid-cols-[8rem_1fr_auto] items-center gap-x-3 gap-y-2 text-xs">
        <dt className="text-text-tertiary">Order</dt>
        <dd className="text-text-secondary">Pane tries routes top to bottom; drag to reorder</dd>
        <dd><button type="button" className="text-xs font-medium text-interactive-text hover:underline" onClick={onAddRoute}>Add route</button></dd>
        <dt className="text-text-tertiary">Linked</dt>
        <dd className="col-span-2 text-text-secondary">{readOnly ? `Read only: ${computer.label} shared it with this computer` : linkedSentence(computer)}</dd>
        {!readOnly && (
          <>
            <dt className="text-text-tertiary">Yours</dt>
            <dd className={cn('text-text-secondary', unanswered && 'col-span-2')} data-testid="computer-mine">
              {unanswered && <span className="mr-1.5 rounded bg-surface-secondary px-1.5 py-px text-[11px] font-medium text-text-primary">Not confirmed</span>}
              {unanswered ? unconfirmedSentence(computer, tailscaleSignedOut, loginAllowed) : mineSentence(computer, tailscaleSignedOut, linkMark)}
              {computer.mineOverride !== undefined && (
                <>
                  {' '}
                  <button type="button" className="text-xs font-medium text-interactive-text hover:underline" onClick={() => void setMine(null)}>Use Tailscale</button>
                </>
              )}
              {unanswered && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={() => answer(true)}>This is my computer</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => answer(false)}>Turn off</Button>
                </div>
              )}
            </dd>
            {!unanswered && (
              <dd>
                <Toggle size="sm" checked={isOwnComputer(computer)} aria-label="This is my computer" onChange={(mine) => void setMine(mine)} />
              </dd>
            )}
          </>
        )}
      </dl>
      {error && <p className="text-xs text-status-error" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="text-xs text-text-tertiary hover:text-text-secondary hover:underline" onClick={onDetails}>Colour and details</button>
        {confirming ? (
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-text-secondary">
                {unlinkable ? `${computer.label} stops reaching your other computers, and they stop reaching it.` : `Pane forgets ${computer.label} on this computer.`}
                {!readOnly && ' Secret leases pushed to it end now if it is online; otherwise they last until they expire there.'}
              </span>
              <Button type="button" variant="danger" size="sm" onClick={() => { setConfirming(false); onUnlink(unlinkable ? brought.map((other) => other.id).filter((other) => !kept.has(other)) : []); }}>{unlinkable ? 'Unlink' : 'Forget'}</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
            </div>
            {unlinkable && <BroughtChoices through={computer.label} brought={brought} kept={kept} onChange={setKept} />}
          </div>
        ) : (
          <button type="button" className="flex items-center gap-1.5 text-xs font-medium text-status-error hover:underline" onClick={() => setConfirming(true)}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            {unlinkable ? 'Unlink from all your computers' : `Forget ${computer.label}`}
          </button>
        )}
      </div>
    </div>
  );
}

interface PasswordFormProps {
  name: string;
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

/** Asks for a machine's password, then connects with it. */
function PasswordForm({ name, value, busy, onChange, onSubmit, onCancel }: PasswordFormProps) {
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <Input
        type="password"
        aria-label={`Password for ${name}`}
        placeholder="Password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoFocus
        className="ph-no-capture"
      />
      <Button type="submit" size="sm" loading={busy} disabled={!value}>Connect</Button>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
    </form>
  );
}
