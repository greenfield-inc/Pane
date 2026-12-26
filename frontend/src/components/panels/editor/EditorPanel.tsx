import React, { useState, useEffect, useCallback } from 'react';
import { FileEditor } from './FileEditor';
import { ExplorerPanelState, ToolPanel } from '../../../../../shared/types/panels';
import { panelApi } from '../../../services/panelApi';
import { debounce } from '../../../utils/debounce';
import { usePanelStore } from '../../../stores/panelStore';

interface ExplorerPanelProps {
  panel: ToolPanel;
  isActive: boolean;
}

const ExplorerPanel: React.FC<ExplorerPanelProps> = ({
  panel, 
  isActive 
}) => {
  // Extract explorer state each render to ensure we get updates
  const explorerState = React.useMemo(() =>
    // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
    panel.state?.customState as ExplorerPanelState,
    [panel.state?.customState]
  );
  
  // Mark panel as viewed when it becomes active
  useEffect(() => {
    if (isActive && !panel.state?.hasBeenViewed) {
      panelApi.updatePanel(panel.id, {
        state: {
          ...panel.state,
          hasBeenViewed: true
        }
      });
    }
  }, [isActive, panel.id, panel.state]);
  
  const [debouncedUpdate] = useState(() => debounce((panelId: string, sessionId: string, newState: Partial<ExplorerPanelState>) => {
    // Get the CURRENT panel state from the store (not stale closure!)
    const panels = usePanelStore.getState().getSessionPanels(sessionId);
    const currentPanel = panels.find(p => p.id === panelId);

    if (!currentPanel) {
      console.error('[ExplorerPanel] Panel not found in store:', panelId);
      return;
    }

    // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
    const currentCustomState = (currentPanel.state?.customState || {}) as ExplorerPanelState;

    const stateToSave = {
      isActive: currentPanel.state?.isActive || false,
      isPinned: currentPanel.state?.isPinned,
      hasBeenViewed: currentPanel.state?.hasBeenViewed,
      customState: {
        ...currentCustomState,  // Merge with existing state
        ...newState             // Apply new state on top
      }
    };

    panelApi.updatePanel(panelId, {
      state: stateToSave
    }).catch(err => {
      console.error('[ExplorerPanel] Failed to update explorer panel state:', err);
    });
  }, 500));
  
  // Cleanup effect for debounced function - flush pending saves on unmount
  useEffect(() => {
    return () => {
      debouncedUpdate.flush(); // Save any pending changes before unmount
    };
  }, [debouncedUpdate]);

  // Also flush pending saves when switching sessions
  useEffect(() => {
    const handleSessionSwitch = () => {
      debouncedUpdate.flush(); // Save before switching sessions
    };

    window.addEventListener('session-switched', handleSessionSwitch);
    return () => {
      window.removeEventListener('session-switched', handleSessionSwitch);
    };
  }, [debouncedUpdate]);

  // Flush pending saves when panel becomes inactive
  useEffect(() => {
    if (!isActive) {
      debouncedUpdate.flush(); // Save immediately when switching away
    }
  }, [debouncedUpdate, isActive]);

  // Save state changes to the panel
  const handleStateChange = useCallback((newState: Partial<ExplorerPanelState>) => {
    // Call debounced update - it will fetch fresh state from the store
    debouncedUpdate(panel.id, panel.sessionId, newState);
  }, [debouncedUpdate, panel.id, panel.sessionId]);
  
  // The tree stays mounted while its inspector tab is hidden (the host hides
  // it with display:none) so loaded directories, scroll and selection survive
  // switching between Files and Changes. Its window-level shortcuts (⌘F,
  // rename, delete, clipboard) only apply while it is the visible panel.
  return (
    <div className="h-full w-full">
      <FileEditor
        sessionId={panel.sessionId}
        initialState={explorerState}
        onStateChange={handleStateChange}
        shortcutsActive={isActive}
      />
    </div>
  );
};

export default ExplorerPanel;
