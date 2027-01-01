import { useEffect, useRef, useState } from 'react';
import { BrowserDownload } from '../../components/documents/DownloadButton';
import { Check, Copy, ExternalLink, List, Loader2, Radio, RotateCw } from 'lucide-react';
import type { BrowserPanelState, ToolPanel } from '../../../../shared/types/panels';
import type { ListeningPortsSnapshot } from '../../../../shared/types/listeningPorts';
import { PortsList } from '../../components/panels/browser/PortsList';
import { useNewPortsAsked } from '../../hooks/useNewPortsAsked';
import { normalizeUrl } from '../../components/panels/browser/browserUrl';
import { cn } from '../../utils/cn';
import { Bone, Skeleton, SkeletonSwap, LoadingStatus } from '../../components/ui/Skeleton';
import { phonePage, relayPreview, relayPreviewSrc, type PhonePage, type RelayPreview } from '../../../../shared/utils/phonePage';
import { isNativeMobile, openNativeExternalUrl } from '../runtime/nativeMobile';
import { copyLoading, copyText } from '../../utils/copyText';

interface RemoteBrowserPanelProps {
  panel: ToolPanel;
  readFile?: (url: string) => Promise<string | undefined>;
  ports: ListeningPortsSnapshot | null;
  /** Asks the host to read and check its ports now, as the Ports menu opens or a new one shows up in a list. */
  onRefreshPorts: () => void;
  /** Saves the host-relative URL every client shows for this panel. */
  onNavigate(url: string): void;
  /** Asks the host for a web port's phone address. */
  onRequestAddress(port: number): void;
  /** Shows an action's error; null clears it when an action starts. */
  onError(message: string | null): void;
  /** Set for a computer reached through Pane's servers: returns a one-time address for a page on it. */
  onRelayAddress?: (ask: RelayPreview['ask']) => Promise<string>;
  /** A page an agent used on the computer: switch to its live page there. */
  onViewLive?: () => void;
}

const pageIsVisible = () => document.visibilityState === 'visible';

const TOOL_BUTTON = 'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-40';

/**
 * A browser tab on the phone: the page in a frame, loaded from the host through its phone
 * address, with the host-relative address in the bar. A cross-origin frame cannot report a page
 * that refuses framing, so "Open in Safari" is always offered.
 */
