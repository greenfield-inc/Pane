/**
 * FileEditorView: the editor half of the old Explorer split. Renders one file
 * (Monaco, markdown/notebook preview, image, PDF or media) for a center `editor`
 * tab. The tree that opens files lives in the Files inspector (FileEditor).
 */
import { lazy, Suspense, useEffect, useCallback, useRef, useReducer, useSyncExternalStore } from 'react';
import type * as monaco from 'monaco-editor';
import { MonacoErrorBoundary } from '../../MonacoErrorBoundary';
import { isLightTheme, useTheme } from '../../../contexts/ThemeContext';
import { subscribeToSessionGitChanges } from '../../../utils/session-git-events';
import { useCommittedRef } from '../../../hooks/useCommittedRef';
import { useCaretResting } from '../../../services/caretRest';
import { NotebookPreview } from './NotebookPreview';
import type { EditorPanelState } from '../../../../../shared/types/panels';
import { fileExtension, getLanguageFromPath } from './fileKinds';
import { fetchGitFileStatus, readEditorFile, type FileItem } from './editorFileIo';
import { fileEditorReducer, initialFileEditorState } from './fileEditorState';
import { restoreEditorPosition, showInMonaco, trackEditorPosition, type PositionTracker } from './monacoPosition';
import { FileEditorHeader } from './FileEditorHeader';
import { TextFileNotices } from './TextFileNotices';
import { MediaFilePreview, FilePreviewNotice } from './MediaFilePreview';
import { CodeSkeleton, DocumentFilePreview } from './DocumentFilePreview';
import { Bone, Skeleton, SkeletonSwap, TextBone } from '../../ui/Skeleton';
import { isHtmlFile } from './htmlFile';
import { previewHtmlFileInBrowser } from './previewHtmlFile';

const Editor = lazy(() => import('@monaco-editor/react'));

export interface FileEditorViewProps {
  sessionId: string;
  filePath: string;
  initialState?: EditorPanelState;
  onFileChange?: (filePath: string | undefined, isDirty: boolean) => void;
  onStateChange?: (state: Partial<EditorPanelState>) => void;
  /** Fired once the file this editor leaves is saved, or could not be. */
  onClosed?: (filePath: string, isDirty: boolean) => void;
  /** Fired when the user edits or saves (⌘S) the file — pins preview tabs. */
  onUserEdit?: () => void;
  /** The linked computer that has the file; null on this one. */
  machine?: { name: string; offline: boolean } | null;
}

const noText = () => null;
const neverChanges = () => () => undefined;

