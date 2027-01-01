import React, { useState, useEffect, useCallback, useRef } from 'react';
import { isPdfFile } from '../../../../../shared/utils/documentFile';
import { FileEditorView } from './FileEditorView';
import { DiffTabView } from '../diff/DiffTabView';
import { EditorPanelState, ToolPanel } from '../../../../../shared/types/panels';
import { panelApi } from '../../../services/panelApi';
import { createEditorStateWriter } from './editorStateWriter';
import { useRemoteRuntimeState } from '../../../hooks/useRemoteRuntimeState';
import { usePanelStore } from '../../../stores/panelStore';
import { editorTitleFor, pinEditorPanel } from '../../../services/openFileInEditor';
import { FindBar } from '../../find/FindBar';
import { useSurfaceFind } from '../../find/surfaceFind';

interface FileEditorTabPanelProps {
  panel: ToolPanel;
  isActive: boolean;
}

/** Tabs whose editor is open now, by panel: each says for itself whether it has unsaved text. */
const editorsOnScreen = new Set<string>();

/** A center `editor` tab: one file, persisted cursor/scroll, pins itself on edit. */
const FileEditorTabPanel: React.FC<FileEditorTabPanelProps> = ({ panel, isActive }) => {
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const editorState = panel.state?.customState as EditorPanelState | undefined;
  const filePath = editorState?.filePath ?? '';
  const { connectionState: remote } = useRemoteRuntimeState();
  // Previews (markdown, notebook, tables, the single-file diff) use Pane's
  // find; Monaco keeps its own, and media tabs say there is nothing to search.
  const findRootRef = useRef<HTMLDivElement>(null);
  useSurfaceFind(panel.id, findRootRef, isActive);

  useEffect(() => {
    if (isActive && !panel.state?.hasBeenViewed) {
      panelApi.updatePanel(panel.id, { state: { ...panel.state, hasBeenViewed: true } });
    }
  }, [isActive, panel.id, panel.state]);

  const [stateWriter] = useState(() => createEditorStateWriter((panelId: string, sessionId: string, newState: Partial<EditorPanelState>) => {
    const current = usePanelStore.getState().getSessionPanels(sessionId).find((p) => p.id === panelId);
    if (!current) return;
    // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
    const customState = (current.state?.customState || {}) as EditorPanelState;
    const state = {
      isActive: current.state?.isActive || false,
      isPinned: current.state?.isPinned,
      hasBeenViewed: current.state?.hasBeenViewed,
      customState: { ...customState, ...newState },
    };
    usePanelStore.getState().updatePanelState({ ...current, state });
    panelApi.updatePanel(panelId, { state }).catch((err) => {
      console.error('[FileEditorTabPanel] Failed to update editor panel state:', err);
    });
  }, 500));

  useEffect(() => () => { stateWriter.flush(); }, [stateWriter]);
  useEffect(() => {
    const flush = () => stateWriter.flush();
    window.addEventListener('session-switched', flush);
    return () => window.removeEventListener('session-switched', flush);
  }, [stateWriter]);
  useEffect(() => {
    if (!isActive) stateWriter.flush();
  }, [stateWriter, isActive]);
  // A preview tab re-targeted to another file or diff: whatever the previous one had
  // queued (cursor, scroll, dirty flag, its own path) must not land on the
  // new target's state.
  const diffShown = JSON.stringify(editorState?.diff);
  useEffect(() => {
    stateWriter.cancel();
  }, [stateWriter, filePath, diffShown]);

  const handleStateChange = useCallback((newState: Partial<EditorPanelState>) => {
    stateWriter.update(panel.id, panel.sessionId, newState);
  }, [stateWriter, panel.id, panel.sessionId]);

  const handleFileChange = useCallback((changedPath: string | undefined, isDirty: boolean) => {
    if (!changedPath) return;
    const title = editorTitleFor(changedPath, isDirty);
    if (title !== panel.title) panelApi.updatePanel(panel.id, { title });
    handleStateChange({ isDirty });
  }, [panel.id, panel.title, handleStateChange]);

  // The save that leaving the tab starts ends after the editor is gone, so the tab hears of it here.
  const handleClosed = useCallback((closedPath: string, isDirty: boolean) => {
    const current = usePanelStore.getState().getSessionPanels(panel.sessionId).find((p) => p.id === panel.id);
    // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
    const shown = current?.state?.customState as EditorPanelState | undefined;
    if (!current || shown?.filePath !== closedPath || editorsOnScreen.has(panel.id)) return;
    const title = editorTitleFor(closedPath, isDirty);
    if (title !== current.title) void panelApi.updatePanel(panel.id, { title });
    stateWriter.update(panel.id, panel.sessionId, { isDirty });
  }, [panel.id, panel.sessionId, stateWriter]);
  useEffect(() => {
    if (!isActive) return;
    editorsOnScreen.add(panel.id);
    return () => { editorsOnScreen.delete(panel.id); };
  }, [isActive, panel.id]);

  const handleUserEdit = useCallback(() => {
    const current = usePanelStore.getState().getSessionPanels(panel.sessionId).find((p) => p.id === panel.id);
    if (current) void pinEditorPanel(current);
  }, [panel.id, panel.sessionId]);

  if (!isActive) {
    return (
      <div className="flex-1 flex items-center justify-center text-text-secondary">
        <div className="text-center">
          <div className="text-sm">{panel.title}</div>
          <div className="text-xs mt-1 text-text-tertiary">Click to activate</div>
        </div>
      </div>
    );
  }

  if (editorState?.diff) {
    return (
      <div ref={findRootRef} tabIndex={-1} className="relative h-full w-full outline-none">
        <DiffTabView sessionId={panel.sessionId} filePath={filePath} diffRef={editorState.diff} scrollPosition={editorState.scrollPosition} onStateChange={handleStateChange} />
        <FindBar panelId={panel.id} className="top-12" />
      </div>
    );
  }

  return (
    <div ref={findRootRef} tabIndex={-1} className="relative h-full w-full outline-none">
      <FindBar panelId={panel.id} className={isPdfFile(filePath) ? 'top-[9rem]' : 'top-[5.25rem]'} />
      <FileEditorView
        sessionId={panel.sessionId}
        filePath={filePath}
        initialState={editorState}
        onFileChange={handleFileChange}
        onStateChange={handleStateChange}
        onClosed={handleClosed}
        onUserEdit={handleUserEdit}
        machine={remote.mode === 'remote' ? { name: remote.activeProfileLabel ?? 'The linked computer', offline: remote.status !== 'connected' } : null}
      />
    </div>
  );
};

export default FileEditorTabPanel;
