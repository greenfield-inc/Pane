import { create } from 'zustand';
import { BROWSER_TAB_NOTICE_CHANNEL, type BrowserTabNotice } from '../../../shared/types/browser';

export interface AppOffer { key: string; notice: Extract<BrowserTabNotice, { kind: 'app' }> }

/** The most app links one tab keeps waiting for Open or Cancel. */
const MAX_OFFERS = 5;

/**
 * App links pages asked to open, by tab. They are kept from the moment main says so: a tab drawn as
 * a picture has its page before its panel is on screen, and that page may ask while it loads.
 */
export const useAppOfferStore = create<{ offers: Record<string, AppOffer[]> }>(() => ({ offers: {} }));

export function forgetAppOffer(panelId: string, id: string): void {
  useAppOfferStore.setState(({ offers }) => ({ offers: { ...offers, [panelId]: (offers[panelId] ?? []).filter(offer => offer.notice.id !== id) } }));
}

window.addEventListener(BROWSER_TAB_NOTICE_CHANNEL, (event) => {
  // SAFETY: preload dispatches this event with BROWSER_TAB_NOTICE_CHANNEL's payload.
  const { panelId, notice } = (event as CustomEvent<{ panelId: string; notice: BrowserTabNotice }>).detail;
  if (notice.kind !== 'app') return;
  useAppOfferStore.setState(({ offers }) => ({ offers: { ...offers, [panelId]: [...(offers[panelId] ?? []), { key: notice.id, notice }].slice(-MAX_OFFERS) } }));
});
