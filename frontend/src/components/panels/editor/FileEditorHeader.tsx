import { WorktreeDownload } from '../../documents/DownloadButton';
import { File, Eye, Code } from 'lucide-react';
import type { GitFileStatus } from './editorFileIo';
import type { EditorViewMode } from './fileEditorState';

interface FileEditorHeaderProps {
  sessionId: string;
  filePath: string;
  hasUnsavedChanges: boolean;
  /** The last save failed; the notice below says why. */
  notSaved?: boolean;
  gitStatus: GitFileStatus;
  /** Notebooks can switch between the editor and a rendered preview. */
  viewMode?: EditorViewMode;
  onViewModeChange?: (mode: EditorViewMode) => void;
  /** Text files show the auto-save state; read-only previews do not. */
  showSaveState: boolean;
  /** HTML files open their rendered page in a new browser tab. */
  onPreviewInBrowser?: () => void;
}

export function FileEditorHeader({
  sessionId,
  filePath,
  hasUnsavedChanges,
  notSaved = false,
  gitStatus,
  viewMode,
  onViewModeChange,
  showSaveState,
  onPreviewInBrowser,
}: FileEditorHeaderProps) {
  return (
    <div className="flex items-center justify-between px-4 py-2 bg-surface-secondary border-b border-border-primary">
      <div className="flex min-w-0 items-center gap-2">
        <File className="w-4 h-4 text-text-tertiary" />
        <span className="select-text min-w-0 truncate text-sm text-text-primary">
          {filePath}
          {hasUnsavedChanges && <span className="text-status-warning ml-2">●</span>}
        </span>
        {gitStatus !== 'clean' && (
          <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${
            gitStatus === 'untracked'
              ? 'bg-status-success text-text-on-status-success'
              : 'bg-interactive text-text-on-interactive'
          }`}>
            {gitStatus === 'untracked' ? 'U' : 'M'}
          </span>
        )}
      </div>
      <div className="flex flex-shrink-0 items-center gap-2">
        <WorktreeDownload sessionId={sessionId} filePath={filePath} />
        {onPreviewInBrowser && (
          <button
            type="button"
            onClick={onPreviewInBrowser}
            className="px-2 py-1 text-xs font-medium rounded-lg border border-border-primary bg-surface-tertiary text-text-secondary hover:bg-surface-hover transition-colors flex items-center gap-1"
            title="Open the rendered page in a new browser tab"
          >
            <Eye className="w-3 h-3" />
            Preview
          </button>
        )}
        {viewMode && onViewModeChange && (
          <div className="flex items-center rounded-lg border border-border-primary bg-surface-tertiary">
            <button
              type="button"
              onClick={() => onViewModeChange('edit')}
              className={`px-2 py-1 text-xs font-medium rounded-l-lg transition-colors flex items-center gap-1 ${
                viewMode === 'edit'
                  ? 'bg-interactive text-text-on-interactive'
                  : 'text-text-secondary hover:bg-surface-hover'
              }`}
              title="Edit mode"
            >
              <Code className="w-3 h-3" />
              Edit
            </button>
            <button
              type="button"
              onClick={() => onViewModeChange('preview')}
              className={`px-2 py-1 text-xs font-medium rounded-r-lg transition-colors flex items-center gap-1 ${
                viewMode === 'preview'
                  ? 'bg-interactive text-text-on-interactive'
                  : 'text-text-secondary hover:bg-surface-hover'
              }`}
              title="Preview mode"
            >
              <Eye className="w-3 h-3" />
              Preview
            </button>
          </div>
        )}
        {showSaveState && (
          <div className="flex items-center gap-2 text-sm">
            {notSaved ? (
              <>
                <div className="w-2 h-2 bg-status-error rounded-full" />
                <span className="text-status-error">Not saved</span>
              </>
            ) : hasUnsavedChanges ? (
              <>
                <div className="w-2 h-2 bg-status-warning rounded-full animate-pulse" />
                <span className="text-status-warning">Auto-saving...</span>
              </>
            ) : (
              <>
                <div className="w-2 h-2 bg-status-success rounded-full" />
                <span className="text-status-success">All changes saved</span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
