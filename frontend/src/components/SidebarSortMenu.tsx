import { MoreHorizontal } from 'lucide-react';
import { Dropdown, type DropdownItem } from './ui/Dropdown';
import { listSortOf, listSortParts, type ListSort, type ListSortDirection, type ListSortField } from '../../../shared/utils/listSort';

interface SidebarSortMenuProps {
  /** What the menu sorts, as its button and header name it: "Sessions" or "Panes". */
  noun: string;
  onPick: (sort: ListSort) => void;
  /** The sort in force; undefined once a drag arranged the list by hand, so nothing is checked. */
  sort?: ListSort;
  testId: string;
}

/** The way a field runs when it is picked while the list is arranged by hand. */
const FIRST_DIRECTION = { age: 'descending', name: 'ascending' } as const satisfies Record<ListSortField, ListSortDirection>;

const DIRECTION_HINTS = {
  age: { ascending: 'Oldest first', descending: 'Newest first' },
  name: { ascending: 'A to Z', descending: 'Z to A' },
} as const satisfies Record<ListSortField, Record<ListSortDirection, string>>;

/**
 * A sidebar section's "⋯": sorts its list by Age or Name, Ascending or Descending, and the sort
 * stays on until an item is dragged. Picking one half keeps the other.
 */
export function SidebarSortMenu({ noun, onPick, sort, testId }: SidebarSortMenuProps) {
  const current = sort === undefined ? undefined : listSortParts(sort);
  const field = current?.field ?? 'age';
  const pickField = (picked: ListSortField) => onPick(listSortOf(picked, current?.direction ?? FIRST_DIRECTION[picked]));
  const pickDirection = (picked: ListSortDirection) => onPick(listSortOf(field, picked));
  const items: DropdownItem[] = [
    { id: 'age', label: 'Age', onClick: () => pickField('age') },
    { id: 'name', label: 'Name', onClick: () => pickField('name') },
    { id: 'ascending', label: 'Ascending', description: DIRECTION_HINTS[field].ascending, onClick: () => pickDirection('ascending'), separatorBefore: true },
    { id: 'descending', label: 'Descending', description: DIRECTION_HINTS[field].descending, onClick: () => pickDirection('descending') },
  ];
  return (
    <Dropdown
      trigger={
        <button
          type="button"
          data-testid={testId}
          aria-label={`Sort ${noun}`}
          title={`Sort ${noun}`}
          className="needs-full-access inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive aria-expanded:bg-surface-hover"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      }
      header={`Sort ${noun}`}
      menuLabel={`Sort ${noun}`}
      items={items}
      selectedIds={current ? [current.field, current.direction] : []}
      selectedMark="check"
      position="bottom-right"
      width="sm"
    />
  );
}
