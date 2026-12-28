/**
 * How a sidebar list is sorted while a sort is picked. It stays on, placing new and renamed
 * items, until the person drags an item in that list; then the list is arranged by hand.
 */
export const LIST_SORTS = ['newest', 'oldest', 'name-asc', 'name-desc'] as const;
export type ListSort = typeof LIST_SORTS[number];

export const LIST_SORT_LABELS = {
  newest: 'Age, newest first',
  oldest: 'Age, oldest first',
  'name-asc': 'Name, A to Z',
  'name-desc': 'Name, Z to A',
} as const satisfies Record<ListSort, string>;

/** What a sort orders by and which way, as the sort menu offers them in two groups. */
export type ListSortField = 'age' | 'name';
export type ListSortDirection = 'ascending' | 'descending';

/** Ascending age runs from the oldest item, as ascending dates do. */
const SORT_PARTS = {
  newest: { field: 'age', direction: 'descending' },
  oldest: { field: 'age', direction: 'ascending' },
  'name-asc': { field: 'name', direction: 'ascending' },
  'name-desc': { field: 'name', direction: 'descending' },
} as const satisfies Record<ListSort, { field: ListSortField; direction: ListSortDirection }>;

export function listSortParts(sort: ListSort): { field: ListSortField; direction: ListSortDirection } {
  return SORT_PARTS[sort];
}

export function listSortOf(field: ListSortField, direction: ListSortDirection): ListSort {
  return LIST_SORTS.find(sort => SORT_PARTS[sort].field === field && SORT_PARTS[sort].direction === direction) ?? 'newest';
}

interface SortedItem {
  createdAt: string | Date;
  name: string;
}

const time = (value: string | Date) => {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
};

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Orders two items under `sort`; equal names fall back to newest first. */
export function compareBySort(sort: ListSort, a: SortedItem, b: SortedItem): number {
  const newestFirst = time(b.createdAt) - time(a.createdAt);
  switch (sort) {
    case 'newest':
      return newestFirst;
    case 'oldest':
      return -newestFirst;
    case 'name-asc':
      return names.compare(a.name, b.name) || newestFirst;
    case 'name-desc':
      return names.compare(b.name, a.name) || newestFirst;
  }
}
