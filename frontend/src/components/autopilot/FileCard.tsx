import { useCallback, type ReactNode } from 'react';
import { Download, ExternalLink, File as FileIcon, FileArchive, FileSpreadsheet, FileText, Share2, type LucideIcon } from 'lucide-react';
import { documentFileSize, documentFileType } from '../../../../shared/utils/documentFile';
import { cn } from '../../utils/cn';
import { fitsToSend, savedFileName, tooBigToSendLine } from './documentFiles';
import { useFileSave, type FileBytesSource, type FileSave } from './useFileSave';
import { reportActionFailure } from '../../stores/errorStore';

function iconFor(words: string): LucideIcon {
  if (/archive|disk image/iu.test(words)) return FileArchive;
  if (/spreadsheet/iu.test(words)) return FileSpreadsheet;
  if (/document|book|presentation/iu.test(words)) return FileText;
  return FileIcon;
}

/**
 * A file Pane doesn't show itself (an archive, a Word document, a PDF that can't be drawn here):
 * its icon, the link's label, "Zip archive · 3 MB", an optional line saying what happened and the
 * next step, then the actions the surface passes in. Never the file's bytes as text.
 */
export function FileCard({ label, path, size, line, children }: {
  label: string;
  /** The file's path on its machine: its extension names the type. The label stands in when there is none. */
  path?: string;
  size?: number;
  line?: string | null;
  /** The actions: {@link FileCardButton}s. */
  children?: ReactNode;
}) {
  const { words } = documentFileType(path ?? label);
  const Icon = iconFor(words);
  const details = size === undefined ? words : `${words} · ${documentFileSize(size)}`;
  return (
    <div className="m-auto w-full max-w-sm p-4" data-testid="file-card">
      <div className="rounded-xl border border-border-secondary bg-surface-secondary p-4">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-tertiary text-text-secondary">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-medium text-text-primary" title={label}>{label}</p>
            <p className="truncate text-[12.5px] text-text-tertiary" data-testid="file-card-details">{details}</p>
          </div>
        </div>
        {line && <p className="mt-3 text-[13px] leading-snug text-text-secondary [overflow-wrap:anywhere]" role="status" data-testid="file-card-line">{line}</p>}
        {children && <div className="mt-3 flex flex-wrap gap-2">{children}</div>}
      </div>
    </div>
  );
}

/** One action on a file card: 44 px tall, so it is a fair target on a phone too. */
function FileCardButton({ icon: Icon, onClick, disabled, testId, children }: { icon: LucideIcon; onClick: () => void; disabled?: boolean; testId: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-secondary bg-surface-primary px-3 text-[13.5px] font-medium text-text-primary outline-none',
        'hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-interactive disabled:opacity-50',
      )}
      data-testid={testId}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />{children}
    </button>
  );
}

/** "Open with the system app": a file on this computer, in whatever app the system opens it with. */
export function OpenWithSystemButton({ path }: { path: string }) {
  return (
    // oxlint-disable-next-line pane/no-file-url-open-external -- known dead end: main refuses file: URLs and has no IPC yet that opens a file with its own app; the refusal now shows
    <FileCardButton icon={ExternalLink} onClick={() => void reportActionFailure('Could not open the file', window.electronAPI.openExternal(`file://${path}`))} testId="file-card-open">
      Open with the system app
    </FileCardButton>
  );
}

/** The Download and Share buttons of a file card. */
function FileSaveButtons({ save }: { save: FileSave }) {
  return (
    <>
      <FileCardButton icon={Download} onClick={save.download} disabled={save.busy} testId="file-card-download">Download</FileCardButton>
      {save.canShare && <FileCardButton icon={Share2} onClick={save.share} disabled={save.busy} testId="file-card-share">Share</FileCardButton>}
    </>
  );
}

/**
 * The card for a file on another computer, on a screen that can't open it there (the phone web
 * app, another machine's desktop): Download and Share read its bytes when tapped. A file over the
 * limit offers neither and says where to open it.
 */
export function RemoteFileCard({ label, path, size, machine, read, line }: {
  label: string;
  path?: string;
  size?: number;
  machine: string;
  /** Reads the file's bytes; absent where the surface has no way to. */
  read?: FileBytesSource;
  /** A line of the surface's own (a PDF that couldn't be drawn), shown until a read says something. */
  line?: string;
}) {
  const name = savedFileName(path, label);
  const { mime } = documentFileType(path ?? label);
  const noRead = useCallback<FileBytesSource>(() => Promise.reject(new Error('This screen has no way to read the file.')), []);
  const save = useFileSave({ name, mime, machine, read: read ?? noRead });
  const fits = size === undefined || fitsToSend(size);
  if (!fits) return <FileCard label={label} path={path} size={size} line={tooBigToSendLine(name, machine, size)} />;
  return (
    <FileCard label={label} path={path} size={size} line={save.line ?? line}>
      {read && <FileSaveButtons save={save} />}
    </FileCard>
  );
}
