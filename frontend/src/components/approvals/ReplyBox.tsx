import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { isImeComposing } from '../../utils/ime';
import { FileText, LoaderCircle, Plus, X } from 'lucide-react';
import { boxText, type ReplyBoxName } from '../../../../shared/approvalReply';
import { addBoxWords, approvalDraft, setBoxText, useApprovalDrafts } from '../../stores/approvalDrafts';
import { registerControllerTarget } from '../../controller/controllerTargets';
import { describeUpload } from '../../utils/hostUpload';
import { bulletKey, typeBulletEdit } from '../chatTab/composerBullets';
import { ChatDictationNote, ChatDictationPreview, DictationControls, DictationRecording, dictationPlaceholder, hasDictationWords, usePanelDictation } from '../dictation/DictationMic';
import { ComposerTooltip } from '../agentChat/ComposerTooltip';
import { ImagePreview } from '../agentChat/ComposerAttachments';
import { APPROVAL_COLUMN } from './approvalDom';
import type { ReplyAttachments } from './replyAttachments';
import { replyBoxId } from './useApprovalReply';
import '../agentChat/agentChat.css';
import '../chatTab/chatTab.css';
import './replyBox.css';

export interface ReplyBoxProps {
  /** The card's draft (`ApprovalReply.card`) and which of its boxes this is. */
  card: string;
  box: ReplyBoxName;
  label: string;
  placeholder: string;
  /** The card's Send. It waits for a dictation itself, and is called again once the words are in. */
  onSend: () => void;
  /** Send has something to send (`ApprovalReply.canSend`), and nothing stops it. */
  canSend: boolean;
  /** Beside "Send" on the button: its key, or what it waits for. */
  sendTip?: ReactNode;
  /** Enter and ⌘↩ send and Shift+Enter starts a line, as on a pop-up card; otherwise Enter starts a line. */
  enterSends?: boolean;
  /** The box comments: its button says so, Enter sends, and ⌘↩ is left to the card's Submit. */
  comments?: boolean;
  /** Unused, the box is drawn as its placeholder alone, and opens when it takes focus (approvalTalk.css). */
  rests?: boolean;
  boxRef?: RefObject<HTMLTextAreaElement | null>;
  /** The floating card's window can't take keys until asked; runs before the box focuses. */
  onFieldFocusRequest?: () => Promise<void>;
  /** Files with the reply, by +, drop or paste; `canAttach` draws the +. */
  attach?: ReplyAttachments;
  canAttach?: boolean;
  /**
   * The box is the note of a Close: tinted, its send button names what it does ("Close", "Close
   * with note") and `onCancel`'s Cancel sits beside it.
   */
  closing?: boolean;
  onCancel?: () => void;
  testId?: string;
  fieldTestId?: string;
  sendTestId?: string;
}

