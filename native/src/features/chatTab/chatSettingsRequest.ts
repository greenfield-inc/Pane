/**
 * Opens a chat tab's "Model and options" sheet from outside the tab (a Pane's "…" menu). The sheet's
 * state lives in the tab, so the menu asks and the tab, if it is mounted, opens it.
 */
const listeners = new Map<string, () => void>();

/** The chat tab `panelId` opens its settings sheet when asked. Returns the unsubscribe. */
export function onChatSettingsRequest(panelId: string, open: () => void): () => void {
  listeners.set(panelId, open);
  return () => {
    if (listeners.get(panelId) === open) listeners.delete(panelId);
  };
}

export function requestChatSettings(panelId: string): void {
  listeners.get(panelId)?.();
}
