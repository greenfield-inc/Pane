import { useState, useEffect, useCallback, useRef, useMemo, useImperativeHandle, type Ref } from 'react';
import { ChevronRight, ChevronDown, File, FileCode, Folder, RefreshCw, Plus, Trash2, FolderPlus, Search, X, Eye, Copy, FolderOpen, Pencil, Clipboard, ClipboardPaste, CopyPlus } from 'lucide-react';
import { useTree } from '@headless-tree/react';
import { asyncDataLoaderFeature, selectionFeature, hotkeysCoreFeature, expandAllFeature } from '@headless-tree/core';
import type { ItemInstance } from '@headless-tree/core';
import { useCommittedRef } from '../../../hooks/useCommittedRef';
import { ExplorerPanelState } from '../../../../../shared/types/panels';
import { filePathMatcher, type MatchRange } from '../../../../../shared/filePathMatch';
import { isMac, isWindows } from '../../../utils/platformUtils';
import { isImeComposing } from '../../../utils/ime';
import { formatKeyDisplay } from '../../../utils/hotkeyUtils';
import { TerminalPopover, PopoverButton } from '../../terminal/TerminalPopover';
import { areKeyboardShortcutsEnabled, htmlFileOpenModeOf, useConfigStore } from '../../../stores/configStore';
import { LiveRegion } from '../../ui/LiveRegion';
import { Bone, Skeleton, SkeletonSwap } from '../../ui/Skeleton';
import { boundary, decodeBoundary } from '../../../../../shared/validation/boundaryDecoder';
import { explorerOpenAction, isHtmlFile } from './htmlFile';
import { previewHtmlFileInBrowser } from './previewHtmlFile';
import { editorPanelState, openFileInEditor } from '../../../services/openFileInEditor';
import { usePanelStore } from '../../../stores/panelStore';
interface FileItem {
  name: string;
  path: string;
  isDirectory: boolean;
  size?: number;
  modified?: Date;
}

const ROOT_ID = '\0root';
const MAX_FILE_SIZE = 15 * 1024 * 1024; // 15MB

// Each completed write should repaint only the count, even in a large tree.
function UploadStatus({ adjust }: { adjust: Ref<(delta: number) => void> }) {
  const [left, setLeft] = useState(0);
  useImperativeHandle(adjust, () => delta => setLeft(count => count + delta), []);
  return (
    <LiveRegion visuallyHidden={false} className="min-w-0 flex-1 truncate text-xs tabular-nums text-text-secondary">
      {left > 0 ? `${left} upload${left === 1 ? '' : 's'} left` : ''}
    </LiveRegion>
  );
}

function highlighted(text: string, ranges: MatchRange[], start = 0) {
  const parts = [];
  let offset = 0;
  for (const [from, to] of ranges) {
    const left = Math.max(0, from - start);
    const right = Math.min(text.length, to - start);
    if (right <= left) continue;
    parts.push(text.slice(offset, left), <mark key={left} className="bg-status-warning/30 text-inherit">{text.slice(left, right)}</mark>);
    offset = right;
  }
  return [...parts, text.slice(offset)];
}

function useSidebarSearch(sessionId: string, pattern: string) {
  const [revision, setRevision] = useState(0);
  const refreshSearch = useCallback(() => setRevision(previous => previous + 1), []);
  const listing = useRef<{ sessionId: string; revision: number } | null>(null);
  const [result, setResult] = useState<{
    sessionId: string; revision: number; pattern: string; files: FileItem[]; error?: string;
  }>();
  const [active, setActive] = useState(0);
  const activeRow = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setActive(0);
    if (!pattern) {
      setResult(undefined);
      listing.current = null;
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const fresh = listing.current?.sessionId !== sessionId || listing.current.revision !== revision;
      listing.current = { sessionId, revision };
      const query = { sessionId, revision, pattern };
      try {
        const response = await window.electronAPI.invoke('file:search', { sessionId, pattern, sidebar: true, fresh });
        if (!cancelled) setResult(response.success
          ? { ...query, files: response.files }
          : { ...query, files: [], error: response.error ?? 'Search failed' });
      } catch (error) {
        if (!cancelled) setResult({ ...query, files: [], error: error instanceof Error ? error.message : 'Search failed' });
      }
    }, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [sessionId, pattern, revision]);

  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: 'nearest' });
  }, [active, result]);

  // Only typing can keep previous rows. A different worktree or a file change invalidates them.
  const visible = result?.sessionId === sessionId && result.revision === revision ? result : undefined;
  return { result: visible, active, setActive, activeRow, refreshSearch };
}

function containsEventTarget(container: Node, target: EventTarget | null): boolean {
  return target instanceof Node && container.contains(target);
}

interface HeadlessFileTreeProps {
  sessionId: string;
  /** `click` is set for a person's click or Enter on a row, with the click event's `detail`. */
  onFileSelect: (file: FileItem | null, click?: { clickCount: number }) => void;
  /** Double-click: open the file pinned (VS Code semantics). */
  onFileOpen?: (file: FileItem) => void;
  onFileCreateSelect?: (filePath: string) => void;
  selectedPath: string | null;
  initialExpandedDirs?: string[];
  initialSearchQuery?: string;
  initialShowSearch?: boolean;
  onTreeStateChange?: (state: { expandedDirs: string[]; searchQuery: string; showSearch: boolean }) => void;
  onHtmlPreview: (filePath: string) => void;
  /** The context menu's "Open as file": the HTML file's editable source, whatever the setting. */
  onHtmlOpenAsFile: (file: FileItem) => void;
  /** Enable tree shortcuts while its panel is visible; focus stays scoped to the tree. */
  shortcutsActive?: boolean;
}

