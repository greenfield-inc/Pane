import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Globe, Plug } from 'lucide-react';
import type { ListeningPortsSnapshot } from '../../../../../shared/types/listeningPorts';
import { loopbackPortOf } from '../../../../../shared/utils/browserUrl';
import { useGlassExit } from '../../../hooks/useGlassExit';
import { PAGE_KEPT_FOCUS_EVENT } from '../../../services/pageFocusGuard';
import { cn } from '../../../utils/cn';
import { Bone, LoadingStatus, Skeleton, SkeletonSwap } from '../../ui/Skeleton';
import { PortsList, portOpens } from './PortsList';
import { restingAddress } from './restingAddress';

/** The ports the bar offers, and what this computer may open of them. */
export interface PagePorts {
  snapshot: ListeningPortsSnapshot | null;
  /** False on a remote desktop: only ports tunnelled to this computer open. */
  canOpen: boolean;
  /** The computer the ports are on, "this computer" when it is this one. */
  where: string;
  onOpen(port: number): void;
  refresh(): void;
  /** The list of every port came on screen or left it. */
  onListed(open: boolean): void;
}

interface AddressFieldProps {
  /** The tab is on screen. */
  shown: boolean;
  /** The page's whole address; empty while the tab has no page. */
  address: string;
  placeholder: string;
  invalid: boolean;
  /** False when the text isn't an address: the field keeps it to be fixed. */
  onNavigate(text: string): boolean;
  onEdit(): void;
  /** The computer the page runs on, when it isn't this one. */
  runsOn?: { label: string; title: string };
  ports?: PagePorts;
  /** The list under the field opened or closed. */
  onListOpen(open: boolean): void;
}

/** Below this the list takes the bar's width instead of the field's. */
const LIST_MIN_WIDTH = 300;

/** How long a list stays as it is before a press on it counts: past its fade in, and a double click's second press. */
const SETTLE_MS = 250;

/**
 * Handlers for a list whose rows replace the page: only a press that starts on it once it has settled
 * counts. `layout` changes whenever its rows appear, move or go.
 */
function useMeantPress(layout: string) {
  const changedAt = useRef(0);
  const meant = useRef(false);
  useLayoutEffect(() => { changedAt.current = performance.now(); }, [layout]);
  return {
    onPointerDownCapture: () => { meant.current = performance.now() - changedAt.current >= SETTLE_MS; },
    // A key's click has no detail.
    onClickCapture: (event: MouseEvent) => { if (event.detail > 0 && !meant.current) event.stopPropagation(); },
    // Enter still held from the step before.
    onKeyDownCapture: (event: KeyboardEvent) => { if (event.repeat && event.key === 'Enter') event.preventDefault(); },
  };
}

const rowsOf = (ports?: PagePorts) => ports?.snapshot?.ports.map(port => `${port.port}${port.kind}`).join() ?? '';

/** The Ports list one step into a menu: it takes the focus of the row that opened it. */
export function PortsStep({ ports, address }: { ports: PagePorts; address: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { (ref.current?.querySelector('button') ?? ref.current)?.focus(); }, []);
  const { onListed } = ports;
  const meantPress = useMeantPress(rowsOf(ports));
  useEffect(() => {
    onListed(true);
    return () => onListed(false);
  }, [onListed]);
  return (
    <div ref={ref} {...meantPress} tabIndex={-1} aria-label={`Listening ports on ${ports.where}`} role="group" className="focus:outline-none">
      <PortsList snapshot={ports.snapshot} currentPort={loopbackPortOf(address)} canOpen={ports.canOpen} onOpen={ports.onOpen} />
    </div>
  );
}

/**
 * The address: the site bright and the rest dimmed until it is clicked, then the whole address,
 * selected, over a list of the pages running in Panes. The input is always there and holds the whole
 * address; at rest only its text is hidden, under the short one.
 */