/** The box grows with what's typed up to 40% of the column (at least 192px), then scrolls. This is its only limit (replyBox.css). */
function useGrowingBox(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const column = box.closest(APPROVAL_COLUMN);
    const limit = Math.max(192, (column?.clientHeight ?? 480) * 0.4);
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, limit)}px`;
  }, [ref, value]);
}

/** Word, Excel and others copy text with a picture of it: the text is what was meant. A copied file comes with its name as text. */
function pastesText(clipboard: DataTransfer, files: File[]): boolean {
  if (!files.every((file) => file.type.startsWith('image/'))) return false;
  const text = clipboard.getData('text/plain').trim();
  return text !== '' && !text.split(/\r?\n/u).every((line) => files.some((file) => line.endsWith(file.name)));
}

/**
 * Every box an approval is answered in, on the computer and in the browser: the reply box, and the
 * one a picked option opens for the person's words. One line that grows: files, the words, its own
 * mic, then Send. The words live in the card's draft, so leaving the card keeps them.
 */
export function ReplyBox({ card, box, label, placeholder, onSend, canSend, sendTip, enterSends = false, comments = false, rests = false, boxRef, onFieldFocusRequest, attach, canAttach = false, closing = false, onCancel, testId, fieldTestId, sendTestId }: ReplyBoxProps) {
  const text = useApprovalDrafts((state) => boxText(state.drafts[card] ?? approvalDraft(card), box));
  const own = useRef<HTMLTextAreaElement>(null);
  const field = boxRef ?? own;
  const root = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  useGrowingBox(field, text);
  const id = replyBoxId(card, box);
  const dictation = usePanelDictation(id, false);
  const recording = dictation.phase !== 'idle';
  const heard = hasDictationWords(dictation);

  const resting = rests && !text && !recording && !dictation.sending && !attach?.attachments.length && !attach?.problems.length;

  const latestSend = useRef(onSend);
  useEffect(() => { latestSend.current = onSend; });
  useEffect(() => {
    if (!root.current) return;
    return registerControllerTarget(root.current, {
      panelId: id,
      kind: 'reply',
      insertText: (words) => addBoxWords(card, box, words),
      send: () => latestSend.current(),
      sendsOnStop: () => true,
      jumpToBottom: () => undefined,
    });
  }, [id, card, box]);

  const focusField = () => {
    if (onFieldFocusRequest) void onFieldFocusRequest().finally(() => field.current?.focus());
    else field.current?.focus();
  };

  const send = () => {
    if (canSend) onSend();
  };

  return (
    // The chat's palette and composer styles (agentChat.css, chatTab.css) apply inside `agent-chat chat-tab`.
    <div ref={root} className="agent-chat chat-tab reply-box" data-box={box === 'reply' ? 'reply' : 'option'} data-closing={closing || undefined} data-resting={resting || undefined} data-testid={testId}>
      {(attach?.problems.length ?? 0) > 0 && (
        <div role="alert" className="chat-alert chat-attach-alert !mx-0 !mt-0 flex items-start gap-2" data-testid="approval-attach-problems">
          <ul className="min-w-0 flex-1">{attach?.problems.map((problem, at) => <li key={at}>{problem}</li>)}</ul>
          <button type="button" className="chat-icon" aria-label="Dismiss" title="Dismiss" onClick={attach?.dismissProblems}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}
      <ChatDictationNote dictation={dictation} />
      <div className="chat-composer" data-pane-part="approval-composer">
        {(attach?.attachments.length ?? 0) > 0 && (
          <div className="chat-shelf" data-testid="approval-attachments">
            {attach?.attachments.map((attachment) => {
              const copying = !attachment.path;
              const image = attachment.file.type.startsWith('image/');
              return (
                <span key={attachment.id} className="chat-attachment" data-kind={image ? 'image' : 'file'} aria-busy={copying} data-testid="approval-attachment">
                  {image ? <ImagePreview file={attachment.file} /> : <span className="chat-attachment-icon" aria-hidden>{copying ? <LoaderCircle className="chat-spin" /> : <FileText />}</span>}
                  <ComposerTooltip content={attachment.path ?? attachment.name}>
                    <span className="chat-attachment-name">{attachment.name}</span>
                  </ComposerTooltip>
                  {copying && (
                    <span className="chat-attachment-status" title={attachment.progress ? `Copying ${describeUpload(attachment.progress)}` : 'Copying'}>
                      {attachment.progress ? describeUpload(attachment.progress, { short: true }) : '0%'}
                    </span>
                  )}
                  <ComposerTooltip content={`Remove ${attachment.name}`}>
                    <button type="button" aria-label={`Remove ${attachment.name}`} onClick={() => attach.remove(attachment.id)}><X size={14} aria-hidden /></button>
                  </ComposerTooltip>
                </span>
              );
            })}
          </div>
        )}
        <div className="reply-box-row">
          {recording ? <DictationRecording dictation={dictation} /> : canAttach && attach && (
            <>
              <ComposerTooltip content="Attach photos or files">
                <button type="button" className="chat-icon chat-plus" aria-label="Attach files" onClick={() => picker.current?.click()} data-testid="approval-attach">
                  <Plus size={18} aria-hidden />
                </button>
              </ComposerTooltip>
              <input ref={picker} type="file" multiple hidden tabIndex={-1} aria-hidden onChange={(event) => {
                attach.add([...event.currentTarget.files ?? []]);
                event.currentTarget.value = '';
              }} />
            </>
          )}
          <div className="chat-input-box" data-dictating={heard || undefined}>
            <textarea
              ref={field}
              value={text}
              onChange={(event) => setBoxText(card, box, event.target.value)}
              readOnly={recording}
              rows={1}
              aria-label={label}
              placeholder={dictationPlaceholder(dictation.phase) ?? placeholder}
              className="chat-input"
              data-testid={fieldTestId}
              onMouseDown={(event) => {
                if (!onFieldFocusRequest || document.activeElement === field.current) return;
                // The floating card can't take keys yet: ask for focus first, then focus the box.
                event.preventDefault();
                focusField();
              }}
              onPaste={(event) => {
                const files = [...event.clipboardData.files];
                if (files.length === 0 || !attach || pastesText(event.clipboardData, files)) return;
                event.preventDefault();
                attach.add(files);
              }}
              onKeyDown={(event) => {
                // Keys that pick an IME candidate are the input method's.
                if (isImeComposing(event) || event.altKey) return;
                // On a pop-up card ⌘↩ (Ctrl+↩) sends too, as its hint says (D-653).
                const sendKey = event.key === 'Enter' && !event.shiftKey && (enterSends || (comments && !event.metaKey && !event.ctrlKey));
                if (!sendKey && (event.metaKey || event.ctrlKey)) return;
                if (sendKey) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (!event.repeat) send();
                  return;
                }
                // Bullet lists, as in the chat (#1786): Enter continues one and Tab indents it; off a bullet both keep their meaning.
                const input = event.currentTarget;
                const bullet = bulletKey(input.value, input.selectionStart, input.selectionEnd, event.key, event.shiftKey);
                if (!bullet) return;
                event.preventDefault();
                event.stopPropagation();
                typeBulletEdit(input, bullet);
              }}
            />
            {heard && <ChatDictationPreview draft={text} dictation={dictation} />}
          </div>
          <DictationControls dictation={dictation} sendsOnStop={false} />
          {closing ? (
            <>
              <button type="button" onClick={onCancel} className="reply-box-cancel" data-testid="approval-close-cancel">Cancel</button>
              <button type="button" disabled={!canSend} aria-busy={dictation.sending || undefined} onClick={send} className="reply-box-close" data-testid={sendTestId}>
                {text.trim() ? 'Close with note' : 'Close'}
              </button>
            </>
          ) : (
            <ComposerTooltip content={sendTip ?? 'Send'} side="top">
              <button type="button" disabled={!canSend} aria-busy={dictation.sending || undefined} onClick={send} className={comments ? 'reply-box-comment' : 'chat-send'} data-testid={sendTestId}>{comments ? 'Comment' : 'Send'}</button>
            </ComposerTooltip>
          )}
        </div>
      </div>
    </div>
  );
}
