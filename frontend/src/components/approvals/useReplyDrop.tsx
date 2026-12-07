import { useRef, useState, type DragEvent } from 'react';
import { Paperclip } from 'lucide-react';
import { dragHasFiles } from '../chatTab/chatAttachments';
import type { ReplyAttachments } from './replyAttachments';

/** Dropping files anywhere on the Decide tab attaches them, with the chat's "Drop to attach" over it. */
export function useReplyDrop(attach: ReplyAttachments, canAttach: boolean) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const dropProps = {
    onDragEnter: (event: DragEvent) => {
      if (!dragHasFiles(event.dataTransfer.types)) return;
      depth.current += 1;
      setDragging(true);
    },
    onDragOver: (event: DragEvent) => {
      if (!dragHasFiles(event.dataTransfer.types)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: () => {
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!dragHasFiles(event.dataTransfer.types)) return;
      event.preventDefault();
      depth.current = 0;
      setDragging(false);
      attach.add([...event.dataTransfer.files]);
    },
  };
  const overlay = dragging ? (
    <div className="agent-chat chat-tab pointer-events-none absolute inset-0 z-30" style={{ background: 'transparent' }} aria-hidden>
      <div className="chat-drop">
        <div className="chat-drop-card">
          <Paperclip className="chat-drop-icon" />
          <p className="chat-drop-title">Drop to attach</p>
          <p className="chat-drop-detail">{canAttach ? 'Files are copied to the asking Pane, and their paths go with your reply.' : 'This approval can’t take files here: drop to see why.'}</p>
        </div>
      </div>
    </div>
  ) : null;
  return { dragging, dropProps, overlay };
}
