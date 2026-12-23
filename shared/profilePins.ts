/** `plugin/profile` without a variant. */
export function qualified(ref: string): string {
  return ref.split(':')[0];
}

/** Pinned items first, in pin order, then the rest in their own order. */
export function pinnedFirst<Item>(items: readonly Item[], pins: readonly string[], refOf: (item: Item) => string | undefined): Item[] {
  const rank = (item: Item) => {
    const ref = refOf(item);
    const index = ref ? pins.indexOf(qualified(ref)) : -1;
    return index < 0 ? pins.length : index;
  };
  return items.map((item, index) => ({ item, index, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.item);
}
