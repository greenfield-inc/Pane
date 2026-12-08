import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

const EXPANDED_KEY = 'pane.native.sidePanelExpanded';

interface SidePanelState {
  /** The side panel fills the screen, over the tab beside it. */
  expanded: boolean;
  setExpanded(expanded: boolean): void;
}

/** Read synchronously, so a screen opens expanded from its first frame. */
function readExpanded(): boolean {
  try {
    return SecureStore.getItem(EXPANDED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Whether the side panel (the right column of a split) is expanded to full screen. It belongs to
 * the panel as a whole, not to a tab: every Pane, Session and approval shares it, and it is
 * remembered on this device until the person shrinks the panel again.
 */
export const useSidePanel = create<SidePanelState>(set => ({
  expanded: readExpanded(),
  setExpanded: expanded => {
    set({ expanded });
    void (expanded ? SecureStore.setItemAsync(EXPANDED_KEY, '1') : SecureStore.deleteItemAsync(EXPANDED_KEY)).catch(() => undefined);
  },
}));
