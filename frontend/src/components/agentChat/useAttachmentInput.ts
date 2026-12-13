import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import type { ThreadComposerRuntime } from '@assistant-ui/react';
import { dragHasFiles } from '../chatTab/chatAttachments';
import { isImeComposing } from '../../utils/ime';

/** The most text one paste puts in the composer, in UTF-16 units (about 1 MiB). */
const PASTE_LIMIT = 1024 * 1024;

export function handleUploadShortcut(event: KeyboardEvent<HTMLTextAreaElement>, open?: () => void) {
  if (!open || isImeComposing(event) || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'u') return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) open();
}

/** Paste, drop and the file picker all pass through the conversation's attachment adapter. */
export function useAttachmentInput(composer: ThreadComposerRuntime, available: boolean, disabled: boolean, agentName: string) {
  const [problems, setProblems] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const picker = useRef<HTMLButtonElement>(null);

  // Every refusal is shown (assistant-ui's own paste and picker swallow them), and a file
  // that failed while copying leaves no chip behind.
  useEffect(() => composer.unstable_on('attachmentAddError', event => {
    setProblems(problems => [...problems, event.message]);
    // From the end, so removing one leaves the indexes still to check unchanged.
    for (let index = composer.getState().attachments.length - 1; index >= 0; index -= 1) {
      if (composer.getState().attachments[index]?.status.type === 'incomplete') void composer.getAttachmentByIndex(index).remove().catch(() => undefined);
    }
  }), [composer]);

  const attachFiles = (files: File[]) => {
    if (!files.length) return;
    setProblems([]);
    if (!available || disabled) {
      setProblems([disabled ? 'This chat can’t accept attachments right now.' : `Nothing was attached: ${agentName} can't take files or images in this chat.`]);
      return;
    }
    // Each file is checked and attached on its own; a refusal arrives as attachmentAddError.
    for (const file of files) void composer.addAttachment(file).catch(() => undefined);
  };
  const dragProps = {
    onDragEnter: (event: DragEvent) => {
      if (!available || disabled || !dragHasFiles(event.dataTransfer.types)) return;
      dragDepth.current += 1;
      setDragging(true);
    },
    onDragOver: (event: DragEvent) => {
      // Always allow the drop: some platforms hide the drag's types until it lands.
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      attachFiles([...event.dataTransfer.files]);
    },
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (!files.length) {
      // The composer lays out its whole text on every render: megabytes of it stall the window (D-7).
      if (event.clipboardData.getData('text/plain').length <= PASTE_LIMIT) return;
      event.preventDefault();
      setProblems([`Nothing was pasted: the text is larger than 1 MiB, too large to paste into a message. Save it as a file, then attach the file or ask ${agentName} to read it.`]);
      return;
    }
    event.preventDefault();
    attachFiles(files);
  };

  const open = available && !disabled ? () => { setProblems([]); picker.current?.click(); } : undefined;
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => handleUploadShortcut(event, open);
  return { dragProps, dragging, onPaste, onKeyDown, picker: open && picker, open, problems, dismiss: () => setProblems([]) };
}
