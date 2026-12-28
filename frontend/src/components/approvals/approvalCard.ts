import type { NotifyItem, NotifyLink } from '../../../../shared/types/notify';
import { newestFirst } from '../../../../shared/approvalOrder';
import { EMPTY_TODO_SCOPE, inTodoScope, type TodoApprovalScope } from '../../../../shared/sessionTodos';
import { machineOfItem } from '../../../../shared/todoKey';
import { todoRefOfItem } from '../../stores/todosStore';
import { isOpenForSession } from '../../../../shared/approvalOpen';
import { agentTrouble, askingAgent, isSubmission, sentenceStart, timesSaid, unansweredWords, wordsReader } from '../../../../shared/approvalTalk';
import { approvalHolder, approvalStatus, replyReader } from '../../../../shared/approvalStatus';
import { withoutPaths } from '../../../../shared/attachedFiles';

/**
 * The approval column's logic (P3 of the approval card), kept apart from its rendering: its
 * tabs, how the person's reply was taken, and the order the pager walks.
 */

/** How the person's reply stands, as one quiet line with its tone. */
export interface ReplyLine {
  tone: 'muted' | 'success' | 'warning' | 'info';
  text: string;
}

/** What the approval says about the person's last reply, or nothing when there's none. */
export function replyLine(item: NotifyItem): ReplyLine | null {
  const reply = item.reply;
  // A submission's place is in the talk, beside its words.
  if (!reply || (item.state === 'waiting' && isSubmission(item))) return null;
  const status = approvalStatus(item);
  switch (reply.state) {
    case 'reading':
      return status?.kind === 'reading' ? { tone: 'muted', text: `${status.text}…` } : null;
    case 'answer':
      return { tone: 'success', text: `Taken as your answer${reply.picks?.some(Boolean) ? `: ${reply.picks.map(pick => pick || '—').join(' · ')}, with your note “${withoutPaths(reply.text)}”` : `: “${withoutPaths(reply.text)}”`}${item.unconfirmed ? `. ${wordsReader(item)} didn’t confirm.` : ''}` };
    // Only a reply an older Pane took as a question.
    case 'question':
      return { tone: 'warning', text: `Taken as a question: ${status?.text ?? `${sentenceStart(replyReader(item))} is getting more context`}${status?.text.includes(':') ? '' : '…'}` };
    case 'sent':
      return { tone: 'success', text: `Sent to ${reply.reader?.name ?? askingAgent(item)}` };
    case 'unread':
      return status?.kind === 'unread' ? { tone: 'warning', text: 'No agent can read replies right now. You can still pick an option.' } : null;
  }
}

/** The chip on an approval's row, at a glance. */
export type CardChip = { tone: 'info' | 'success'; text: string } | null;

export function cardChip(item: NotifyItem): CardChip {
  if (item.state === 'answered') return { tone: 'success', text: 'Answered' };
  if (item.state !== 'waiting') return null;
  if (item.readyAgain !== undefined) return { tone: 'info', text: item.talk?.length ? `${wordsReader(item)} replied` : 'Updated · ready again' };
  return null;
}

/** With its agent: Send moves past it (J14), and it counts nowhere until it is back. */
export function isBeingRead(item: NotifyItem): boolean {
  return approvalHolder(item) === 'agent';
}

/** What brought a card back while the person was elsewhere, as the time they last saw it at: a reply, or its agent's trouble. */
export function backAt(item: NotifyItem): number | undefined {
  if (item.state !== 'waiting' || !item.talk?.length) return undefined;
  return item.readyAgain ?? (agentTrouble(item) ? unansweredWords(item).at(-1)?.at : undefined);
}

/** The column's tabs, in order (D-224): Decide, Explainer, each reference. */
export type CardTab =
  | { kind: 'qa'; key: 'qa'; label: string }
  | { kind: 'summary'; key: 'summary'; label: string }
  | { kind: 'link'; key: string; label: string; link: NotifyLink; index: number };

