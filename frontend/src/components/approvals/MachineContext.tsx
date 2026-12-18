import { useCallback, useEffect, useState } from 'react';
import type { NotifyItem } from '../../../../shared/types/notify';
import { cn } from '../../utils/cn';
import { Bone, Skeleton, SkeletonSwap, LoadingStatus } from '../ui/Skeleton';
import { FittedImage } from '../autopilot/AutopilotDocument';
import { RemoteFileCard } from '../autopilot/FileCard';
import type { FileBytesSource } from '../autopilot/useFileSave';
import { PdfDocument } from '../autopilot/PdfDocument';
import { FIND_FRAME_ATTRIBUTE } from '../find/surfaceFind';
import { SUMMARY_FRAME_SANDBOX, withSummaryPolicy } from '../../../../shared/utils/summaryPolicy';
import { machineDocFailure, machineFileLinks, readMachineDoc, readMachineFileBytes, type MachineDoc } from './machineDoc';
import type { PageImageSource } from '../../../../shared/types/approvalPage';
import { ApprovalPageFrame, type ApprovalPageFrameProps } from './ApprovalPageFrame';
import { openImageViewer } from './imageViewer/imageViewerStore';

/**
 * What a linked document from another machine shows: opening, its page, image, PDF or text, a card for
 * any other file, or one line saying why not, with Retry when the machine didn't answer.
 * `path` names the file's type and the name it is saved under; `readBytes` reads it for Download and Share.
 */
/** A linked file shown as one of an approval's tabs (D-680): its page runs walled off, and its images open Pane's viewer. */
export interface ApprovalPageContext {
  item: ApprovalPageFrameProps['item'];
  tabKey: string;
  tabLabel: string;
  source: PageImageSource;
}

export function MachineDocView({ doc, label, machine, onRetry, path, readBytes, page }: { doc: MachineDoc | null; label: string; machine: string; onRetry?: () => void; path?: string; readBytes?: FileBytesSource; page?: ApprovalPageContext }) {
  const failure = doc && machineDocFailure(doc, label, machine);
  if (doc && failure) {
    return (
      <div className="m-auto max-w-sm text-center text-[13px] text-text-secondary" role="status" data-testid="approvals-doc-failed">
        <p>{failure}</p>
        {doc.kind === 'unreachable' && onRetry && (
          <button type="button" onClick={onRetry} className="mt-2 font-medium text-interactive hover:underline" data-testid="approvals-doc-retry">Retry</button>
        )}
      </div>
    );
  }
  const skeleton = (
    <>
      <LoadingStatus label={`Opening ${label}`} />
      {/* The document's text, as the pre below lays it out. */}
      <Skeleton className="min-h-0 flex-1 px-5 py-4">
        {['w-1/3', '', 'w-full', 'w-11/12', 'w-4/5', '', 'w-full', 'w-2/3', 'w-5/6', 'w-1/2'].map((width, index) => (
          <div key={index} className="flex h-5 items-center">{width && <Bone className={`h-2.5 ${width}`} />}</div>
        ))}
      </Skeleton>
    </>
  );
  // A PDF draws here from its bytes; one too big to send, and any other file, is a card, never text.
  if (doc?.kind === 'pdf' && doc.data !== undefined) return <PdfDocument data={doc.data} label={label} path={path} size={doc.size} machine={machine} />;
  if (doc?.kind === 'pdf' || doc?.kind === 'file') return <RemoteFileCard label={label} path={path ?? (doc.kind === 'pdf' ? `${label}.pdf` : undefined)} size={doc.size} machine={machine} read={readBytes} />;
  return (
    <SkeletonSwap loading={!doc} skeleton={skeleton}>
      {doc?.kind === 'html'
        // An approval's page runs walled off (D-680). Any other page, sent as text, is framed as before:
        // no scripts, no forms, no navigation, nothing fetched; same-origin only so Pane's ⌘F can read it.
        ? page
          ? <ApprovalPageFrame item={page.item} html={doc.html} title={label} tabKey={page.tabKey} tabLabel={page.tabLabel} source={page.source} testId="approvals-machine-page" />
          : <iframe title={label} srcDoc={withSummaryPolicy(doc.html)} sandbox={SUMMARY_FRAME_SANDBOX} {...{ [FIND_FRAME_ATTRIBUTE]: '' }} className="min-h-0 w-full flex-1 border-0" data-testid="approvals-machine-page" />
        : doc?.kind === 'image'
          ? <FittedImage src={doc.dataUrl} label={label} onOpen={page ? (src) => openImageViewer({ itemId: page.item.id, tabKey: page.tabKey, src }) : undefined} />
          : doc && <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-5 py-4 font-mono text-[12.5px] leading-relaxed text-text-primary" data-testid="approvals-machine-text">
          {doc.kind === 'text' ? doc.text : ''}
        </pre>}
    </SkeletonSwap>
  );
}

