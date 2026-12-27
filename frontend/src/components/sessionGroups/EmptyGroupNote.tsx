/** In place of the Sessions list when the chosen group has none. */
export function EmptyGroupNote({ name }: { name: string }) {
  return <p className="px-4 py-2 text-[12px] leading-relaxed text-text-tertiary">No Sessions in {name} yet. Drag one onto it, or start one with New.</p>;
}

/** In place of the Sessions list under No group when every Session has a group. */
export function AllInGroupsNote() {
  return <p className="px-4 py-2 text-[12px] leading-relaxed text-text-tertiary">Every Session is in a group. A new one starts here until you move it.</p>;
}
