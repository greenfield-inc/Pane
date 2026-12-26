import { useContext, useEffect, useRef, useState } from 'react';
import type { NotifyItem } from '../../../../shared/types/notify';
import { APPROVAL_PAGE_HOST_CHANNEL, APPROVAL_PAGE_HOVER_CHANNEL, APPROVAL_PAGE_PARTITION, isImageDataUrl, type ApprovalPageMessage, type PageLinkHover, type PageImageSource } from '../../../../shared/types/approvalPage';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { SUMMARY_FRAME_SANDBOX, withSummaryPolicy, withoutSummaryPolicy } from '../../../../shared/utils/summaryPolicy';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { WebPage } from '../documents/DocumentView';
import { FIND_FRAME_ATTRIBUTE } from '../find/surfaceFind';
import { isWebLink, openLink } from '../../utils/openLink';
import { noteShownPage, openImageViewer } from './imageViewer/imageViewerStore';
import { PageTrailContext, type PageTrailLayer } from './pageTrail';
import { watchScriptlessPage } from './scriptlessPage';

/**
 * An approval's page (its Explainer or a linked `.html`), on any machine's approval (D-680).
 * - The desktop: scripts on, walled off. The page is served at its own `pane-page://` address in a
 *   <webview> of its own session: its lightbox, tabs and `#` links work as in a browser, and it can't
 *   reach Pane, its storage or the network. Pane's preload in the page reports image and link clicks.
 * - The web app, which can't make that wall: today's frame with scripts off, where Pane catches the
 *   same clicks from outside and keeps `#` links in the page.
 * Either way, a click on an image the page leaves alone opens Pane's image viewer, and a link the
 * page area shows in place goes to its Back and Forward (ApprovalPageArea).
 */
export interface ApprovalPageFrameProps {
  item: Pick<NotifyItem, 'id' | 'machineId' | 'source'>;
  html: string;
  title: string;
  /** The tab it is in, for the image viewer (`summary`, `link:<path>`). */
  tabKey: string;
  /** The tab's label ("Explainer", the reference's). */
  tabLabel: string;
  source: PageImageSource;
  testId: string;
  /** A page reached by a link: its file, which its own links are relative to, and the `#part` it opens at. */
  linked?: { path: string; hash: string };
}

const messageSchema = boundary.union(
  boundary.object({ kind: boundary.literal('open-image'), src: boundary.string, index: boundary.number, original: boundary.optional(boundary.string) }),
  boundary.object({ kind: boundary.literal('open-link'), url: boundary.string, swap: boundary.boolean }),
  boundary.object({ kind: boundary.literal('open-page'), href: boundary.string }),
);

const hoverSchema = boundary.nullable(boundary.object({ url: boundary.string, x: boundary.number, y: boundary.number }));

/** How an approval's page runs here, for the line above it: walled off on the desktop, scripts off in the web app. */
export function pageSafetyWords(): string {
  return walledOffHere() ? 'walled off, no network' : 'sandboxed, no scripts';
}

/** Whether this screen can wall a page off: the desktop's main process serves pane-page:// (not the web app, nor a server render). */
export function walledOffHere(): boolean {
  return 'window' in globalThis && Boolean(window.electronAPI?.approvalPages);
}

/** The Pane a link from this approval opens in: its own, when the approval is from this machine. */
export function linkPane(item: Pick<NotifyItem, 'machineId' | 'source'>): string | undefined {
  return (item.machineId ?? LOCAL_MACHINE_ID) === LOCAL_MACHINE_ID ? item.source.paneId : undefined;
}

/** Opens a link from an approval's page: per Settings > Links on the desktop, a new browser tab in the web app. */
function openPageLink(item: Pick<NotifyItem, 'machineId' | 'source'>, url: string, swap: boolean): void {
  // The web app has no desktop bridge: its link opens in a new browser tab.
  if ('electronAPI' in window) {
    void openLink(url, linkPane(item), { swap }).catch((error: Error) => console.warn('[ApprovalPage] Could not open the link:', error.message));
    return;
  }
  globalThis.open(url, '_blank', 'noopener,noreferrer');
}

/** Where a page's clicks go: the approval and tab it is in, the file it is, and the Back and Forward it adds to. */
interface PageClicks extends Pick<ApprovalPageFrameProps, 'item' | 'tabKey' | 'source' | 'linked'> { layer: PageTrailLayer }

/**
 * What a page's click asks for, checked. Only a `data:image` opens the viewer. On the desktop a web
 * link opens in place, in the in-app browser's own session; Cmd-click, mail, and any web link in the
 * web app open per Settings > Links. A link Pane won't open says so.
 */
