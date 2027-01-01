import { PathResolver } from '../utils/pathResolver';
import { CommandRunner } from '../utils/commandRunner';
import { isOrchestrationInternalSessionId } from '../../../shared/types/orchestrationSession';
import type { IpcMain } from 'electron';
import { shell } from 'electron';
import * as fs from 'fs/promises';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { fileSearch, leavesFolder } from '../services/fileSearch';
import { hasCommitMessageTitle } from '../../../shared/utils/commitMessage';
import type { PaneCommandRegistry } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import type { Session } from '../types/session';
import { commitGitMessage } from '../utils/gitCommit';
import { describeGitFailure, readGitIdentity, writeGitIdentity } from '../utils/gitIdentity';
import { GIT_IDENTITY_MISSING, type GitIdentityScope } from '../../../shared/types/gitIdentity';
import { revealInFileManager } from '../utils/revealInFileManager';
import { paneErrorText, PaneError } from '../../../shared/paneError';
import type { TextReadRequest, TextReadResult, TextWriteRequest, TextWriteResult } from '../../../shared/types/textFile';
import { probe, readInside } from '../services/pageAssets/safeRead';
import { DOCUMENT_BYTES_LIMIT } from '../../../shared/utils/documentFile';
import { FileVersions } from '../database/fileVersions';
import { TextFiles } from '../services/textFiles/textFiles';

interface FileReadRequest {
  sessionId: string;
  filePath: string;
}

interface FileWriteBinaryRequest {
  sessionId: string;
  fileName: string;
  contentBase64: string;
  targetDir?: string;
}

interface FilePathRequest {
  sessionId: string;
  filePath: string;
}

interface FileListRequest {
  sessionId: string;
  path?: string;
}

interface FileDeleteRequest {
  sessionId: string;
  filePath: string;
  useTrash?: boolean;
  allowPermanentFallback?: boolean;
}

interface FileRenameRequest {
  sessionId: string;
  filePath: string;
  newName: string;
}

interface FileMoveRequest {
  sessionId: string;
  sourcePath: string;
  targetDir: string;
}

interface FileCopyRequest {
  sessionId: string;
  sourcePath: string;
  targetDir: string;
  newName?: string;
}

interface FileItem {
  name: string;
  path: string;
  isDirectory: boolean;
  size?: number;
  modified?: Date;
}

interface FileSearchRequest {
  sessionId?: string;
  projectId?: number;
  pattern: string;
  limit?: number;
  sidebar?: boolean;
  fresh?: boolean;
}

const describeFailure = (cause: unknown) => (cause instanceof PaneError ? paneErrorText(cause) : cause instanceof Error ? cause.message : 'Unknown error');
/** A file's name in the kept versions, the same on every system. */
const keptUnder = (relativePath: string) => relativePath.split(path.sep).join('/');

/** An abbreviated or full commit hash, SHA-1 or SHA-256. */
const COMMIT_HASH = /^[0-9a-f]{4,64}$/i;

const DAEMON_FILE_CHANNELS = [
  'file:read',
  'file:read-binary',
  'file:download',
  'file:exists',
  'file:write',
  'file:close-kept',
  'file:write-binary',
  'file:getPath',
  'git:commit',
  'git:identity',
  'git:set-identity',
  'git:revert',
  'git:restore',
  'file:readAtRevision',
  'file:list',
  'file:delete',
  'file:rename',
  'file:move',
  'file:copy',
  'file:duplicate',
  'file:search',
  'file:read-project',
  'file:write-project',
  'git:execute-project',
  'file:resolveAbsolutePath',
] as const;

// Resolve the nearest existing ancestor even when several folders are missing.
async function resolveProjectPath(file: string): Promise<string> {
  try {
    await fs.lstat(file);
  } catch (error) {
    const parent = path.dirname(file);
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT') || parent === file) throw error;
    return path.join(await resolveProjectPath(parent), path.basename(file));
  }
  return fs.realpath(file);
}

