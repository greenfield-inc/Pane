import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { FileText, LoaderCircle, Plus, X } from 'lucide-react';
import { bulletKey, typeBulletEdit } from '../chatTab/composerBullets';
import { describeUpload } from '../../utils/hostUpload';
import type { ReplyAttachments } from './replyAttachments';
import { APPROVAL_COLUMN, APPROVAL_REPLY_BOX_ID } from './approvalDom';
import '../agentChat/agentChat.css';
import '../chatTab/chatTab.css';
import { isImeComposing } from '../../utils/ime';

/**
 * An approval's reply box (T-152): the chat composer's own look and keys, so replying to a card
 * feels like writing to the agent. The text grows with what's typed, bullet lists continue on
 * Enter and indent on Tab (composerBullets), and files attach by +, drop or paste, as in a chat.
 */
export interface ApprovalReplyComposerProps {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onText: (text: string) => void;
  placeholder: string;
  attach: ReplyAttachments;
  /** Whether files can go with this reply at all; without it there is no + (drop and paste say why). */
  canAttach: boolean;
  /** The Send button, at the composer's end where the chat has its own. */
  send: ReactNode;
}

/** The box grows with what's typed up to 40% of the column (at least 192px), as the chat's does, then scrolls. */
function useGrowingBox(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const column = box.closest(APPROVAL_COLUMN);
    const limit = Math.max(192, (column?.clientHeight ?? 480) * 0.4);
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, limit)}px`;
    box.style.overflowY = box.scrollHeight > limit ? 'auto' : 'hidden';
  }, [ref, value]);
}

export function ApprovalReplyComposer({ boxRef, text, onText, placeholder, attach, canAttach, send }: ApprovalReplyComposerProps) {
  useGrowingBox(boxRef, text);
  const picker = useRef<HTMLInputElement>(null);
  return (
    // The chat's palette and composer styles (agentChat.css, chatTab.css) apply inside `agent-chat chat-tab`.
    <div className="agent-chat chat-tab" style={{ background: 'transparent' }} data-testid="approval-composer">
      {attach.problems.length > 0 && (
        <div role="alert" className="chat-alert chat-attach-alert !mx-0 !mt-0 flex items-start gap-2" data-testid="approval-attach-problems">
          <ul className="min-w-0 flex-1">{attach.problems.map((problem, at) => <li key={at}>{problem}</li>)}</ul>
          <button type="button" className="chat-icon" aria-label="Dismiss" title="Dismiss" onClick={attach.dismissProblems}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}
      <div className="chat-composer" data-pane-part="approval-composer">
        {attach.attachments.length > 0 && (
          <div className="flex flex-wrap gap-2" data-testid="approval-attachments">
            {attach.attachments.map((attachment) => {
              const copying = !attachment.path;
              return (
                <span key={attachment.id} className="chat-attachment" data-kind="file" aria-busy={copying} data-testid="approval-attachment">
                  <span className="chat-attachment-icon" aria-hidden>{copying ? <LoaderCircle className="chat-spin" /> : <FileText />}</span>
                  <span className="chat-attachment-name" title={attachment.path ?? attachment.name}>{attachment.name}</span>
                  {copying && (
                    <span className="chat-attachment-status" title={attachment.progress ? `Copying ${describeUpload(attachment.progress)}` : 'Copying'}>
                      {attachment.progress ? describeUpload(attachment.progress, { short: true }) : '0%'}
                    </span>
                  )}
                  <button type="button" aria-label={`Remove ${attachment.name}`} title="Remove attachment" onClick={() => attach.remove(attachment.id)}><X className="h-3 w-3" /></button>
                </span>
              );
            })}
          </div>
        )}
        <div className="chat-input-box">
          <textarea
            ref={boxRef}
            value={text}
            onChange={(event) => onText(event.target.value)}
            rows={1}
            aria-label="Reply"
            placeholder={placeholder}
            className="chat-input"
            data-testid={APPROVAL_REPLY_BOX_ID}
            onPaste={(event) => {
              const files = [...event.clipboardData.files];
              if (files.length === 0) return;
              event.preventDefault();
              attach.add(files);
            }}
            onKeyDown={(event) => {
              // Keys that pick an IME candidate are the input method's.
              if (isImeComposing(event) || event.altKey || event.metaKey || event.ctrlKey) return;
              // Bullet lists, as in the chat (#1786): Enter continues one and Tab indents it; off a bullet both keep their meaning.
              const box = event.currentTarget;
              const bullet = bulletKey(box.value, box.selectionStart, box.selectionEnd, event.key, event.shiftKey);
              if (!bullet) return;
              event.preventDefault();
              event.stopPropagation();
              typeBulletEdit(box, bullet);
            }}
          />
        </div>
        <div className="chat-composer-actions" data-layout="desktop">
          {canAttach && (
            <>
              <button type="button" className="chat-icon" aria-label="Attach files" title="Attach photos or files" onClick={() => picker.current?.click()} data-testid="approval-attach">
                <Plus className="h-4 w-4" />
              </button>
              <input ref={picker} type="file" multiple hidden tabIndex={-1} aria-hidden onChange={(event) => {
                attach.add([...event.currentTarget.files ?? []]);
                event.currentTarget.value = '';
              }} />
            </>
          )}
          <div className="chat-composer-end">{send}</div>
        </div>
      </div>
    </div>
  );
}