/** @public Mounted directly by tests/fixtures/file-tree-selection.tsx. */
export function HeadlessFileTree({
  sessionId,
  onFileSelect,
  onFileOpen,
  onFileCreateSelect,
  selectedPath,
  initialExpandedDirs,
  initialSearchQuery,
  initialShowSearch,
  onTreeStateChange,
  onHtmlPreview,
  onHtmlOpenAsFile,
  shortcutsActive = true,
}: HeadlessFileTreeProps) {
  // Cache stores loaded directory contents. Key = dirPath, Value = FileItem[].
  const filesCacheRef = useRef(new Map<string, FileItem[]>());
  const keyboardScopeRef = useRef<HTMLDivElement>(null);

  // Refs for values used in dataLoader (avoids stale closures)
  const sessionIdRef = useCommittedRef(sessionId);

  const [error, setError] = useState<string | null>(null);
  const setErrorRef = useCommittedRef(setError);
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery || '');
  const [showSearch, setShowSearch] = useState(initialShowSearch || false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pattern = showSearch ? searchQuery.trim() : '';
  const { result: search, active, setActive, activeRow, refreshSearch } = useSidebarSearch(sessionId, pattern);
  const pending = search?.pattern !== pattern;
  const shownPattern = search?.pattern ?? pattern;
  const match = useMemo(() => filePathMatcher(shownPattern), [shownPattern]);
  const [showNewItemDialog, setShowNewItemDialog] = useState<'file' | 'folder' | null>(null);
  const [newItemName, setNewItemName] = useState('');
  const [newItemParentPath, setNewItemParentPath] = useState('');
  const newItemInputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);
  const adjustUploads = useRef<(delta: number) => void>(null);
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [clipboard, setClipboard] = useState<{ paths: string[]; mode: 'copy' | 'cut' } | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renamingValue, setRenamingValue] = useState('');
  const skipRenameCommitRef = useRef(false);
  const itemElementRefs = useRef(new Map<string, HTMLDivElement>());

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    file: FileItem | null;
  } | null>(null);

  // Platform-adaptive label
  const revealLabel = isMac() ? 'Reveal in Finder' : isWindows() ? 'Show in Explorer' : 'Show in File Manager';
  const isRemoteMode = useConfigStore((state) => state.config?.remoteDaemon?.client.mode === 'remote');
  const keyboardShortcutsEnabled = useConfigStore((state) => areKeyboardShortcutsEnabled(state.config));

  // Initialize expanded state from persisted state or default to root expanded.
  // Normalize legacy '' root to ROOT_ID so saved state from the old FileTree still works.
  const [expandedItems, setExpandedItems] = useState<string[]>(() => {
    if (!initialExpandedDirs?.length) return [ROOT_ID];
    const normalized = initialExpandedDirs.map(d => d === '' ? ROOT_ID : d);
    if (!normalized.includes(ROOT_ID)) normalized.unshift(ROOT_ID);
    return normalized;
  });

  // Data loader using getChildrenWithData for efficient loading
  const dataLoader = useMemo(() => ({
    getItem: (itemId: string): FileItem => {
      if (itemId === ROOT_ID) {
        return { name: '', path: '', isDirectory: true };
      }
      // Look up item in cache by checking its parent directory
      const parentPath = itemId.includes('/')
        ? itemId.substring(0, itemId.lastIndexOf('/'))
        : '';
      const siblings = filesCacheRef.current.get(parentPath);
      const found = siblings?.find(f => f.path === itemId);
      if (found) return found;

      // Fallback: return a placeholder that will be replaced when parent loads
      return { name: itemId.split('/').pop() || '', path: itemId, isDirectory: false };
    },

    getChildrenWithData: async (itemId: string): Promise<Array<{ id: string; data: FileItem }>> => {
      const dirPath = itemId === ROOT_ID ? '' : itemId;

      // If not root, check if this is actually a directory
      if (itemId !== ROOT_ID) {
        const parentPath = itemId.includes('/')
          ? itemId.substring(0, itemId.lastIndexOf('/'))
          : '';
        const parentItems = filesCacheRef.current.get(parentPath);
        const item = parentItems?.find(f => f.path === itemId);
        if (item && !item.isDirectory) return [];
      }

      try {
        const result = await window.electronAPI.invoke('file:list', {
          sessionId: sessionIdRef.current,
          path: dirPath,
        });
        if (result.success) {
          filesCacheRef.current.set(dirPath, result.files);
          return result.files.map((f: FileItem) => ({ id: f.path, data: f }));
        }
        setErrorRef.current(result.error ?? 'Failed to load directory');
      } catch (err) {
        console.error('Failed to load directory:', dirPath, err);
        setErrorRef.current(err instanceof Error ? err.message : 'Failed to load directory');
      }
      return [];
    },
  }), [sessionIdRef, setErrorRef]);

  const tree = useTree<FileItem>({
    rootItemId: ROOT_ID,
    getItemName: (item: ItemInstance<FileItem>) => item.getItemData()?.name ?? '',
    isItemFolder: (item: ItemInstance<FileItem>) => item.getItemData()?.isDirectory ?? false,
    dataLoader,
    createLoadingItemData: () => ({ name: '', path: '', isDirectory: false }),
    features: [asyncDataLoaderFeature, selectionFeature, hotkeysCoreFeature, expandAllFeature],
    state: { expandedItems, selectedItems },
    setExpandedItems,
    setSelectedItems,
  });

  const getParentPath = useCallback((filePath: string) => (
    filePath.includes('/') ? filePath.substring(0, filePath.lastIndexOf('/')) : ''
  ), []);

  const getAncestorDirs = useCallback((filePath: string) => {
    const parts = filePath.split('/').filter(Boolean);
    const ancestors: string[] = [];
    for (let i = 1; i < parts.length; i++) {
      ancestors.push(parts.slice(0, i).join('/'));
    }
    return ancestors;
  }, []);

  const revealItem = useCallback((filePath: string) => {
    let attempts = 0;
    const tryReveal = () => {
      const element = itemElementRefs.current.get(filePath);
      if (element) {
        element.scrollIntoView({ block: 'nearest' });
        return;
      }

      attempts += 1;
      if (attempts < 10) {
        window.setTimeout(tryReveal, 50);
      }
    };

    window.setTimeout(tryReveal, 0);
  }, []);

  const refreshDirectory = useCallback((dirPath: string) => {
    refreshSearch();
    filesCacheRef.current.delete(dirPath);
    tree.getItemInstance(dirPath || ROOT_ID)?.invalidateChildrenIds();
  }, [tree, refreshSearch]);

  const refreshAfterPathsChanged = useCallback((paths: string[]) => {
    const dirs = new Set<string>(['']);
    for (const filePath of paths) {
      dirs.add(getParentPath(filePath));
      getAncestorDirs(filePath).forEach(dir => dirs.add(dir));
      filesCacheRef.current.delete(filePath);
      const prefix = `${filePath}/`;
      for (const key of filesCacheRef.current.keys()) {
        if (key.startsWith(prefix)) filesCacheRef.current.delete(key);
      }
    }
    dirs.forEach(refreshDirectory);
  }, [getParentPath, getAncestorDirs, refreshDirectory]);

  useEffect(() => {
    if (!selectedPath) return;
    setSelectedItems([selectedPath]);
    setExpandedItems(prev => Array.from(new Set([ROOT_ID, ...prev, ...getAncestorDirs(selectedPath)])));
    revealItem(selectedPath);
  }, [selectedPath, getAncestorDirs, revealItem]);

  const getSelectedFilesForAction = useCallback((fallback: FileItem | null) => {
    if (fallback && !selectedItems.includes(fallback.path)) return [fallback];
    const selectedFiles = tree.getSelectedItems()
      .map(item => item.getItemData())
      .filter((item): item is FileItem => !!item && item.path !== '');
    return selectedFiles.length > 0 ? selectedFiles : fallback ? [fallback] : [];
  }, [selectedItems, tree]);

  const getContextTargetDir = useCallback((file: FileItem | null) => {
    if (!file) return '';
    return file.isDirectory ? file.path : getParentPath(file.path);
  }, [getParentPath]);

  // Session switch: clear cache and invalidate root
  const prevSessionIdRef = useRef(sessionId);
  useEffect(() => {
    if (prevSessionIdRef.current !== sessionId) {
      filesCacheRef.current.clear();
      tree.getItemInstance(ROOT_ID)?.invalidateChildrenIds();
      prevSessionIdRef.current = sessionId;
    }
  }, [sessionId, tree]);

  const revealSearchResult = useCallback((file: FileItem) => {
    setSearchQuery('');
    // Search can see a newly created path before the tree has listed it.
    const ancestors = getAncestorDirs(file.path);
    for (const path of [...ancestors, file.path]) {
      const parent = getParentPath(path);
      const siblings = filesCacheRef.current.get(parent);
      if (siblings && !siblings.some(item => item.path === path)) refreshDirectory(parent);
    }
    if (file.isDirectory) ancestors.push(file.path);
    setExpandedItems(prev => Array.from(new Set([...prev, ...ancestors])));
    setSelectedItems([file.path]);
    revealItem(file.path);
  }, [getAncestorDirs, getParentPath, refreshDirectory, revealItem]);

  const openResult = (file: FileItem, clickCount: number) => {
    if (!file.isDirectory) {
      onFileSelect(file, { clickCount });
      return;
    }
    revealSearchResult(file);
  };

  // Context menu handlers
  const handleCopyPath = useCallback(async () => {
    if (!contextMenu?.file) return;
    try {
      const result = await window.electronAPI.invoke('file:resolveAbsolutePath', {
        sessionId,
        path: contextMenu.file.path,
      });
      if (result.success && result.path) {
        await navigator.clipboard.writeText(result.path);
      }
    } catch (err) {
      console.error('Failed to copy path:', err);
    }
    setContextMenu(null);
  }, [contextMenu, sessionId]);

  const handleCopyRelativePath = useCallback(async () => {
    if (!contextMenu?.file) return;
    try {
      await navigator.clipboard.writeText(contextMenu.file.path);
    } catch (err) {
      console.error('Failed to copy relative path:', err);
    }
    setContextMenu(null);
  }, [contextMenu]);

  const handleRevealInFileManager = useCallback(async () => {
    if (!contextMenu?.file) return;
    if (isRemoteMode) {
      setError('Show in file manager is only available in local mode. Switch this client back to the local runtime to reveal workspace files in your OS file manager.');
      setContextMenu(null);
      return;
    }
    try {
      await window.electronAPI.invoke('file:showInFolder', {
        sessionId,
        path: contextMenu.file.path,
      });
    } catch (err) {
      console.error('Failed to reveal in file manager:', err);
    }
    setContextMenu(null);
  }, [contextMenu, isRemoteMode, sessionId]);

  const handleDelete = useCallback(async (file: FileItem, options: { skipConfirm?: boolean } = {}) => {
    const files = getSelectedFilesForAction(file);
    const confirmMessage = files.length > 1
      ? `Move ${files.length} items to trash?`
      : files[0]?.isDirectory
        ? `Move folder "${files[0].name}" and all its contents to trash?`
        : `Move file "${files[0]?.name}" to trash?`;
    if (!options.skipConfirm && !confirm(confirmMessage)) return;

    try {
      for (const target of files) {
        const result = await window.electronAPI.invoke('file:delete', {
          sessionId,
          filePath: target.path,
          useTrash: true,
          allowPermanentFallback: !options.skipConfirm,
        });

        if (!result.success) {
          setError(`Failed to delete: ${result.error}`);
          return;
        }
      }

      refreshAfterPathsChanged(files.map(f => f.path));
      setSelectedItems(prev => prev.filter(path => !files.some(f => f.path === path || path.startsWith(`${f.path}/`))));

      if (files.some(target => selectedPath === target.path || selectedPath?.startsWith(`${target.path}/`))) {
        onFileSelect(null);
      }
    } catch (err) {
      console.error('Failed to delete:', err);
      setError(err instanceof Error ? err.message : 'Failed to delete item');
    }
  }, [getSelectedFilesForAction, sessionId, refreshAfterPathsChanged, selectedPath, onFileSelect]);

  const startRename = useCallback((file: FileItem) => {
    if (pattern) revealSearchResult(file);
    skipRenameCommitRef.current = false;
    setRenamingPath(file.path);
    setRenamingValue(file.name);
    setContextMenu(null);
  }, [pattern, revealSearchResult]);

  const commitRename = useCallback(async (file: FileItem, value: string) => {
    const newName = value.trim();
    setRenamingPath(null);
    if (!newName || newName === file.name) return;

    try {
      const result = await window.electronAPI.invoke('file:rename', {
        sessionId,
        filePath: file.path,
        newName: newName.trim(),
      });

      if (!result.success) {
        setError(`Failed to rename: ${result.error}`);
        return;
      }

      const newPath = decodeBoundary(result.path, boundary.string);
      refreshAfterPathsChanged([file.path, newPath]);
      setSelectedItems([newPath]);
      if (selectedPath === file.path) {
        onFileSelect({ ...file, name: newName.trim(), path: newPath });
      }
    } catch (err) {
      console.error('Failed to rename:', err);
      setError(err instanceof Error ? err.message : 'Failed to rename item');
    }
  }, [sessionId, refreshAfterPathsChanged, selectedPath, onFileSelect]);

  const handleDuplicate = useCallback(async (file: FileItem) => {
    try {
      const result = await window.electronAPI.invoke('file:duplicate', {
        sessionId,
        filePath: file.path,
      });

      if (!result.success) {
        setError(`Failed to duplicate: ${result.error}`);
        return;
      }

      refreshAfterPathsChanged([file.path, decodeBoundary(result.path, boundary.string)]);
    } catch (err) {
      console.error('Failed to duplicate:', err);
      setError(err instanceof Error ? err.message : 'Failed to duplicate item');
    }
  }, [sessionId, refreshAfterPathsChanged]);

  const handleSetClipboard = useCallback((file: FileItem, mode: 'copy' | 'cut') => {
    const files = getSelectedFilesForAction(file);
    setClipboard({ paths: files.map(f => f.path), mode });
    setContextMenu(null);
  }, [getSelectedFilesForAction]);

  const handlePaste = useCallback(async (targetFile: FileItem | null) => {
    if (!clipboard || clipboard.paths.length === 0) return;
    const targetDir = getContextTargetDir(targetFile);
    const pasted: string[] = [];

    try {
      for (const sourcePath of clipboard.paths) {
        if (clipboard.mode === 'cut' && getParentPath(sourcePath) === targetDir) {
          continue;
        }
        const result = await window.electronAPI.invoke(clipboard.mode === 'cut' ? 'file:move' : 'file:copy', {
          sessionId,
          sourcePath,
          targetDir,
        });

        if (!result.success) {
          setError(`Failed to ${clipboard.mode === 'cut' ? 'move' : 'copy'}: ${result.error}`);
          return;
        }
        pasted.push(sourcePath);
      }

      if (clipboard.mode === 'cut') setClipboard(null);
    } catch (err) {
      console.error('Failed to paste:', err);
      setError(err instanceof Error ? err.message : 'Failed to paste item');
    } finally {
      // Also when a later item failed: the ones already moved or copied show where they are now.
      if (pasted.length > 0) refreshAfterPathsChanged([...pasted, targetDir]);
      setContextMenu(null);
    }
  }, [clipboard, getContextTargetDir, getParentPath, sessionId, refreshAfterPathsChanged]);

  const openCreateDialog = useCallback((type: 'file' | 'folder', parent: FileItem | null) => {
    setShowNewItemDialog(type);
    setNewItemName('');
    setNewItemParentPath(getContextTargetDir(parent));
    setContextMenu(null);
  }, [getContextTargetDir]);

  // New file/folder creation with auto-open (the .md bug fix)
  const handleCreateNewItem = useCallback(async () => {
    if (!newItemName.trim()) return;

    try {
      const isFolder = showNewItemDialog === 'folder';
      const relativePath = newItemParentPath
        ? `${newItemParentPath}/${newItemName}`
        : newItemName;
      const filePath = isFolder ? `${relativePath}/.gitkeep` : relativePath;

      const result = await window.electronAPI.invoke('file:write', {
        sessionId,
        filePath,
        content: '',
        // Nothing to start from: a file that is already there keeps its text.
        base: '',
        recreate: true,
      });

      if (result.success) {
        const createdItemPath = isFolder ? relativePath : filePath;
        refreshAfterPathsChanged([createdItemPath]);
        const dirsToExpand = [
          ROOT_ID,
          ...getAncestorDirs(createdItemPath),
          ...(isFolder ? [relativePath] : []),
        ];
        setExpandedItems(prev => Array.from(new Set([...prev, ...dirsToExpand])));
        setSelectedItems([createdItemPath]);
        revealItem(createdItemPath);

        if (!isFolder) {
          const newFile: FileItem = {
            name: newItemName,
            path: relativePath,
            isDirectory: false,
          };
          onFileCreateSelect?.(newFile.path);
          onFileSelect(newFile);
        }

        setShowNewItemDialog(null);
        setNewItemName('');
        setNewItemParentPath('');
      } else {
        setError(`Failed to create ${isFolder ? 'folder' : 'file'}: ${result.error}`);
      }
    } catch (err) {
      console.error('Failed to create item:', err);
      setError(err instanceof Error ? err.message : 'Failed to create item');
    }
  }, [sessionId, newItemName, newItemParentPath, showNewItemDialog, onFileSelect, onFileCreateSelect, getAncestorDirs, revealItem, refreshAfterPathsChanged]);

  // Refresh all
  const handleRefreshAll = useCallback(() => {
    refreshSearch();
    filesCacheRef.current.clear();
    tree.getItemInstance(ROOT_ID)?.invalidateChildrenIds();
    for (const item of tree.getItems()) {
      if (item.getItemData()?.isDirectory) {
        item.invalidateChildrenIds();
      }
    }
  }, [tree, refreshSearch]);

  const uploadFile = useCallback((file: File, targetDir = ''): Promise<{ success: boolean; name: string; error?: string; filePath?: string }> => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          // SAFETY: readAsDataURL completes with a string result before onload fires.
          const base64 = (reader.result as string).split(',')[1]; // Strip data URL prefix
          const result = await window.electronAPI.invoke('file:write-binary', {
            sessionId: sessionIdRef.current,
            fileName: file.name,
            contentBase64: base64,
            targetDir,
          });
          if (result.success) {
            resolve({ success: true, name: file.name, filePath: result.filePath });
          } else {
            resolve({ success: false, name: file.name, error: result.error });
          }
        } catch (err) {
          resolve({ success: false, name: file.name, error: err instanceof Error ? err.message : 'Unknown error' });
        }
      };
      reader.onerror = () => resolve({ success: false, name: file.name, error: 'Failed to read file' });
      reader.readAsDataURL(file);
    });
  }, [sessionIdRef]);

  const handleMoveToDirectory = useCallback(async (files: FileItem[], targetDir: string) => {
    const movingFiles = files.filter(file => file.path !== targetDir && !targetDir.startsWith(`${file.path}/`));
    if (movingFiles.length === 0) return;

    try {
      for (const file of movingFiles) {
        const result = await window.electronAPI.invoke('file:move', {
          sessionId,
          sourcePath: file.path,
          targetDir,
        });
        if (!result.success) {
          setError(`Failed to move "${file.name}": ${result.error}`);
          return;
        }
      }
      refreshAfterPathsChanged([...movingFiles.map(f => f.path), targetDir]);
    } catch (err) {
      console.error('Failed to move files:', err);
      setError(err instanceof Error ? err.message : 'Failed to move files');
    }
  }, [sessionId, refreshAfterPathsChanged]);

  const handleExternalFileDrop = useCallback(async (files: File[], targetDir = '') => {
    if (files.length === 0) return;

    const oversized = files.filter(f => f.size > MAX_FILE_SIZE);
    const validFiles = files.filter(f => f.size <= MAX_FILE_SIZE);

    if (validFiles.length === 0) {
      if (oversized.length > 0) {
        setError(`Files too large (max 15MB): ${oversized.map(f => f.name).join(', ')}`);
      }
      return;
    }

    // A second drop can start while the first is still writing.
    adjustUploads.current?.(validFiles.length);
    const failed: string[] = [];
    for (const file of validFiles) {
      try {
        const result = await uploadFile(file, targetDir);
        if (!result.success) failed.push(result.error ? `${file.name} (${result.error})` : file.name);
      } catch {
        failed.push(`${file.name} (Failed to read file)`);
      }
      adjustUploads.current?.(-1);
    }
    const errors: string[] = [];
    if (oversized.length) errors.push(`Too large (max 15MB): ${oversized.map(f => f.name).join(', ')}`);
    if (failed.length) errors.push(`Failed: ${failed.join(', ')}`);
    if (errors.length) setError(errors.join('. '));
    if (failed.length < validFiles.length) refreshDirectory(targetDir);
  }, [refreshDirectory, uploadFile]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer.types.includes('Files')) {
      e.dataTransfer.dropEffect = 'copy';
      if (!isDragOver) setIsDragOver(true);
    }
  }, [isDragOver]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!containsEventTarget(e.currentTarget, e.relatedTarget)) {
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    setDragOverPath(null);
    setError(null);

    const files = Array.from(e.dataTransfer.files);
    await handleExternalFileDrop(files, '');
  }, [handleExternalFileDrop]);

  const handleInternalDrop = useCallback(async (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPath(null);
    setIsDragOver(false);

    const internalPayload = e.dataTransfer.getData('application/x-pane-file-paths');
    if (internalPayload) {
      try {
        const paths = decodeBoundary(JSON.parse(internalPayload), boundary.array(boundary.string));
        const files = paths
          .map(filePath => tree.getItemInstance(filePath)?.getItemData())
          .filter((item): item is FileItem => !!item);
        await handleMoveToDirectory(files, targetDir);
      } catch (err) {
        console.error('Failed to parse dropped file paths:', err);
        setError('Failed to move dropped items');
      }
      return;
    }

    await handleExternalFileDrop(Array.from(e.dataTransfer.files), targetDir);
  }, [handleExternalFileDrop, handleMoveToDirectory, tree]);

  // Focus input when dialog is shown
  useEffect(() => {
    if (showNewItemDialog && newItemInputRef.current) {
      newItemInputRef.current.focus();
    }
  }, [showNewItemDialog]);

  // Clear error after 5 seconds
  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => setError(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [error]);

  // Focus search input when shown
  useEffect(() => {
    if (showSearch && searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [showSearch]);

  // State persistence: notify parent about tree state changes
  const isInitialMount = useRef(true);

  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }
    if (onTreeStateChange) {
      onTreeStateChange({
        expandedDirs: expandedItems,
        searchQuery,
        showSearch,
      });
    }
  }, [expandedItems, searchQuery, showSearch]); // oxlint-disable-line react/exhaustive-deps -- reports tree state changes only; a new onTreeStateChange callback is not one

  // Keyboard shortcuts
  useEffect(() => {
    const keyboardScope = keyboardScopeRef.current;
    if (!shortcutsActive || !keyboardScope) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const isEditingText = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || !!target?.isContentEditable;
      if (e.isComposing || e.keyCode === 229) return;
      if ((!isEditingText || target === searchInputRef.current) && keyboardShortcutsEnabled && (e.metaKey || e.ctrlKey) && e.key === 'f') {
        e.preventDefault();
        setShowSearch(prev => !prev);
      }
      if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null);
          return;
        }
        if (showNewItemDialog) {
          setShowNewItemDialog(null);
          setNewItemName('');
          return;
        }
        if (searchQuery) {
          setSearchQuery('');
          searchInputRef.current?.focus();
        }
      }
      if (isEditingText || pattern || !keyboardShortcutsEnabled) return;
      if (e.key === 'F2' && selectedItems.length === 1) {
        const item = tree.getItemInstance(selectedItems[0])?.getItemData();
        if (item) {
          e.preventDefault();
          startRename(item);
        }
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedItems.length > 0) {
        const item = tree.getItemInstance(selectedItems[0])?.getItemData();
        if (item) {
          e.preventDefault();
          handleDelete(item, { skipConfirm: isMac() && e.metaKey });
        }
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && selectedItems.length > 0) {
        e.preventDefault();
        setClipboard({ paths: selectedItems, mode: 'copy' });
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'x' && selectedItems.length > 0) {
        e.preventDefault();
        setClipboard({ paths: selectedItems, mode: 'cut' });
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v' && clipboard) {
        e.preventDefault();
        // Into the selected folder, or beside the selected file, as Paste in the menu does.
        handlePaste(selectedItems.length > 0 ? tree.getItemInstance(selectedItems[0])?.getItemData() ?? null : null);
      }
    };

    keyboardScope.addEventListener('keydown', handleKeyDown);
    return () => keyboardScope.removeEventListener('keydown', handleKeyDown);
  }, [shortcutsActive, searchQuery, pattern, showNewItemDialog, contextMenu, keyboardShortcutsEnabled, selectedItems, tree, startRename, handleDelete, clipboard, handlePaste]);

  return (
    <div
      ref={keyboardScopeRef}
      // Cmd/Ctrl+F here toggles the file-name filter, not Pane's find bar.
      data-native-find=""
      className={`h-full flex flex-col ${isDragOver ? 'ring-2 ring-interactive ring-inset bg-interactive/10' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div role="group" aria-label="Files" className="flex items-center gap-2 p-2 border-b border-border-primary">
        <span className="text-sm font-medium text-text-primary">Files</span>
        <UploadStatus adjust={adjustUploads} />
        <div className="flex shrink-0 gap-1">
          <button
            onClick={() => setShowSearch(prev => !prev)}
            className={`p-1 rounded text-text-tertiary hover:text-text-primary ${showSearch ? 'bg-surface-tertiary' : 'hover:bg-surface-hover'}`}
            title={`Search files (${formatKeyDisplay('mod+f')})`}
          >
            <Search className="w-4 h-4" />
          </button>
          <button
            onClick={() => { setShowNewItemDialog('file'); setNewItemName(''); setNewItemParentPath(''); }}
            className="p-1 hover:bg-surface-hover rounded text-text-tertiary hover:text-text-primary"
            title="New file"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            onClick={() => { setShowNewItemDialog('folder'); setNewItemName(''); setNewItemParentPath(''); }}
            className="p-1 hover:bg-surface-hover rounded text-text-tertiary hover:text-text-primary"
            title="New folder"
          >
            <FolderPlus className="w-4 h-4" />
          </button>
          <button
            onClick={handleRefreshAll}
            className="p-1 hover:bg-surface-hover rounded text-text-tertiary hover:text-text-primary"
            title="Refresh all"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>
      {showSearch && (
        <div className="p-2 border-b border-border-primary">
          <div className="relative">
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (!shortcutsActive || isImeComposing(e) || pending || !search?.files.length) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  openResult(search.files[active], 0);
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const count = search.files.length;
                  setActive(index => (index + (e.key === 'ArrowDown' ? 1 : -1) + count) % count);
                }
              }}
              aria-label="Search files"
              placeholder="Search files..."
              className="w-full pl-8 pr-8 py-1 bg-surface-primary border border-border-primary rounded text-sm text-text-primary placeholder-text-tertiary focus:outline-none focus:border-interactive focus:ring-1 focus:ring-interactive"
            />
            <Search className="absolute left-2 top-1/2 transform -translate-y-1/2 w-4 h-4 text-text-tertiary" />
            {searchQuery && (
              <button
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 transform -translate-y-1/2 p-0.5 hover:bg-surface-hover rounded"
              >
                <X className="w-3 h-3 text-text-tertiary" />
              </button>
            )}
          </div>
          {pattern && (
            <div className="mt-1 text-xs text-text-tertiary">
              {pending && search?.files.length ? 'Searching...' : '↑ ↓ to select • Enter to open • Esc to clear'}
            </div>
          )}
        </div>
      )}
      {showNewItemDialog && (
        <div className="p-2 border-b border-border-primary bg-surface-secondary">
          <form onSubmit={(e) => { e.preventDefault(); handleCreateNewItem(); }}>
            <input
              ref={newItemInputRef}
              type="text"
              value={newItemName}
              onChange={(e) => setNewItemName(e.target.value)}
              placeholder={`Enter ${showNewItemDialog} name${newItemParentPath ? ` in ${newItemParentPath}` : ''}...`}
              className="w-full px-2 py-1 mb-2 bg-surface-primary border border-border-primary rounded text-sm text-text-primary placeholder-text-tertiary focus:outline-none focus:border-interactive focus:ring-1 focus:ring-interactive"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={!newItemName.trim()}
                className="flex-1 px-3 py-1 bg-interactive hover:bg-interactive-hover disabled:bg-surface-tertiary disabled:text-text-tertiary text-text-on-interactive rounded text-sm transition-colors"
              >
                Create
              </button>
              <button
                type="button"
                onClick={() => { setShowNewItemDialog(null); setNewItemName(''); setNewItemParentPath(''); }}
                className="flex-1 px-3 py-1 bg-surface-tertiary hover:bg-surface-hover text-text-secondary rounded text-sm transition-colors"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
      {error && (
        <div role="alert" className="px-3 py-2 bg-status-error/20 text-text-primary text-sm border-b border-status-error/30">
          {error}
        </div>
      )}
      {pattern && (
        <div aria-busy={pending} inert={pending && !!search?.files.length}
          className="flex-1 overflow-auto [&[inert]]:opacity-60">
          {search?.files.map((file, index) => {
            const parent = getParentPath(file.path);
            const nameStart = file.path.length - file.name.length;
            const ranges: MatchRange[] = [];
            match(file.path.toLowerCase(), nameStart, ranges);
            return (
              <div
                key={file.path}
                ref={index === active ? activeRow : undefined}
                className={`flex w-full items-center hover:bg-surface-hover group ${
                  index === active ? 'bg-interactive/20' : ''
                }`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setContextMenu({ x: e.clientX, y: e.clientY, file });
                }}
              >
                <button
                  type="button"
                  title={file.path}
                  aria-label={file.path}
                  aria-current={index === active}
                  className="flex min-w-0 flex-1 items-center px-2 py-1 text-left"
                  onClick={(e) => { setActive(index); openResult(file, e.detail); }}
                  onDoubleClick={() => { if (!file.isDirectory) onFileOpen?.(file); }}
                >
                  {file.isDirectory ? (
                    <Folder className="w-4 h-4 mr-2 text-interactive flex-shrink-0" />
                  ) : (
                    <File className="w-4 h-4 mr-2 text-text-tertiary flex-shrink-0" />
                  )}
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-text-primary">{highlighted(file.name, ranges, nameStart)}</span>
                    {parent && <span className="block break-all text-xs text-text-secondary">{highlighted(parent, ranges)}</span>}
                  </span>
                </button>
                {!file.isDirectory && isHtmlFile(file.path) && (
                  <button
                    type="button"
                    onClick={(e) => { if (e.detail <= 1) onHtmlPreview(file.path); }}
                    className="p-1 mr-1 hover:bg-surface-hover rounded text-text-tertiary hover:text-text-primary"
                    title={`Preview ${file.name}`}
                    aria-label={`Preview ${file.name}`}
                  >
                    <Eye className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
          {!search?.files.length && (
            <div role="status" className="p-4 text-text-secondary text-sm">
              {pending ? 'Searching...' : search?.error ?? 'No matching files'}
            </div>
          )}
        </div>
      )}
      {/* Tree view: always rendered so the async data loader stays active and
          populates the cache. Hidden (not unmounted) when search is active. */}
      <div
        {...tree.getContainerProps()}
        className={`overflow-auto outline-none ${pattern ? 'hidden' : 'flex-1'}`}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ x: e.clientX, y: e.clientY, file: null });
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOverPath('');
          e.dataTransfer.dropEffect = e.dataTransfer.types.includes('application/x-pane-file-paths') ? 'move' : 'copy';
        }}
        onDragLeave={(e) => {
          if (!containsEventTarget(e.currentTarget, e.relatedTarget)) setDragOverPath(null);
        }}
        onDrop={(e) => handleInternalDrop(e, '')}
      >
        {tree.getItems().map((item: ItemInstance<FileItem>) => {
          const data = item.getItemData();
          if (!data || item.getId() === ROOT_ID) return null;
          // A row whose data is still loading: the file row it becomes. Both
          // returns are one SkeletonSwap under the item's key, so it holds and fades.
          const rowSkeleton = (
            <Skeleton className="flex h-7 items-center px-2 py-1" style={{ paddingLeft: `${item.getItemMeta().level * 16 + 8}px` }}>
              <div className="w-4 h-4 mr-1" />
              <Bone className="w-4 h-4 mr-2" />
              <Bone className="h-3.5 w-28" />
            </Skeleton>
          );
          if (item.isLoading() && !data.path) return <SkeletonSwap key={item.getId()} loading skeleton={rowSkeleton}>{null}</SkeletonSwap>;

          const isFolder = data.isDirectory;
          const level = item.getItemMeta().level;
          const isExpanded = item.isExpanded();
          const isItemSelected = item.isSelected();
          const isOpenFile = selectedPath === data.path && !isFolder;
          const treeItemProps = item.getProps();

          return (
            <SkeletonSwap key={item.getId()} loading={false} skeleton={rowSkeleton}>
            <div
              {...treeItemProps}
              role={treeItemProps.role}
              ref={(element) => {
                if (element) itemElementRefs.current.set(data.path, element);
                else itemElementRefs.current.delete(data.path);
              }}
              className={`flex items-center px-2 py-1 cursor-default group ${
                isItemSelected ? 'bg-interactive' : 'hover:bg-surface-hover'
              } ${
                isOpenFile && !isItemSelected ? 'bg-surface-hover/60' : ''
              } ${
                dragOverPath === data.path ? 'ring-1 ring-interactive bg-interactive/10' : ''
              }`}
              style={{ paddingLeft: `${level * 16 + 8}px` }}
              draggable
              onDragStart={(e) => {
                const files = getSelectedFilesForAction(data);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-pane-file-paths', JSON.stringify(files.map(file => file.path)));
                e.dataTransfer.setData('text/plain', files.map(file => file.path).join('\n'));
              }}
              onDragOver={(e) => {
                if (!isFolder) return;
                e.preventDefault();
                e.stopPropagation();
                setDragOverPath(data.path);
                e.dataTransfer.dropEffect = e.dataTransfer.types.includes('application/x-pane-file-paths') ? 'move' : 'copy';
              }}
              onDragLeave={(e) => {
                if (!containsEventTarget(e.currentTarget, e.relatedTarget)) setDragOverPath(null);
              }}
              onDrop={(e) => {
                if (!isFolder) return;
                handleInternalDrop(e, data.path);
              }}
              onClick={(e) => {
                e.stopPropagation();
                // headless-tree writes the selection: plain click replaces it,
                // cmd/ctrl toggles, shift ranges from the last plain click. It
                // also expands or collapses a folder on a plain click.
                treeItemProps.onClick?.(e);
                // Opening a file moves the active editor path, whose effect above
                // resets the selection, so only a plain click opens.
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                if (!isFolder) {
                  onFileSelect(data, { clickCount: e.detail });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (isFolder) {
                    if (isExpanded) item.collapse();
                    else item.expand();
                  } else {
                    onFileSelect(data, { clickCount: 0 });
                  }
                }
              }}
              onDoubleClick={(e) => {
                e.preventDefault();
                if (!isFolder) onFileOpen?.(data);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!item.isSelected()) tree.setSelectedItems([item.getId()]);
                setContextMenu({ x: e.clientX, y: e.clientY, file: data });
              }}
            >
              {isFolder ? (
                <>
                  {isExpanded ? (
                    <ChevronDown className={`w-4 h-4 mr-1 ${isItemSelected ? 'text-text-on-interactive' : 'text-text-tertiary'}`} />
                  ) : (
                    <ChevronRight className={`w-4 h-4 mr-1 ${isItemSelected ? 'text-text-on-interactive' : 'text-text-tertiary'}`} />
                  )}
                  <Folder className={`w-4 h-4 mr-2 ${isItemSelected ? 'text-text-on-interactive' : 'text-interactive'}`} />
                </>
              ) : (
                <>
                  <div className="w-4 h-4 mr-1" />
                  <File className={`w-4 h-4 mr-2 ${isItemSelected ? 'text-text-on-interactive' : 'text-text-tertiary'}`} />
                </>
              )}
              {renamingPath === data.path ? (
                <input
                  autoFocus
                  value={renamingValue}
                  onChange={(e) => setRenamingValue(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitRename(data, renamingValue);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      skipRenameCommitRef.current = true;
                      setRenamingPath(null);
                    }
                  }}
                  onBlur={() => {
                    if (skipRenameCommitRef.current) {
                      skipRenameCommitRef.current = false;
                      return;
                    }
                    commitRename(data, renamingValue);
                  }}
                  className="flex-1 min-w-0 px-1 py-0.5 bg-surface-primary border border-interactive rounded text-sm text-text-primary focus:outline-none"
                />
              ) : (
                <span className={`flex-1 text-sm truncate ${isItemSelected ? 'text-text-on-interactive' : 'text-text-primary'}`}>{data.name}</span>
              )}
              {isFolder && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    filesCacheRef.current.delete(data.path);
                    item.invalidateChildrenIds();
                  }}
                  className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 p-1 hover:bg-surface-hover rounded text-text-tertiary hover:text-text-primary"
                  title="Refresh folder"
                >
                  <RefreshCw className="w-3 h-3" />
                </button>
              )}
              {!isFolder && isHtmlFile(data.path) && renamingPath !== data.path && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (e.detail <= 1) onHtmlPreview(data.path);
                  }}
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 hover:bg-surface-hover rounded text-text-tertiary hover:text-text-primary"
                  title={`Preview ${data.name}`}
                  aria-label={`Preview ${data.name}`}
                >
                  <Eye className="w-3 h-3" />
                </button>
              )}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleDelete(data);
                }}
                className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 p-1 hover:bg-surface-hover rounded ml-1"
                title={`Delete ${isFolder ? 'folder' : 'file'}`}
              >
                <Trash2 className="w-3 h-3 text-status-error" />
              </button>
            </div>
            </SkeletonSwap>
          );
        })}
      </div>
      <TerminalPopover
        visible={!!contextMenu}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        onClose={() => setContextMenu(null)}
      >
        {contextMenu?.file && !contextMenu.file.isDirectory && isHtmlFile(contextMenu.file.path) && (
          <>
            <PopoverButton onClick={() => { if (contextMenu.file) { onHtmlPreview(contextMenu.file.path); setContextMenu(null); } }}>
              <span className="flex items-center gap-2">
                <Eye className="w-4 h-4" />
                Open preview in browser
              </span>
            </PopoverButton>
            <PopoverButton onClick={() => { if (contextMenu.file) { onHtmlOpenAsFile(contextMenu.file); setContextMenu(null); } }}>
              <span className="flex items-center gap-2">
                <FileCode className="w-4 h-4" />
                Open as file
              </span>
            </PopoverButton>
            <div className="pane-glass-divider my-1 border-t border-border-primary" />
          </>
        )}
        <PopoverButton onClick={() => openCreateDialog('file', contextMenu?.file ?? null)}>
          <span className="flex items-center gap-2">
            <Plus className="w-4 h-4" />
            New File
          </span>
        </PopoverButton>
        <PopoverButton onClick={() => openCreateDialog('folder', contextMenu?.file ?? null)}>
          <span className="flex items-center gap-2">
            <FolderPlus className="w-4 h-4" />
            New Folder
          </span>
        </PopoverButton>
        {contextMenu?.file && (
          <>
            <div className="pane-glass-divider my-1 border-t border-border-primary" />
            <PopoverButton onClick={() => { if (contextMenu.file) startRename(contextMenu.file); }}>
              <span className="flex items-center gap-2">
                <Pencil className="w-4 h-4" />
                Rename
              </span>
            </PopoverButton>
            <PopoverButton onClick={() => { if (contextMenu.file) handleSetClipboard(contextMenu.file, 'copy'); }}>
              <span className="flex items-center gap-2">
                <Clipboard className="w-4 h-4" />
                Copy
              </span>
            </PopoverButton>
            <PopoverButton onClick={() => { if (contextMenu.file) handleSetClipboard(contextMenu.file, 'cut'); }}>
              <span className="flex items-center gap-2">
                <Clipboard className="w-4 h-4" />
                Cut
              </span>
            </PopoverButton>
            <PopoverButton onClick={() => { if (contextMenu.file) { handleDuplicate(contextMenu.file); setContextMenu(null); } }}>
              <span className="flex items-center gap-2">
                <CopyPlus className="w-4 h-4" />
                Duplicate
              </span>
            </PopoverButton>
          </>
        )}
        <PopoverButton disabled={!clipboard} onClick={() => handlePaste(contextMenu?.file ?? null)}>
          <span className="flex items-center gap-2">
            <ClipboardPaste className="w-4 h-4" />
            Paste
          </span>
        </PopoverButton>
        {contextMenu?.file && (
          <>
            <div className="pane-glass-divider my-1 border-t border-border-primary" />
            <PopoverButton onClick={handleCopyRelativePath}>
              <span className="flex items-center gap-2">
                <Copy className="w-4 h-4" />
                Copy Relative Path
              </span>
            </PopoverButton>
            <PopoverButton onClick={handleCopyPath}>
              <span className="flex items-center gap-2">
                <Copy className="w-4 h-4" />
                Copy Absolute Path
              </span>
            </PopoverButton>
            <PopoverButton
              onClick={handleRevealInFileManager}
              disabled={isRemoteMode}
              title={isRemoteMode ? 'Only available in local mode' : undefined}
            >
              <span className="flex items-center gap-2">
                <FolderOpen className="w-4 h-4" />
                {revealLabel}
                {isRemoteMode ? ' (local only)' : ''}
              </span>
            </PopoverButton>
            <div className="pane-glass-divider my-1 border-t border-border-primary" />
            <PopoverButton variant="danger" onClick={() => { if (contextMenu.file) { handleDelete(contextMenu.file); setContextMenu(null); } }}>
              <span className="flex items-center gap-2">
                <Trash2 className="w-4 h-4" />
                Move to Trash
              </span>
            </PopoverButton>
          </>
        )}
      </TerminalPopover>
    </div>
  );
}

interface FileEditorProps {
  sessionId: string;
  initialState?: ExplorerPanelState;
  onStateChange?: (state: Partial<ExplorerPanelState>) => void;
  /** False while the tree is mounted but hidden: its window-level shortcuts stay off. */
  shortcutsActive?: boolean;
}

/**
 * The Files inspector: a file tree whose clicks open center editor tabs.
 * Single-click previews, double-click pins (VS Code semantics).
 * The row of the active editor tab's file is highlighted.
 */
export function FileEditor({ sessionId, initialState, onStateChange, shortcutsActive = true }: FileEditorProps) {
  const [error, setError] = useState<string | null>(null);
  const pendingFocusPathRef = useRef<string | null>(null);

  const activeEditorPath = usePanelStore((state) => {
    const activeId = state.activePanels[sessionId];
    const active = (state.panels[sessionId] || []).find((panel) => panel.id === activeId);
    return active ? editorPanelState(active)?.filePath ?? null : null;
  });

  const openFile = useCallback(async (file: FileItem | null, pin: boolean) => {
    if (!file || file.isDirectory) return;
    setError(null);
    try {
      await openFileInEditor({ sessionId, filePath: file.path, pin });
      if (pendingFocusPathRef.current === file.path) {
        pendingFocusPathRef.current = null;
        window.dispatchEvent(new CustomEvent('editor-panel:reveal', {
          detail: { filePath: file.path, cursorPosition: { line: 1, column: 1 } },
        }));
      }
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : 'Failed to open file');
    }
  }, [sessionId]);

  const previewHtmlFile = useCallback(async (filePath: string) => {
    setError(null);
    try {
      await previewHtmlFileInBrowser(sessionId, filePath);
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : 'Failed to preview HTML file');
    }
  }, [sessionId]);

  // A person's clicks follow the "Open HTML files" setting; other selections
  // (a new or renamed file) open the editor.
  const htmlFileOpenMode = useConfigStore((state) => htmlFileOpenModeOf(state.config));
  const openFromExplorer = useCallback((file: FileItem, gesture: { clickCount: number; doubleClick: boolean }) => {
    const action = explorerOpenAction(file.path, htmlFileOpenMode, gesture);
    if (action === 'preview') void previewHtmlFile(file.path);
    else if (action === 'editor') void openFile(file, gesture.doubleClick);
  }, [htmlFileOpenMode, openFile, previewHtmlFile]);

  const handleFileSelect = useCallback((file: FileItem | null, click?: { clickCount: number }) => {
    if (file && !file.isDirectory && click) openFromExplorer(file, { clickCount: click.clickCount, doubleClick: false });
    else void openFile(file, false);
  }, [openFile, openFromExplorer]);
  const handleFileOpen = useCallback((file: FileItem) => {
    openFromExplorer(file, { clickCount: 2, doubleClick: true });
  }, [openFromExplorer]);
  const openHtmlAsFile = useCallback((file: FileItem) => { void openFile(file, true); }, [openFile]);

  const handleTreeStateChange = useCallback((treeState: { expandedDirs: string[]; searchQuery: string; showSearch: boolean }) => {
    onStateChange?.(treeState);
  }, [onStateChange]);

  return (
    <div className="pane-explorer-tree h-full w-full min-w-0 flex flex-col overflow-hidden bg-surface-secondary">
      {error && (
        <div role="alert" className="px-3 py-1.5 bg-status-error/20 text-text-primary text-xs">
          {error}
        </div>
      )}
      <div className="flex-1 min-h-0">
        <HeadlessFileTree
          sessionId={sessionId}
          onFileSelect={handleFileSelect}
          onFileOpen={handleFileOpen}
          onFileCreateSelect={(filePath) => {
            pendingFocusPathRef.current = filePath;
          }}
          selectedPath={activeEditorPath}
          initialExpandedDirs={initialState?.expandedDirs}
          initialSearchQuery={initialState?.searchQuery}
          initialShowSearch={initialState?.showSearch}
          onTreeStateChange={handleTreeStateChange}
          onHtmlPreview={previewHtmlFile}
          onHtmlOpenAsFile={openHtmlAsFile}
          shortcutsActive={shortcutsActive}
        />
      </div>
    </div>
  );
}
