/** The part of a strip menu row the system's menu needs (`StripMenuItem` has more). */
export interface StripRow {
  id: string;
  title: string;
  ios: string;
  checked?: boolean;
  destructive?: boolean;
  section?: string;
}

/** A row as the native menu takes it (`NativeMenuItem` in `modules/pane-menu`). */
export interface NativeRow {
  id: string;
  title: string;
  symbol?: string;
  checked?: boolean;
  destructive?: boolean;
  inline?: boolean;
  children?: NativeRow[];
}

/**
 * The rows as the system's pull-down menu draws them. Rows with no `section` anywhere stay flat. As
 * soon as one row starts a section, every run of rows becomes an inline group (the system draws the
 * line between groups, and the section's title over its group when it has one).
 */
export function nativeMenuItems(rows: readonly StripRow[]): NativeRow[] {
  const leaf = (row: StripRow): NativeRow => {
    const item: NativeRow = { id: row.id, title: row.title, symbol: row.ios };
    if (row.checked !== undefined) item.checked = row.checked;
    if (row.destructive) item.destructive = true;
    return item;
  };
  if (!rows.some(row => row.section !== undefined)) return rows.map(leaf);
  const groups: Array<{ title: string; rows: NativeRow[] }> = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (row.section !== undefined || !last) groups.push({ title: row.section ?? '', rows: [leaf(row)] });
    else last.rows.push(leaf(row));
  }
  return groups.map((group, index) => ({ id: `section-${index}`, title: group.title, inline: true, children: group.rows }));
}
