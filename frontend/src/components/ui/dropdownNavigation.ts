/**
 * Pure keyboard-navigation helpers for the Dropdown menu.
 *
 * Kept free of React/DOM so the rule that seeds the active item from the current
 * selection can be unit-tested directly. Dropdown.tsx owns the focus() calls and
 * event wiring.
 */

export interface NavigableItem {
  id: string;
  disabled?: boolean;
}

/** First enabled index, or -1 if every item is disabled/empty. */
export function firstEnabledIndex(items: NavigableItem[]): number {
  return items.findIndex((item) => !item.disabled);
}

/**
 * Index to activate when the menu opens: the currently selected item (if it is
 * present and enabled), otherwise the first enabled item.
 */
export function initialActiveIndex(
  items: NavigableItem[],
  selectedId?: string,
): number {
  if (selectedId !== undefined) {
    const selected = items.findIndex(
      (item) => item.id === selectedId && !item.disabled,
    );
    if (selected !== -1) return selected;
  }
  return firstEnabledIndex(items);
}