export type LinkCardTab = Extract<CardTab, { kind: 'link' }>;

/** The header's tabs: two or more files share one, with their count. */
export type HeaderTab = CardTab | { kind: 'files'; key: 'files'; label: 'Files'; count: number };

/** `more`: files the card counts but doesn't link (a to-do's other attachments). */
export function headerTabs(tabs: readonly CardTab[], more = 0): HeaderTab[] {
  const count = tabs.filter(tab => tab.kind === 'link').length + more;
  if (count < 2) return [...tabs];
  const first = tabs.findIndex(tab => tab.kind === 'link');
  return tabs.flatMap((tab, at): HeaderTab[] => {
    if (tab.kind !== 'link') return [tab];
    return at === first ? [{ kind: 'files', key: 'files', label: 'Files', count }] : [];
  });
}

export function cardTabs(item: NotifyItem): CardTab[] {
  const tabs: CardTab[] = [
    { kind: 'qa', key: 'qa', label: 'Decide' },
    { kind: 'summary', key: 'summary', label: 'Explainer' },
  ];
  (item.links ?? []).forEach((link, index) => tabs.push({ kind: 'link', key: `link:${index}:${link.label}`, label: link.label, link, index }));
  return tabs;
}

/**
 * Where a to-do's approval is from, by the to-do (D-408): "T-14 · Build the sheet and approval keys".
 * Its Session is the to-do's own, hidden from the sidebar, so the to-do names it instead.
 */
export function todoPlace(item: Pick<NotifyItem, 'todo' | 'machineId' | 'machine'>): string | undefined {
  // Another machine's to-do names its machine (T-51): "T-28 · tylers-macbook-pro · Phone-number sign-up".
  return item.todo ? `${todoRefOfItem(item)} · ${item.todo.title}` : undefined;
}

/** "doozy-overhaul asks · relayed · Doozy · tylers-mac-mini": who asked, from where. */
export function askedBy(item: NotifyItem): string[] {
  // A to-do's own Session is hidden (D-409): its orchestrator is "orchestrator", and the to-do names where.
  const place = todoPlace(item);
  const orchestrator = item.source.session?.orchestrator ? (place ? 'orchestrator' : `${item.source.session.name} orchestrator`) : undefined;
  const parts = [`${orchestrator ?? item.source.name} asks`];
  if (item.relayedBy) parts.push(`relayed by ${item.relayedBy.name}`);
  const session = item.source.session?.name ?? (item.connected?.kind === 'session' ? item.connected.name : undefined);
  if (place) parts.push(place);
  else if (session && !item.source.session?.orchestrator) parts.push(session);
  if (item.machine) parts.push(item.machine);
  return parts;
}

/**
 * Items open for a Session (its own, its workers', an old Autopilot item about it; not dismissed), newest first (T-88): from
 * the machine it is on (`todos.machineId`, T-51), and not from a machine gone offline, whose cards wait in
 * Approvals until it is back. With `held`, an answer that can still be undone counts too: the board's list.
 */
export function sessionApprovals(items: readonly NotifyItem[], sessionId: string, todos: TodoApprovalScope = EMPTY_TODO_SCOPE, held = false): NotifyItem[] {
  return items
    .filter(item => (isOpenForSession(item) || (held && item.state === 'sent')) && !item.relay && item.staleSince === undefined && !item.unreachable && machineOfItem(item) === todos.machineId
      && (item.source.session?.id === sessionId || (item.connected?.kind === 'session' && item.connected.id === sessionId) || inTodoScope(item, todos)))
    .sort(newestFirst);
}

/**
 * What a Session's open column does with its card (T-51): keeps it, unless the card is from another machine
 * than the Session's or its machine went offline, when the next of the Session's cards takes its place, or the
 * column closes. An answered card stays (its receipt shows); only the card's machine or reach moves it on.
 */
