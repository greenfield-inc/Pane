import { useCallback, useEffect } from 'react';
import { BROWSER_PRINT_KEY_CHANNEL } from '../../../../../shared/types/browser';

/**
 * Prints the tab's page with this computer's print dialog, from its … menu (the returned function) and
 * from the print key, which main sends here. Not for a page on another computer (`pageIsHere`).
 */
export function usePrintTab(panelId: string, onError: (error: string) => void, pageIsHere = true): () => void {
  const print = useCallback(() => {
    if (!pageIsHere) return;
    onError('');
    void window.electronAPI.invoke('browser-panel:print', panelId).then((result: { success: boolean; error?: string }) => {
      if (!result.success) onError(result.error ?? 'Pane could not print this page.');
    });
  }, [panelId, onError, pageIsHere]);
  useEffect(() => {
    const onKey = (event: Event) => {
      // SAFETY: preload dispatches this event with main's payload.
      if ((event as CustomEvent<{ panelId: string }>).detail.panelId === panelId) print();
    };
    window.addEventListener(BROWSER_PRINT_KEY_CHANNEL, onKey);
    return () => window.removeEventListener(BROWSER_PRINT_KEY_CHANNEL, onKey);
  }, [panelId, print]);
  return print;
}