/** One linked document, read from the item's machine. A failure is one line, and nothing keeps spinning. */
export function MachineDocument({ item, path, label, machine, page }: { item: Pick<NotifyItem, 'machineId'> & Partial<Pick<NotifyItem, 'id'>>; path: string; label: string; machine: string; page?: ApprovalPageContext }) {
  const [doc, setDoc] = useState<MachineDoc | null>(null);
  const [attempt, setAttempt] = useState(0);
  // What is read: this approval's file on its machine. A new snapshot of the same item isn't a new
  // document, but another approval (or machine) at the same path is: the old read is dropped and
  // the file read again for it.
  const itemId = item.id;
  const machineId = item.machineId;
  useEffect(() => {
    let live = true;
    setDoc(null);
    void readMachineDoc({ id: itemId, machineId }, path).then((result) => { if (live) setDoc(result); });
    return () => { live = false; };
  }, [itemId, machineId, path, attempt]);
  const retry = () => {
    setDoc(null);
    // Reconnect now rather than at the machine's next scheduled retry, then read again.
    const machineId = item.machineId ?? 'local';
    const reconnect = machineId === 'local' ? Promise.resolve() : window.electronAPI.machines.retry(machineId).catch(() => undefined);
    void reconnect.then(() => setAttempt((current) => current + 1));
  };
  const readBytes = useCallback(() => readMachineFileBytes({ machineId }, path), [machineId, path]);
  return <MachineDocView doc={doc} label={label} machine={machine} onRetry={retry} path={path} readBytes={readBytes} page={page} />;
}

/**
 * Beside another machine's item (J21): its linked documents, read from that machine. This
 * computer's terminals never mount for it. The header above names the Session and opens it there.
 */
export function MachineContext({ item, machine, connectedName }: { item: NotifyItem; machine: string; connectedName: string }) {
  const docs = machineFileLinks(item);
  const [shown, setShown] = useState(0);
  const doc = docs[Math.min(shown, docs.length - 1)];
  if (!doc) {
    return (
      <div className="m-auto max-w-sm text-center text-[13px] text-text-secondary" data-testid="approvals-elsewhere">
        <p>{connectedName} runs on {machine}.</p>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="approvals-elsewhere">
      {docs.length > 1 && (
        <div role="tablist" aria-label="Documents" className="scrollbar-thin flex h-9 shrink-0 items-end gap-1 overflow-x-auto border-b border-border-primary px-3">
          {docs.map((candidate, index) => (
            <button key={candidate.path} type="button" role="tab" aria-selected={candidate.path === doc.path} onClick={() => setShown(index)}
              className={cn('inline-flex h-9 shrink-0 items-center border-b-2 px-2.5 text-[13px]', candidate.path === doc.path ? 'border-text-primary font-medium text-text-primary' : 'border-transparent text-text-secondary hover:text-text-primary')}>
              <span className="max-w-[180px] truncate">{candidate.label}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <MachineDocument key={doc.path} item={item} path={doc.path} label={doc.label} machine={machine} />
      </div>
    </div>
  );
}
