import { ONLY_TO_ANSWER } from '../../../../shared/agentMessagePresentation';
import { messageRef, type AgentMessageRecord } from '../../../../shared/types/agentMessages';

export { AGENT_REPLY_RULE, REPLY_RULE_PHRASES } from '../../../../shared/types/agentMessages';

/**
 * Every line Pane adds to an agent-to-agent message (T-104). Tabs read them as plain text, so each
 * names the message and the command that answers it, as to-do lines do.
 */

/** The command that reaches an agent on another computer: its Session's orchestrator, or its tab. */
export function sendThereCommand(machine: string, to: { sessionId?: string; panelId: string }): string {
  return `runpane workspace ${machine} agents send ${to.sessionId ? `--session ${to.sessionId}` : `--panel ${to.panelId}`} --no-expect-report --yes --text "…"`;
}

/** The last line of a message one agent sent another: how to answer so the sender sees it. */
function replyRouteLine(number: number, senderName: string, expectReply: boolean): string {
  const command = `runpane reply ${messageRef(number)} "…"`;
  return `${expectReply ? `Reply with ${command}: it reaches ${senderName}` : `No reply is needed; ${command} reaches ${senderName}${ONLY_TO_ANSWER}`}, who never sees your own chat.`;
}

/** The message as Pane types it: the sender's text, then the reply line, which `runpane send` words as optional. */
export function withReplyRoute(body: string, number: number, senderName: string, expectReply = true): string {
  return `${body.replace(/\s+$/u, '')}\n\n${replyRouteLine(number, senderName, expectReply)}`;
}

/** Why a reply could not be typed, as its record keeps it. */
export const UNDELIVERED = {
  gone: 'its tab closed',
  unsupported: "Pane can't read this agent's prompt there",
  'not-ready': 'no agent was ready at its prompt there',
  unconfirmed: 'Pane typed it but could not see the agent take it',
  outdated: 'its Pane is too old to take it',
} as const;

/**
 * What to do about a reply that didn't arrive: `runpane reply` prints it, and a reply that fails later brings it to its sender's tab.
 * `tab` is the one Pane tried: after a Session switched orchestrator, that isn't the tab the record names.
 */
export function undeliveredNext({ ref, replyTo, receiver, undeliveredReason }: AgentMessageRecord, tab: string | null): string {
  const { name } = receiver;
  const look = `runpane panels screen --panel ${tab}`;
  if (tab && (undeliveredReason === UNDELIVERED.unsupported || undeliveredReason === UNDELIVERED['not-ready'])) {
    return `Pane didn't type it into ${name}'s tab: ${undeliveredReason}. The reply is recorded, and ${name} reads it with runpane messages show ${replyTo ?? ref}. To put it in front of them now, look at the tab (${look}), then type it yourself: runpane panels submit --panel ${tab} --text "<your reply>" --yes.`;
  }
  if (tab && undeliveredReason === UNDELIVERED.unconfirmed) {
    return `Pane typed it into ${name}'s tab but could not see the agent take it, so it may or may not have arrived, and Pane won't type it again. Look at the tab before you send it again: ${look}.`;
  }
  return `It can't reach ${name}: ${undeliveredReason ?? 'its tab is gone'}. Pass it on another way, such as runpane notify.`;
}

/**
 * A reply as Pane types it into the original sender's tab: always, even when a waiting command returned it too.
 * It names the command that answers it only when it asks for an answer: agents follow that command every time.
 */
export function replyLine(original: number, reply: number, body: string, fromName: string, { expectReply = false, fromPane = false } = {}): string {
  const line = `reply: ${messageRef(original)} → "${body.trim()}" (from ${fromName}) [${messageRef(reply)}`;
  return fromPane ? `${line}]` : `${line}${expectReply ? `; answer it with runpane reply ${messageRef(reply)} "…"` : ''}] — if a waiting command already returned this reply, act on it once.`;
}