export function sessionColumnNext(selected: NotifyItem | undefined, waiting: readonly NotifyItem[], machineId: string): { keep: true } | { open: string } | { close: true } {
  if (!selected || (!selected.unreachable && machineOfItem(selected) === machineId)) return { keep: true };
  const next = firstToOpen(waiting.filter(item => item.id !== selected.id));
  return next ? { open: next.id } : { close: true };
}

/** "1 ready": how many of these came back updated and wait again. */
export function readyCount(items: readonly NotifyItem[]): number {
  return items.filter(item => item.state === 'waiting' && item.readyAgain !== undefined).length;
}

/** Which approval a Session's count opens: its newest ready-again one, else its first waiting one (J15). */
export function firstToOpen(items: readonly NotifyItem[]): NotifyItem | undefined {
  const ready = items.filter(item => item.readyAgain !== undefined).sort((a, b) => (b.readyAgain ?? 0) - (a.readyAgain ?? 0));
  return ready[0] ?? items.find(item => !isBeingRead(item)) ?? items[0];
}

/**
 * The approvals a chat's compact card pages through (P5, P6): waiting on the person, not the
 * chat's own bridged question (AskUserQuestion or a permission prompt from that same chat, which
 * the chat already shows as Claude's card), and not one an agent is reading a reply to, until it
 * comes back ready again.
 */
export function dockApprovals(items: readonly NotifyItem[], chatPanelId?: string, dismissed: Readonly<Record<string, string>> = {}): NotifyItem[] {
  return items.filter(item => !bridgedFrom(item, chatPanelId) && !isBeingRead(item)
    && dismissed[item.id] !== dockKey(item));
}

/** What a Dismiss in a chat's dock holds onto (Q-389): a new version, reply, ready-again or comment brings the card back. */
export function dockKey(item: NotifyItem): string {
  return `${item.version ?? 0}:${item.reply?.id ?? ''}:${item.readyAgain ?? ''}:${timesSaid(item)}`;
}

/** A question the chat tab itself asked (its AskUserQuestion or permission prompt), copied to Approvals. */
export function bridgedFrom(item: NotifyItem, chatPanelId: string | undefined): boolean {
  return chatPanelId !== undefined && item.source.panelId === chatPanelId && Boolean(item.replyIsAnswer || item.optionsOnly || item.agentPrompt);
}

/** The key ReplyStatusLine dismisses a line by: the reply, or the ready-again version. */
export function statusKey(item: NotifyItem): string {
  return item.reply?.id ?? `ready:${item.id}:${item.readyAgain ?? ''}`;
}

/**
 * The chat's status line after a send (P7, D-344): the Session's approval the person replied to
 * most recently, while its reply is being read, asked about or came back ready again, or once it
 * was taken as the answer. A Dismiss (item id → its `statusKey`) hides the line until a newer
 * reply or ready-again comes: it never hands the line to an older approval (#1944).
 */
export function latestReplied(items: readonly NotifyItem[], sessionId: string, dismissed: Readonly<Record<string, string>> = {}): NotifyItem | undefined {
  // An --update clears the reply it answers, so a ready-again approval is found by readyAgain alone.
  const newest = items
    .filter(item => (item.reply || item.readyAgain !== undefined)
      && (item.source.session?.id === sessionId || (item.connected?.kind === 'session' && item.connected.id === sessionId))
      && ((item.state === 'waiting' && (item.reply?.state === 'reading' || item.reply?.state === 'question' || item.reply?.state === 'unread' || item.readyAgain !== undefined))
        || (item.state === 'answered' && item.reply?.state === 'answer')))
    .sort((a, b) => (b.readyAgain ?? b.reply?.at ?? 0) - (a.readyAgain ?? a.reply?.at ?? 0))[0];
  return newest && dismissed[newest.id] !== statusKey(newest) ? newest : undefined;
}

/** "3 references": the card's links. */
export function referenceCount(item: Pick<NotifyItem, 'links'>): string | undefined {
  const count = item.links?.length ?? 0;
  return count ? `${count} reference${count === 1 ? '' : 's'}` : undefined;
}