export function registerFileHandlers(
  ipcMain: IpcMain,
  services: AppServices,
  commandRegistry: PaneCommandRegistry,
): void {
  const { sessionManager, gitStatusManager, configManager } = services;
  const fileVersions = new FileVersions(() => services.databaseService.getDb());
  const textFiles = new TextFiles(fileVersions, {
    // The Pane's own watcher runs only while this computer shows it; a phone or a linked computer may have the file open too.
    changed: ({ sessionId, filePath }) => { gitStatusManager.emit('files-changed', sessionId, [filePath]); },
  });
  // The change has landed; the caller is not held on a status read, which can take tens of
  // seconds through wsl.exe.
  const refreshGitStatusAfter = (sessionId: string, change: string): void => {
    gitStatusManager.refreshSessionGitStatus(sessionId, false).catch(error => {
      console.error(`Failed to refresh git status after ${change}:`, error);
    });
  };

  function getFileContext(sessionId: string) {
    const context = sessionManager.getProjectContext(sessionId);
    if (context) return context;
    const session = sessionManager.getSession(sessionId);
    if (!session || !session.isHidden || !isOrchestrationInternalSessionId(sessionId)) {
      throw new Error('Project not found for session');
    }
    const workspace = { path: session.worktreePath };
    return { pathResolver: new PathResolver(workspace), commandRunner: new CommandRunner(workspace) };
  }

  async function resolveWorktreePath(sessionId: string, relativePath = ''): Promise<{
    session: Session;
    basePath: string;
    fullPath: string;
    normalizedPath: string;
  }> {
    const session = sessionManager.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const ctx = getFileContext(sessionId);
    const { pathResolver } = ctx;

    const normalizedPath = relativePath ? path.normalize(relativePath) : '';
    if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath)) {
      throw new Error('Invalid path');
    }

    const basePath = pathResolver.toFileSystem(session.worktreePath);
    const fullPath = normalizedPath ? path.join(basePath, normalizedPath) : basePath;

    if (!await pathResolver.isWithin(basePath, fullPath)) {
      throw new Error('File path is outside worktree');
    }

    return { session, basePath, fullPath, normalizedPath };
  }

  function validateSimpleName(name: string): string {
    const trimmed = name.trim();
    if (!trimmed || trimmed === '.' || trimmed === '..') {
      throw new Error('Name is required');
    }
    if (trimmed.includes('/') || trimmed.includes('\\') || path.basename(trimmed) !== trimmed) {
      throw new Error('Name must not contain path separators');
    }
    return trimmed;
  }

  async function uniqueDestinationPath(dirPath: string, requestedName: string): Promise<{ fullPath: string; name: string }> {
    const parsed = path.parse(requestedName);
    let candidateName = requestedName;
    let candidatePath = path.join(dirPath, candidateName);
    let counter = 1;

    while (await fileExists(candidatePath)) {
      candidateName = counter === 1
        ? `${parsed.name} copy${parsed.ext}`
        : `${parsed.name} copy ${counter}${parsed.ext}`;
      candidatePath = path.join(dirPath, candidateName);
      counter++;
    }

    return { fullPath: candidatePath, name: candidateName };
  }

  // Read file contents from a session's worktree
  commandRegistry.register('file:read', async (request: TextReadRequest): Promise<TextReadResult> => {
    try {
      const { basePath, normalizedPath } = await resolveWorktreePath(request.sessionId, request.filePath);
      return await textFiles.read({ sessionId: request.sessionId, filePath: keptUnder(normalizedPath), root: basePath }, request.writer);
    } catch (error) {
      console.error('Error reading file:', error);
      return { success: false, error: describeFailure(error) };
    }
  });

  // Downloads cross the daemon connection in one bounded reply, including for an empty file.
  commandRegistry.register('file:download', async ({ sessionId, filePath }: FileReadRequest) => {
    try {
      const { basePath, fullPath } = await resolveWorktreePath(sessionId, filePath);
      const root = await fs.realpath(basePath);
      const read = await readInside(await probe(fullPath, root), root, DOCUMENT_BYTES_LIMIT);
      if ('bytes' in read) return { data: read.bytes.toString('base64') };
      if (read.refused === 'too-large') return { tooLarge: true };
    } catch {
      // Invalid paths and files that disappeared during the read have the same recovery.
    }
    throw new PaneError('ERR_FILE_DOWNLOAD', 'Pane could not read this file.', 'Check that the file is still in the worktree and try again.');
  });

  // Read a file as binary (base64-encoded) — used for image/PDF preview
  commandRegistry.register('file:read-binary', async (request: FileReadRequest) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) {
        throw new Error(`Session not found: ${request.sessionId}`);
      }

      const { pathResolver } = getFileContext(request.sessionId);

      const normalizedPath = path.normalize(request.filePath);
      if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath)) {
        throw new Error('Invalid file path');
      }

      const basePath = pathResolver.toFileSystem(session.worktreePath);
      const fullPath = path.join(basePath, normalizedPath);

      if (!await pathResolver.isWithin(basePath, fullPath)) {
        throw new Error('File path is outside worktree');
      }

      const buffer = await fs.readFile(fullPath);
      return { success: true, contentBase64: buffer.toString('base64') };
    } catch (error) {
      console.error('Error reading binary file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Check if a file exists in a session's worktree
  commandRegistry.register('file:exists', async (request: FilePathRequest) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) {
        return false;
      }

      const { pathResolver } = getFileContext(request.sessionId);

      // Ensure the file path is relative and safe
      const normalizedPath = path.normalize(request.filePath);
      if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath)) {
        return false;
      }

      const basePath = pathResolver.toFileSystem(session.worktreePath);
      const fullPath = path.join(basePath, normalizedPath);

      try {
        await fs.access(fullPath);
        return true;
      } catch {
        return false;
      }
    } catch {
      return false;
    }
  });

  // Write file contents to a session's worktree, merging what another program wrote there meanwhile
  commandRegistry.register('file:write', async (request: TextWriteRequest): Promise<TextWriteResult> => {
    try {
      if (!request.filePath) {
        throw new Error('File path is required');
      }
      const { basePath, normalizedPath } = await resolveWorktreePath(request.sessionId, request.filePath);
      return await textFiles.write({ sessionId: request.sessionId, filePath: keptUnder(normalizedPath), root: basePath }, request);
    } catch (error) {
      console.error('Error writing file:', error);
      return { success: false, error: describeFailure(error) };
    }
  });

  // The person used or dismissed a kept version of a file's text
  commandRegistry.register('file:close-kept', (request: { sessionId: string; id: number }) => {
    fileVersions.close(request.sessionId, request.id);
    return { success: true };
  });

  // Helper for checking file existence
  async function fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  // Write binary file to a session's worktree root (for drag-and-drop uploads)
  commandRegistry.register('file:write-binary', async (request: FileWriteBinaryRequest) => {
    try {
      if (!request.fileName) {
        throw new Error('File name is required');
      }

      const session = sessionManager.getSession(request.sessionId);
      if (!session) {
        throw new Error(`Session not found: ${request.sessionId}`);
      }

      const { pathResolver } = getFileContext(request.sessionId);

      if (!session.worktreePath) {
        throw new Error(`Session worktree path is undefined for session: ${request.sessionId}`);
      }

      const basePath = pathResolver.toFileSystem(session.worktreePath);
      const targetDir = request.targetDir || '';
      if (targetDir) {
        const normalizedTargetDir = path.normalize(targetDir);
        if (normalizedTargetDir.startsWith('..') || path.isAbsolute(normalizedTargetDir)) {
          throw new Error('Invalid target directory');
        }
      }

      // Validate fileName: must be a simple filename, no slashes or ..
      const sanitized = path.basename(request.fileName);
      if (!sanitized || sanitized === '.' || sanitized === '..') {
        throw new Error('Invalid file name');
      }

      // Resolve full path and verify it's within worktree
      let finalName = sanitized;
      const targetDirPath = targetDir ? path.join(basePath, targetDir) : basePath;
      if (!await pathResolver.isWithin(basePath, targetDirPath)) {
        throw new Error('Target directory is outside worktree');
      }
      await fs.mkdir(targetDirPath, { recursive: true });

      let fullPath = path.join(targetDirPath, finalName);

      // Auto-rename if file already exists
      if (await fileExists(fullPath)) {
        const ext = path.extname(sanitized);
        const base = path.basename(sanitized, ext);
        let counter = 1;
        while (await fileExists(fullPath)) {
          finalName = `${base} (${counter})${ext}`;
          fullPath = path.join(targetDirPath, finalName);
          counter++;
        }
      }

      // The name that is left can itself be a link.
      if (!await pathResolver.isWithin(basePath, fullPath)) {
        throw new Error('File path is outside worktree');
      }

      // Write binary content
      const buffer = Buffer.from(request.contentBase64, 'base64');
      await fs.writeFile(fullPath, buffer);

      return { success: true, finalFileName: finalName, filePath: targetDir ? path.join(targetDir, finalName) : finalName };
    } catch (error) {
      console.error('Error writing binary file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Get the full path for a file in a session's worktree
  commandRegistry.register('file:getPath', async (request: FilePathRequest) => {
    try {
      const { fullPath } = await resolveWorktreePath(request.sessionId, request.filePath);
      return { success: true, path: fullPath, url: pathToFileURL(fullPath).href };
    } catch (error) {
      console.error('Error getting file path:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Commit changes in a session's worktree
  commandRegistry.register('git:commit', async (request: { sessionId: string; message: string }) => {
    try {
      if (!hasCommitMessageTitle(request.message)) {
        throw new Error('Commit title is required');
      }

      const session = sessionManager.getSession(request.sessionId);
      if (!session) {
        throw new Error(`Session not found: ${request.sessionId}`);
      }

      const ctx = sessionManager.getProjectContext(request.sessionId);
      if (!ctx) throw new Error('Project not found for session');
      const { commandRunner } = ctx;

      const commitAll = async () => {
        await commandRunner.execAsync('git add -A', session.worktreePath);
        await commitGitMessage(commandRunner, session.worktreePath, request.message, configManager.getConfig(), {
          timeout: 120_000,
        });
      };

      try {
        try {
          await commitAll();
        } catch (error: unknown) {
          if (!(error instanceof Error && error.message.includes('pre-commit hook'))) throw error;
          // Try again in case the pre-commit hook made changes
          await commitAll();
        }
      } catch (error: unknown) {
        console.error('Error committing changes:', error);
        const failure = describeGitFailure(error instanceof Error ? error : new Error(String(error)));
        return failure.identityMissing
          ? { success: false, code: GIT_IDENTITY_MISSING, error: 'Git needs your name and email before it can commit.', details: failure.details }
          : { success: false, error: `Git commit failed: ${failure.message}`, details: failure.details };
      }

      refreshGitStatusAfter(request.sessionId, 'commit');
      return { success: true };
    } catch (error) {
      console.error('Error committing changes:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Read the git identity a commit in this session's worktree would use
  commandRegistry.register('git:identity', async (request: { sessionId: string }) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) throw new Error(`Session not found: ${request.sessionId}`);
      const ctx = sessionManager.getProjectContext(request.sessionId);
      if (!ctx) throw new Error('Project not found for session');
      return { success: true, data: await readGitIdentity(ctx.commandRunner, session.worktreePath) };
    } catch (error) {
      return { success: false, error: describeGitFailure(error instanceof Error ? error : new Error(String(error))).message };
    }
  });

  // Set user.name/user.email in the session's environment (native or WSL)
  commandRegistry.register('git:set-identity', async (request: { sessionId: string; name: string; email: string; scope: GitIdentityScope }) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) throw new Error(`Session not found: ${request.sessionId}`);
      const ctx = sessionManager.getProjectContext(request.sessionId);
      if (!ctx) throw new Error('Project not found for session');
      const identity = await writeGitIdentity(ctx.commandRunner, session.worktreePath, request);
      if (!identity.configured) {
        return {
          success: false,
          error: request.scope === 'global'
            ? "Saved, but this repository's own git config still overrides it. Untick \"Use for all repositories\" to save it for this repository."
            : 'Saved, but git still has no usable name and email here.',
        };
      }
      return { success: true };
    } catch (error) {
      const failure = describeGitFailure(error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: failure.message, details: failure.details };
    }
  });

  // Revert a specific commit
  commandRegistry.register('git:revert', async (request: { sessionId: string; commitHash: string }) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) {
        throw new Error(`Session not found: ${request.sessionId}`);
      }

      if (!request.commitHash) {
        throw new Error('Commit hash is required');
      }
      // The hash comes from the caller, which may be another device: only a hash reaches git.
      if (!COMMIT_HASH.test(request.commitHash)) {
        throw new Error('Not a commit hash, so nothing was reverted');
      }

      const ctx = sessionManager.getProjectContext(request.sessionId);
      if (!ctx) throw new Error('Project not found for session');
      const { commandRunner } = ctx;

      try {
        // Create a revert commit
        await commandRunner.execFile('git', ['revert', '--no-edit', request.commitHash], session.worktreePath);
      } catch (error: unknown) {
        throw new Error(`Git revert failed: ${error instanceof Error ? error.message : error}`);
      }
      refreshGitStatusAfter(request.sessionId, 'revert');
      return { success: true };
    } catch (error) {
      console.error('Error reverting commit:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Restore all uncommitted changes
  commandRegistry.register('git:restore', async (request: { sessionId: string }) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) {
        throw new Error(`Session not found: ${request.sessionId}`);
      }

      const ctx = sessionManager.getProjectContext(request.sessionId);
      if (!ctx) throw new Error('Project not found for session');
      const { commandRunner } = ctx;

      try {
        // Reset all changes to the last commit
        await commandRunner.execAsync('git reset --hard HEAD', session.worktreePath);

        // Clean untracked files
        await commandRunner.execAsync('git clean -fd', session.worktreePath);
      } catch (error: unknown) {
        throw new Error(`Git restore failed: ${error instanceof Error ? error.message : error}`);
      }
      refreshGitStatusAfter(request.sessionId, 'restore');
      return { success: true };
    } catch (error) {
      console.error('Error restoring changes:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Read file contents at a specific git revision
  commandRegistry.register('file:readAtRevision', async (request: { sessionId: string; filePath: string; revision?: string }) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) {
        throw new Error(`Session not found: ${request.sessionId}`);
      }

      // Ensure the file path is relative and safe
      const normalizedPath = path.normalize(request.filePath);
      if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath)) {
        throw new Error('Invalid file path');
      }

      const ctx = sessionManager.getProjectContext(request.sessionId);
      if (!ctx) throw new Error('Project not found for session');
      const { commandRunner } = ctx;

      try {
        // Default to HEAD if no revision specified
        const revision = request.revision || 'HEAD';

        // Use git show to get file content at specific revision
        // Use forward slashes for git pathspec (path.normalize uses backslashes on Windows)
        const posixPath = normalizedPath.replace(/\\/g, '/');
        const { stdout } = await commandRunner.execFile(
          'git', ['show', '--end-of-options', `${revision}:${posixPath}`, '--'],
          session.worktreePath
        );

        return { success: true, content: stdout };
      } catch (error: unknown) {
        // If file doesn't exist at that revision, return empty content
        if (error instanceof Error && (error.message.includes('does not exist') || error.message.includes('bad file'))) {
          return { success: true, content: '' };
        }
        throw new Error(`Failed to read file at revision: ${error instanceof Error ? error.message : error}`);
      }
    } catch (error) {
      console.error('Error reading file at revision:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // List files and directories in a session's worktree
  commandRegistry.register('file:list', async (request: FileListRequest) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) {
        throw new Error(`Session not found: ${request.sessionId}`);
      }

      const { pathResolver } = getFileContext(request.sessionId);

      // Check if session is archived - worktree won't exist
      if (session.archived) {
        return { success: false, error: 'Cannot list files for archived session' };
      }

      // Use the provided path or default to root
      const relativePath = request.path || '';

      // Ensure the path is relative and safe
      if (relativePath) {
        const normalizedPath = path.normalize(relativePath);
        if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath)) {
          throw new Error('Invalid path');
        }
      }

      const basePath = pathResolver.toFileSystem(session.worktreePath);
      const targetPath = relativePath ? path.join(basePath, relativePath) : basePath;
      if (!await pathResolver.isWithin(basePath, targetPath)) throw new Error('File path is outside worktree');

      // Read directory contents
      const entries = await fs.readdir(targetPath, { withFileTypes: true });

      // Process each entry
      const files: FileItem[] = await Promise.all(
        entries
          .filter(entry => entry.name !== '.git') // Exclude .git directory only
          .map(async (entry) => {
            const fullPath = path.join(targetPath, entry.name);
            // Tree item IDs must agree with file:search paths on Windows too.
            const relativePath = keptUnder(pathResolver.relative(basePath, fullPath));

            try {
              const stats = await fs.stat(fullPath);
              return {
                name: entry.name,
                path: relativePath,
                isDirectory: entry.isDirectory(),
                size: entry.isFile() ? stats.size : undefined,
                modified: stats.mtime
              };
            } catch {
              // Handle broken symlinks or inaccessible files
              return {
                name: entry.name,
                path: relativePath,
                isDirectory: entry.isDirectory()
              };
            }
          })
      );

      // Sort: directories first, then alphabetically
      files.sort((a, b) => {
        if (a.isDirectory === b.isDirectory) {
          return a.name.localeCompare(b.name);
        }
        return a.isDirectory ? -1 : 1;
      });

      return { success: true, files };
    } catch (error) {
      console.error('Error listing files:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Delete a file from a session's worktree
  commandRegistry.register('file:delete', async (request: FileDeleteRequest) => {
    try {
      const { fullPath, normalizedPath } = await resolveWorktreePath(request.sessionId, request.filePath);

      // Check if the file exists
      try {
        await fs.access(fullPath);
      } catch {
        throw new Error(`File not found: ${normalizedPath}`);
      }

      // Check if it's a directory or file
      const stats = await fs.stat(fullPath);

      if (request.useTrash !== false) {
        try {
          await shell.trashItem(fullPath);
          return { success: true };
        } catch (trashError) {
          if (request.allowPermanentFallback === false) {
            return {
              success: false,
              error: trashError instanceof Error ? trashError.message : 'Failed to move item to trash'
            };
          }
          console.warn('Failed to move item to trash, permanently deleting instead:', trashError);
        }
      }

      if (stats.isDirectory()) {
        // For directories, use rm with recursive option
        await fs.rm(fullPath, { recursive: true, force: true });
      } else {
        // For files, use unlink
        await fs.unlink(fullPath);
      }

      return { success: true };
    } catch (error) {
      console.error('Error deleting file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Rename a file or folder within a session's worktree
  commandRegistry.register('file:rename', async (request: FileRenameRequest) => {
    try {
      const { basePath, fullPath, normalizedPath } = await resolveWorktreePath(request.sessionId, request.filePath);
      const newName = validateSimpleName(request.newName);
      const parentDir = path.dirname(fullPath);
      const newFullPath = path.join(parentDir, newName);

      const relativeToBase = path.relative(basePath, newFullPath);
      if (relativeToBase.startsWith('..') || path.isAbsolute(relativeToBase)) {
        throw new Error('Target path is outside worktree');
      }
      if (await fileExists(newFullPath)) {
        throw new Error(`An item named "${newName}" already exists`);
      }

      await fs.rename(fullPath, newFullPath);
      const parentRelative = path.dirname(normalizedPath);
      const newPath = parentRelative === '.' ? newName : path.join(parentRelative, newName);
      return { success: true, path: keptUnder(newPath) };
    } catch (error) {
      console.error('Error renaming file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Move a file or folder into a target directory within a session's worktree
  commandRegistry.register('file:move', async (request: FileMoveRequest) => {
    try {
      const source = await resolveWorktreePath(request.sessionId, request.sourcePath);
      const target = await resolveWorktreePath(request.sessionId, request.targetDir);

      const sourceName = path.basename(source.fullPath);
      const targetStats = await fs.stat(target.fullPath);
      if (!targetStats.isDirectory()) {
        throw new Error('Target must be a directory');
      }

      if (source.fullPath === target.fullPath || target.fullPath.startsWith(source.fullPath + path.sep)) {
        throw new Error('Cannot move a folder into itself');
      }

      const destinationPath = path.join(target.fullPath, sourceName);
      if (await fileExists(destinationPath)) {
        throw new Error(`An item named "${sourceName}" already exists in the target folder`);
      }

      await fs.rename(source.fullPath, destinationPath);
      const newPath = request.targetDir ? path.join(request.targetDir, sourceName) : sourceName;
      return { success: true, path: newPath };
    } catch (error) {
      console.error('Error moving file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Copy a file or folder into a target directory within a session's worktree
  commandRegistry.register('file:copy', async (request: FileCopyRequest) => {
    try {
      const source = await resolveWorktreePath(request.sessionId, request.sourcePath);
      const target = await resolveWorktreePath(request.sessionId, request.targetDir);

      const targetStats = await fs.stat(target.fullPath);
      if (!targetStats.isDirectory()) {
        throw new Error('Target must be a directory');
      }

      const requestedName = request.newName ? validateSimpleName(request.newName) : path.basename(source.fullPath);
      const destination = await uniqueDestinationPath(target.fullPath, requestedName);
      await fs.cp(source.fullPath, destination.fullPath, { recursive: true, errorOnExist: true });

      const newPath = request.targetDir ? path.join(request.targetDir, destination.name) : destination.name;
      return { success: true, path: newPath };
    } catch (error) {
      console.error('Error copying file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Duplicate a file or folder next to itself within a session's worktree
  commandRegistry.register('file:duplicate', async (request: FilePathRequest) => {
    try {
      const source = await resolveWorktreePath(request.sessionId, request.filePath);
      const parentDir = path.dirname(source.fullPath);
      const requestedName = path.basename(source.fullPath);
      const destination = await uniqueDestinationPath(parentDir, requestedName);

      await fs.cp(source.fullPath, destination.fullPath, { recursive: true, errorOnExist: true });

      const parentRelative = path.dirname(source.normalizedPath);
      const newPath = parentRelative === '.' ? destination.name : path.join(parentRelative, destination.name);
      return { success: true, path: newPath };
    } catch (error) {
      console.error('Error duplicating file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Search for files matching a pattern
  commandRegistry.register('file:search', async (request: FileSearchRequest) => {
    try {
      // Determine the search directory and get path resolver
      let storedDir: string;
      let pathResolver;
      let commandRunner;

      if (request.sessionId) {
        const session = sessionManager.getSession(request.sessionId);
        if (!session) {
          throw new Error(`Session not found: ${request.sessionId}`);
        }
        const ctx = getFileContext(request.sessionId);
        pathResolver = ctx.pathResolver;
        commandRunner = ctx.commandRunner;
        storedDir = session.worktreePath;
      } else if (request.projectId) {
        const ctx = sessionManager.getProjectContextByProjectId(request.projectId);
        if (!ctx) throw new Error('Project not found');
        const { project } = ctx;
        pathResolver = ctx.pathResolver;
        commandRunner = ctx.commandRunner;
        storedDir = project.path;
      } else {
        throw new Error('Either sessionId or projectId must be provided');
      }

      const pattern = request.sidebar ? request.pattern : request.pattern.replace(/^@/, '');
      const limit = request.limit && Number.isFinite(request.limit) ? Math.min(200, Math.max(1, Math.trunc(request.limit))) : 50;
      // Phone pull-to-refresh repeats a literal search without sending a freshness flag.
      const files = leavesFolder(pattern) ? [] : await fileSearch.search(
        { storedPath: storedDir, pathResolver, commandRunner, walk: !!request.sessionId && isOrchestrationInternalSessionId(request.sessionId) },
        pattern, request.sidebar ? 100 : limit,
        { mode: request.sidebar ? 'sidebar' : 'literal', fresh: request.fresh ?? !request.sidebar },
      );
      return { success: true, files: files.map(file => ({ ...file, name: path.posix.basename(file.path) })) };
    } catch (error) {
      console.error('Error searching files:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error',
        files: []
      };
    }
  });

  // Read file from project directory (not worktree)
  commandRegistry.register('file:read-project', async (request: { projectId: number; filePath: string }) => {
    console.log('[file:read-project] Request:', request);
    try {
      const ctx = sessionManager.getProjectContextByProjectId(request.projectId);
      if (!ctx) {
        console.error('[file:read-project] Project not found:', request.projectId);
        throw new Error(`Project not found: ${request.projectId}`);
      }
      const { project, pathResolver } = ctx;

      console.log('[file:read-project] Project path:', project.path);

      // Ensure the file path is relative and safe
      const normalizedPath = path.normalize(request.filePath);
      if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath)) {
        throw new Error('Invalid file path');
      }

      const storedPath = pathResolver.join(project.path, normalizedPath);
      const fullPath = await resolveProjectPath(pathResolver.toFileSystem(storedPath));
      if (!await pathResolver.isWithin(pathResolver.toFileSystem(project.path), fullPath)) {
        return { success: false, error: 'File path is outside project' };
      }
      console.log('[file:read-project] Full path:', fullPath);

      // Check if file exists
      try {
        await fs.access(fullPath);
        console.log('[file:read-project] File exists');
      } catch {
        // File doesn't exist, return null
        console.log('[file:read-project] File does not exist');
        return { success: true, data: null };
      }

      // Read the file
      const content = await fs.readFile(fullPath, 'utf-8');
      console.log('[file:read-project] Read', content.length, 'bytes');
      return { success: true, data: content };
    } catch (error) {
      console.error('[file:read-project] Error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Write file to project directory (not worktree)
  commandRegistry.register('file:write-project', async (request: { projectId: number; filePath: string; content: string }) => {
    console.log('[file:write-project] Request:', { projectId: request.projectId, filePath: request.filePath, contentLength: request.content.length });
    try {
      const ctx = sessionManager.getProjectContextByProjectId(request.projectId);
      if (!ctx) {
        console.error('[file:write-project] Project not found:', request.projectId);
        throw new Error(`Project not found: ${request.projectId}`);
      }
      const { project, pathResolver } = ctx;

      console.log('[file:write-project] Project path:', project.path);

      // Ensure the file path is relative and safe
      const normalizedPath = path.normalize(request.filePath);
      if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath)) {
        throw new Error('Invalid file path');
      }

      const storedPath = pathResolver.join(project.path, normalizedPath);
      const fullPath = await resolveProjectPath(pathResolver.toFileSystem(storedPath));
      if (!await pathResolver.isWithin(pathResolver.toFileSystem(project.path), fullPath)) {
        return { success: false, error: 'File path is outside project' };
      }
      console.log('[file:write-project] Full path:', fullPath);

      // Ensure directory exists
      const dir = path.dirname(fullPath);
      await fs.mkdir(dir, { recursive: true });

      // Write the file
      await fs.writeFile(fullPath, request.content, 'utf-8');
      console.log('[file:write-project] Successfully wrote', request.content.length, 'bytes to', fullPath);

      return { success: true };
    } catch (error) {
      console.error('[file:write-project] Error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Execute git command in project directory
  commandRegistry.register('git:execute-project', async (request: { projectId: number; args: string[] }) => {
    console.log('[git:execute-project] Request:', request);
    try {
      const ctx = sessionManager.getProjectContextByProjectId(request.projectId);
      if (!ctx) {
        console.error('[git:execute-project] Project not found:', request.projectId);
        throw new Error(`Project not found: ${request.projectId}`);
      }

      const { project, commandRunner } = ctx;

      console.log('[git:execute-project] Project path:', project.path);
      console.log('[git:execute-project] Git command:', 'git', request.args.join(' '));

      const result = (await commandRunner.execFile('git', request.args, project.path)).stdout;

      console.log('[git:execute-project] Command successful');
      return { success: true, output: result };
    } catch (error) {
      console.error('[git:execute-project] Error:', error);

      // Extract error message
      let errorMessage = 'Unknown error';
      if (error instanceof Error) {
        errorMessage = error.message;
      }

      return {
        success: false,
        error: errorMessage
      };
    }
  });

  // Resolve an absolute filesystem path for a file in a session's worktree
  commandRegistry.register('file:resolveAbsolutePath', async (request: { sessionId: string; path?: string }) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) throw new Error(`Session not found: ${request.sessionId}`);

      const ctx = getFileContext(request.sessionId);

      const relativePath = request.path || '';
      if (relativePath) {
        const normalizedPath = path.normalize(relativePath);
        if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath)) {
          throw new Error('Invalid path');
        }
      }

      const basePath = ctx.pathResolver.toFileSystem(session.worktreePath);
      const absolutePath = relativePath ? path.join(basePath, relativePath) : basePath;

      return { success: true, path: absolutePath };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to resolve path' };
    }
  });

  commandRegistry.bindChannels(ipcMain, DAEMON_FILE_CHANNELS);

  // Show a file/folder from a session's worktree in the native file manager
  ipcMain.handle('file:showInFolder', async (_, request: { sessionId: string; path?: string }) => {
    try {
      const session = sessionManager.getSession(request.sessionId);
      if (!session) throw new Error(`Session not found: ${request.sessionId}`);

      const ctx = getFileContext(request.sessionId);

      const relativePath = request.path || '';
      if (relativePath) {
        const normalizedPath = path.normalize(relativePath);
        if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath)) {
          throw new Error('Invalid path');
        }
      }

      const basePath = ctx.pathResolver.toFileSystem(session.worktreePath);
      const targetPath = relativePath ? path.join(basePath, relativePath) : basePath;

      await revealInFileManager(targetPath);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to show in folder' };
    }
  });
}
