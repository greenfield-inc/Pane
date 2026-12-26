import { createContext, use } from 'react';

import type { RunpanePanelOpenRequest, RunpanePanelOpenResult } from '@shared/types/runpaneOrchestration';
import { isHostLocalUrl } from '@shared/utils/browserUrl';

import { useDaemon, useInvokeMutation, useReadOnlyHost } from '@/daemon';
import { toastFailure } from '@/ui';

import { openOnce } from '../app/openOnce';
import { whyNotInPane } from './linkActions';
import { openOutside } from './openOutside';

/** Where the links on screen were written. */
export interface LinkPlace {
  /** The Pane whose tabs a link opens in; absent when there is none, or it is on another computer. */
  paneId?: string;
  /** That Pane's tabs are on screen and follow the computer to a tab it opens. Elsewhere the phone goes to the tab itself. */
  follows?: boolean;
  /** The other computer the words came from: its localhost is not this one's. */
  elsewhere?: string;
}

export const LinkPane = createContext<LinkPlace | undefined>(undefined);

/**
 * What a tap on a link does: a page on the computer (localhost, a file) opens as a page tab of the
 * Pane the link sits in, since localhost on the phone is the phone; any other link goes to the phone.
 * `paneId` is absent where Open in Pane can't be offered.
 */
export function useOpenLink() {
  const place = use(LinkPane);
  const { profile } = useDaemon();
  const readOnly = useReadOnlyHost();
  // Only `mutate`, which keeps its identity: a new link renderer draws a whole chat's text again.
  const { mutate } = useInvokeMutation<[RunpanePanelOpenRequest], RunpanePanelOpenResult>('runpane:panels:open', { invalidates: ['panels:list'] });
  // Opening a tab there would change a computer this phone only watches.
  const paneId = readOnly ? undefined : place?.paneId;
  const follows = place?.follows;
  const why = whyNotInPane(profile.label, readOnly, place?.elsewhere);
  const openInPane = (url: string) => {
    if (!paneId) {
      toastFailure('Couldn’t open the link', why);
      return;
    }
    mutate([{ paneId, url, placement: 'split', source: 'user' }], {
      onSuccess: tab => { if (!follows) openOnce({ pathname: '/pane/[paneId]', params: { paneId: tab.paneId, panelId: tab.panelId } }); },
      onError: error => toastFailure('Couldn’t open the link in Pane', error),
    });
  };
  const openLink = (url: string) => (isHostLocalUrl(url) ? openInPane(url) : openOutside(url));
  return { paneId, openInPane, openLink };
}
