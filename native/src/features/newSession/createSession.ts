import { UploadRefusedError, type UploadProgress } from '@shared/chunkedUpload';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { AgentChatReceipt } from '@shared/types/agentChat';
import type { ChatTabSend } from '@shared/types/chatTab';
import type { OrchestrationSessionCreateInput, OrchestrationSessionView } from '@shared/types/orchestrationSession';
import { newSessionFirstMessagePrompt } from '@shared/types/paneChat';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import type { JsonValue } from '@shared/validation/boundaryDecoder';

import type { ChatDraftAddition } from '../chatTab/chatDraftAdditions';
import { chatSendRequest, type ChatDraftImage } from '../chatTab/chatComposer';
import { copiedFile, textWithPaths, type ChatDraftFile } from '../chatTab/chatFiles';
import { copyToMachine } from '../upload/copyToMachine';
import type { PickedFile } from '../upload/pickFiles';
import type { Attempt } from './attempt';
import { createSurely } from './sureCreate';

/** How long another computer may take to answer one chunk of a file. */
const COPY_REPLY_MS = 60_000;

export type CreatedSession = OrchestrationSessionView<{ id: string; name: string }>;

/**
 * Creates a Session and delivers its first message as the desktop does: text alone rides on the
 * create as its opening prompt, and a message with images or files goes through the new Session's chat
 * once it exists. Files are copied to it first; one that can't be copied holds the message back. A create that fails rejects, and the screen keeps the draft. A message that fails after
 * the create goes, unsent, into the Session's chat, and `notSent` says so. One without an answer goes there to be checked.
 */
export async function createSession({ input, name, defaultName, text, images, files, operationId, create, onExists, copy, send, keepDraft }: {
  input: Omit<OrchestrationSessionCreateInput, 'name'>;
  /** The name the person typed; empty names the Session from its first message. */
  name: string;
  defaultName: string;
  text: string;
  images: readonly ChatDraftImage[];
  /** On the phone until the Session exists. */
  files: readonly PickedFile[];
  operationId: string;
  create: (input: OrchestrationSessionCreateInput) => Promise<CreatedSession>;
  /** The Session is there, and its files or message are still to go. */
  onExists?: () => void;
  /** Copies a file into the new Session's Pane, on the computer it was created on, and returns its path there. */
  copy: (paneId: string, file: PickedFile) => Promise<string>;
  send: (panelId: string, request: ChatTabSend) => Promise<void>;
  keepDraft: (panelId: string, draft: ChatDraftAddition) => void;
}): Promise<{ view: CreatedSession; notSent?: string }> {
  const typed = name.trim();
  const attached = images.length > 0 || files.length > 0;
  const opening = attached ? undefined : newSessionFirstMessagePrompt(text.trim());
  const view = await create({ ...input, name: typed || defaultName, nameFromFirstMessage: !typed, ...(opening ? { openingPrompt: opening } : null) });
  if (!attached) return { view };
  onExists?.();
  const landed: ChatDraftFile[] = [];
  let message: ChatTabSend | undefined;
  const inChat = view.panel.type === 'chat';
  try {
    if (!inChat) throw new Error('the Session started in a terminal, which takes no images or files');
    await copyAll(files, file => copy(view.panel.sessionId, file), landed);
    message = chatSendRequest(operationId, textWithPaths(text.trim(), landed.map(({ path }) => path)), images);
    if (message) await send(view.panel.id, message);
    return { view };
  } catch (cause) {
    if (message && cause instanceof RemoteUnconfirmedResultError) {
      // It may have run: the chat gets the same request, not a draft that would go as another message.
      keepDraft(view.panel.id, { images: [], unconfirmed: message });
      return { view, notSent: 'The Session was created, but the computer didn\'t confirm its first message, which may have arrived. In the Session\'s chat, Check delivery asks the computer, and Retry same message sends it only if it isn\'t there.' };
    }
    if (inChat) keepDraft(view.panel.id, { text: text.trim(), images: [...images], ...(landed.length > 0 && { files: landed }) });
    if (cause instanceof NotCopiedError && inChat) {
      return { view, notSent: `The Session was created, but its first message wasn't sent: ${cause.message}. The rest is waiting, unsent, in the Session's chat: attach what is missing there, then send it.` };
    }
    const why = cause instanceof Error ? cause.message : 'Pane did not say why';
    return {
      view,
      notSent: `The Session was created, but its first message wasn't sent: ${why.replace(/[.\s]+$/, '')}. ${inChat ? 'It is waiting, unsent, in the Session\'s chat: send it from there.' : `Send it from the Session: ${text.trim() || 'your attachments'}`}`,
    };
  }
}

class NotCopiedError extends Error {}

/** Copies `files` in order into `landed`. A refused file leaves the rest to try; a lost computer ends it. Throws naming every file that isn't there. */
async function copyAll(files: readonly PickedFile[], copy: (file: PickedFile) => Promise<string>, landed: ChatDraftFile[]): Promise<void> {
  const missing: string[] = [];
  let lost = false;
  for (const file of files) {
    if (lost) { missing.push(`${file.name} was not copied`); continue; }
    try {
      landed.push(copiedFile(file, await copy(file)));
    } catch (cause) {
      lost = !(cause instanceof UploadRefusedError);
      missing.push(`${file.name} could not be copied (${(cause instanceof Error ? cause.message : String(cause)).replace(/[.\s]+$/, '')})`);
    }
  }
  if (missing.length > 0) throw new NotCopiedError(missing.join('; '));
}

/**
 * What `createSession` asks of a computer: the create through `createSurely`, the copies and the
 * message by `send` too, straight to that computer: they go on when the phone switches to another. */
export function sessionRequests({ profile, name, attempt, timeoutMs, onCopy, ...sure }: {
  profile: RemotePaneConnectionProfile;
  name: string;
  attempt: Attempt;
  timeoutMs: number;
  onCopy?: (file: PickedFile, progress: UploadProgress) => void;
} & Pick<Parameters<typeof createSurely>[0], 'before' | 'send' | 'whenConnected'>) {
  return {
    operationId: attempt.id,
    create: (input: OrchestrationSessionCreateInput) => createSurely({ profile, name, input, attempt, timeoutMs, ...sure }),
    copy: (paneId: string, file: PickedFile) => copyToMachine({
      file, paneId, onProgress: progress => onCopy?.(file, progress),
      // Asking again is safe: the computer answers each request with the bytes it holds.
      invoke: (channel, args) => sure.send<JsonValue | undefined>(profile, channel, args, `${name} didn’t confirm the copy.`, COPY_REPLY_MS),
    }),
    send: async (panelId: string, request: ChatTabSend) => {
      const receipt = await sure.send<AgentChatReceipt>(profile, 'chat-tab:send', [panelId, request], `${name} didn’t confirm the message.`, timeoutMs, `${attempt.id}-message`);
      if (receipt?.state === 'failed') throw new Error(receipt.error ?? `${name} refused the message`);
    },
  };
}
