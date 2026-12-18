import { leadingQn } from '@shared/autopilotDecision';
import { EMPTY_TODO_SCOPE, inTodoScope, todoApprovalScope, type TodoApprovalScope } from '@shared/sessionTodos';
import type { NotifyItem, NotifySharedState } from '@shared/types/notify';
import type { TodosSnapshot } from '@shared/types/todos';

import { approvalItems, isStale, isWithAgent, summaryItemId, type ApprovalList } from './approvals';

/**
 * Whether an approval belongs to a Session on the machine the phone is on: asked from it (by its
 * orchestrator or a worker in it) or connected to it, as the desktop's Session column decides
 * (`sessionApprovals` in frontend/src/components/approvals/approvalCard.ts). Another saved machine's
 * approval never does: its Session ids and Q-n are its own.
 */
function inSession(item: NotifyItem, sessionId: string): boolean {
  if (summaryItemId(item) === null) return false;
  return item.source.session?.id === sessionId || (item.connected?.kind === 'session' && item.connected.id === sessionId);
}

/**
 * The to-dos a Session requested on the computer the phone is on, as the scope their approvals are
 * found by (the desktop's `sessionTodoScope`): each open to-do, its sub-to-dos, and the hidden
 * Session it works in. `todos` is that computer's `todos:snapshot`; before it is read, and on a
 * computer with To-dos off or too old to have them, the scope is empty and a Session has only its own.
 */
export function sessionTodoScope(todos: TodosSnapshot | undefined, sessionId: string): TodoApprovalScope {
  return todos ? todoApprovalScope(todos.rows, sessionId) : EMPTY_TODO_SCOPE;
}

/**
 * Whether an approval is one a Session's pill counts and its pager steps through: the Session's
 * own, and those of the to-dos it requested (`todos`), which name the to-do or its hidden Session
 * and not this one.
 */
export function countsFor(item: NotifyItem, sessionId: string, todos: TodoApprovalScope): boolean {
  return inSession(item, sessionId) || (summaryItemId(item) !== null && inTodoScope(item, todos));
}

const newestFirst = (a: NotifyItem, b: NotifyItem) => b.createdAt - a.createdAt || a.id.localeCompare(b.id);

/**
 * The ids the approval screen steps through when it was opened from a Session: that Session's
 * approvals on Waiting on you, its to-dos' among them, newest first. An answer held for Undo
 * stays, as on Home's list.
 */
export function sessionApprovalOrder(state: NotifySharedState | undefined, sessionId: string, todos: TodoApprovalScope = EMPTY_TODO_SCOPE): string[] {
  return sessionOpenApprovals(state, sessionId, todos).filter(item => !isWithAgent(item)).map(item => item.id);
}

/** Every approval still open in a Session, its to-dos' and the ones its agents are reading a reply to among them: what its board reads. */
export function sessionOpenApprovals(state: NotifySharedState | undefined, sessionId: string, todos: TodoApprovalScope = EMPTY_TODO_SCOPE): NotifyItem[] {
  return approvalItems(state).filter(item => countsFor(item, sessionId, todos)).sort(newestFirst);
}

/** A Session's approvals that wait on the person, its to-dos' among them, newest first: what its header pill counts. */
export function sessionWaitingApprovals(state: NotifySharedState | undefined, sessionId: string, todos: TodoApprovalScope = EMPTY_TODO_SCOPE): NotifyItem[] {
  return sessionOpenApprovals(state, sessionId, todos).filter(item => item.state === 'waiting' && !isWithAgent(item));
}

/**
 * The approval a Session's pill or count opens: its newest ready-again one, else its newest
 * waiting one (the desktop's `firstToOpen`). Null when nothing waits in the Session.
 */
export function sessionApprovalToOpen(state: NotifySharedState | undefined, sessionId: string, todos: TodoApprovalScope = EMPTY_TODO_SCOPE): string | null {
  const waiting = sessionWaitingApprovals(state, sessionId, todos);
  const ready = waiting.filter(item => item.readyAgain !== undefined).sort((a, b) => (b.readyAgain ?? 0) - (a.readyAgain ?? 0));
  return (ready[0] ?? waiting[0])?.id ?? null;
}

/** Where a Q-n mention opens: the approval, and the one of Approvals' lists that holds it. */
export interface QnTarget {
  id: string;
  list: ApprovalList;
}

const QN_IN_LABEL = /Q-\d+/g;

/**
 * The Q-n a Session's chat can open, by label: each approval of the Session that is still open
 * (waiting on the person, with the agent, or stale), named by the Q-n its title starts with. A Q-n
 * is looked up only among this Session's approvals, as the desktop does, so another Session's Q-2
 * never opens here, nor one from a to-do's hidden Session. Asked twice, the newest wins.
 */
export function sessionQnTargets(state: NotifySharedState | undefined, sessionId: string): Map<string, QnTarget> {
  const targets = new Map<string, QnTarget>();
  const open = (state?.items ?? []).filter(item => item.state === 'waiting' && inSession(item, sessionId)).sort(newestFirst);
  for (const item of open) {
    const list: ApprovalList = isStale(item) ? 'stale' : isWithAgent(item) ? 'agent' : 'waiting';
    for (const qn of leadingQn(item.title)?.match(QN_IN_LABEL) ?? []) {
      if (!targets.has(qn)) targets.set(qn, { id: item.id, list });
    }
  }
  return targets;
}

/** A run of a message's text; `qn` is set when it is a mention that opens an approval. */
export interface QnSegment {
  text: string;
  qn?: string;
}

// A whole Q-n: not the tail of a word (FAQ-2) and not the head of a longer number or word (Q-22, Q-2x).
const QN_MENTION = /(?<![\w-])Q-\d+(?![\w])/g;

/** Splits text around each mention of a Q-n in `known`; any other Q-n stays plain text. */
export function qnSegments(text: string, known: { has(qn: string): boolean }): QnSegment[] {
  const segments: QnSegment[] = [];
  let from = 0;
  for (const match of text.matchAll(QN_MENTION)) {
    if (!known.has(match[0])) continue;
    if (match.index > from) segments.push({ text: text.slice(from, match.index) });
    segments.push({ text: match[0], qn: match[0] });
    from = match.index + match[0].length;
  }
  if (from < text.length) segments.push({ text: text.slice(from) });
  return segments;
}

/** What a screen reader says for the Session header's pill. */
export function sessionApprovalsLabel(count: number): string {
  return `Open ${count} ${count === 1 ? 'approval' : 'approvals'}`;
}

/** The narrowest top bar, in dp at the default text size, that fits the word "Approvals" beside the title. */
const PILL_LABEL_MIN_BAR = 380;

/**
 * Whether the Session header's pill spells out "Approvals" or shrinks to its icon and count. The
 * word needs a bar at least 380 dp wide (a 393 dp phone has it; a 360 dp one doesn't), and wider
 * for larger text, so the pill never wraps or pushes the Session's name off. `barWidth` is null
 * until the bar is laid out.
 */
export function sessionPillShowsLabel({ barWidth, textScale }: { barWidth: number | null; textScale: number }): boolean {
  return barWidth !== null && barWidth >= PILL_LABEL_MIN_BAR * Math.max(1, textScale);
}
