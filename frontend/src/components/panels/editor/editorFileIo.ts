/**
 * IPC reads for a center editor tab: text bodies, streamed read-only previews, or a binary notice and the git status badge.
 */
import { OpenTextFile } from '../../../services/openTextFile';
import { filePreviewKind, type FilePreviewKind } from '../../../../../shared/utils/filePreview';

export interface FileItem {
  name: string;
  path: string;
  isDirectory: boolean;
}

export type GitFileStatus = 'clean' | 'modified' | 'untracked';

export type EditorFileContent =
  | { kind: 'text'; text: OpenTextFile }
  | { kind: 'media'; mediaKind: 'video' | 'audio' }
  | { kind: 'unsupported' }
  | { kind: 'preview'; previewKind: FilePreviewKind }
  | { kind: 'error'; message: string };

/** After this long without typing, the text is saved. */
const AUTOSAVE_MS = 1000;

export async function readEditorFile(sessionId: string, filePath: string, machine: string | null = null): Promise<EditorFileContent> {
  const previewKind = filePreviewKind(filePath);
  if (previewKind === 'video' || previewKind === 'audio') return { kind: 'media', mediaKind: previewKind };
  if (previewKind) return { kind: 'preview', previewKind };
  const opened = await OpenTextFile.open({
    host: {
      read: writer => window.electronAPI.invoke('file:read', { sessionId, filePath, writer }),
      write: request => window.electronAPI.invoke('file:write', { sessionId, filePath, ...request }),
      closeKept: async id => { await window.electronAPI.invoke('file:close-kept', { sessionId, id }); },
    },
    draftKey: `${sessionId}:${filePath}`,
    autosaveMs: AUTOSAVE_MS,
    olderPane: `Another program changed this file. Update Pane on ${machine ?? 'the computer with the file'} to merge the two.`,
  });
  if (opened instanceof OpenTextFile) return { kind: 'text', text: opened };
  return opened.binary ? { kind: 'unsupported' } : { kind: 'error', message: opened.error ?? 'Could not read the file' };
}

export async function fetchGitFileStatus(sessionId: string, filePath: string): Promise<GitFileStatus | null> {
  const result: { success: boolean; data?: { status: GitFileStatus } } =
    await window.electronAPI.invoke('git:file-status', sessionId, filePath);
  return result.success && result.data ? result.data.status : null;
}
