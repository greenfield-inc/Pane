import type { QueryClient } from '@tanstack/react-query';

import type { ListeningPortsSnapshot } from '@shared/types/listeningPorts';
import { phonePage, relayPreview, relayPreviewSrc, type RelayPreview } from '@shared/utils/phonePage';

/**
 * What a page tab shows. `web` loads `src` in the page view (and in Safari); `file` loads an HTML
 * file the phone reads through the computer, for when the computer serves no pages to phones.
 * The rest are states, each with its own screen. `address` is what the address row reads.
 */
export type BrowserPage =
  | { kind: 'web'; src: string; address: string }
  | { kind: 'file'; url: string; address: string }
  | { kind: 'loading'; address: string; host: string; /** Ask the computer for this port's phone address. */ request?: number }
  | { kind: 'refused'; address: string; host: string; port: number }
  | { kind: 'not-web'; address: string; host: string; port: number }
  | { kind: 'pages-off'; address: string; host: string; reason: string }
  | { kind: 'update'; address: string }
  | { kind: 'invalid'; address: string }
  | { kind: 'empty'; address: string };

export interface PortsRead {
  /** Null until the first read, or when the computer cannot list them. */
  ports: ListeningPortsSnapshot | null;
  /** The computer's Pane predates phone pages: it has no `ports:list`. */
  olderPane?: boolean;
}

/** Maps a page tab's saved, computer-relative URL to what the phone shows. */
export function browserPage(url: string, read: PortsRead, panelId: string): BrowserPage {
  if (!url) return { kind: 'empty', address: '' };
  let page;
  try {
    page = phonePage(url, read.ports, panelId);
  } catch {
    return { kind: 'invalid', address: url };
  }
  if (page.kind === 'frame') return { kind: 'web', src: page.src, address: page.address };
  const { address, host } = page;
  // An HTML file reads over the phone's own connection whenever the files address can't serve it.
  if (url.startsWith('file:')) return { kind: 'file', url, address };
  if (read.olderPane) return { kind: 'update', address };
  switch (page.cause) {
    case 'reading':
      return { kind: 'loading', address, host };
    case 'starting':
      return { kind: 'loading', address, host, request: page.request };
    case 'refused':
    case 'not-web':
      return { kind: page.cause, address, host, port: page.port ?? 0 };
    case 'pages-off':
      return { kind: 'pages-off', address, host, reason: page.offReason ?? page.reason };
    case 'invalid':
      return { kind: 'invalid', address };
  }
}

/**
 * A page tab on a computer reached through a relay: pages on the computer load through the
 * one-time address it hands out (`ticketUrl`, null until it answers), not through Tailscale.
 */
export function relayBrowserPage(url: string, read: PortsRead, panelId: string, host: string, ticketUrl: string | null): BrowserPage {
  if (!url) return { kind: 'empty', address: '' };
  let preview;
  try {
    preview = relayPreview(url, panelId);
  } catch {
    return { kind: 'invalid', address: url };
  }
  if (!preview) return { kind: 'web', src: url, address: url };
  const { ask, address } = preview;
  if ('port' in ask && read.ports) {
    const listening = read.ports.ports.find(candidate => candidate.port === ask.port);
    if (!listening) return { kind: 'refused', address, host, port: ask.port };
    if (listening.kind !== 'web' && !listening.unasked) return { kind: 'not-web', address, host, port: ask.port };
  }
  return ticketUrl ? { kind: 'web', src: relayPreviewSrc(ticketUrl, preview), address } : { kind: 'loading', address, host };
}

/**
 * What Open in Safari hands over on a relay computer: a fresh one-time address (`ticketUrl`) for
 * the page the view shows now (`viewing`, when it is still on the computer's name), else for the tab's
 * page. The view's own address carries a ticket it already used, and Safari has no cookie yet.
 */
export function handOffSrc(ticketUrl: string, preview: RelayPreview, viewing: string | null): string {
  const fresh = new URL(ticketUrl);
  let here: URL | null = null;
  try {
    here = viewing ? new URL(viewing) : null;
  } catch {
    here = null;
  }
  if (!here || here.origin !== fresh.origin) return relayPreviewSrc(ticketUrl, preview);
  fresh.searchParams.forEach((value, key) => here.searchParams.set(key, value));
  return here.href;
}

/** Where a page tab was left: what the tab was set to then, and the page the person had gone on to from there. */
export interface PageLeft {
  /** The tab's own address, and when an agent last had it load again. */
  tab: string;
  reopenedAt: string | undefined;
  /** What the page view opened, and what it showed last. */
  src: string;
  url: string;
}

/**
 * The address a tab's page view opens: the page the person was on, unless the tab was sent to another
 * address or loaded anew since. `relay` is the page's fresh one-time address on a relay computer, whose
 * addresses are never the same twice; elsewhere another `src` means the old address may no longer answer.
 */
export function openingSrc(src: string, tab: Pick<PageLeft, 'tab' | 'reopenedAt'>, left: PageLeft | null, relay: { ticketUrl: string; preview: RelayPreview } | null): string {
  if (!left || left.tab !== tab.tab || left.reopenedAt !== tab.reopenedAt || !/^https?:/i.test(left.url)) return src;
  if (relay) return handOffSrc(relay.ticketUrl, relay.preview, left.url);
  return left.src === src ? left.url : src;
}

/** Whether `address` is on a tailnet, where nothing answers a phone without Tailscale. */
export function onTailnet(address: string): boolean {
  try {
    return new URL(address).hostname.endsWith('.ts.net');
  } catch {
    return false;
  }
}

/** The address's host and the rest, so the row can show the path dimmed. A scheme is dropped. */
export function splitAddress(address: string): [string, string] {
  const bare = address.replace(/^[a-z]+:\/\//i, '');
  const slash = bare.indexOf('/');
  if (slash < 0) return [bare, ''];
  const rest = bare.slice(slash);
  return [bare.slice(0, slash), rest === '/' ? '' : rest];
}

/** An HTML file the computer sent as base64, as text. Throws on bytes that are not UTF-8. */
export function htmlFromBase64(data: string): string {
  return decodeURIComponent(atob(data).replace(/[\s\S]/g, byte => `%${byte.charCodeAt(0).toString(16).padStart(2, '0')}`));
}

/**
 * Reload reads an HTML file again, even one read moments ago: the agent may have just rewritten it.
 * `fileKey` is the tab's `panels:read-browser-file` query.
 */
export function reloadFile(queryClient: QueryClient, fileKey: unknown[]): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: fileKey, exact: true });
}
