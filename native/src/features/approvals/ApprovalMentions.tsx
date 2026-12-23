import { createContext, useState, type ReactNode } from 'react';

import { useNotifyShared } from '@/features/notify/hooks';

import { openSessionApproval } from './SessionApprovalsPill';
import { sessionQnTargets, type QnTarget } from './sessionApprovals';

/** The Q-n a message can open where it is drawn, and how one opens. */
export interface ApprovalMentionsValue {
  targets: ReadonlyMap<string, QnTarget>;
  open(target: QnTarget): void;
}

/** Set around a Session's tabs: a "Q-n" in their Markdown opens that Session's open approval. */
export const ApprovalMentions = createContext<ApprovalMentionsValue | null>(null);

const NO_TARGETS: ReadonlyMap<string, QnTarget> = new Map();

/**
 * Makes "Q-2" in a Session's chat (and its other Markdown) a link to that approval, while it
 * belongs to this Session and is still open. The value keeps its identity until a Q-n starts or
 * stops opening something, so the chat's rows don't re-render on every read of Approvals. Drawn
 * without a Session too (none, or not read yet), so what is inside keeps its state when one arrives.
 */
export function SessionApprovalMentions({ sessionId, children }: { sessionId: string | undefined; children: ReactNode }) {
  const shared = useNotifyShared();
  const targets = sessionId ? sessionQnTargets(shared.data, sessionId) : NO_TARGETS;
  const key = `${sessionId}\n${[...targets].map(([qn, target]) => `${qn}=${target.list}:${target.id}`).join('\n')}`;
  const [held, setHeld] = useState<{ key: string; value: ApprovalMentionsValue | null }>({ key: '', value: null });
  if (held.key !== key) setHeld({ key, value: sessionId && targets.size > 0 ? { targets, open: target => openSessionApproval(sessionId, target) } : null });
  return <ApprovalMentions value={held.key === key ? held.value : null}>{children}</ApprovalMentions>;
}
