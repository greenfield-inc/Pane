import { handOverChatDraft } from '../../utils/chatDraftHandover';
import { useErrorStore } from '../../stores/errorStore';

/**
 * How long a new Session's chat has to take its first message: the create, a switch to the
 * machine that runs it (which waits up to a minute for that machine's lists), and the chat's
 * first paint. Copying the files starts after that and has no deadline; each chip shows it.
 */
const FIRST_MESSAGE_TAKE_MS = 120_000;

const count = (files: number) => `${files} file${files === 1 ? '' : 's'}`;

/**
 * Gives a new Session's first message, with its files, to the Session's chat (T-200): it waits,
 * here in the window, until that chat shows, on this computer or once the window is on the machine
 * that runs it. The chat then attaches the files as dropped ones, copying them to its machine, and
 * sends the message once every one has landed. Returns what is waiting, for a failed switch to name.
 */
export function handFirstMessage(panel: { id: string; type: string } | undefined, { text, files, machineName }: { text: string; files: readonly File[]; machineName: string }): string | undefined {
  if (!panel || panel.type !== 'chat') {
    // The Session started in a terminal after all (its machine changed its settings meanwhile): nothing can take the files.
    useErrorStore.getState().showError({
      title: 'Session created; first message not sent',
      error: `The Session was created on ${machineName}, but it started in a terminal, which takes no files. Attach them in a chat tab there${text ? `, with your message: ${text}` : ''}.`,
    });
    return undefined;
  }
  handOverChatDraft(panel.id, {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
    focused: true,
    send: true,
    sendBy: Date.now() + FIRST_MESSAGE_TAKE_MS,
    files,
    expiredNote: `Not sent: the chat opened too late to send it by itself. Your message and its ${count(files.length)} are here; press Enter to send it.`,
  });
  return `Your message and its ${count(files.length)} wait for its chat while Pane stays open: open the Session there and they go into its message box, unsent. Quitting Pane drops them.`;
}