export function RemoteBrowserPanel({ panel, readFile, ports, onRefreshPorts, onNavigate, onRequestAddress, onError, onRelayAddress, onViewLive }: RemoteBrowserPanelProps) {
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const url = (panel.state.customState as BrowserPanelState | undefined)?.currentUrl ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const [portsOpen, setPortsOpen] = useState(false);
  useNewPortsAsked(ports, portsOpen || !url, pageIsVisible, onRefreshPorts);
  const [reloadKey, setReloadKey] = useState(0);
  // An agent reopened the page after rewriting it (runpane panels open): load it again.
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const reopenedAt = (panel.state.customState as BrowserPanelState | undefined)?.reopenedAt;
  const lastReopenedAt = useRef(reopenedAt);
  useEffect(() => {
    if (!reopenedAt || reopenedAt === lastReopenedAt.current) return;
    lastReopenedAt.current = reopenedAt;
    setReloadKey(key => key + 1);
  }, [reopenedAt]);
  const [loading, setLoading] = useState(false);
  // The preview has its own origin. After it navigates we no longer know which file it shows.
  const [leftEntry, setLeftEntry] = useState(false);
  // The copy button's label while it shows its check mark; null when it doesn't.
  const [copied, setCopied] = useState<string | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  const relay = useRelayPage(url, panel.id, onRelayAddress, reloadKey);
  let page: PhonePage | null = null;
  if (relay) {
    page = relay;
  } else if (url && !onRelayAddress) {
    try {
      page = phonePage(url, ports, panel.id);
    } catch {
      page = { kind: 'unavailable', address: url, host: ports?.host ?? 'the host', reason: 'This address is not a valid URL.', cause: 'invalid' };
    }
  }
  const src = page?.kind === 'frame' ? page.src : null;
  const requestPort = page?.kind === 'unavailable' ? page.request : undefined;

  useEffect(() => {
    if (requestPort !== undefined) onRequestAddress(requestPort);
  }, [requestPort, onRequestAddress]);

  useEffect(() => {
    if (src) setLoading(true);
  }, [src, reloadKey]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!portsOpen) return;
    const close = (event: PointerEvent) => {
      // SAFETY: pointer events on the document target DOM nodes.
      if (!toolbarRef.current?.contains(event.target as Node)) setPortsOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [portsOpen]);

  const navigate = (input: string) => {
    const next = normalizeUrl(input);
    let parsed: URL;
    try {
      parsed = new URL(next);
    } catch {
      onError('Enter a valid http or https URL.');
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      onError('Enter a valid http or https URL.');
      return;
    }
    setPortsOpen(false);
    setDraft(null);
    onError(null);
    if (next === url) {
      setReloadKey(key => key + 1);
      return;
    }
    onNavigate(next);
  };

  // On a relay computer each hand-off gets its own one-time address: the frame already used its.
  const relayHandOff = (): Promise<string> | null => {
    if (!src || !onRelayAddress) return null;
    let preview: RelayPreview | null = null;
    try {
      preview = relayPreview(url, panel.id);
    } catch {
      return null;
    }
    if (!preview) return null;
    const page = preview;
    return onRelayAddress(page.ask).then(ticketUrl => relayPreviewSrc(ticketUrl, page));
  };

  const copy = () => {
    if (!src) return;
    onError(null);
    const link = relayHandOff();
    const written = link ? copyLoading(link) : copyText(src);
    written.then(() => setCopied(link ? 'Copied. Works once, for the next hour.' : 'Copy URL'), () => onError('Could not copy the address.'));
  };

  const openOutside = () => {
    if (!src) return;
    onError(null);
    const link = relayHandOff();
    if (isNativeMobile()) {
      void (link ?? Promise.resolve(src)).then(openNativeExternalUrl, (error: Error) => onError(error.message));
      return;
    }
    if (!link) {
      window.open(src, '_blank', 'noopener,noreferrer');
      return;
    }
    // Opened during the tap, so the browser allows it, then pointed at the address once it arrives.
    const opened = window.open('', '_blank');
    if (opened) opened.opener = null;
    link.then(
      href => { if (opened) opened.location.href = href; },
      (error: Error) => { opened?.close(); onError(error.message); },
    );
  };

  const openPort = (port: number) => navigate(`http://localhost:${port}`);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg-primary">
      <div ref={toolbarRef} className="relative flex-shrink-0 border-b border-border-primary bg-bg-secondary">
        <div className="flex items-center gap-1 px-2 py-1.5">
          <form
            className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border-primary bg-surface-primary px-2 focus-within:border-interactive"
            onSubmit={event => {
              event.preventDefault();
              if (draft !== null && draft.trim()) navigate(draft);
            }}
          >
            <input
              type="text"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              aria-label="Address"
              placeholder="Enter a URL"
              value={draft ?? page?.address ?? ''}
              onFocus={event => {
                setDraft(page?.address ?? '');
                event.currentTarget.select();
              }}
              onBlur={() => setDraft(null)}
              onChange={event => setDraft(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none"
            />
            {draft === null && page?.host && (
              <span className="min-w-0 max-w-[35%] truncate text-xs text-text-tertiary" title={`on ${page.host}`}>on {page.host}</span>
            )}
          </form>
          {readFile && !leftEntry && <BrowserDownload panelId={panel.id} url={url} read={readFile} />}
          {onViewLive && (
            <button type="button" className={TOOL_BUTTON} aria-label="View live" title="View live" data-testid="browser-view-live" onClick={onViewLive}>
              <Radio className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            className={cn(TOOL_BUTTON, portsOpen && 'bg-surface-hover text-text-primary')}
            aria-label="Ports"
            aria-expanded={portsOpen}
            title="Ports"
            onClick={() => {
              if (!portsOpen) onRefreshPorts();
              setPortsOpen(!portsOpen);
            }}
          >
            <List className="h-4 w-4" />
          </button>
          <button type="button" className={TOOL_BUTTON} aria-label="Reload" title="Reload" disabled={!src} onClick={() => setReloadKey(key => key + 1)}>
            {/* The spinner and the reload icon share one box. */}
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
          </button>
          <button type="button" className={TOOL_BUTTON} aria-label={copied ?? 'Copy URL'} title={copied ?? 'Copy URL'} disabled={!src} onClick={copy}>
            {copied ? <Check className="h-4 w-4 text-status-success" /> : <Copy className="h-4 w-4" />}
          </button>
          <button type="button" className={TOOL_BUTTON} aria-label="Open in Safari" title="Open in Safari" disabled={!src} onClick={openOutside}>
            <ExternalLink className="h-4 w-4" />
          </button>
        </div>
        {portsOpen && (
          <div className="absolute inset-x-2 top-full z-30 mt-1 max-h-[min(28rem,70dvh)] overflow-y-auto rounded-lg border border-border-primary bg-surface-primary shadow-dropdown">
            <PortsList snapshot={ports} currentPort={currentPortOf(url)} canOpen tcpLabel="desktop only" onOpen={openPort} />
          </div>
        )}
      </div>

      {!page && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="px-2 py-4">
            <h2 className="px-3 text-sm font-medium text-text-primary">Ports on {ports?.host ?? 'the host'}</h2>
            <p className="mt-0.5 px-3 text-xs text-text-tertiary">Tap a web port to open it here, or enter a URL above.</p>
            <div className="mt-2">
              <PortsList snapshot={ports} canOpen tcpLabel="desktop only" onOpen={openPort} />
            </div>
          </div>
        </div>
      )}
      {page?.kind === 'unavailable' && !isOpening(page) ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <p className="max-w-sm text-center text-sm text-text-secondary">{page.reason}</p>
        </div>
      ) : <SkeletonSwap loading={page?.kind === 'unavailable'} skeleton={
        <>
          <LoadingStatus label={page?.kind === 'unavailable' ? page.reason : OPENING_PAGE} />
          {/* The page it loads is unknown: a generic page, a top bar over a heading and text. */}
          <Skeleton className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-12 items-center gap-4 border-b border-border-primary px-4"><Bone className="h-5 w-20" /><Bone className="ml-auto h-5 w-5" /></div>
            <div className="flex flex-col gap-3 px-4 pt-6">
              <Bone className="mb-2 h-7 w-2/3" />
              <Bone className="h-3.5 w-full" /><Bone className="h-3.5 w-4/5" />
            </div>
          </Skeleton>
        </>
      }>
      {src && (
        <iframe
          key={`${src}#${reloadKey}`}
          src={src}
          title={panel.title}
          // Each page keeps its own origin; leaving out allow-top-navigation stops it from navigating Pane away.
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
          allow="clipboard-read; clipboard-write; fullscreen"
          onLoad={({ currentTarget }) => {
            setLoading(false);
            setLeftEntry(currentTarget.dataset.loaded === 'true');
            currentTarget.dataset.loaded = 'true';
          }}
          className="min-h-0 w-full flex-1 border-0"
        />
      )}
      </SkeletonSwap>}
    </div>
  );
}

const OPENING_PAGE = 'Opening this page…';

/** A page still on its way (ports being read, an address being made), not one that failed. */
function isOpening(page: Extract<PhonePage, { kind: 'unavailable' }>): boolean {
  if (page.cause === 'reading') return true;
  // A relay that failed keeps cause `starting` and says why in `reason`.
  return page.cause === 'starting' && (page.request !== undefined || page.reason === OPENING_PAGE);
}

function currentPortOf(url: string): number | null {
  try {
    const parsed = new URL(url);
    if (!['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(parsed.hostname)) return null;
    return Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  } catch {
    return null;
  }
}

/**
 * A page on a computer reached through Pane's servers, loaded from a one-time address the
 * computer hands out. Null when the browser panel is not on such a computer, or the page is not
 * on the computer.
 */
function useRelayPage(url: string, panelId: string, onRelayAddress: RemoteBrowserPanelProps['onRelayAddress'], reloadKey: number): PhonePage | null {
  let preview: RelayPreview | null = null;
  let invalid = false;
  if (url && onRelayAddress) {
    try {
      preview = relayPreview(url, panelId);
    } catch {
      invalid = true;
    }
  }
  const askKey = preview ? JSON.stringify(preview.ask) : null;
  const [ticket, setTicket] = useState<{ key: string; src: string } | { key: string; error: string } | null>(null);

  useEffect(() => {
    if (!preview || !askKey || !onRelayAddress) return;
    let cancelled = false;
    const key = `${url}#${reloadKey}`;
    onRelayAddress(preview.ask).then(
      ticketUrl => { if (!cancelled) setTicket({ key, src: relayPreviewSrc(ticketUrl, preview) }); },
      (error: Error) => { if (!cancelled) setTicket({ key, error: error.message }); },
    );
    return () => { cancelled = true; };
    // The ask is keyed by its JSON; `preview` is rebuilt every render.
    // oxlint-disable-next-line react/exhaustive-deps -- askKey stands in for preview, which is rebuilt every render
  }, [askKey, url, reloadKey, onRelayAddress]);

  if (!url || !onRelayAddress) return null;
  if (invalid) return { kind: 'unavailable', address: url, host: 'the computer', reason: 'This address is not a valid URL.', cause: 'invalid' };
  if (!preview) return { kind: 'frame', src: url, address: url };
  const current = ticket?.key === `${url}#${reloadKey}` ? ticket : null;
  if (current && 'src' in current) return { kind: 'frame', src: current.src, address: preview.address };
  return { kind: 'unavailable', address: preview.address, host: 'the computer', reason: current && 'error' in current ? current.error : OPENING_PAGE, cause: 'starting' };
}
