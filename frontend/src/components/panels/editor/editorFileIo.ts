/**
 * IPC reads for a center editor tab: text bodies, streamed read-only previews, or a binary notice and the git status badge.
 */
import { OpenTextFile } from '../../../services/openTextFile';
import { useConfigStore } from '../../../stores/configStore';
import { subscribeToSessionGitChanges } from '../../../utils/session-git-events';
import { getActiveRemoteHostId } from '../../../../../shared/types/remoteDaemon';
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

/** Calls `refresh` whenever the file may have changed on disk: its watcher says so, git moved, or this window is in front again. */
export function subscribeToFileChanges(sessionId: string, filePath: string | null, refresh: () => void): () => void {
  const watched = filePath?.replace(/\\/gu, '/');
  const stopFiles = window.electronAPI.events?.onSessionFilesChanged?.(change => {
    if (change.sessionId === sessionId && (!change.paths || (watched && change.paths.includes(watched)))) refresh();
  });
  const stopGit = subscribeToSessionGitChanges(sessionId, refresh);
  window.addEventListener('focus', refresh);
  return () => {
    stopFiles?.();
    stopGit();
    window.removeEventListener('focus', refresh);
  };
}

/** After this long without typing, the text is saved. */
const AUTOSAVE_MS = 1000;

export async function readEditorFile(sessionId: string, filePath: string, machine: () => string | null = () => null): Promise<EditorFileContent> {
  const previewKind = filePreviewKind(filePath);
  if (previewKind === 'video' || previewKind === 'audio') return { kind: 'media', mediaKind: previewKind };
  if (previewKind) return { kind: 'preview', previewKind };
  const config = useConfigStore.getState().config;
  const computer = (config && getActiveRemoteHostId(config.remoteDaemon)) ?? '';
  const opened = await OpenTextFile.open({
    host: {
      read: writer => window.electronAPI.invoke('file:read', { sessionId, filePath, writer }),
      write: request => window.electronAPI.invoke('file:write', { sessionId, filePath, ...request }),
      closeKept: async id => { await window.electronAPI.invoke('file:close-kept', { sessionId, id }); },
    },
    draftKey: `${computer}:${sessionId}:${filePath}`,
    autosaveMs: AUTOSAVE_MS,
    machine,
  });
  if (opened instanceof OpenTextFile) return { kind: 'text', text: opened };
  return opened.binary ? { kind: 'unsupported' } : { kind: 'error', message: opened.error ?? 'Could not read the file' };
}

export async function fetchGitFileStatus(sessionId: string, filePath: string): Promise<GitFileStatus | null> {
  const result: { success: boolean; data?: { status: GitFileStatus } } =
    await window.electronAPI.invoke('git:file-status', sessionId, filePath);
  return result.success && result.data ? result.data.status : null;
}
