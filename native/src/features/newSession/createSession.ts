import { uploadToHost } from '@shared/chunkedUpload';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { AgentChatReceipt } from '@shared/types/agentChat';
import type { ChatTabSend } from '@shared/types/chatTab';
import type { OrchestrationSessionCreateInput, OrchestrationSessionView } from '@shared/types/orchestrationSession';
import { newSessionFirstMessagePrompt } from '@shared/types/paneChat';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import type { MachineCommand } from '@/daemon/machines';

import type { ChatDraftAddition } from '../chatTab/chatDraftAdditions';
import { chatSendRequest, type ChatDraftImage } from '../chatTab/chatComposer';
import { isDemoProfile } from '../demo/demoHost';
import type { PickedFile } from '../upload/pickFiles';
import { newId, type Attempt } from './attempt';
import { createSurely } from './sureCreate';

export type CreatedSession = OrchestrationSessionView<{ id: string; name: string }>;

/**
 * Creates a Session and delivers its first message as the desktop does: text alone rides on the
 * create as its opening prompt, and a message with images or files goes through the new Session's chat
 * once it exists, with the files copied to its machine first and their paths in the text. A create that
 * fails rejects, and the screen keeps the draft. What fails after the create goes, unsent, into the
 * Session's chat, and `notSent` says so and names the files that weren't copied.
 */
export async function createSession({ input, name, defaultName, text, images, files = [], uploadFile, operationId, create, send, keepDraft }: {
  input: Omit<OrchestrationSessionCreateInput, 'name'>;
  /** The name the person typed; empty names the Session from its first message. */
  name: string;
  defaultName: string;
  text: string;
  images: readonly ChatDraftImage[];
  /** Files to copy to the new Session's machine before its first message. */
  files?: readonly PickedFile[];
  /** Copies a file to the Session's host window and returns its path there. */
  uploadFile: (paneId: string, file: PickedFile) => Promise<string>;
  operationId: string;
  create: (input: OrchestrationSessionCreateInput) => Promise<CreatedSession>;
  send: (panelId: string, request: ChatTabSend) => Promise<void>;
  keepDraft: (panelId: string, draft: ChatDraftAddition) => void;
}): Promise<{ view: CreatedSession; notSent?: string }> {
  const typed = name.trim();
  const opening = images.length > 0 || files.length > 0 ? undefined : newSessionFirstMessagePrompt(text.trim());
  const view = await create({ ...input, name: typed || defaultName, nameFromFirstMessage: !typed, ...(opening ? { openingPrompt: opening } : null) });
  const typedText = text.trim();
  const inChat = view.panel.type === 'chat';
  const uploaded: string[] = [];
  try {
    for (const file of files) {
      const host = view.internalSession?.id;
      if (!host) throw new Error('the Session has no window to copy files to');
      uploaded.push(await uploadFile(host, file));
    }
  } catch (cause) {
    const kept = joinMessage(typedText, uploaded);
    const waits = kept !== '' || images.length > 0;
    if (inChat && waits) keepDraft(view.panel.id, { text: kept, images: [...images] });
    const why = cause instanceof Error ? cause.message : 'Pane did not say why';
    const left = files.slice(uploaded.length).map(file => file.name).join(', ');
    return {
      view,
      notSent: `The Session was created, but these files weren't copied: ${left}. ${why.replace(/[.\s]+$/, '')}. ${inChat
        ? `Attach them again in the Session's chat${waits ? ', where the rest of your message is waiting, unsent.' : '.'}`
        : `Send them from the Session${kept ? `, with the rest of your message: ${kept}` : '.'}`}`,
    };
  }
  const messageText = joinMessage(typedText, uploaded);
  const message = images.length > 0 || uploaded.length > 0 ? chatSendRequest(operationId, messageText, images) : undefined;
  if (!message) return { view };
  try {
    if (!inChat) throw new Error('the Session started in a terminal, which takes no messages');
    await send(view.panel.id, message);
    return { view };
  } catch (cause) {
    if (inChat) keepDraft(view.panel.id, { text: messageText, images: [...images] });
    if (cause instanceof RemoteUnconfirmedResultError) {
      return { view, notSent: 'The Session was created, but the computer didn\'t confirm its first message, which may have arrived. Check the Session\'s chat before sending the copy waiting in its message box.' };
    }
    const why = cause instanceof Error ? cause.message : 'Pane did not say why';
    return {
      view,
      notSent: `The Session was created, but its first message wasn't sent: ${why.replace(/[.\s]+$/, '')}. ${inChat ? 'It is waiting, unsent, in the Session\'s chat: send it from there.' : `Send it from the Session: ${messageText || 'your images'}`}`,
    };
  }
}

/** The first message's text: what was typed, then the paths of the files copied for it. */
function joinMessage(text: string, paths: readonly string[]): string {
  return [text, ...paths].filter(Boolean).join('\n');
}

/** The two requests `createSession` makes of a computer: the create through `createSurely`, the message through `command`. */
export function sessionRequests({ command, profile, name, attempt, timeoutMs, ...sure }: {
  command: MachineCommand;
  profile: RemotePaneConnectionProfile;
  name: string;
  attempt: Attempt;
  timeoutMs: number;
} & Pick<Parameters<typeof createSurely>[0], 'before' | 'send' | 'whenConnected'>) {
  return {
    operationId: attempt.id,
    create: (input: OrchestrationSessionCreateInput) => createSurely({ profile, name, input, attempt, timeoutMs, ...sure }),
    send: async (panelId: string, request: ChatTabSend) => {
      const receipt = await command<AgentChatReceipt>(profile, 'chat-tab:send', [panelId, request], `${name} didn’t confirm the message.`, timeoutMs, `${attempt.id}-message`);
      if (receipt?.state === 'failed') throw new Error(receipt.error ?? `${name} refused the message`);
    },
    /** Gives up once no more of the file has arrived for `timeoutMs`: New can't be closed while it runs, so it must end. */
    uploadFile: (paneId: string, file: PickedFile) => new Promise<string>((resolve, reject) => {
      if (isDemoProfile(profile)) throw new Error('Sending files needs your computer');
      const controller = new AbortController();
      const giveUp = () => {
        reject(new Error(`${name} stopped answering while ${file.name} was being copied`));
        controller.abort();
      };
      let timer = setTimeout(giveUp, timeoutMs);
      let received = 0;
      void uploadToHost({
        invoke: (channel, args) => command(profile, channel, args, `${name} didn’t confirm the file upload.`, timeoutMs),
        file, sessionId: paneId, uploadId: `session-${newId()}`, keepName: true, signal: controller.signal,
        onProgress: ({ receivedBytes }) => {
          if (receivedBytes <= received || controller.signal.aborted) return;
          received = receivedBytes;
          clearTimeout(timer);
          timer = setTimeout(giveUp, timeoutMs);
        },
      }).then(resolve, reject).finally(() => clearTimeout(timer));
    }),
  };
}
