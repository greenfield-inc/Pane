import { moveTabBeside, type TabMoved } from '../../../shared/panelOrder';
import type { SessionPanelLayout } from '../../../shared/types/panels';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { useConfigStore } from '../stores/configStore';
import { rememberCachedLayout } from '../stores/sessionViewCache';
import { readPaneLayout, rememberPaneLayout } from '../utils/paneLayoutMemory';

/** Where this desktop keeps the layout it remembers for a Pane. */
export interface LayoutMemory {
  read(paneId: string): Promise<SessionPanelLayout | null>;
  remember(paneId: string, layout: SessionPanelLayout): void;
}

/** This desktop's own memory for the host it shows: its ui_state, and the Session view cache. */
function desktopMemory(): LayoutMemory {
  const config = useConfigStore.getState().config;
  const hostId = config ? getActiveRemoteHostId(config.remoteDaemon) : undefined;
  return {
    read: paneId => readPaneLayout(hostId, paneId),
    remember: (paneId, layout) => {
      rememberPaneLayout(hostId, paneId, layout);
      rememberCachedLayout(paneId, layout);
    },
  };
}

/**
 * A phone or the web app moved a tab beside another (`panel:moved`). The Pane on screen moves it
 * in its own strip (SessionView, SessionWorkspacePanels); this moves it in the layout this desktop
 * remembers for the Pane, so a Pane that is not on screen opens in the new order too.
 */
export async function followTabMove(moved: TabMoved, memory: LayoutMemory = desktopMemory()): Promise<void> {
  const remembered = await memory.read(moved.sessionId);
  if (!remembered) return;
  const root = moveTabBeside(remembered.root, moved);
  if (root !== remembered.root) memory.remember(moved.sessionId, { ...remembered, root });
}

export function subscribeTabMoves(): () => void {
  return window.electronAPI?.events?.onPanelMoved?.(moved => { void followTabMove(moved); }) ?? (() => undefined);
}
