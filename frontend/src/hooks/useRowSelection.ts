import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { isMac } from '../utils/platformUtils';
import { clickSelection, type RowSelection } from '../utils/sessionReorder';

const CLEAR_ROWS = 'pane:clear-row-selection';

export function clearSidebarRowSelection(): void {
  window.dispatchEvent(new Event(CLEAR_ROWS));
}

/**
 * Shift- and ⌘-click (Ctrl off a Mac) selection of sidebar rows, to drag several together. Esc, a
 * plain click or a finished drop clears it.
 */
export function useRowSelection<List extends string>(firstList: List) {
  const [selection, setSelection] = useState<RowSelection<List>>({ list: firstList, ids: [], anchor: null });
  const hasSelection = selection.ids.length > 0;
  const clear = () => setSelection(current => ({ ...current, ids: [] }));

  useEffect(() => {
    if (!hasSelection) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelection(current => ({ ...current, ids: [] }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasSelection]);

  useEffect(() => {
    const reset = () => setSelection({ list: firstList, ids: [], anchor: null });
    window.addEventListener(CLEAR_ROWS, reset);
    return () => window.removeEventListener(CLEAR_ROWS, reset);
  }, [firstList]);

  const isSelected = (list: List, id: string) => selection.list === list && selection.ids.includes(id);

  return {
    isSelected,
    /** Takes a row click; true when it changed the selection, so the row opens nothing. */
    click: (event: ReactMouseEvent, list: List, ids: readonly string[], id: string): boolean => {
      const keys = { shift: event.shiftKey, toggle: isMac() ? event.metaKey : event.ctrlKey };
      setSelection(current => clickSelection(current, list, ids, id, keys));
      if (!keys.shift && !keys.toggle) return false;
      event.preventDefault();
      return true;
    },
    /** What dragging `id` moves: the list's selected rows, in list order, when it is one of two or more; else just it. */
    dragged: (list: List, ids: readonly string[], id: string): string[] => {
      const selected = isSelected(list, id) ? ids.filter(item => selection.ids.includes(item)) : [];
      return selected.length > 1 ? selected : [id];
    },
    /** Call from a drag's end: a drop that landed somewhere has used the selection. */
    dragEnded: (dataTransfer: DataTransfer) => { if (dataTransfer.dropEffect !== 'none') clear(); },
  };
}
