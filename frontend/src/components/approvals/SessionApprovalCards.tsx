import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, CircleAlert, Clock, Eye, Navigation, Sparkles, X } from 'lucide-react';
import type { NotifyItem } from '../../../../shared/types/notify';
import { approvalTime } from '../../../../shared/approvalOrder';
import { approvalStatus, approvalQn, troubleLine, waitingLine, type ApprovalStatus } from '../../../../shared/approvalStatus';
import { agentTrouble, backNote, timesSaid, troubleHelp, wordsReader } from '../../../../shared/approvalTalk';
import { cn } from '../../utils/cn';
import { runNotify, selectNotifyItems, useNotifyStore } from '../../stores/notifyStore';
import { openSessionApproval, useApprovalColumnStore } from '../../stores/approvalColumnStore';
import { relativeAge } from '../notify/notifyFormat';
import { Tooltip } from '../ui/Tooltip';
import { useNow } from '../notify/useNow';
import { questionsOf } from '../../../../shared/approvalReply';
import { dockApprovals, dockKey, isBeingRead, latestReplied, referenceCount, statusKey } from './approvalCard';
import { useSessionApprovals } from './useSessionApprovals';
import { ApprovalKeyTip } from './ApprovalColumn';
import { whenShown } from './approvalKeys';
import { APPROVAL_COLUMN } from './approvalDom';
import { focusChatSoon } from '../../services/regionFocus';
import { useHotkeyStore } from '../../stores/hotkeyStore';
import { useTodosStore } from '../../stores/todosStore';
import { todoRefOf } from '../../../../shared/sessionTodos';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';

/**
 * A Session chat's approvals (P6, D-347): one compact card at a time above the composer, its
 * title and subtitle across the card, and ‹ n of m ›, the reference count and Open on a bottom
 * row. The options live in the column on the right, which Open shows; the two pagers stay in
 * step. Above it, one line says which approvals wait on their agent, and what came back meanwhile (P7). The chat's own AskUserQuestion is left out: the chat already shows Claude's card (P5).
 */
export function SessionApprovalCards({ sessionId, chatPanelId }: { sessionId: string; chatPanelId?: string }) {
  const waiting = useSessionApprovals(sessionId);
  // Its to-dos' approvals dock here too (T-22); each names its to-do (T-24).
  const todoRows = useTodosStore((state) => state.snapshot?.rows);
  const chat = chatPanelId ?? `session:${sessionId}`;
  const dismissed = useApprovalColumnStore((state) => state.docked[chat]);
  const pager = useMemo(() => dockApprovals(waiting, chatPanelId, dismissed), [waiting, chatPanelId, dismissed]);
  const openId = useApprovalColumnStore((state) => state.open[`session:${sessionId}`]?.itemId);
  const [shownId, setShownId] = useState<string | undefined>();
  // The open card leads; else the one last paged to, while it still waits; else the first.
  // A card that comes back from its agent waits its turn: it never takes the place of the one shown.
  const lastShown = useRef<string | undefined>(undefined);
  const first = pager[0] && timesSaid(pager[0]) > 0 ? pager.find((item) => item.id === lastShown.current) ?? pager[0] : pager[0];
  const currentId = [openId, shownId].find((id) => id !== undefined && pager.some((item) => item.id === id)) ?? first?.id;
  useEffect(() => {
    lastShown.current = currentId;
    // One paged to that left for its agent doesn't take its place back either.
    if (shownId !== undefined && shownId !== currentId && shownId !== openId) setShownId(undefined);
  }, [currentId, shownId, openId]);
  const index = Math.max(0, pager.findIndex((item) => item.id === currentId));
  const item = pager[index];
  const step = (direction: 1 | -1) => {
    if (pager.length < 2) return;
    const next = pager[(index + direction + pager.length) % pager.length];
    setShownId(next.id);
    // The column's pager follows when it's open.
    if (openId) openSessionApproval(sessionId, next.id);
  };
  const cardsRef = useRef<HTMLDivElement>(null);
  const status = <SessionLine sessionId={sessionId} approvals={waiting} shown={item} openId={openId} />;
  if (!item) return <div className="mx-auto w-full max-w-[var(--thread-max-width)] px-6 pb-2 empty:hidden">{status}</div>;
  return (
    <div ref={cardsRef} className="mx-auto flex w-full max-w-[var(--thread-max-width)] flex-col gap-2 px-6 pb-2" data-testid="session-approval-cards">
      {status}
      <CompactCard item={item} here={item.source.panelId === chatPanelId} todoRef={todoRefOf(item, todoRows ?? [], sessionId)} index={index} total={pager.length} open={item.id === openId} onStep={step}
        onOpen={(tab) => {
          const surface = `session:${sessionId}` as const;
          useApprovalColumnStore.getState().openApproval(surface, item.id, tab);
          // The person asked for the card beside the chat: focus (and ⌘F) goes with it.
          whenShown(() => document.querySelector<HTMLElement>(`${APPROVAL_COLUMN}[data-surface="${CSS.escape(surface)}"][data-item-id="${CSS.escape(item.id)}"]`), (column) => column.focus({ preventScroll: true }));
        }}
        onDismiss={() => {
          // Same as Dismiss elsewhere: no answer, it leaves the strip and keeps waiting in Approvals.
          // This chat leaves it out until it changes (a new version, reply or ready-again).
          const columns = useApprovalColumnStore.getState();
          const hadFocus = cardsRef.current?.contains(document.activeElement) ?? false;
          // The next card takes its place (the one before, when it was last), and the focus with it.
          // After the first card the next one leads once nothing is pinned (as a changed item that
          // comes back does), so a card paged to earlier, through either pager, lets go.
          const next = pager[index + 1] ?? pager[index - 1];
          setShownId(index > 0 ? next?.id : undefined);
          if (item.state === 'waiting') runNotify({ type: 'dismiss', id: item.id });
          columns.dismissDocked(chat, item.id, dockKey(item));
          if (item.id === openId) columns.close(`session:${sessionId}`);
          if (!hadFocus) return;
          // None left: the chat's message box.
          if (!next) { focusChatSoon(chatPanelId); return; }
          whenShown(() => cardsRef.current?.querySelector<HTMLElement>(`[data-testid="session-approval-card"][data-item-id="${CSS.escape(next.id)}"]`) ?? null, (card) => card.focus());
        }} />
    </div>
  );
}

