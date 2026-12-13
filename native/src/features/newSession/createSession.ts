import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { ChatTabSend } from '@shared/types/chatTab';
import type { OrchestrationSessionCreateInput, OrchestrationSessionView } from '@shared/types/orchestrationSession';
import { newSessionFirstMessagePrompt } from '@shared/types/paneChat';

import type { ChatDraftAddition } from '../chatTab/chatDraftAdditions';
import { chatSendRequest, type ChatDraftImage } from '../chatTab/chatComposer';

export type CreatedSession = OrchestrationSessionView<{ id: string; name: string }>;

/**
 * Creates a Session and delivers its first message as the desktop does: text alone rides on the
 * create as its opening prompt, and a message with images goes through the new Session's chat once
 * it exists. A create that fails rejects, and the screen keeps the draft. A message that fails after
 * the create goes, unsent, into the Session's chat, and `notSent` says so.
 */
export async function createSession({ input, name, defaultName, text, images, operationId, create, send, keepDraft }: {
  input: Omit<OrchestrationSessionCreateInput, 'name'>;
  /** The name the person typed; empty names the Session from its first message. */
  name: string;
  defaultName: string;
  text: string;
  images: readonly ChatDraftImage[];
  operationId: string;
  create: (input: OrchestrationSessionCreateInput) => Promise<CreatedSession>;
  send: (panelId: string, request: ChatTabSend) => Promise<void>;
  keepDraft: (panelId: string, draft: ChatDraftAddition) => void;
}): Promise<{ view: CreatedSession; notSent?: string }> {
  const typed = name.trim();
  const opening = images.length > 0 ? undefined : newSessionFirstMessagePrompt(text.trim());
  const view = await create({ ...input, name: typed || defaultName, nameFromFirstMessage: !typed, ...(opening ? { openingPrompt: opening } : null) });
  const message = images.length > 0 ? chatSendRequest(operationId, text.trim(), images) : undefined;
  if (!message) return { view };
  const inChat = view.panel.type === 'chat';
  try {
    if (!inChat) throw new Error('the Session started in a terminal, which takes no images');
    await send(view.panel.id, message);
    return { view };
  } catch (cause) {
    if (inChat) keepDraft(view.panel.id, { text: text.trim(), images: [...images] });
    if (cause instanceof RemoteUnconfirmedResultError) {
      return { view, notSent: 'The Session was created, but the computer didn\'t confirm its first message, which may have arrived. Check the Session\'s chat before sending the copy waiting in its message box.' };
    }
    const why = cause instanceof Error ? cause.message : 'Pane did not say why';
    return {
      view,
      notSent: `The Session was created, but its first message wasn't sent: ${why.replace(/[.\s]+$/, '')}. ${inChat ? 'It is waiting, unsent, in the Session\'s chat: send it from there.' : `Send it from the Session: ${text.trim() || 'your images'}`}`,
    };
  }
}