function handlePageMessage({ item, tabKey, source, linked, layer }: PageClicks, message: ApprovalPageMessage): void {
  if (message.kind === 'open-image') {
    if (isImageDataUrl(message.src)) openImageViewer({ itemId: item.id, tabKey, src: message.src });
    return;
  }
  if (message.kind === 'open-page') {
    layer.open({ kind: 'page', href: message.href, source, from: linked?.path });
    return;
  }
  const web = isWebLink(message.url);
  if (web && walledOffHere() && !message.swap) layer.open({ kind: 'web', url: message.url });
  else if (web || /^mailto:/iu.test(message.url)) openPageLink(item, message.url, message.swap);
  else layer.open({ kind: 'refused', message: `Pane opens web, mail and .html links from here, not ${message.url.slice(0, message.url.indexOf(':') + 1)} links.` });
}

export function ApprovalPageFrame({ item, html, title, tabKey, tabLabel, source, testId, linked }: ApprovalPageFrameProps) {
  // The viewer walks this page's images without reading it again. A linked page isn't one of the approval's tabs.
  const sourcePath = source.kind === 'link' ? source.path : undefined;
  const isTab = !linked;
  useEffect(() => {
    if (isTab) noteShownPage(item.id, tabKey, { html, tabLabel, source: sourcePath === undefined ? { kind: 'summary' } : { kind: 'link', path: sourcePath } });
  }, [item.id, tabKey, html, tabLabel, sourcePath, isTab]);
  const layer = useContext(PageTrailContext);
  const onMessage = (message: ApprovalPageMessage) => handlePageMessage({ item, tabKey, source, linked, layer }, message);
  return walledOffHere()
    ? <WalledOffPage html={withoutSummaryPolicy(html)} hash={linked?.hash ?? ''} title={title} testId={testId} onMessage={onMessage} />
    : <ScriptlessPage html={html} title={title} testId={testId} onMessage={onMessage} />;
}

interface ShownPageProps { html: string; title: string; testId: string; onMessage: (message: ApprovalPageMessage) => void }

/** The desktop: the page at its own pane-page:// address, scripts on, in its own session. */
function WalledOffPage({ html, hash, title, testId, onMessage, onLinkHover }: ShownPageProps & { hash: string; onLinkHover?: (hover: PageLinkHover) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const pages = window.electronAPI?.approvalPages;
    if (!pages) return;
    let live = true;
    let registered: string | null = null;
    setUrl(null);
    void pages.register(html).then((address) => {
      registered = address;
      if (live) setUrl(address);
      else void pages.release(address);
    }).catch((error: Error) => console.warn('[ApprovalPage] Could not show the page:', error.message));
    return () => {
      live = false;
      if (registered) void pages.release(registered);
    };
  }, [html]);
  const onGuestMessage = (channel: string, args: unknown[]) => {
    if (channel === APPROVAL_PAGE_HOVER_CHANNEL) {
      const hover = decodeOptionalBoundary(args[0], hoverSchema);
      const { left, top } = box.current?.getBoundingClientRect() ?? { left: 0, top: 0 };
      onLinkHover?.(hover ? { url: hover.url, x: left + hover.x, y: top + hover.y } : null);
    }
    if (channel !== APPROVAL_PAGE_HOST_CHANNEL) return;
    const message = decodeOptionalBoundary(args[0], messageSchema);
    if (message) onMessage(message);
  };
  return (
    <div ref={box} className="flex min-h-0 w-full flex-1 flex-col" data-testid={testId} data-page="walled-off">
      {url && <WebPage key={url} src={`${url}${hash}`} title={title} partition={APPROVAL_PAGE_PARTITION} onGuestMessage={onGuestMessage} />}
    </div>
  );
}

/**
 * A page someone else saved (Pane Cloud), walled off like an approval's and with scripts off too: the policy
 * the page starts with allows none. It is drawn in its own process, so one that never finishes drawing leaves Pane usable.
 */
export function SavedPage({ html, ...props }: ShownPageProps & { onLinkHover: (hover: PageLinkHover) => void }) {
  return <WalledOffPage html={withSummaryPolicy(html)} hash="" {...props} />;
}

/** The web app: the page with scripts off, same-origin so Pane's find and its clicks reach it. */
function ScriptlessPage({ html, title, testId, onMessage }: ShownPageProps) {
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const report = useRef(onMessage);
  report.current = onMessage;
  useEffect(() => (frame ? watchScriptlessPage(frame, (message) => report.current(message)) : undefined), [frame]);
  return (
    // Sandboxed: no scripts, no forms, no navigation; the page's own policy blocks the network. Same origin (never
    // with scripts) only so Pane's find, and its image and link clicks, can reach the page.
    <iframe ref={setFrame} title={title} sandbox={SUMMARY_FRAME_SANDBOX} srcDoc={withSummaryPolicy(html)} {...{ [FIND_FRAME_ATTRIBUTE]: '' }}
      className="min-h-0 w-full flex-1 border-0 bg-surface-primary" data-testid={testId} data-page="scriptless" />
  );
}
