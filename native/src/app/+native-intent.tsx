import { openHref, parseIncomingLink, placeHref } from '@/features/links/links';
import { redirectPairingLink } from '@/features/pairing/deepLink';

/** Rewrites the OS links Pane handles before Expo Router matches them. */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  const link = parseIncomingLink(path);
  if (link.type === 'glasses') return '/settings/glasses';
  if (link.type === 'home' || link.type === 'recent' || link.type === 'new') return placeHref(link);
  return link.type === 'open' ? openHref(link.target) : redirectPairingLink(path);
}
