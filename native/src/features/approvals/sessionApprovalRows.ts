import { EMPTY_TODO_SCOPE, type TodoApprovalScope } from '@shared/sessionTodos';
import type { NotifyItem, NotifySharedState } from '@shared/types/notify';

import { answeredItems, isWithAgent } from './approvals';
import { countsFor, sessionOpenApprovals } from './sessionApprovals';

/** One row of a Session's Approvals tab. */
export type SessionApprovalRow =
  | { key: string; kind: 'label'; title: string; count: number }
  /** An open approval, answered on its card. */
  | { key: string; kind: 'card'; item: NotifyItem }
  /** One answered or closed today, which opens in full. */
  | { key: string; kind: 'done'; item: NotifyItem };

/**
 * A Session's Approvals tab: what waits on the person, what its agents are reading a reply to,
 * then what was answered today. The counts are the Session's own and its to-dos', as its badge's.
 * An answer still held for Undo leads Answered today as a card, with its Undo.
 */
export function sessionApprovalRows(state: NotifySharedState | undefined, sessionId: string, now: number, todos: TodoApprovalScope = EMPTY_TODO_SCOPE): SessionApprovalRow[] {
  const open = sessionOpenApprovals(state, sessionId, todos);
  const onYou = open.filter(item => item.state === 'waiting' && !isWithAgent(item));
  const held = open.filter(item => item.state === 'sent');
  const withAgent = open.filter(isWithAgent);
  const done = answeredItems(state, now).filter(item => countsFor(item, sessionId, todos));
  const card = (item: NotifyItem): SessionApprovalRow => ({ key: item.id, kind: 'card', item });
  return [
    ...group('Waiting on you', onYou.map(card)),
    ...group('With the agent', withAgent.map(card)),
    ...group('Answered today', [...held.map(card), ...done.map((item): SessionApprovalRow => ({ key: item.id, kind: 'done', item }))]),
  ];
}

function group(title: string, rows: SessionApprovalRow[]): SessionApprovalRow[] {
  return rows.length > 0 ? [{ key: title, kind: 'label', title, count: rows.length }, ...rows] : [];
}

/**
 * The approvals a Session's chat shows where they were asked, oldest first: open, held for Undo or
 * answered. One that closed without an answer leaves, and so does one the chat itself asks in its
 * dock (a permission or question of its own agent, `chatPanelId`).
 */
export function chatApprovals(state: NotifySharedState | undefined, sessionId: string, chatPanelId: string, todos: TodoApprovalScope = EMPTY_TODO_SCOPE): NotifyItem[] {
  return (state?.items ?? [])
    .filter(item => item.ui !== 'info' && (item.state === 'waiting' || item.state === 'sent' || item.state === 'answered'))
    .filter(item => countsFor(item, sessionId, todos) && !(item.source.panelId === chatPanelId && (item.agentPrompt || item.replyIsAnswer)))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