function CompactCard({ item, here, todoRef, index, total, open, onStep, onOpen, onDismiss }: {
  item: NotifyItem; /** Its agent is this chat's. */ here: boolean; todoRef?: string; index: number; total: number; open: boolean; onStep: (direction: 1 | -1) => void; onOpen: (tab?: string) => void; onDismiss: () => void;
}) {
  const now = useNow();
  const count = questionsOf(item).length;
  const qn = approvalQn(item);
  // A to-do's card names the to-do; its hidden Session's orchestrator is then just "orchestrator" (T-24).
  const who = item.source.autopilot ? 'Autopilot' : item.source.session?.orchestrator ? (todoRef ? 'orchestrator' : `${item.source.session.name} orchestrator`) : item.source.name;
  const references = referenceCount(item);
  const openKeys = useHotkeyStore((state) => state.hotkeys.get('open-session-approval')?.keys ?? '');
  const stepButton = 'inline-flex h-6 w-6 items-center justify-center rounded-md border border-border-secondary text-text-secondary hover:bg-surface-hover disabled:opacity-40';
  return (
    // The card open on the right gets a darker neutral outline and an "Open" label; blue stays for
    // whichever side has keyboard focus (D-336, D-343).
    // Focusable itself, for the focus Dismiss hands on from the card before it.
    <div tabIndex={-1} className={cn('pane-copyable rounded-2xl bg-surface-primary px-4 pb-2.5 pt-3 shadow-card outline-none ring-1 focus-visible:ring-2 focus-visible:ring-focus-ring-subtle', open ? 'ring-text-tertiary' : item.source.autopilot ? 'ring-autopilot-border' : 'ring-border-secondary')}
      data-testid="session-approval-card" data-item-id={item.id} data-open={open || undefined}>
      <div className="flex items-center gap-1.5 text-[12.5px] text-text-tertiary">
        {/* Fixed box: the icon swaps, never its size. */}
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center" aria-hidden="true">
          {item.source.autopilot ? <Navigation className="h-3.5 w-3.5 text-autopilot" /> : <CircleAlert className="h-3.5 w-3.5 text-status-warning" />}
        </span>
        {qn && <span className="shrink-0 font-semibold text-status-warning-on-tint">{qn}</span>}
        <span className="min-w-0 truncate" data-testid="session-approval-card-meta">{[qn ? '' : 'Approval', todoRef, who === todoRef ? '' : who, count > 1 ? `${count} questions` : count === 1 ? '1 question' : '', approvalTime(item, (at) => relativeAge(at, now))].filter(Boolean).join(' · ')}</span>
        {open && <span className="ml-auto shrink-0 rounded-md bg-surface-secondary px-1.5 py-px text-[11px] font-semibold text-text-secondary" data-testid="session-approval-card-open-label">Open</span>}
        <Tooltip content="Dismiss: it stays in Approvals" side="top">
          <button type="button" onClick={onDismiss} aria-label="Dismiss"
            className={cn('-mr-1.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary', !open && 'ml-auto')}
            data-testid="session-approval-card-dismiss">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      <p className="mt-1 line-clamp-2 text-[15px] font-semibold leading-snug text-text-primary" data-testid="session-approval-card-title">{item.title}</p>
      <CardNote item={item} here={here} />
      {item.context && !hasNote(item) && <p className="line-clamp-2 text-[13.5px] leading-snug text-text-secondary" data-testid="session-approval-card-subtitle">{item.context}</p>}
      <div className="mt-2 flex items-center gap-1.5 text-[13px]">
        <button type="button" className={stepButton} aria-label="Previous approval" disabled={total < 2} onClick={() => onStep(-1)} data-testid="session-approval-card-prev"><ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /></button>
        <span className="tabular-nums text-text-tertiary" data-testid="session-approval-card-pager"><span className="font-semibold text-text-primary">{index + 1}</span> of {total}</span>
        <button type="button" className={stepButton} aria-label="Next approval" disabled={total < 2} onClick={() => onStep(1)} data-testid="session-approval-card-next"><ChevronRight className="h-3.5 w-3.5" aria-hidden="true" /></button>
        {total > 1 && (
          <span className="ml-1 flex items-center gap-1" aria-hidden="true">
            {Array.from({ length: Math.min(total, 8) }, (_, at) => (
              <span key={at} className="flex h-2 w-2 items-center justify-center"><span className={cn('h-1.5 w-1.5 rounded-full', at === index ? 'bg-interactive' : 'bg-border-hover')} /></span>
            ))}
          </span>
        )}
        <span className="ml-auto flex min-w-0 items-center gap-1 text-text-tertiary">
          {references && <span className="truncate">{references} ·</span>}
          <button type="button" className="shrink-0 hover:text-text-primary hover:underline" onClick={() => onOpen('summary')} data-testid="session-approval-card-summary">Explainer</button>
        </span>
        {!open && (
          // The tooltip names the key that opens it from the chat (⌥⌘A); no badge (D-381).
          <Tooltip content={<ApprovalKeyTip label="Open" keys={openKeys ? formatKeyDisplay(openKeys) : ''} />} side="top">
            <button type="button" onClick={() => onOpen()}
              className="ml-2 inline-flex h-7 shrink-0 items-center gap-0.5 rounded-lg bg-interactive px-3 text-[13px] font-medium text-text-on-interactive hover:bg-interactive-hover" data-testid="session-approval-card-open">
              Open <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

const hasNote = (item: NotifyItem) => (item.readyAgain !== undefined && item.talk?.at(-1)?.by !== undefined) || backNote(item) !== null;

/** On a card that came back, in its subtitle's place: the agent's reply, or why there is none. */
function CardNote({ item, here }: { item: NotifyItem; here: boolean }) {
  const back = backNote(item);
  const said = item.readyAgain === undefined ? undefined : item.talk?.at(-1);
  if (!back && !said?.by) return null;
  const Icon = back ? back.tone === 'warning' ? CircleAlert : Eye : Sparkles;
  return (
    <p className={cn('flex gap-1.5 text-[13.5px] leading-snug', back?.tone === 'warning' ? 'text-status-warning-on-tint' : 'text-text-secondary')} data-testid="session-approval-card-note" data-tone={back?.tone ?? 'info'}>
      <span className={cn('mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center', !back && 'text-status-info-on-tint')} aria-hidden="true"><Icon className="h-3.5 w-3.5" /></span>
      <span className="line-clamp-2 min-w-0">{back ? back.tone === 'warning' ? troubleHelp(item, here) : `${back.text}.`
        : <><span className="font-medium text-status-info-on-tint">{wordsReader(item)} replied</span> · {said?.text}</>}</span>
    </p>
  );
}

// The line floats over the chat's conversation in the dock, so each tint is mixed onto the card
// surface rather than over transparent: the conversation never shows through it (T-137).
const LINE_TONE = {
  muted: 'bg-surface-tertiary text-text-secondary',
  warning: 'bg-[color-mix(in_srgb,var(--color-status-warning)_10%,var(--color-surface-primary))] text-status-warning-on-tint',
  info: 'bg-[color-mix(in_srgb,var(--color-status-info)_10%,var(--color-surface-primary))] text-status-info-on-tint',
  success: 'bg-[color-mix(in_srgb,var(--color-status-success)_10%,var(--color-surface-primary))] text-status-success-on-tint',
} satisfies Record<ApprovalStatus['tone'], string>;

/** Which approval the line is about and what it says; `dismiss` where it can go on its own. */
interface Line {
  id: string;
  kind: string;
  tone: ApprovalStatus['tone'];
  icon: typeof Clock;
  text: string;
  more?: number;
  open: string;
  dismiss?: string;
}

/**
 * The one line above the card, for the approvals that aren't it: a reply on another, an agent that can't
 * answer one, those its agent still has, else how the last reply was taken. With an approval open on the
 * right, the news of another shows there (ApprovalColumn).
 */
function sessionLine({ items, approvals, shown, openId, dismissed, sessionId, now }: {
  items: readonly NotifyItem[]; approvals: readonly NotifyItem[]; shown?: NotifyItem; openId?: string; dismissed?: Readonly<Record<string, string>>; sessionId: string; now: number;
}): Line | null {
  const others = openId ? [] : approvals.filter((item) => item.id !== shown?.id);
  const replied = others.filter((item) => item.readyAgain !== undefined && item.talk?.length && dismissed?.[item.id] !== statusKey(item))
    .sort((a, b) => (b.readyAgain ?? 0) - (a.readyAgain ?? 0))[0];
  if (replied) return { id: replied.id, kind: 'replied', tone: 'info', icon: Sparkles, text: `${wordsReader(replied)} replied · ${approvalQn(replied) ?? replied.title}`, open: 'Open', dismiss: statusKey(replied) };
  // The card in view says it for itself, and one agent's trouble is the same on each of its cards.
  const trouble = shown && agentTrouble(shown) ? null : troubleLine(others);
  if (trouble) return { ...trouble, kind: 'trouble', icon: CircleAlert, open: 'Open' };
  const held = waitingLine(approvals, now);
  if (held) return { ...held, kind: 'waiting', icon: Clock, text: `${held.text} · ${relativeAge(held.since ?? now, now)}`, open: 'Open' };
  const last = latestReplied(items, sessionId, dismissed);
  const status = last && !isBeingRead(last) && !(last.readyAgain !== undefined && last.talk?.length) ? approvalStatus(last, true) : null;
  if (!last || !status) return null;
  const icon = status.kind === 'taken' || status.kind === 'sent' ? Check : status.kind === 'ready-again' ? Sparkles : CircleAlert;
  return { id: last.id, kind: status.kind, tone: status.tone, icon, text: status.text, open: 'Reopen', dismiss: status.kind === 'unread' ? undefined : statusKey(last) };
}

function SessionLine({ sessionId, approvals, shown, openId }: { sessionId: string; approvals: readonly NotifyItem[]; shown?: NotifyItem; openId?: string }) {
  const items = useNotifyStore(selectNotifyItems);
  const dismissed = useApprovalColumnStore((state) => state.statusDismissed[sessionId]);
  const line = sessionLine({ items, approvals, shown, openId, dismissed, sessionId, now: useNow() });
  if (!line) return null;
  const { id, kind, tone, icon: Icon, text, more, open, dismiss } = line;
  return (
    <div className={cn('flex items-center gap-2 rounded-xl px-3.5 py-2 text-[13.5px]', LINE_TONE[tone])} role="status" data-testid="session-approval-status" data-kind={kind} data-tone={tone} data-item-id={id}>
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center" aria-hidden="true"><Icon className="h-3.5 w-3.5" /></span>
      <span className="min-w-0 flex-1 truncate">{text}{more ? ` · ${more} more` : ''}</span>
      {id === openId
        ? <span className="shrink-0 rounded-md bg-surface-primary px-1.5 py-px text-[11px] font-semibold text-text-secondary">Open</span>
        : <button type="button" className="shrink-0 font-medium text-interactive hover:underline" data-testid="session-approval-status-reopen" onClick={() => openSessionApproval(sessionId, id)}>{open}</button>}
      {dismiss && (
        <button type="button" aria-label="Dismiss" onClick={() => useApprovalColumnStore.getState().dismissStatus(sessionId, id, dismiss)} className="shrink-0 text-text-tertiary hover:text-text-primary"><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
      )}
    </div>
  );
}
