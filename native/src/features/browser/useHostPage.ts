import { isRelayProfile, RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { RELAY_CLIENT_COMMANDS } from '@shared/types/relay';
import { relayPreview, type RelayPreview } from '@shared/utils/phonePage';
import { useEffect, useState } from 'react';

import { useDaemon, useInvokeMutation, useInvokeQuery } from '@/daemon';

import { isDemoProfile } from '../demo/demoHost';
import { AddressAsker, type AddressFailure } from './addressAsker';
import { browserPage, relayBrowserPage, type BrowserPage } from './browserPage';
import { usePorts } from './usePorts';

/**
 * How the phone loads `url` as the computer means it, on either way it is connected: a relay
 * computer hands out a one-time address for each page on it, any other gives a port an address over
 * Tailscale once asked. `preview` is set for a page on a relay computer, and `ticketUrl` once it has its address.
 */
export function useHostPage(url: string, panelId: string) {
  const { profile } = useDaemon();
  const read = usePorts();
  const preview = isRelayProfile(profile) ? relayPreviewFor(url, panelId) : null;
  const relayAsk = preview?.ask ?? null;
  // The computer refuses a port it hasn't seen listening yet, so a server that just started waits for the ports read.
  const unlisted = relayAsk !== null && 'port' in relayAsk && !read.olderPane && !read.error
    && !read.ports?.ports.some(candidate => candidate.port === relayAsk.port);
  const ticket = useInvokeQuery<{ url: string }>(RELAY_CLIENT_COMMANDS.previewAddress, [relayAsk], {
    enabled: relayAsk !== null && !unlisted,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  let page: BrowserPage = relayAsk !== null
    ? relayBrowserPage(url, read, panelId, profile.label, ticket.data?.url ?? null)
    : browserPage(url, read, panelId);
  // The demo's pages are sample files on the phone.
  if (isDemoProfile(profile) && page.kind !== 'web' && page.kind !== 'empty' && page.kind !== 'invalid') page = { kind: 'file', url, address: page.address };

  const requestAddress = useInvokeMutation<[number]>('ports:phone-address');
  const requested = page.kind === 'loading' ? page.request : undefined;
  const [askFailure, setAskFailure] = useState<AddressFailure | null>(null);
  const [asker] = useState(() => new AddressAsker(port => requestAddress.mutateAsync([port]), failure => {
    setAskFailure(failure);
    // The computer may have made the address anyway: read its ports to see.
    if (failure?.error instanceof RemoteUnconfirmedResultError) read.refetch();
  }));
  useEffect(() => {
    if (requested !== undefined) asker.ask(requested);
    else asker.settled();
  }, [requested, asker]);
  const addressError = relayAsk !== null ? ticket.error : requested !== undefined && askFailure?.port === requested ? askFailure.error : null;

  /** Asks the computer again for whatever the page still waits on. */
  const askAgain = () => {
    if (page.kind !== 'web' && page.kind !== 'file') read.refetch();
    if (requested !== undefined && addressError) asker.retry(requested);
    if (relayAsk !== null && !unlisted && page.kind !== 'web') void ticket.refetch();
  };
  return { page, preview, ticketUrl: ticket.data?.url ?? null, read, addressError, askAgain };
}

/** The page on the computer, or null for one that isn't on it. */
function relayPreviewFor(url: string, panelId: string): RelayPreview | null {
  try {
    return url ? relayPreview(url, panelId) : null;
  } catch {
    return null;
  }
}
