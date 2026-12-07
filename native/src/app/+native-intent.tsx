import { linkHref, parseIncomingLink } from '@/features/links/links';
import { redirectPairingLink } from '@/features/pairing/deepLink';

/** Rewrites the OS links Pane handles before Expo Router matches them. */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return linkHref(parseIncomingLink(path)) ?? redirectPairingLink(path);
}
