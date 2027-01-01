import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, ExternalLink, File, Folder, Loader2, RotateCw } from 'lucide-react';
import type { ListeningPortsSnapshot } from '../../../../shared/types/listeningPorts';
import { filePreviewKind, type FilePreviewKind } from '../../../../shared/utils/filePreview';
import { cn } from '../../utils/cn';
import type { RemoteFileEntry, RemoteRuntimeAdapter } from '../runtime/remoteRuntimeAdapter';
import { isNativeMobile, openNativeExternalUrl } from '../runtime/nativeMobile';
import { Bone, LoadingStatus, Skeleton, SkeletonSwap } from '../../components/ui/Skeleton';
import { recalledScroll, rememberScroll } from '../../components/todos/phone/phoneParts';
import { downloadBytes } from '../../components/documents/documentFiles';
import { DownloadButton } from '../../components/documents/DownloadButton';
import { TextFileNotices } from '../../components/panels/editor/TextFileNotices';
import { OpenTextFile } from '../../services/openTextFile';
import { boundary, decodeOptionalBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { textEdits } from '../../../../shared/utils/mergeText';
import { phoneMediaUrl } from '../../../../shared/utils/phonePage';
import { unsavedFileKey, unsavedFiles } from '../utils/unsavedFiles';

interface RemoteExplorerPanelProps {
  adapter: RemoteRuntimeAdapter;
  panelId: string;
  sessionId: string;
  /** The host's phone addresses; media previews load from its files address. */
  ports: ListeningPortsSnapshot | null;
  onError(message: string | null): void;
}

const TOOL_BUTTON = 'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-40';
const MEDIA_KINDS: ReadonlySet<FilePreviewKind> = new Set(['image', 'pdf', 'video', 'audio']);
/** Larger text files stay on the desktop: a phone text area slows to a crawl well before this. */
const MAX_EDIT_BYTES = 1024 * 1024;
const filesChangedSchema = boundary.object({ sessionId: boundary.string, paths: boundary.nullable(boundary.array(boundary.string)) });
const noText = () => null;
const neverChanges = () => () => undefined;

// Switching tabs or panes unmounts the Explorer. These keep its folders and its open file, by panel, and the
// text files with unsaved or still saving text, by computer, pane and path, until the app closes.
interface FolderTree { folders: Record<string, RemoteFileEntry[]>; expanded: ReadonlySet<string> }
const trees = new Map<string, FolderTree>();
const openFiles = new Map<string, RemoteFileEntry>();
/** Shows `file` in an Explorer tab the next time it opens. */
export function showInExplorer(panelId: string, file: RemoteFileEntry): void { openFiles.set(panelId, file); }

/**
 * The phone's Explorer tab: the pane's worktree as a tree, a text editor that saves to the host,
 * and previews for images, PDFs, video and audio from the host's phone files address.
 */
export function RemoteExplorerPanel({ adapter, panelId, sessionId, ports, onError }: RemoteExplorerPanelProps) {
  const [folders, setFolders] = useState<FolderTree['folders']>(() => trees.get(panelId)?.folders ?? {});
  const [expanded, setExpanded] = useState<FolderTree['expanded']>(() => trees.get(panelId)?.expanded ?? new Set());
  useEffect(() => { trees.set(panelId, { folders, expanded }); }, [panelId, folders, expanded]);
  const [openFile, setOpenFileState] = useState<RemoteFileEntry | null>(() => openFiles.get(panelId) ?? null);
  const setOpenFile = (file: RemoteFileEntry | null) => {
    if (file) openFiles.set(panelId, file);
    else openFiles.delete(panelId);
    setOpenFileState(file);
  };
  const [refreshing, setRefreshing] = useState(false);

  // The tree is gone while a file shows, too: it comes back where it was scrolled to.
  const list = useRef<HTMLDivElement>(null);
  const scrollKey = `remote-explorer:${panelId}`;
  useLayoutEffect(() => {
    if (!openFile && list.current) list.current.scrollTop = recalledScroll(scrollKey);
  }, [openFile, scrollKey]);

  const loadFolder = useCallback(async (path: string, quiet = false) => {
    try {
      const entries = await adapter.listFiles(sessionId, path);
      setFolders(previous => ({ ...previous, [path]: entries }));
    } catch (error) {
      if (!quiet) onError(error instanceof Error ? error.message : 'Could not list files.');
    }
  }, [adapter, sessionId, onError]);

  useEffect(() => {
    void loadFolder('');
    // Folders left open show what they last had until they are read again. One deleted since is gone from its parent.
    for (const path of trees.get(panelId)?.expanded ?? []) void loadFolder(path, true);
  }, [loadFolder, panelId]);

  const toggleFolder = (path: string) => {
    onError(null);
    const next = new Set(expanded);
    if (next.has(path)) {
      next.delete(path);
    } else {
      next.add(path);
      // One opened before shows what it last had until it is read again.
      void loadFolder(path);
    }
    setExpanded(next);
  };

  const refresh = async () => {
    onError(null);
    setRefreshing(true);
    // Collapsed folders load again when next opened.
    setFolders(previous => Object.fromEntries(Object.entries(previous).filter(([path]) => path === '' || expanded.has(path))));
    try {
      // A folder deleted while it was open has no row any more, so it can't be read, or closed.
      await Promise.all(['', ...expanded].map(path => loadFolder(path, path !== '')));
    } finally {
      setRefreshing(false);
    }
  };

  if (openFile) {
    const kind = filePreviewKind(openFile.path);
    const close = () => setOpenFile(null);
    return kind && MEDIA_KINDS.has(kind)
      ? <MediaFileView adapter={adapter} sessionId={sessionId} file={openFile} kind={kind} media={phoneMediaUrl(openFile.path, ports, sessionId)} onBack={close} onError={onError} />
      : <TextFileView adapter={adapter} sessionId={sessionId} file={openFile} host={ports?.host ?? null} onBack={close} />;
  }

  const renderFolder = (path: string, depth: number) => {
    const entries = folders[path];
    return <SkeletonSwap key={path} loading={!entries} skeleton={<>
      <LoadingStatus label="Loading the folder" />
      <Skeleton>
        {[45, 30, 55].map(width => (
          <div key={width} className="flex h-10 items-center gap-2 pr-3" style={{ paddingLeft: rowIndent(depth) }}>
            <span className="h-4 w-4 flex-shrink-0" /><Bone className="h-4 w-4" /><Bone className="h-3.5" style={{ width: `${width}%` }} />
          </div>
        ))}
      </Skeleton>
    </>}>{renderEntries(entries ?? [], depth)}</SkeletonSwap>;
  };

  const renderEntries = (entries: NonNullable<typeof folders[string]>, depth: number) => {
    if (entries.length === 0) return <p className="py-2 text-xs text-text-tertiary" style={{ paddingLeft: rowIndent(depth) }}>Empty folder</p>;
    return entries.map(entry => {
      const isOpen = entry.isDirectory && expanded.has(entry.path);
      return (
        <div key={entry.path}>
          <button
            type="button"
            aria-label={entry.name}
            aria-expanded={entry.isDirectory ? isOpen : undefined}
            onClick={() => (entry.isDirectory ? toggleFolder(entry.path) : setOpenFile(entry))}
            className="flex h-10 w-full items-center gap-2 pr-3 text-left text-sm text-text-primary hover:bg-surface-hover"
            style={{ paddingLeft: rowIndent(depth) }}
          >
            {entry.isDirectory
              ? <ChevronRight className={cn('h-4 w-4 flex-shrink-0 text-text-tertiary', isOpen && 'rotate-90')} aria-hidden="true" />
              : <span className="h-4 w-4 flex-shrink-0" aria-hidden="true" />}
            {entry.isDirectory
              ? <Folder className="h-4 w-4 flex-shrink-0 text-text-secondary" aria-hidden="true" />
              : <File className="h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden="true" />}
            <span className="min-w-0 truncate">{entry.name}</span>
          </button>
          {isOpen && renderFolder(entry.path, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg-primary">
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-border-primary bg-bg-secondary px-3 py-1.5">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary">Files</h2>
        <button type="button" className={TOOL_BUTTON} aria-label="Refresh files" title="Refresh files" disabled={refreshing} onClick={() => void refresh()}>
          {/* The spinner and the refresh icon share one box. */}
          {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
        </button>
      </div>
      <div ref={list} onScroll={event => rememberScroll(scrollKey, event.currentTarget.scrollTop)} className="min-h-0 flex-1 overflow-y-auto py-1">{renderFolder('', 0)}</div>
    </div>
  );
}

function rowIndent(depth: number): string {
  return `${0.5 + depth * 0.875}rem`;
}

/** Puts `text` in the box by changing only what differs, so the cursor stays at the same words. */
function showInTextArea(box: HTMLTextAreaElement | null, text: string): void {
  if (!box || box.value === text) return;
  for (const { start, end, text: added } of textEdits(box.value, text).reverse()) box.setRangeText(added, start, end, 'preserve');
  // React reads what the box last had from this setter, and would miss an edit that brings the old text back.
  const { selectionStart, selectionEnd } = box;
  box.value = text;
  box.setSelectionRange(selectionStart, selectionEnd);
}

/** A worktree text file in a text area; Save writes it to the host, which merges what another program wrote there. */
function TextFileView({ adapter, sessionId, file, host, onBack }: {
  adapter: RemoteRuntimeAdapter;
  sessionId: string;
  file: RemoteFileEntry;
  /** The computer with the file. */
  host: string | null;
  onBack(): void;
}) {
  const draftKey = unsavedFileKey(adapter.profile.baseUrl, sessionId, file.path);
  const [text, setText] = useState<OpenTextFile | null>(() => unsavedFiles.get(draftKey) ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const state = useSyncExternalStore(text?.subscribe ?? neverChanges, text?.get ?? noText);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const dirty = state?.unsaved ?? false;
  const saving = state?.saving ?? false;

  useEffect(() => {
    // Unsaved text from an earlier visit stays, with what changed on the host since. The connection may be a new one.
    if (text) {
      void text.reconnected(adapter.textFile(sessionId, file.path));
      return;
    }
    if ((file.size ?? 0) > MAX_EDIT_BYTES) {
      setNotice(`${file.name} is larger than 1 MB. Open it on a desktop.`);
      return;
    }
    let cancelled = false;
    OpenTextFile.open({
      host: adapter.textFile(sessionId, file.path), draftKey, autosaveMs: null,
      machine: () => host,
    }).then(
      opened => {
        if (cancelled) return;
        if (opened instanceof OpenTextFile) setText(opened);
        else setNotice(opened.binary ? `${file.name} is a binary file with no phone preview.` : opened.error ?? 'Could not read the file');
      },
      (error: Error) => { if (!cancelled) setNotice(error.message); },
    );
    return () => { cancelled = true; };
    // oxlint-disable-next-line react/exhaustive-deps -- opens once per file; the host's name is only said in a message
  }, [adapter, sessionId, file, draftKey, text]);

  useEffect(() => {
    if (!text) return;
    unsavedFiles.set(draftKey, text);
    const refresh = () => { if (document.visibilityState === 'visible') void text.refresh(); };
    document.addEventListener('visibilitychange', refresh);
    const stopText = text.subscribe(() => showInTextArea(boxRef.current, text.get().content));
    const stopEvents = adapter.onEvent(event => {
      if (event.channel !== 'session:files-changed') return;
      const change = decodeOptionalBoundary(event.args[0], filesChangedSchema);
      if (change?.sessionId === sessionId && (!change.paths || change.paths.includes(file.path.replace(/\\/gu, '/')))) refresh();
    });
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      stopEvents();
      stopText();
      if (!text.settled) return;
      unsavedFiles.delete(draftKey);
      void text.close();
    };
  }, [adapter, sessionId, file.path, draftKey, text]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg-primary">
      <FileHeader adapter={adapter} sessionId={sessionId} file={file} dirty={dirty} onBack={() => (dirty ? setConfirmingDiscard(true) : onBack())}>
        <button
          type="button"
          disabled={!dirty || saving}
          onClick={() => { setConfirmingDiscard(false); void text?.save({ recreate: state?.problem?.missing }); }}
          className="flex h-8 w-16 flex-shrink-0 items-center justify-center rounded-md bg-interactive text-sm font-medium text-text-on-interactive hover:bg-interactive-hover disabled:bg-surface-secondary disabled:text-text-tertiary"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Saving" /> : 'Save'}
        </button>
      </FileHeader>

      {confirmingDiscard && dirty && (
        <div role="alert" className="flex flex-shrink-0 items-center gap-2 border-b border-border-primary bg-surface-secondary px-3 py-2 text-sm">
          <span className="min-w-0 flex-1 text-text-secondary">Unsaved changes</span>
          <button type="button" className="rounded-md px-2 py-1 text-text-secondary hover:bg-surface-hover hover:text-text-primary" onClick={() => { void text?.discard(); onBack(); }}>Discard</button>
          <button type="button" className="rounded-md px-2 py-1 font-medium text-interactive hover:bg-surface-hover" onClick={() => setConfirmingDiscard(false)}>Keep editing</button>
        </div>
      )}
      {text && state && <TextFileNotices text={text} state={state} />}

      {!text && notice && <Notice message={notice} />}
      {(text || !notice) && <SkeletonSwap loading={!text} skeleton={<>
        <LoadingStatus label={`Opening ${file.path}`} />
        <Skeleton className="flex flex-1 flex-col gap-2 bg-bg-primary p-3">
          {[70, 85, 40, 60, 90, 55].map((width, row) => <Bone key={row} className="h-3.5" style={{ width: `${width}%` }} />)}
        </Skeleton>
      </>}>{text && state && (
        <textarea
          ref={boxRef}
          aria-label={file.path}
          value={state.content}
          onChange={event => text.edit(event.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          // 16px keeps iOS from zooming the page when the text area takes focus.
          className="min-h-0 w-full flex-1 resize-none border-0 bg-bg-primary p-3 font-mono text-base leading-snug text-text-primary focus:outline-none"
        />
      )}</SkeletonSwap>}
    </div>
  );
}

/** An image, PDF, video or audio file, streamed from the host's files address with Range support. */
function MediaFileView({ adapter, sessionId, file, kind, media, onBack, onError }: {
  adapter: RemoteRuntimeAdapter;
  sessionId: string;
  file: RemoteFileEntry;
  kind: FilePreviewKind;
  media: { url: string } | { reason: string };
  onBack(): void;
  onError(message: string | null): void;
}) {
  const url = 'url' in media ? media.url : null;
  // Kept by address, so a new files address after phone pages recover loads again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = url !== null && failedUrl === url;
  const setFailed = () => setFailedUrl(url);
  const openOutside = () => {
    if (!url) return;
    onError(null);
    if (isNativeMobile()) openNativeExternalUrl(url).catch(() => onError('Could not open the file outside Pane.'));
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  let body: ReactNode;
  if (!url) body = <Notice message={'reason' in media ? media.reason : ''} />;
  else if (failed) body = <Notice message="This file did not load. Try Open in Safari." />;
  // The files address answers with a CSP sandbox; a sandbox attribute here would also stop the PDF viewer.
  else if (kind === 'pdf') body = <iframe src={url} title={file.path} className="min-h-0 w-full flex-1 border-0 bg-surface-primary" />;
  else {
    body = (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-surface-primary p-3">
        {kind === 'image' && <img src={url} alt={file.path} onError={setFailed} className="max-h-full max-w-full object-contain" />}
        {/* Worktree media has no caption files to offer. */}
        {kind === 'video' && <video src={url} aria-label={file.path} controls playsInline preload="metadata" onError={setFailed} className="max-h-full w-full" />}
        {kind === 'audio' && <audio src={url} aria-label={file.path} controls preload="metadata" onError={setFailed} className="w-full" />}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg-primary">
      <FileHeader adapter={adapter} sessionId={sessionId} file={file} onBack={onBack}>
        <button type="button" className={TOOL_BUTTON} aria-label="Open in Safari" title="Open in Safari" disabled={!url} onClick={openOutside}>
          <ExternalLink className="h-4 w-4" />
        </button>
      </FileHeader>
      {body}
    </div>
  );
}

function FileHeader({ adapter, sessionId, file, dirty = false, onBack, children }: { adapter: RemoteRuntimeAdapter; sessionId: string; file: RemoteFileEntry; dirty?: boolean; onBack(): void; children: ReactNode }) {
  return (
    <div className="flex flex-shrink-0 items-center gap-1 border-b border-border-primary bg-bg-secondary px-2 py-1.5">
      <button type="button" className={TOOL_BUTTON} aria-label="Back to files" title="Back to files" onClick={onBack}>
        <ArrowLeft className="h-4 w-4" />
      </button>
      <p className="min-w-0 flex-1 truncate text-sm text-text-primary" title={file.path}>
        {file.name}
        {dirty && <span className="ml-1 text-text-tertiary" aria-label="unsaved">•</span>}
      </p>
      <DownloadButton path={file.path} read={() => adapter.invoke<JsonValue>('file:download', [{ sessionId, filePath: file.path }]).then(downloadBytes)} />
      {children}
    </div>
  );
}

function Notice({ message }: { message: string }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <p className="max-w-sm text-center text-sm text-text-secondary">{message}</p>
    </div>
  );
}