export function AddressField({ shown, address, placeholder, invalid, onNavigate, onEdit, runsOn, ports, onListOpen }: AddressFieldProps) {
  const [editing, setEditing] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  /** Times focus came to the page's address without opening the list. */
  const [arrivals, setArrivals] = useState(0);
  const [allPorts, setAllPorts] = useState(false);
  const fieldRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: 0, top: 0, width: 0, maxHeight: 0 });
  // A tab with no page lists the ports in its page area.
  const listOpen = editing && ports !== undefined && address !== '';
  const list = useGlassExit(listOpen, listRef);
  const meantPress = useMeantPress(`${listOpen} ${Object.values(place).join()} ${rowsOf(ports)}`);
  if (editing && !shown) setEditing(false);
  const resting = !editing && address !== '';

  const edit = () => {
    setEditing(true);
    setAllPorts(false);
    ports?.refresh();
  };
  /** Back to the page's address, focus still in the field. */
  const finish = () => {
    setEditing(false);
    setTyped(null);
    inputRef.current?.focus();
  };

  useLayoutEffect(() => {
    if (!editing || typed !== null) return;
    inputRef.current?.select();
    if (inputRef.current) inputRef.current.scrollLeft = 0;
    // oxlint-disable-next-line react/exhaustive-deps -- selects once as editing starts, not when the text is cleared later
  }, [editing]);

  // Typing replaces the address, though it isn't shown whole yet.
  useLayoutEffect(() => {
    if (arrivals > 0) inputRef.current?.select();
  }, [arrivals]);

  // A press can leave focus in the field (a tab, a drag area), and one in the page reaches only the page.
  useEffect(() => {
    if (!editing) return;
    const close = () => setEditing(false);
    const onPress = (event: PointerEvent) => {
      if (event.target instanceof Node && !fieldRef.current?.contains(event.target) && !listRef.current?.contains(event.target)) close();
    };
    document.addEventListener('pointerdown', onPress, true);
    window.addEventListener(PAGE_KEPT_FOCUS_EVENT, close);
    return () => {
      document.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener(PAGE_KEPT_FOCUS_EVENT, close);
    };
  }, [editing]);

  const onListOpenRef = useRef(onListOpen);
  useEffect(() => { onListOpenRef.current = onListOpen; });
  useEffect(() => {
    if (!listOpen) return;
    onListOpenRef.current(true);
    return () => onListOpenRef.current(false);
  }, [listOpen]);

  useLayoutEffect(() => {
    const field = fieldRef.current;
    const bar = field?.parentElement;
    if (!listOpen || !field || !bar) return;
    const measure = () => {
      const own = field.getBoundingClientRect();
      const whole = bar.getBoundingClientRect();
      const across = own.width < LIST_MIN_WIDTH ? { left: whole.left + 8, width: whole.width - 16 } : { left: own.left, width: own.width };
      const top = own.bottom + 7;
      setPlace({ ...across, top, maxHeight: window.innerHeight - top - 16 });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(field);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [listOpen]);

  const onFocus = (event: FocusEvent) => {
    if (editing || event.target !== inputRef.current) return;
    // Focus alone opens no list: the window or Pane may be giving it back. From nowhere, the typing goes on.
    if (event.relatedTarget !== null) setTyped(null);
    else if (typed !== null) return;
    setArrivals(count => count + 1);
  };
  const onBlur = (event: FocusEvent) => {
    const to = event.relatedTarget;
    // To nothing Pane can see: the window lost focus, or a page took it and pageFocusGuard says whether it keeps it.
    if (!(to instanceof Element) || to.tagName === 'WEBVIEW') return;
    if (fieldRef.current?.contains(to) || listRef.current?.contains(to)) return;
    setEditing(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && editing) {
      event.preventDefault();
      finish();
      return;
    }
    if (event.target === inputRef.current && !editing && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      edit();
      return;
    }
    if (!listOpen || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    const stops: HTMLElement[] = [...(inputRef.current ? [inputRef.current] : []), ...(listRef.current?.querySelectorAll('button') ?? [])];
    const at = stops.findIndex(stop => stop === document.activeElement);
    stops[(Math.max(at, 0) + (event.key === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length]?.focus();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    // At rest the field shows the page's address, not text left from before.
    if (onNavigate((editing ? typed : null) ?? address)) finish();
  };
  const openPort = (port: number) => {
    finish();
    ports?.onOpen(port);
  };

  const { scheme, site, rest } = restingAddress(address);
  const port = loopbackPortOf(address);
  const paneName = ports?.snapshot?.ports.find(candidate => candidate.port === port)?.paneName;
  const panePages = ports?.snapshot?.ports.filter(candidate => candidate.group === 'pane-terminal' && candidate.kind === 'web') ?? [];
  const row = 'flex min-h-[1.75rem] w-full items-center gap-2 rounded px-2.5 py-1 text-left text-[13px]';
  const action = 'transition-colors hover:bg-bg-hover focus:bg-bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-subtle';

  return (
    // The list's focus and key events reach these handlers too: it is drawn outside the bar but belongs to it.
    <form
      ref={fieldRef}
      onSubmit={submit}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      onMouseDown={event => {
        if (editing || event.button !== 0 || !fieldRef.current?.contains(event.target instanceof Node ? event.target : null)) return;
        // The click would drop the selection that starts the edit.
        event.preventDefault();
        setTyped(null);
        edit();
        inputRef.current?.focus();
      }}
      className={cn(
        'pane-field-edge relative mx-1.5 flex h-[30px] min-w-0 flex-1 cursor-text items-center whitespace-pre rounded-input border border-transparent px-3 text-[13px] leading-5',
        editing
          ? 'bg-bg-primary shadow-[0_0_0_1px_var(--color-border-focus),0_0_0_3px_var(--color-focus-ring-subtle)]'
          : 'bg-field text-text-tertiary focus-within:ring-2 focus-within:ring-focus-ring-subtle hover:bg-surface-selected',
        invalid && 'border-status-error',
      )}
    >
      <input
        ref={inputRef}
        type="text"
        value={typed ?? address}
        onChange={event => { setTyped(event.target.value); if (!editing) edit(); onEdit(); }}
        placeholder={placeholder}
        aria-label="Address"
        aria-invalid={invalid || undefined}
        spellCheck={false}
        autoComplete="off"
        className={cn('absolute inset-0 w-full bg-transparent px-3 text-text-primary placeholder-text-tertiary focus:outline-none', resting && 'opacity-0')}
      />
      {/* Short of room, the path goes first, then the label. A site too long even then loses its start, never its domain. */}
      {resting && (
        <span aria-hidden="true" data-testid="browser-address" className="contents">
          {scheme && <span className="flex-shrink-0">{scheme}</span>}
          <b dir="rtl" className="min-w-0 truncate font-medium text-text-primary"><bdi dir="ltr">{site}</bdi></b>
          <span className="min-w-0 flex-grow shrink-[1000000] truncate">{rest}</span>
        </span>
      )}
      {resting && (runsOn ? (
        <span className="relative ml-2.5 min-w-0 max-w-[45%] shrink-[1000] truncate text-xs" title={runsOn.title}>{runsOn.label}</span>
      ) : paneName && (
        <span className="relative ml-2.5 min-w-0 max-w-[45%] shrink-[1000] truncate text-xs [@container(max-width:519px)]:hidden" title={`This page runs in ${paneName}`}>{paneName}</span>
      ))}
      {list.shown && ports && createPortal(
        <div
          ref={listRef}
          {...meantPress}
          data-state={list.closing ? 'closed' : 'open'}
          aria-hidden={list.closing || undefined}
          inert={list.closing}
          role="group"
          aria-label="Pages to open"
          // A press on the list leaves focus in the field; its buttons still get their click.
          onMouseDown={event => event.preventDefault()}
          className="pane-glass fixed z-[10000] overflow-y-auto p-1"
          style={place}
        >
          {allPorts ? <PortsStep ports={{ ...ports, onOpen: openPort }} address={address} /> : (
            <>
              <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-text-tertiary">Pages running in your Panes</div>
              <SkeletonSwap loading={!ports.snapshot} skeleton={<>
                <LoadingStatus label="Reading ports" />
                <Skeleton>{['w-24', 'w-32'].map(width => <div key={width} className={row}><Bone className="h-3.5 w-3.5" /><Bone className="h-3 w-20" /><Bone className={cn('h-3', width)} /></div>)}</Skeleton>
              </>}>
                {panePages.length === 0 && <p className={cn(row, 'text-text-tertiary')}>No pages are running in your Panes</p>}
                {panePages.map(page => {
                  const content = <>
                    <Globe className="h-3.5 w-3.5 flex-shrink-0 text-text-secondary" aria-hidden="true" />
                    <span className="flex-shrink-0 font-medium text-text-primary">localhost:{page.port}</span>
                    <span className="min-w-0 flex-1 truncate text-text-tertiary">{page.paneName}</span>
                    {page.port === port && <Check className="h-3.5 w-3.5 flex-shrink-0 text-text-secondary" aria-label="Open in this tab" />}
                  </>;
                  return portOpens(page, ports.canOpen)
                    ? <button key={page.port} type="button" title={`Open localhost:${page.port}`} className={cn(row, action, page.port === port && 'bg-surface-selected')} onClick={() => openPort(page.port)}>{content}</button>
                    : <div key={page.port} className={cn(row, 'opacity-60')} title={`This computer can't open port ${page.port} on ${ports.where}`}>{content}</div>;
                })}
              </SkeletonSwap>
              <hr className="mx-1 my-1 border-0 border-t border-border-primary" />
              <button type="button" className={cn(row, action, 'text-text-secondary hover:text-text-primary')} onClick={() => setAllPorts(true)}>
                <Plug className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">All ports on {ports.where}</span>
                <ChevronRight className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
    </form>
  );
}
