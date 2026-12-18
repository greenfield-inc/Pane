import { useEffect, useState } from 'react';
import type { NotifyItem } from '../../../../shared/types/notify';
import { APPROVAL_PAGE_HOST_CHANNEL, APPROVAL_PAGE_PARTITION, isImageDataUrl, type ApprovalPageMessage, type PageImageSource } from '../../../../shared/types/approvalPage';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { SUMMARY_FRAME_SANDBOX, withSummaryPolicy, withoutSummaryPolicy } from '../../../../shared/utils/summaryPolicy';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { AutopilotWebPage } from '../autopilot/AutopilotDocument';
import { FIND_FRAME_ATTRIBUTE } from '../find/surfaceFind';
import { openLink } from '../../utils/openLink';
import { noteShownPage, openImageViewer } from './imageViewer/imageViewerStore';
import { watchScriptlessPage } from './scriptlessPage';

/**
 * An approval's page (its Explainer or a linked `.html`), on any machine's approval (D-680).
 * - The desktop: scripts on, walled off. The page is served at its own `pane-page://` address in a
 *   <webview> of its own session: its lightbox, tabs and `#` links work as in a browser, and it can't
 *   reach Pane, its storage or the network. Pane's preload in the page reports image and link clicks.
 * - The web app, which can't make that wall: today's frame with scripts off, where Pane catches the
 *   same clicks from outside and keeps `#` links in the page.
 * Either way, a click on an image the page leaves alone opens Pane's image viewer.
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
}

const messageSchema = boundary.union(
  boundary.object({ kind: boundary.literal('open-image'), src: boundary.string, index: boundary.number, original: boundary.optional(boundary.string) }),
  boundary.object({ kind: boundary.literal('open-link'), url: boundary.string, swap: boundary.boolean }),
);

/** How an approval's page runs here, for the line above it: walled off on the desktop, scripts off in the web app. */
export function pageSafetyWords(): string {
  return walledOffHere() ? 'walled off, no network' : 'sandboxed, no scripts';
}

/** Whether this screen can wall a page off: the desktop's main process serves pane-page:// (not the web app, nor a server render). */
function walledOffHere(): boolean {
  return 'window' in globalThis && Boolean(window.electronAPI?.approvalPages);
}

/** The Pane a link from this approval opens in: its own, when the approval is from this machine. */
function linkPane(item: Pick<NotifyItem, 'machineId' | 'source'>): string | undefined {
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

/** What a page's click asks for, checked: only a `data:image` opens the viewer, only a web or mail link opens. */
function handlePageMessage(item: ApprovalPageFrameProps['item'], tabKey: string, message: ApprovalPageMessage): void {
  if (message.kind === 'open-image') {
    if (isImageDataUrl(message.src)) openImageViewer({ itemId: item.id, tabKey, src: message.src });
    return;
  }
  if (/^(https?|mailto):/iu.test(message.url)) openPageLink(item, message.url, message.swap);
}

export function ApprovalPageFrame({ item, html, title, tabKey, tabLabel, source, testId }: ApprovalPageFrameProps) {
  // The viewer walks this page's images without reading it again.
  const sourcePath = source.kind === 'link' ? source.path : undefined;
  useEffect(() => {
    noteShownPage(item.id, tabKey, { html, tabLabel, source: sourcePath === undefined ? { kind: 'summary' } : { kind: 'link', path: sourcePath } });
  }, [item.id, tabKey, html, tabLabel, sourcePath]);
  const walledOff = walledOffHere();
  return walledOff
    ? <WalledOffPage item={item} html={html} title={title} tabKey={tabKey} testId={testId} />
    : <ScriptlessPage item={item} html={html} title={title} tabKey={tabKey} testId={testId} />;
}

/** The desktop: the page at its own pane-page:// address, scripts on, in its own session. */
function WalledOffPage({ item, html, title, tabKey, testId }: { item: ApprovalPageFrameProps['item']; html: string; title: string; tabKey: string; testId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const pages = window.electronAPI?.approvalPages;
    if (!pages) return;
    let live = true;
    let registered: string | null = null;
    setUrl(null);
    void pages.register(withoutSummaryPolicy(html)).then((address) => {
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
    if (channel !== APPROVAL_PAGE_HOST_CHANNEL) return;
    const message = decodeOptionalBoundary(args[0], messageSchema);
    if (message) handlePageMessage(item, tabKey, message);
  };
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col" data-testid={testId} data-page="walled-off">
      {url && <AutopilotWebPage key={url} src={url} title={title} partition={APPROVAL_PAGE_PARTITION} onGuestMessage={onGuestMessage} />}
    </div>
  );
}

/** The web app: the page with scripts off, same-origin so Pane's find and its clicks reach it. */
function ScriptlessPage({ item, html, title, tabKey, testId }: { item: ApprovalPageFrameProps['item']; html: string; title: string; tabKey: string; testId: string }) {
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  useEffect(() => (frame ? watchScriptlessPage(frame, (message) => handlePageMessage(item, tabKey, message)) : undefined), [frame, item, tabKey]);
  return (
    // Sandboxed: no scripts, no forms, no navigation; the page's own policy blocks the network. Same origin (never
    // with scripts) only so Pane's find, and its image and link clicks, can reach the page.
    <iframe ref={setFrame} title={title} sandbox={SUMMARY_FRAME_SANDBOX} srcDoc={withSummaryPolicy(html)} {...{ [FIND_FRAME_ATTRIBUTE]: '' }}
      className="min-h-0 w-full flex-1 border-0 bg-surface-primary" data-testid={testId} data-page="scriptless" />
  );
}
