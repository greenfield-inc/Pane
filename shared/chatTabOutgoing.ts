import { steeredMessageId } from './chatTabPresentation';
import type { AgentChatMessage } from './types/agentChat';
import type { ChatTabQueuedPrompt, ChatTabSend, ChatTabTranscript, ChatTabView } from './types/chatTab';

/**
 * A message sent from this screen that the host's copy has not yet replaced (T-209). It shows in
 * the frame Enter is pressed: as the person's bubble at the end of the conversation, or as a row in
 * the queue when the agent was busy (the host queues it then, D-193), and the chat reads as working.
 * The host gives its own copy the same ID (`user:<operationId>`), so that copy takes the bubble's
 * place with no new row and no jump.
 */
export interface ChatTabOutgoing {
  operationId: string;
  /** The bubble, shaped as the host's copy will be. */
  message: AgentChatMessage;
  /** Shown in the queue instead of the conversation: the agent was busy, or it was sent with Send now. */
  queued: boolean;
  queuedAt: string;
  /** As typed (before Pane added references to it): what goes back into the box when the host refuses it. */
  typed: string;
  /** Send now: its queued row goes first. */
  first?: true;
  /** Text shown in a queued row (the host's own preview is cut the same way). */
  preview: string;
  imageCount: number;
  /** The host's receipt said it took the message. */
  accepted?: true;
  /** The host's copy is in the window or its queue, so the bubble or row is no longer drawn. */
  copied?: true;
  /** A view came after the receipt no longer listing it as waiting: once the copy is in, the host's status is the one to show. */
  viewSinceAccepted?: true;
  /**
   * A view of the host's known to be newer than its copy, not listing it as waiting: the host emits
   * the copy before it publishes the working state, so this view's status is the turn's own (an idle
   * one: the turn is over, however its working views were missed, by a reconnect or a tab switch).
   */
  viewAfterCopy?: true;
}

/** As long as the host's own queue preview (`QUEUE_PREVIEW` in the chat tab manager). */
const QUEUE_PREVIEW = 500;

/** The bubble and queue row for a send, as the host will show its copy. */
export function outgoing(request: ChatTabSend, options: { queued: boolean; typed: string }, now = new Date()): ChatTabOutgoing {
  const parts: AgentChatMessage['parts'] = [
    ...(request.text ? [{ type: 'text' as const, text: request.text }] : []),
    ...(request.images ?? []).map(image => ({ type: 'content' as const, content: { type: 'image', mimeType: image.mimeType, data: image.data } })),
  ];
  const sent: ChatTabOutgoing = {
    operationId: request.operationId,
    message: { id: `user:${request.operationId}`, role: 'user', parts },
    queued: options.queued,
    typed: options.typed,
    queuedAt: now.toISOString(),
    preview: request.text.slice(0, QUEUE_PREVIEW),
    imageCount: request.images?.length ?? 0,
  };
  if (request.now) sent.first = true;
  return sent;
}

/** The host's copy of the send (`user:<operationId>`, or its Send now steer) is in the window. */
export function inTranscript(transcript: ChatTabTranscript | undefined, operationId: string): boolean {
  if (!transcript) return false;
  const ids = new Set([`user:${operationId}`, steeredMessageId(operationId)]);
  // The copy is among the newest messages: look from the end.
  for (let index = transcript.messages.length - 1; index >= 0; index--) if (ids.has(transcript.messages[index].id)) return true;
  return false;
}

const inQueue = (view: ChatTabView | undefined, operationId: string) => !!view?.queue.some(item => item.operationId === operationId);

/**
 * The send after the host's latest word, or undefined once there is nothing left of it to draw.
 * - Its bubble goes once the host's copy is in the window. A bubble the host queued after all goes
 *   too, and the queue's own row shows it: the host only queues while the agent is busy, so a view
 *   listing it with any status but idle. (An idle view listing it is the host's moment between taking
 *   a message and delivering it, which its answer can overtake.)
 * - A queued row goes once the host's queue or the window holds the message.
 * - What remains after the copy is in only keeps the chat reading as working, until the host's view
 *   says so itself (any status but idle), or a view has come since the receipt or since the copy.
 */
export function reconcileOutgoing(sent: ChatTabOutgoing | undefined, transcript: ChatTabTranscript | undefined, view: ChatTabView | undefined): ChatTabOutgoing | undefined {
  if (!sent) return undefined;
  const copied = inTranscript(transcript, sent.operationId) || (inQueue(view, sent.operationId) && (sent.queued || view?.status !== 'idle'));
  if (!copied) return sent;
  if (sent.queued || (view && view.status !== 'idle') || sent.viewSinceAccepted || sent.viewAfterCopy) return undefined;
  return sent.copied ? sent : { ...sent, copied: true };
}

/** The window with the bubble at its end, when it shows the live end and the host's copy isn't in yet. */
export function withOutgoing(messages: readonly AgentChatMessage[], sent: ChatTabOutgoing | undefined, hasNewer: boolean): readonly AgentChatMessage[] {
  if (!sent || sent.queued || sent.copied || hasNewer) return messages;
  return [...messages, sent.message];
}

/**
 * The queue as shown: a queued send's row at the end (Send now's at the front) until the host lists
 * it, and never the host's row for a message drawn as a bubble (the host lists a message it delivers
 * at once for a moment before it delivers it).
 */
export function queueWithOutgoing(queue: readonly ChatTabQueuedPrompt[], sent: ChatTabOutgoing | undefined): readonly ChatTabQueuedPrompt[] {
  if (!sent) return queue;
  // A bubble, or a message whose copy is in the transcript, is never also a queued row, however the host's views lag.
  if (!sent.queued || sent.copied) return queue.filter(item => item.operationId !== sent.operationId);
  if (queue.some(item => item.operationId === sent.operationId)) return queue;
  const row: ChatTabQueuedPrompt = { operationId: sent.operationId, text: sent.preview, queuedAt: sent.queuedAt };
  if (sent.imageCount) row.imageCount = sent.imageCount;
  return sent.first ? [row, ...queue] : [...queue, row];
}

/** The chat reads as working from Enter until the host's own view takes over (see reconcileOutgoing). */
export function outgoingWorks(sent: ChatTabOutgoing | undefined, confirming: boolean): boolean {
  return !!sent && !sent.queued && (confirming || !!sent.accepted);
}
