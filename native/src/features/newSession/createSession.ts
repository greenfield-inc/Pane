import { formatTimeLeft, uploadToHost, type UploadInvoke } from '@shared/chunkedUpload';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { AgentChatReceipt } from '@shared/types/agentChat';
import type { ChatTabSend } from '@shared/types/chatTab';
import type { OrchestrationSessionCreateInput, OrchestrationSessionView } from '@shared/types/orchestrationSession';
import { newSessionFirstMessagePrompt } from '@shared/types/paneChat';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import type { MachineCommand } from '@/daemon/machines';

import type { ChatDraftAddition } from '../chatTab/chatDraftAdditions';
import { chatSendRequest, textWithPaths, type ChatDraftFile, type ChatDraftImage } from '../chatTab/chatComposer';
import type { PickedFile } from '../upload/pickFiles';
import type { Attempt } from './attempt';
import { createSurely } from './sureCreate';

export type CreatedSession = OrchestrationSessionView<{ id: string; name: string }>;

/**
 * Creates a Session and delivers its first message as the desktop does: text alone rides on the
 * create as its opening prompt, and a message with attachments goes through the new Session's chat
 * once it exists, after its files are copied to the Session's Pane. A create that fails rejects, and the screen keeps the draft. A message that fails after
 * the create goes, unsent, into the Session's chat, which copies the files still missing, and
 * `notSent` says so.
 */
export async function createSession({ input, name, defaultName, text, images, files, operationId, create, upload, send, keepDraft }: {
  input: Omit<OrchestrationSessionCreateInput, 'name'>;
  /** The name the person typed; empty names the Session from its first message. */
  name: string;
  defaultName: string;
  text: string;
  images: readonly ChatDraftImage[];
  files: readonly PickedFile[];
  operationId: string;
  create: (input: OrchestrationSessionCreateInput) => Promise<CreatedSession>;
  /** Copies a file to the Session's Pane and returns its path there. */
  upload: (paneId: string, file: PickedFile) => Promise<string>;
  send: (panelId: string, request: ChatTabSend) => Promise<void>;
  keepDraft: (panelId: string, draft: ChatDraftAddition) => void;
}): Promise<{ view: CreatedSession; notSent?: string }> {
  const typed = name.trim();
  const attached = images.length > 0 || files.length > 0;
  const opening = attached ? undefined : newSessionFirstMessagePrompt(text.trim());
  const view = await create({ ...input, name: typed || defaultName, nameFromFirstMessage: !typed, ...(opening ? { openingPrompt: opening } : null) });
  if (!attached) return { view };
  const inChat = view.panel.type === 'chat';
  const copied: ChatDraftFile[] = [];
  try {
    if (!inChat) throw new Error('the Session started in a terminal, which takes no attachments');
    for (const file of files) copied.push({ name: file.name, mimeType: file.mimeType, size: file.size, path: await upload(view.panel.sessionId, file) });
    const message = chatSendRequest(operationId, textWithPaths(text.trim(), copied.map(file => file.path)), images);
    if (message) await send(view.panel.id, message);
    return { view };
  } catch (cause) {
    if (inChat) keepDraft(view.panel.id, { text: text.trim(), images: [...images], files: copied, uploads: files.slice(copied.length) });
    if (cause instanceof RemoteUnconfirmedResultError) {
      return { view, notSent: 'The Session was created, but the computer didn\'t confirm its first message, which may have arrived. Check the Session\'s chat before sending the copy waiting in its message box.' };
    }
    const why = cause instanceof Error ? cause.message : 'Pane did not say why';
    return {
      view,
      notSent: `The Session was created, but its first message wasn't sent: ${why.replace(/[.\s]+$/, '')}. ${inChat ? 'It is waiting, unsent, in the Session\'s chat: send it from there.' : `Send it from the Session: ${text.trim() || 'your attachments'}`}`,
    };
  }
}

/**
 * The requests `createSession` makes of a computer: the create through `createSurely`, the files and
 * the message through `command`. `onCopying` says how far a file has got; `leave` stops waiting for
 * the files, which the Session's chat then copies.
 */
export function sessionRequests({ command, profile, name, attempt, timeoutMs, onCopying, leave, ...sure }: {
  command: MachineCommand;
  profile: RemotePaneConnectionProfile;
  name: string;
  attempt: Attempt;
  timeoutMs: number;
  onCopying: (progress: string) => void;
  leave: AbortSignal;
} & Pick<Parameters<typeof createSurely>[0], 'before' | 'send' | 'whenConnected'>) {
  let uploads = 0;
  const invoke: UploadInvoke = (channel, args) => command(profile, channel, args, `${name} didn’t confirm the file.`, timeoutMs);
  return {
    operationId: attempt.id,
    create: (input: OrchestrationSessionCreateInput) => createSurely({ profile, name, input, attempt, timeoutMs, ...sure }),
    upload: (paneId: string, file: PickedFile) => {
      const left = new Promise<never>((_resolve, reject) => {
        leave.addEventListener('abort', () => reject(new Error('its files are still being copied')), { once: true });
      });
      const copy = uploadToHost({
        invoke, file, sessionId: paneId, uploadId: `mobile-${attempt.id}-${uploads++}`, keepName: true, signal: leave,
        onProgress: ({ receivedBytes, totalBytes, retrying, secondsLeft }) => {
          const percent = `${totalBytes > 0 ? Math.floor((receivedBytes / totalBytes) * 100) : 0}%`;
          onCopying([retrying ? `Reconnecting to copy ${file.name}` : `Copying ${file.name} to ${name}`, percent, formatTimeLeft(secondsLeft)].filter(Boolean).join(' · '));
        },
      });
      return Promise.race([copy, left]);
    },
    send: async (panelId: string, request: ChatTabSend) => {
      const receipt = await command<AgentChatReceipt>(profile, 'chat-tab:send', [panelId, request], `${name} didn’t confirm the message.`, timeoutMs, `${attempt.id}-message`);
      if (receipt?.state === 'failed') throw new Error(receipt.error ?? `${name} refused the message`);
    },
  };
}
