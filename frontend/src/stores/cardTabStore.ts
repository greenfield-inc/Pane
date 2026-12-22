import { useLayoutEffect, useState } from 'react';
import { create } from 'zustand';

/**
 * Tabs shown live inside an approval card now: panel id → the cards showing it, the newest last. A
 * terminal or page is drawn in one place at a time, so while a card shows a tab the tab's own place
 * (a Session beside the card) says where it went, and draws it again when the card lets go.
 */
export const useCardTabStore = create<{ cards: Record<string, symbol[]> }>(() => ({ cards: {} }));

/** Shows the tab in this card while it is mounted; returns the card's key for its PanelContainer. */
export function useTabInCard(panelId: string): symbol {
  const [card] = useState(() => Symbol('card'));
  useLayoutEffect(() => {
    const change = (next: (cards: symbol[]) => symbol[]) =>
      useCardTabStore.setState(({ cards }) => ({ cards: { ...cards, [panelId]: next(cards[panelId] ?? []) } }));
    change((cards) => [...cards, card]);
    return () => change((cards) => cards.filter((other) => other !== card));
  }, [panelId, card]);
  return card;
}
