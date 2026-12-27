import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronRight, Code, Copy, Ellipsis, Loader2, Plug, RotateCw, ZoomIn } from 'lucide-react';
import type { ZoomStep } from '../../../../../shared/utils/zoomSteps';
import { cn } from '../../../utils/cn';
import { ExpandButton } from '../../expand/ExpandButton';
import { Dropdown } from '../../ui/Dropdown';
import { AddressField, PortsStep, type PagePorts } from './AddressField';
import { BrowserZoomControls } from './BrowserZoom';

const COPIED_FEEDBACK_MS = 1500;
const BUTTON = 'flex-shrink-0 rounded-md p-1.5 text-text-secondary transition-colors enabled:hover:bg-surface-hover enabled:hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle disabled:cursor-not-allowed disabled:opacity-30';

/** One action of the page, in the … menu. */
interface PageAction {
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** A second line: why it can't work now. */
  detail?: string;
  title?: string;
  busy?: boolean;
  disabled?: boolean;
  onClick(): void;
}

interface BrowserBarProps {
  /** The tab is on screen. */
  shown: boolean;
  /** The page's whole address; empty while the tab has no page. */
  address: string;
  placeholder: string;
  addressInvalid: boolean;
  onNavigate(text: string): boolean;
  onEditAddress(): void;
  runsOn?: { label: string; title: string };
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  onBack(): void;
  onForward(): void;
  onRefresh(): void;
  /** The address Copy address puts on the clipboard. */
  copyText(): string;
  actions?: PageAction[];
  ports?: PagePorts;
  devTools?: { open: boolean; onToggle(): void };
  zoom: number;
  zoomUnavailable?: string;
  onZoom(step: ZoomStep): void;
  expandId: string;
  /** Something the bar draws over the page opened or closed. */
  onMenuOpen?(open: boolean): void;
}

function MenuRow({ icon: Icon, label, detail, end, checked, busy, ...button }: PageAction & { end?: ReactNode; checked?: boolean }) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked}
      aria-busy={busy}
      {...button}
      className="flex min-h-[1.75rem] w-full items-center gap-2 rounded px-2.5 py-1 text-left text-[13px] leading-tight text-text-secondary enabled:hover:bg-bg-hover enabled:hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-inset focus:ring-focus-ring-subtle disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Icon className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        {label}
        {detail && <span className="mt-0.5 block text-[11px] text-text-tertiary">{detail}</span>}
      </span>
      {end}
    </button>
  );
}

const Divider = () => <hr className="mx-1 my-1 border-0 border-t border-border-primary" />;

/** A browser tab's bar, one row at every width: Back, Forward, Refresh, the address, full size, and … with the rest. */
export function BrowserBar({ shown, address, placeholder, addressInvalid, onNavigate, onEditAddress, runsOn, canGoBack, canGoForward, loading, onBack, onForward, onRefresh, copyText, actions = [], ports, devTools, zoom, zoomUnavailable, onZoom, expandId, onMenuOpen }: BrowserBarProps) {
  const [showPorts, setShowPorts] = useState(false);
  const [copied, setCopied] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    void navigator.clipboard.writeText(copyText()).then(() => setCopied(true), (error: Error) => console.error('[BrowserBar] Failed to copy the address:', error));
  };
  const percent = `${Math.round(zoom * 100)}%`;
  const hasPage = address !== '';

  return (
    <div className="relative flex min-h-[43px] flex-shrink-0 items-center gap-0.5 border-b border-border-primary bg-bg-chrome px-2 [container-type:inline-size]" data-testid="browser-bar">
      <button type="button" className={BUTTON} disabled={!canGoBack} onClick={onBack} title="Back"><ArrowLeft className="h-3.5 w-3.5" /></button>
      <button type="button" className={BUTTON} disabled={!canGoForward} onClick={onForward} title="Forward"><ArrowRight className="h-3.5 w-3.5" /></button>
      <button type="button" className={BUTTON} disabled={!hasPage} onClick={onRefresh} title="Refresh">
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
      </button>
      <AddressField
        shown={shown}
        address={address}
        placeholder={placeholder}
        invalid={addressInvalid}
        onNavigate={onNavigate}
        onEdit={onEditAddress}
        runsOn={runsOn}
        ports={ports}
        onListOpen={open => onMenuOpen?.(open)}
      />
      {percent !== '100%' && (
        <button
          type="button"
          className={cn(BUTTON, 'px-[7px] py-[5px] text-xs tabular-nums aria-disabled:cursor-not-allowed aria-disabled:opacity-30')}
          aria-disabled={zoomUnavailable !== undefined}
          aria-label={`Zoom ${percent}. Reset to 100%`}
          title={zoomUnavailable || `Zoom ${percent}. Reset to 100%`}
          data-testid="browser-zoom-chip"
          onClick={() => {
            if (zoomUnavailable !== undefined) return;
            // At 100% this button goes: focus stays in the bar, where the zoom keys follow it.
            moreRef.current?.focus();
            onZoom('reset');
          }}
        >
          {percent}
        </button>
      )}
      <ExpandButton id={expandId} className="h-[26px] min-w-[26px] justify-center rounded-md" />
      <Dropdown
        className="flex-shrink-0"
        position="bottom-right"
        width="auto"
        menuLabel="More"
        menuClassName={showPorts ? 'w-96 max-w-[calc(100vw-16px)]' : 'w-max min-w-[230px] max-w-[292px]'}
        items={[]}
        onOpenChange={open => {
          if (open) setShowPorts(false);
          onMenuOpen?.(open);
        }}
        trigger={
          <button ref={moreRef} type="button" className={cn(BUTTON, 'aria-expanded:bg-surface-hover aria-expanded:text-text-primary')} title="More" aria-label="More">
            <Ellipsis className="h-3.5 w-3.5" />
          </button>
        }
        footer={({ close }) => showPorts && ports ? (
          <PortsStep ports={{ ...ports, onOpen: port => { close(); ports.onOpen(port); } }} address={address} />
        ) : (
          <>
            <MenuRow icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy address'} disabled={!hasPage} onClick={copy} />
            {actions.map(action => <MenuRow key={action.label} {...action} onClick={() => { close(); action.onClick(); }} />)}
            <Divider />
            <div className="flex min-h-[1.75rem] items-center gap-2 py-0.5 pl-2.5 pr-1 text-[13px] text-text-secondary">
              <ZoomIn className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
              <span className="flex-1">Zoom</span>
              <BrowserZoomControls zoom={zoom} onZoom={onZoom} unavailable={zoomUnavailable} />
            </div>
            {(ports && hasPage || devTools) && <Divider />}
            {ports && hasPage && (
              <MenuRow icon={Plug} label="Ports" title={`Listening ports on ${ports.where}`} end={<ChevronRight className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />} onClick={() => setShowPorts(true)} />
            )}
            {devTools && (
              <MenuRow icon={Code} label="Developer tools" checked={devTools.open} disabled={!hasPage} end={devTools.open && <Check className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />} onClick={() => { close(); devTools.onToggle(); }} />
            )}
          </>
        )}
      />
      {/* The same period as the spinner in Refresh. */}
      {loading && hasPage && (
        <div className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden" aria-hidden="true" data-testid="browser-loading">
          <div className="animate-slide-progress h-full w-full" style={{ animationDuration: '1s' }}><div className="mx-auto h-full w-[38%] rounded-sm bg-border-focus" /></div>
        </div>
      )}
    </div>
  );
}