export function FileEditorView({
  sessionId,
  filePath,
  initialState,
  onFileChange,
  onStateChange,
  onClosed,
  onUserEdit,
  machine = null,
}: FileEditorViewProps) {
  const [state, dispatch] = useReducer(fileEditorReducer, initialFileEditorState);
  const { selectedFile, text, loading, error, gitStatus, viewMode, previewKind } = state;
  const selectedFilePathRef = useCommittedRef(selectedFile?.path ?? null);
  const onStateChangeRef = useCommittedRef(onStateChange);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  // Monotonic load id: a load that finishes after the tab was re-targeted is stale.
  const loadSeqRef = useRef(0);
  // Debounced cursor/scroll saves, so a re-target can drop the old file's.
  const positionTrackerRef = useRef<PositionTracker | null>(null);

  const { theme } = useTheme();
  const isDarkMode = !isLightTheme(theme);
  const caretResting = useCaretResting();
  const textState = useSyncExternalStore(text?.subscribe ?? neverChanges, text?.get ?? noText);
  const fileContent = textState?.content ?? '';
  const hasUnsavedChanges = textState?.unsaved ?? false;
  const offline = machine?.offline ?? false;
  const machineName = machine?.name ?? null;
  const machineNameRef = useCommittedRef(machineName);

  const ext = selectedFile ? fileExtension(selectedFile.path) : '';
  const isNotebookFile = ext === 'ipynb';
  const isReadOnlyPreview = previewKind !== null;

  const refreshGitStatus = useCallback((path: string) => {
    void fetchGitFileStatus(sessionId, path).then((status) => {
      if (status && mountedRef.current && selectedFilePathRef.current === path) {
        dispatch({ type: 'git-status', status });
      }
    });
  }, [sessionId, selectedFilePathRef]);

  const loadFile = useCallback(async (file: FileItem) => {
    const seq = ++loadSeqRef.current;
    dispatch({ type: 'load-start' });
    try {
      const loaded = await readEditorFile(sessionId, file.path, () => machineNameRef.current);
      if (seq !== loadSeqRef.current) {
        if (loaded.kind === 'text') void loaded.text.close();
        return;
      }

      if (loaded.kind === 'error') {
        dispatch({ type: 'load-failed', message: loaded.message });
        return;
      }
      if (loaded.kind === 'text') {
        dispatch({ type: 'load-text', file, text: loaded.text });
        return;
      }
      // Preview files never enter the editable auto-save path, including when loading fails.
      dispatch({
        type: 'load-preview',
        file,
        previewKind: loaded.kind === 'media' ? loaded.mediaKind
          : loaded.kind === 'preview' ? loaded.previewKind : 'unsupported',
      });
      onFileChange?.(file.path, false);
      onStateChange?.({ filePath: file.path, isDirty: false });
    } catch (err) {
      if (seq === loadSeqRef.current) {
        dispatch({ type: 'load-failed', message: err instanceof Error ? err.message : 'Failed to load file' });
      }
    }
  }, [sessionId, machineNameRef, onFileChange, onStateChange]);

  // Git badge: on load, and again when git or the file system moves underneath
  useEffect(() => {
    if (!selectedFile) return;
    refreshGitStatus(selectedFile.path);
    return subscribeToSessionGitChanges(sessionId, () => refreshGitStatus(selectedFile.path));
  }, [selectedFile, refreshGitStatus, sessionId]);

  const handleEditorMount = (editor: monaco.editor.IStandaloneCodeEditor) => {
    editorRef.current = editor;
    // The text here is LF on every system; the file keeps its own line endings.
    editor.getModel()?.setEOL(0);
    positionTrackerRef.current = trackEditorPosition(editor, (next) => onStateChangeRef.current?.(next));
    restoreEditorPosition(editor, initialState);
  };

  const onClosedRef = useCommittedRef(onClosed);
  // Other programs change the file too: their changes come into the editor around what is typed.
  useEffect(() => {
    if (!text) return;
    const path = selectedFilePathRef.current;
    const refresh = () => { void text.refresh(); };
    const stopFiles = window.electronAPI.events?.onSessionFilesChanged?.(change => {
      if (change.sessionId === sessionId && (!change.paths || (path && change.paths.includes(path.replace(/\\/gu, '/'))))) refresh();
    });
    const stopGit = subscribeToSessionGitChanges(sessionId, refresh);
    window.addEventListener('focus', refresh);
    const stopText = text.subscribe(() => showInMonaco(editorRef.current, text.get().content));
    return () => {
      stopFiles?.();
      stopGit();
      window.removeEventListener('focus', refresh);
      stopText();
      // Saves what is typed before another file, or nothing, takes this editor.
      void text.close().then(() => { if (path) onClosedRef.current?.(path, text.get().unsaved); });
    };
  }, [text, sessionId, selectedFilePathRef, onClosedRef]);

  const onFileChangeRef = useCommittedRef(onFileChange);
  useEffect(() => {
    const path = selectedFilePathRef.current;
    if (!text || !path) return;
    onFileChangeRef.current?.(path, hasUnsavedChanges);
    onStateChangeRef.current?.({ filePath: path, isDirty: hasUnsavedChanges });
    if (!hasUnsavedChanges) refreshGitStatus(path);
  }, [text, hasUnsavedChanges, refreshGitStatus, selectedFilePathRef, onFileChangeRef, onStateChangeRef]);

  const wasOffline = useRef(offline);
  useEffect(() => {
    if (offline) text?.keepDraft();
    else if (wasOffline.current) void text?.reconnected();
    wasOffline.current = offline;
  }, [offline, text]);

  // ⌘S / Ctrl+S: write any pending edit now and pin the tab (VS Code pins
  // preview editors on save, whether or not anything changed).
  const textRef = useCommittedRef(text);
  const containerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's' || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      void textRef.current?.save({ recreate: textRef.current.get().problem?.missing });
      onUserEdit?.();
    };
    container.addEventListener('keydown', handleKeyDown, true);
    return () => container.removeEventListener('keydown', handleKeyDown, true);
  }, [textRef, onUserEdit]);

  const handleEditorChange = (value: string | undefined) => {
    // Monaco also reports the text this view put in it.
    if (!text || selectedFile?.path !== filePath || (value ?? '') === text.get().content) return;
    text.edit(value ?? '');
    if (text.get().unsaved) onUserEdit?.();
  };

  // Load the file this tab points at (and reload when it is re-targeted)
  useEffect(() => {
    // Any load still in flight is for a path the tab no longer points at.
    // Invalidate it before the same-path check: A → B → A while B is loading
    // must not let B's response land on top of the A that is still shown.
    loadSeqRef.current += 1;
    if (selectedFile?.path === filePath) {
      dispatch({ type: 'load-cancelled' });
      return;
    }
    void text?.autosave();
    positionTrackerRef.current?.cancel();
    void loadFile({ name: filePath.split(/[\\/]/).pop() || '', path: filePath, isDirectory: false });
    // oxlint-disable-next-line react/exhaustive-deps -- loads only when the tab points at another file
  }, [filePath]);

  // Reopening an agent-written file reads it again; what is typed stays.
  const lastReopenedAt = useRef(initialState?.reopenedAt);
  useEffect(() => {
    const reopenedAt = initialState?.reopenedAt;
    if (reopenedAt === lastReopenedAt.current) return;
    if (loading) return;
    lastReopenedAt.current = reopenedAt;
    if (!reopenedAt) return;
    if (text) void text.refresh();
    else void loadFile({ name: filePath.split(/[\\/]/).pop() || '', path: filePath, isDirectory: false });
    // oxlint-disable-next-line react/exhaustive-deps -- reloads only when the file is reopened or a load finishes
  }, [initialState?.reopenedAt, loading]);

  // Terminal links / re-opens can ask for a specific position. Matched by
  // file path; a tab that mounts after the request restores the position
  // from its persisted panel state instead.
  useEffect(() => {
    const handleReveal = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const { cursorPosition, filePath: target } = event.detail || {};
      if (target !== filePath || !cursorPosition || !editorRef.current) return;
      editorRef.current.setPosition({ lineNumber: cursorPosition.line, column: cursorPosition.column });
      editorRef.current.revealPositionInCenter({ lineNumber: cursorPosition.line, column: cursorPosition.column });
      editorRef.current.focus();
    };
    window.addEventListener('editor-panel:reveal', handleReveal);
    return () => window.removeEventListener('editor-panel:reveal', handleReveal);
  }, [filePath]);

  // Dispose the Monaco model when the file changes or the tab unmounts
  useEffect(() => {
    return () => {
      try {
        editorRef.current?.getModel()?.dispose();
      } catch (cleanupError) {
        console.warn('[FileEditorView] Error during Monaco cleanup:', cleanupError);
      }
    };
  }, [selectedFile?.path]);

  const canToggleMode = !isReadOnlyPreview && isNotebookFile;
  const fileName = selectedFile?.path.split(/[\\/]/).pop() || 'Image';

  // The root div stays mounted (the ⌘S listener is on it); the first file's load swaps inside it.
  return (
    <div ref={containerRef} className="h-full w-full min-w-0 flex flex-col overflow-hidden" data-link-pane={sessionId}>
      {!selectedFile && error ? <div className="flex-1 flex items-center justify-center text-text-secondary">Error: {error}</div>
      : <SkeletonSwap loading={!selectedFile && loading} skeleton={<>
        <Skeleton className="flex items-center px-4 py-2 bg-surface-secondary border-b border-border-primary">
          <div className="flex h-5 min-w-0 items-center gap-2 text-sm leading-none">
            <Bone className="h-4 w-4 shrink-0" />
            <TextBone text={filePath} className="min-w-0 truncate" />
          </div>
        </Skeleton>
        <div className="flex-1 min-w-0 overflow-hidden"><CodeSkeleton label="Loading file" /></div>
      </>}>{!selectedFile ? <div className="flex-1 flex items-center justify-center text-text-secondary">Select a file to edit</div> : <>
      <FileEditorHeader
        filePath={selectedFile.path}
        hasUnsavedChanges={hasUnsavedChanges}
        notSaved={Boolean(textState?.problem) || (offline && hasUnsavedChanges)}
        gitStatus={gitStatus}
        viewMode={canToggleMode ? viewMode : undefined}
        onViewModeChange={canToggleMode ? (mode) => dispatch({ type: 'view-mode', mode }) : undefined}
        showSaveState={!isReadOnlyPreview}
        onPreviewInBrowser={isHtmlFile(selectedFile.path) ? () => {
          previewHtmlFileInBrowser(sessionId, selectedFile.path).catch((previewError: Error) => {
            dispatch({ type: 'error', message: previewError.message || 'Failed to preview HTML file' });
          });
        } : undefined}
      />
      {error && (
        <div role="alert" className="px-4 py-2 bg-status-error/20 text-text-primary text-sm">
          Error: {error}
        </div>
      )}
      {text && textState && <TextFileNotices text={text} state={textState} onHandled={() => editorRef.current?.focus()} />}
      {text && offline && (
        <div role="status" className="border-b border-border-primary bg-surface-secondary px-4 py-2 text-sm text-text-secondary">
          {`${machineName} can't be reached, so this file is read-only.${hasUnsavedChanges ? ' What you typed is kept here and saved when it is back.' : ''}`}
        </div>
      )}
      <div className="flex-1 min-w-0 overflow-hidden">
        {previewKind === 'video' || previewKind === 'audio' ? (
          <MediaFilePreview key={`${sessionId}:${selectedFile.path}:${initialState?.reopenedAt ?? ''}`} kind={previewKind} sessionId={sessionId} filePath={selectedFile.path} fileName={fileName} />
        ) : previewKind === 'unsupported' ? (
          <FilePreviewNotice sessionId={sessionId} filePath={selectedFile.path} message="Binary file — text editing is disabled." />
        ) : previewKind ? (
          <DocumentFilePreview key={`${sessionId}:${selectedFile.path}:${initialState?.reopenedAt ?? ''}`} kind={previewKind} sessionId={sessionId} filePath={selectedFile.path} fileName={fileName} />
        ) : viewMode === 'preview' && isNotebookFile ? (
          <div className="h-full overflow-auto bg-bg-primary">
            <NotebookPreview content={fileContent} className="min-h-full" />
          </div>
        ) : (
          <MonacoErrorBoundary>
            <Suspense fallback={<CodeSkeleton label="Loading source editor" />}>
              <Editor
                key={selectedFile.path}
                theme={isDarkMode ? 'vs-dark' : 'light'}
                value={fileContent}
                onChange={handleEditorChange}
                onMount={handleEditorMount}
                options={{
                  readOnly: selectedFile.path !== filePath || offline,
                  minimap: { enabled: true },
                  fontSize: 14,
                  wordWrap: 'on',
                  automaticLayout: true,
                  cursorBlinking: caretResting ? 'solid' : 'blink',
                }}
                language={getLanguageFromPath(selectedFile.path)}
              />
            </Suspense>
          </MonacoErrorBoundary>
        )}
      </div>
      </>}</SkeletonSwap>}
    </div>
  );
}
