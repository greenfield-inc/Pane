import type { ReactNode } from 'react';
import { Pencil, X, Zap } from 'lucide-react';
import type { ChatTabQueuedPrompt } from '../../../../shared/types/chatTab';
import { isQueuedEventsNotice, newsText } from '../../../../shared/paneNotice';
import { sendNowEffect } from './chatKeys';

/** The host keeps this many characters of a queued message as its preview; a longer one shows an ellipsis and has no Edit. */
const PREVIEW_LIMIT = 500;

export interface ChatQueueProps {
  queue: readonly ChatTabQueuedPrompt[];
  /** A turn is running, so Send now is offered. */
  working: boolean;
  /** Send now delivers into the running turn instead of stopping it. */
  steers?: boolean;
  disabled: boolean;
  /** The agent's name, for Pane's own notice to it. */
  agent?: string;
  /** Shown instead of the text, such as Pane's own lines; such a line is not editable. */
  label?: (text: string) => ReactNode | undefined;
  onRemove: (operationId: string) => void;
  onSendNow: (operationId: string) => void;
  /** Takes the message off the queue and puts its words in the message box. */
  onEdit: (operationId: string, text: string) => void;
}

/**
 * Messages waiting for the agent, in the order they will be sent (D-211): each can be
 * taken back to edit, removed, or sent now (see sendNowEffect). One with images has no
 * Edit: the box can't get those back.
 */
export function ChatQueue({ queue, working, steers, disabled, agent = 'the agent', label, onRemove, onSendNow, onEdit }: ChatQueueProps) {
  if (!queue.length) return null;
  return <ol className="chat-queue" aria-label="Queued messages">
    {queue.map((item, index) => {
      const shown = isQueuedEventsNotice(item) ? `Pane ${newsText(agent)}` : label?.(item.text);
      const cut = item.text.length >= PREVIEW_LIMIT;
      const editable = shown === undefined && !cut && !item.imageCount;
      const order = index === 0 ? 'Sends next' : 'Queued';
      return <li key={item.operationId}>
        <span className="chat-queue-text">{shown ?? (item.text ? `${item.text}${cut ? '…' : ''}` : 'Image')}</span>
        {!!item.imageCount && shown === undefined && !!item.text && <span className="chat-queue-label">+{item.imageCount} image{item.imageCount === 1 ? '' : 's'}</span>}
        <span className="chat-queue-label">{order}</span>
        {working && <button type="button" className="chat-queue-now" disabled={disabled} aria-label="Send now"
          title={`Send now: ${sendNowEffect(steers)}`} onClick={() => onSendNow(item.operationId)}>
          <Zap className="h-3.5 w-3.5" aria-hidden /><span className="chat-queue-now-label">Send now</span>
        </button>}
        {editable && <button type="button" className="chat-icon" aria-label="Edit queued message" title="Edit" disabled={disabled}
          onClick={() => onEdit(item.operationId, item.text)}><Pencil className="h-3.5 w-3.5" /></button>}
        <button type="button" className="chat-icon" aria-label="Remove from queue" title="Remove from queue" disabled={disabled} onClick={() => onRemove(item.operationId)}><X className="h-3.5 w-3.5" /></button>
      </li>;
    })}
  </ol>;
}
