import { useEffect } from 'react';

let open = 0;

/**
 * Counts a sheet or viewer that a screen draws itself (`Modal`), while it shows. The navigator doesn't know
 * of it, and it stays over whatever opens on top of its screen.
 */
export function useModalOpen(visible: boolean): void {
  useEffect(() => {
    if (!visible) return undefined;
    open += 1;
    return () => { open -= 1; };
  }, [visible]);
}

export const modalIsOpen = (): boolean => open > 0;
