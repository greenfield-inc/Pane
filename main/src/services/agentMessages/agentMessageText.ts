import { messageRef } from '../../../../shared/types/agentMessages';

export { AGENT_REPLY_RULE, REPLY_RULE_PHRASES } from '../../../../shared/types/agentMessages';

/**
 * Every line Pane adds to an agent-to-agent message (T-104). Tabs read them as plain text, so each
 * names the message and the command that answers it, as to-do lines do.
 */

/** The last line of a message one agent sent another: how to answer so the sender sees it. */
function replyRouteLine(number: number, senderName: string, expectReply: boolean): string {
  const command = `runpane reply ${messageRef(number)} "…"`;
  return `${expectReply ? `Reply with ${command}: it reaches` : `No reply is needed; ${command} reaches`} ${senderName}, who never sees your own chat.`;
}

/** The message as Pane types it: the sender's text, then the reply line, which `runpane send` words as optional. */
export function withReplyRoute(body: string, number: number, senderName: string, expectReply = true): string {
  return `${body.replace(/\s+$/u, '')}\n\n${replyRouteLine(number, senderName, expectReply)}`;
}

/** A reply as Pane types it into the original sender's tab: always, even when a waiting command returned it too. */
export function replyLine(original: number, reply: number, body: string, fromName: string): string {
  return `reply: ${messageRef(original)} → "${body.trim()}" (from ${fromName}) [${messageRef(reply)}; answer it with runpane reply ${messageRef(reply)} "…"] — if a waiting command already returned this reply, act on it once.`;
}
