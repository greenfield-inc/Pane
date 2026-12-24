import type { AgentChatMessage } from './types/agentChat';

/**
 * What Pane types to tell an orchestrator to read its events (sessionEvents.ts says why it is this
 * short). The agent gets exactly this; a chat shows `newsText` in its place.
 */
export const EVENTS_NOTICE = '[From Pane] New events: run runpane next';

/** What Pane types, once, into the tab of an orchestrator that runs while its Session's commands change; as short, for the same reason. */
export const commandsChangedLine = (toNew: boolean): string => toNew
  ? '[From Pane] New commands: stop any runpane watch, then read AGENTS.md again and use them'
  : '[From Pane] Your earlier commands are back: read AGENTS.md again and use them';

/** Starts the send ID of every message Pane itself types into a chat; a person's never does. */
const PANE_SEND = 'pane:';
export const paneSendId = (id: string): string => `${PANE_SEND}${id}`;

/** What a chat shows for the notice, after the name "Pane". */
export const newsText = (agent: string): string => `told ${agent} there's news`;

/**
 * Whether a message is Pane's notice. While its chat runs, the message's ID holds the send ID, so the same
 * words typed by the person stay theirs. A conversation read back from the agent (`user:<generation>:<n>`, or
 * the agent's own ID) no longer says who sent it, and only the exact words are left to go by.
 */
export function isEventsNotice({ id, parts }: Pick<AgentChatMessage, 'id' | 'parts'>): boolean {
  if (parts.length !== 1 || parts[0].type !== 'text' || parts[0].text.trim() !== EVENTS_NOTICE) return false;
  const send = /^(?:user|steer):(?!\d+:\d+$)(.+)$/u.exec(id)?.[1];
  return send === undefined || send.startsWith(PANE_SEND);
}

/** The same for a message that still waits to be sent. */
export const isQueuedEventsNotice = ({ operationId, text }: { operationId: string; text: string }): boolean =>
  operationId.startsWith(PANE_SEND) && text.trim() === EVENTS_NOTICE;

/** Starts as the lines Pane types into tabs do: `[From Pane, To-dos] …`, `answer: Q-4 → …`, `reply: M-12 → "…"`. */
const TYPED_BY_PANE = /^(?:\[From [^\]\n]+\]|(?:answer|reply|comment|correction|closed): (?:[QM]-\d|"))/u;

/** An agent that guesses the person's next message can guess one of these, having read them as the person's. */
export const looksTypedByPane = (text: string): boolean => TYPED_BY_PANE.test(text.trim());
