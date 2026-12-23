import { createContext, useContext, useEffect, useState, type RefObject } from 'react';
import { AttachmentPrimitive, ComposerPrimitive, useAuiState } from '@assistant-ui/react';
import { FileText, Image as ImageIcon, LoaderCircle, X } from 'lucide-react';
import type { UploadProgress } from '../../../../shared/chunkedUpload';
import type { AgentChatSend } from '../../../../shared/types/agentChat';
import { describeUpload } from '../../utils/hostUpload';
import { ComposerTooltip } from './ComposerTooltip';

/** A small preview of an attached image, read from the dropped or pasted file itself (the approval reply box shows the same). */
export function ImagePreview({ file }: { file?: File }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url ? <img className="chat-attachment-preview" src={url} alt="" /> : <span className="chat-attachment-icon" aria-hidden><ImageIcon /></span>;
}

function ComposerImagePreview() {
  return <ImagePreview file={useAuiState(state => state.attachment.file)} />;
}

/** How each file's copy to the chat's machine is going, by attachment id. */
const CopyProgressContext = createContext<ReadonlyMap<string, UploadProgress> | undefined>(undefined);

/** An attached image or file before sending; a file shows its copy's progress until it is on the chat's machine. */
function Attachment() {
  const kind = useAuiState(state => state.attachment.type);
  const id = useAuiState(state => state.attachment.id);
  const name = useAuiState(state => state.attachment.name);
  const copying = useAuiState(state => state.attachment.status.type === 'running');
  const progress = useContext(CopyProgressContext)?.get(id);
  return <AttachmentPrimitive.Root className="chat-attachment" data-kind={kind} aria-busy={copying}>
    {kind === 'image' ? <ComposerImagePreview /> : <span className="chat-attachment-icon" aria-hidden>{copying ? <LoaderCircle className="chat-spin" /> : <FileText />}</span>}
    <ComposerTooltip content={name}><span className="chat-attachment-name">{name}</span></ComposerTooltip>
    {copying && <span className="chat-attachment-status" title={progress ? `Copying ${describeUpload(progress)}` : 'Copying'}>{progress ? describeUpload(progress, { short: true }) : '0%'}</span>}
    <ComposerTooltip content={`Remove ${name}`}>
      <AttachmentPrimitive.Remove aria-label="Remove attachment"><X size={14} aria-hidden /></AttachmentPrimitive.Remove>
    </ComposerTooltip>
  </AttachmentPrimitive.Root>;
}

export function ComposerAttachments({ picker, copies, pending }: {
  picker?: RefObject<HTMLButtonElement | null>;
  copies?: ReadonlyMap<string, UploadProgress>;
  pending?: AgentChatSend;
}) {
  return <>
    {/* Closing the menu unmounts its children. The picker must outlive it to receive the file. */}
    {picker && <ComposerPrimitive.AddAttachment hidden ref={picker} />}
    <div className="chat-shelf">
      {pending?.images?.map((image, position) => <span key={`${pending.operationId}:${position}`} className="chat-attachment">
        <img alt="Attachment awaiting delivery confirmation" src={`data:${image.mimeType};base64,${image.data}`} />
      </span>)}
      <CopyProgressContext.Provider value={copies}>
        <ComposerPrimitive.Attachments components={{ Attachment }} />
      </CopyProgressContext.Provider>
    </div>
  </>;
}

export function AttachmentAlert({ problems, dismiss }: { problems: string[]; dismiss: () => void }) {
  if (!problems.length) return null;
  return <div role="alert" className="chat-alert chat-attach-alert">
    <div>{problems.join('\n')}</div>
    <button type="button" className="chat-icon" aria-label="Dismiss" onClick={dismiss}><X size={14} aria-hidden /></button>
  </div>;
}
