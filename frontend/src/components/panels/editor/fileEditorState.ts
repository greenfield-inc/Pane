/**
 * State of one editor tab. A file load changes several fields at once
 * (file, text, preview, mode, loading, error), so they move together here. What is typed and saved is `text`'s.
 */
import type { FilePreviewKind } from '../../../../../shared/utils/filePreview';
import type { OpenTextFile } from '../../../services/openTextFile';
import type { FileItem, GitFileStatus } from './editorFileIo';

export type EditorViewMode = 'edit' | 'preview';

export interface FileEditorState {
  selectedFile: FileItem | null;
  /** The open text file; null for previews. */
  text: OpenTextFile | null;
  loading: boolean;
  error: string | null;
  gitStatus: GitFileStatus;
  previewKind: FilePreviewKind | 'unsupported' | null;
  viewMode: EditorViewMode;
}

export const initialFileEditorState: FileEditorState = {
  selectedFile: null,
  text: null,
  loading: false,
  error: null,
  gitStatus: 'clean',
  previewKind: null,
  viewMode: 'edit',
};

export type FileEditorAction =
  | { type: 'load-start' }
  | { type: 'load-cancelled' }
  | { type: 'load-text'; file: FileItem; text: OpenTextFile }
  | { type: 'load-preview'; file: FileItem; previewKind: FileEditorState['previewKind']; error?: string }
  | { type: 'load-failed'; message: string }
  | { type: 'error'; message: string | null }
  | { type: 'git-status'; status: GitFileStatus }
  | { type: 'view-mode'; mode: EditorViewMode };

export function fileEditorReducer(state: FileEditorState, action: FileEditorAction): FileEditorState {
  switch (action.type) {
    case 'load-start':
      return { ...state, loading: true, error: null, gitStatus: 'clean' };
    case 'load-text':
      return {
        ...state,
        selectedFile: action.file,
        text: action.text,
        previewKind: null,
        viewMode: 'edit',
        loading: false,
      };
    case 'load-preview':
      return {
        ...state,
        selectedFile: action.file,
        text: null,
        previewKind: action.previewKind,
        error: action.error ?? null,
        viewMode: 'edit',
        loading: false,
      };
    case 'load-cancelled':
      return { ...state, loading: false };
    case 'load-failed':
      return { ...state, error: action.message, loading: false };
    case 'error':
      return { ...state, error: action.message };
    case 'git-status':
      return { ...state, gitStatus: action.status };
    case 'view-mode':
      return { ...state, viewMode: action.mode };
  }
}
