import { isHostLocalUrl } from '@shared/utils/browserUrl';

export type LinkAction = 'pane' | 'browser' | 'copy' | 'share';

/** The desktop link popover's labels, in its order, then the phone's own Share. */
export const LINK_ACTION_LABELS: Readonly<Record<LinkAction, string>> = {
  pane: 'Open in Pane',
  browser: 'Open in browser',
  copy: 'Copy link',
  share: 'Share link',
};

/**
 * What a long press on a link offers. Open in Pane needs the Pane the link sits in and a URL
 * Pane's browser tab opens (http, https or file); Open in browser and Share link need an absolute URL, and
 * the phone's browser can't reach a page on the computer.
 */
export function linkActions(url: string, paneId: string | undefined): LinkAction[] {
  const inPane = paneId !== undefined && /^(?:https?|file):/i.test(url);
  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(url);
  return [...(inPane ? ['pane' as const] : []), ...(absolute && !isHostLocalUrl(url) ? ['browser' as const] : []), 'copy', ...(absolute ? ['share' as const] : [])];
}

/** Why a page on a computer can't open from here, for a link with no Pane to open it in. */
export function whyNotInPane(computer: string, readOnly: boolean, elsewhere: string | undefined): string {
  if (elsewhere) return `The page is on ${elsewhere}. Connect this phone to ${elsewhere} to open it.`;
  if (readOnly) return `The page is on ${computer}, and this phone can only view ${computer}.`;
  return `The page is on ${computer} and opens as a tab in a Pane, but this link isn’t in one.`;
}
