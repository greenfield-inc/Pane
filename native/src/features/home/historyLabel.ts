/** A History tab's label. A count still on its way is left out, never shown as 0. */
export function historyTabLabel(name: string, count: number, loaded: boolean): string {
  return loaded || count > 0 ? `${name} · ${count}` : name;
}
