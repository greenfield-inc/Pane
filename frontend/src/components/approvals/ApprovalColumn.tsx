import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AppWindow, ArrowLeft, BookOpen, Check, ChevronLeft, ChevronRight, CircleAlert, FileText, GitPullRequest, Globe, Loader2, MessageSquare, Sparkles, X } from 'lucide-react';
import { isTabLink, mainTabLink, notifyAnswerCommand, type NotifyCommand, type NotifyItem, type NotifyLink } from '../../../../shared/types/notify';
import { ApprovalTabLink } from './ApprovalTabLink';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { cn } from '../../utils/cn';
import { runNotify, sendNotify, useNotifyStore } from '../../stores/notifyStore';
import { canAdvanceTo } from './approvalAdvance';
import { todoRefOfItem } from '../../stores/todosStore';
import { approvalLinkScope, resolveApprovalLink } from './approvalLink';
import { leadingQn } from '../../../../shared/autopilotDecision';
import { useAllMachinesStore } from '../../stores/allMachinesStore';
import { useApprovalColumnStore, type ApprovalSurface } from '../../stores/approvalColumnStore';
import { AutopilotDocument, AutopilotWebPage } from '../autopilot/AutopilotDocument';
import { isLightTheme, useTheme } from '../../contexts/ThemeContext';
import { sentenceStart } from '../../../../shared/approvalStatus';
import { readSummaryPage, type SummaryRead } from './summaryPage';
import { SUMMARY_FRAME_SANDBOX, withSummaryPolicy } from '../../../../shared/utils/summaryPolicy';
import { MachineDocument } from './MachineContext';
import { linkedFileReadsHere } from './machineDoc';
import { ItemCloseForm, NotifyCard } from '../notify/NotifyCard';
import { relayReadOnlyLine } from './approvalGroups';
import { relativeAge } from '../notify/notifyFormat';
import { Tooltip } from '../ui/Tooltip';
import { Kbd } from '../ui/Kbd';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { useHotkeyStore } from '../../stores/hotkeyStore';
import { registerApprovalSend } from './approvalSend';
import { useCommittedRef } from '../../hooks/useCommittedRef';
import { useNow } from '../notify/useNow';
import { FindBar } from '../find/FindBar';
import { Bone, Skeleton, SkeletonSwap, LoadingStatus } from '../ui/Skeleton';
import { approvalFindId, useSurfaceFind } from '../find/surfaceFind';
import { noteFindInteraction } from '../find/findRouter';
import { isTypingTarget } from '../../utils/typingTarget';
import { enterHeld, holdEnterUntilReleased } from './heldEnter';
import { choiceStep, highlightOf, isChoiceEnter, stepHighlight } from './choiceCursor';
import { ReminderSnoozeLink, openItemTodo } from '../todos/ReminderSnoozeLink';
import { Dropdown, type DropdownItem } from '../ui/Dropdown';
import { approvalTabMenu, type ApprovalTabActions } from './approvalTabMenu';
import { copyTerminalText } from '../../utils/terminalClipboard';
import { isMac, isWindows } from '../../utils/platformUtils';
import { showActionError } from '../../stores/errorStore';
import { notifyReadsFilesHere } from '../../stores/notifyStore';
import { ExpandableRegion } from '../expand/ExpandableRegion';
import { ExpandButton } from '../expand/ExpandButton';
import { approvalExpandId, useIsExpanded } from '../../stores/expandedTabStore';
import {
  askedBy, cardChip, cardTabs, dotTone, markedQuestions, previousVersion, replyLine,
  type CardChip, type CardQuestion, type CardTab, type ReplyLine,
} from './approvalCard';
import { canSendReply, missesWords, needsText, optionBox, pickedAnswer, pickedWords, questionsOf, replyBeingRead, standingPicks } from '../../../../shared/approvalReply';
import { approvalDraft, setBoxText } from '../../stores/approvalDrafts';
import { APPROVAL_COLUMN_ID, APPROVAL_REPLY_BOX_ID, approvalStepProps } from './approvalDom';
import { ApprovalCardMotion } from './ApprovalCardMotion';
import { noteSwitchIntent, type ApprovalDone } from './approvalMotion';
import { endsTextSelection, notePress } from '../../utils/textSelection';
import { ReplyBox } from './ReplyBox';
import { useApprovalReply } from './useApprovalReply';
import { useReplyDrop } from './useReplyDrop';
import { replyAttachTarget, replyWithAttachments, useReplyAttachments } from './replyAttachments';
import { isImeComposing } from '../../utils/ime';

/**
 * The approval column (P3, D-243): one tabbed column, shared by a Session, Autopilot and the
 * Approvals screen. Decide first, with the pager and one reply box; then Explainer,
 * each reference, and the chat where it was asked.
 */
export interface ApprovalColumnProps {
  surface: ApprovalSurface;
  /** The approval shown. */
  itemId: string;
  /** What the pager walks, in order. */
  order: readonly string[];
  onSelect: (itemId: string) => void;
  /** "Doozy approvals", "Approvals", "Autopilot". */
  groupLabel: string;
  /** ✕'s words ("Back to doozy-overhaul", "Close split", "Back to the Stack"); none: no ✕. */
  closeLabel?: string;
  onClose?: () => void;
  /** The panel the person is already in: its origin tab is left out. */
  inChat?: string;
  /** The chat where it was asked, for the origin tab. */
  renderOrigin?: (item: NotifyItem) => ReactNode;
  /**
   * Beside a split (a Session's column): whether keyboard focus is in it. Its active tab then
   * carries the accent only while it has focus, like a split's (D-249, D-335). Unset: always.
   */
  focused?: boolean;
  /** The items to read instead of the Notify store's (tests). */
  items?: readonly NotifyItem[];
  /**
   * After an accepted Send (an answer or a reply) or Close (with a reason or none): the column moves
   * on to the next approval, or goes back (P7, D-344, T-88). Every way of finishing a card ends here.
   */
  onDone?: (done: Exclude<ApprovalDone, 'dismissed'>) => void;
}

const NO_KEYS: ReadonlySet<string> = new Set();
const REVEAL_LABEL = isMac() ? 'Reveal in Finder' : isWindows() ? 'Show in Explorer' : 'Show in folder';

/**
 * What a reference tab's menu does on this screen (T-153): the desktop copies, reveals and opens
 * through main; the web app only copies, since its files and browser are the host's.
 */
function tabActions(askingPaneId: string | undefined): ApprovalTabActions {
  const copy = (text: string) => { void copyTerminalText(text); };
  const api = globalThis.window?.electronAPI;
  if (!api || !notifyReadsFilesHere()) return { copy };
  // Main answers a failure as `{ success: false, error }` as often as it throws (F-3): both say why.
  const reportFailure = (title: string) => (result: ActionResult | null | undefined) => {
    if (result?.success === false) showActionError(title, new Error(result.error || 'Pane did not say why.'));
  };
  return {
    copy,
    openExternal: (url) => {
      void api.openExternal(url).then(reportFailure('Could not open the page'), error => showActionError('Could not open the page', error));
    },
    // The asking Pane turns a stored path (a WSL project's, say) into one this computer can show.
    reveal: (path) => {
      void api.invoke('app:showItemInFolder', path, askingPaneId).then(reportFailure('Could not show the file'), error => showActionError('Could not show the file', error));
    },
    openInPane: (paneId, target) => {
      void api.invoke('runpane:panels:open', { paneId, ...target, placement: 'split', source: 'user' })
        .catch(error => showActionError('Could not open it in a Pane tab', error));
    },
  };
}


/** What main's openExternal and app:showItemInFolder answer. */
interface ActionResult {
  success: boolean;
  error?: string;
}

/** Below this width the header keeps the pager and ✕, and drops the group's name, the dots and the chip. */
const NARROW_PX = 520;

/** Whether the column is narrow, measured as it is, since it takes the width of what it covers. */
function useNarrow(): [RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < NARROW_PX));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, narrow];
}

const TONE_TEXT = {
  muted: 'text-text-secondary',
  success: 'text-status-success-on-tint',
  warning: 'text-status-warning-on-tint',
  info: 'text-status-info-on-tint',
} satisfies Record<ReplyLine['tone'], string>;
const TONE_BOX = {
  muted: 'bg-surface-tertiary',
  success: 'bg-status-success/10',
  warning: 'bg-status-warning/10',
  info: 'bg-status-info/10',
} satisfies Record<ReplyLine['tone'], string>;

export function ApprovalColumn({ surface, itemId, order, onSelect, groupLabel, closeLabel, onClose, inChat, renderOrigin, focused, items: given, onDone }: ApprovalColumnProps) {
  const stored = useNotifyStore((state) => state.snapshot?.items);
  const items = given ?? stored;
  const byId = useMemo(() => new Map((items ?? []).map((item) => [item.id, item])), [items]);
  const open = useApprovalColumnStore((state) => state.open[surface]);
  const setTab = useApprovalColumnStore((state) => state.setTab);
  const openNested = useApprovalColumnStore((state) => state.openNested);
  const item = byId.get(itemId);
  const nested = open?.itemId === itemId && open.nested ? byId.get(open.nested) : undefined;
  const allTabs = useMemo(() => (item ? cardTabs(item, inChat) : []), [item, inChat]);
  const tab = allTabs.find((candidate) => candidate.key === (open?.itemId === itemId ? open.tab : 'qa')) ?? allTabs[0];
  // Reference tabs closed from their menu (T-153), per approval; a References chip opens one again.
  const [closedTabs, setClosedTabs] = useState<{ itemId: string; keys: ReadonlySet<string> }>({ itemId, keys: new Set() });
  const closed = closedTabs.itemId === itemId ? closedTabs.keys : NO_KEYS;
  const tabs = useMemo(() => allTabs.filter((candidate) => !closed.has(candidate.key) || candidate.key === tab?.key), [allTabs, closed, tab?.key]);
  // Refresh on a page's tab shows it again from the start.
  const [reloads, setReloads] = useState<Record<string, number>>({});
  const activeMachineId = useAllMachinesStore((state) => state.entries.find((entry) => entry.active)?.id ?? LOCAL_MACHINE_ID);
  const openTab = (key: string) => {
    if (closed.has(key)) setClosedTabs({ itemId, keys: new Set([...closed].filter((other) => other !== key)) });
    setTab(surface, itemId, key);
  };
  const menuFor = (candidate: CardTab): DropdownItem[] => {
    if (!item || candidate.kind !== 'link') return [];
    const key = candidate.key;
    return approvalTabMenu(candidate.link, {
      paneId: item.source.paneId,
      fileHere: linkedFileReadsHere(item, activeMachineId),
      machine: otherMachine(item),
      revealLabel: REVEAL_LABEL,
      refresh: 'url' in candidate.link && !isTabLink(candidate.link) ? () => setReloads((current) => ({ ...current, [key]: (current[key] ?? 0) + 1 })) : undefined,
      close: () => {
        setClosedTabs({ itemId, keys: new Set([...closed, key]) });
        if (tab?.key === key) setTab(surface, itemId, 'qa');
      },
    }, tabActions(item.source.paneId));
  };
  const pager = order.includes(itemId) ? order : [...order, itemId];
  const index = pager.indexOf(itemId);
  const noteAdvanced = useApprovalColumnStore((state) => state.noteAdvanced);
  // The person paging or picking on their own ends the "Sent" line the column moved on with (T-88).
  const select = (id: string) => {
    noteAdvanced(surface, null);
    onSelect(id);
  };
  const step = (direction: 1 | -1) => {
    if (pager.length < 2) return;
    const to = pager[(index + direction + pager.length) % pager.length];
    noteSwitchIntent(surface, { to, dir: direction });
    select(to);
  };
  const advancedFrom = useApprovalColumnStore((state) => state.advanced[surface]);
  const sentBefore = advancedFrom && advancedFrom !== itemId ? byId.get(advancedFrom) : undefined;
  // "3 left": what still waits on the person in this column, the card shown included (T-88).
  const left = pager.filter((id) => { const other = byId.get(id); return other !== undefined && canAdvanceTo(other); }).length;
  const [rootRef, narrow] = useNarrow();
  // ⇧↩ and J/K (T-113) from the card itself, its pager or its tabs go to its Decide tab (T-88); a
  // nested card (an approval it links to) takes its own keys inside itself.
  const sendRecommendedFromCard = useRef<((event: React.KeyboardEvent) => void) | null>(null);
  const cardKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    pagerKey(event, step);
    if (event.target instanceof Element && event.target.closest(DECIDE_ROOT)) return;
    sendRecommendedFromCard.current?.(event);
  };
  // A page, file or the Explainer can expand to fill the main content (T-161); the Decide tab and a link to another approval can't.
  const expandId = tab && canExpand(tab) ? approvalExpandId(surface, item?.id ?? itemId, tab.key) : undefined;
  // ⌘F searches what the column shows; on the Approvals screen, the screen searches it with its list.
  useSurfaceFind(approvalFindId(surface), rootRef, surface !== 'approvals');
  const expanded = useIsExpanded(expandId ?? '');
  const expandedBar = expanded && <FindBar panelId={approvalFindId(surface)} />;
  // A card opened here (from a chat's card, the list, the pager) is what ⌘F searches next.
  useEffect(() => { noteFindInteraction(approvalFindId(surface)); }, [surface, itemId]);

  if (!item) {
    return (
      // No tabs to mark: a thin accent edge along the top says it has focus.
      <div className={cn('flex min-h-0 flex-1 flex-col bg-bg-primary', focused && 'shadow-[inset_0_2px_0_0_var(--color-interactive-primary)]')} data-testid={APPROVAL_COLUMN_ID} data-focused={focused}>
        <ColumnHeader index={0} total={0} groupLabel={groupLabel} closeLabel={closeLabel} onClose={onClose} onStep={step} dots={[]} chip={null} />
        <p className="m-auto px-6 text-center text-[13px] text-text-tertiary">That approval is no longer here: it was answered or closed.</p>
      </div>
    );
  }

  return (
    // Focusable, so its ← → keys belong to it alone; clicking anywhere in it gives it focus.
    <div ref={rootRef} role="region" aria-label={`Approval: ${item.title}`} tabIndex={-1} data-focus-entry={focused !== undefined || undefined} onKeyDown={cardKey} className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg-primary outline-none" data-testid={APPROVAL_COLUMN_ID} data-surface={surface} data-item-id={item.id} data-narrow={narrow || undefined}>
      <ColumnHeader
        narrow={narrow}
        index={index}
        total={pager.length}
        groupLabel={groupLabel}
        closeLabel={closeLabel}
        onClose={onClose}
        onStep={step}
        dots={pager.map((id) => dotTone(byId.get(id), id === itemId))}
        chip={cardChip(item)}
      />
      <TabBar tabs={tabs} active={tab?.key ?? 'qa'} focused={focused} onPick={(key) => setTab(surface, itemId, key)} menuFor={menuFor} trailing={expandId && <ExpandButton id={expandId} className="mr-2 self-center" />} />
      {sentBefore && <SentBefore item={sentBefore} left={left} onUndo={() => { runNotify({ type: 'undo', id: sentBefore.id }); select(sentBefore.id); }} />}
      <ApprovalCardMotion surface={surface} itemId={itemId} order={pager} className="relative min-h-0 flex-1 overflow-hidden">
        {/* Expanded, a page covers the column and makes it inert: its bar shows inside the page instead. */}
        {surface !== 'approvals' && !expanded && <FindBar panelId={approvalFindId(surface)} />}
        {(tab?.kind ?? 'qa') === 'qa' && (
          nested
            ? <NestedApproval item={nested} onBack={() => openNested(surface, itemId, undefined)} />
            // A new version starts afresh: its options may have changed under the picks.
            : <QuestionsTab key={`${item.id}:${item.version ?? 1}`} item={item} onDone={onDone} tabs={allTabs} onOpenTab={openTab} menuFor={menuFor} fromCard={sendRecommendedFromCard} />
        )}
        {tab?.kind === 'summary' && expandId && <ExpandableRegion id={expandId} label={`Explainer: ${item.title}`}><SummaryTab key={item.id} item={item} />{expandedBar}</ExpandableRegion>}
        {tab?.kind === 'link' && 'approval' in tab.link && <LinkTab key={`${tab.key}:${reloads[tab.key] ?? 0}`} item={item} link={tab.link} target={resolveApprovalLink(items ?? [], item, tab.link.approval)} onOpenApproval={(id) => openNested(surface, itemId, id)} />}
        {tab?.kind === 'link' && isTabLink(tab.link) && <ApprovalTabLink key={tab.key} item={item} link={tab.link} />}
        {tab?.kind === 'link' && !('approval' in tab.link) && expandId && <ExpandableRegion id={expandId} label={tab.label}><LinkTab key={`${tab.key}:${reloads[tab.key] ?? 0}`} item={item} link={tab.link} target={undefined} onOpenApproval={(id) => openNested(surface, itemId, id)} />{expandedBar}</ExpandableRegion>}
        {tab?.kind === 'origin' && (renderOrigin?.(item) ?? <p className="p-6 text-[13px] text-text-tertiary">Asked in {item.source.name}.</p>)}
      </ApprovalCardMotion>
    </div>
  );
}

/**
 * ← → step the pager of the column that has focus, unless the person is typing, an option has
 * focus, or a page has it (F-9): a covered Stack or another tiled Session's column never moves.
 */
function pagerKey(event: React.KeyboardEvent, step: (direction: 1 | -1) => void): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (isTypingTarget(event.target) || (event.target instanceof Element && event.target.closest('[role="menu"], [role="tablist"], [role="radiogroup"]'))) return;
  event.preventDefault();
  event.stopPropagation();
  step(event.key === 'ArrowLeft' ? -1 : 1);
}

/**
 * The line on the card the column moved on to after a Send (T-88): what was sent and to whom, Undo
 * while its hold lasts, and how many approvals are left here.
 */
function SentBefore({ item, left, onUndo }: { item: NotifyItem; left: number; onUndo: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border-primary bg-surface-tertiary px-5 py-1.5 text-[12.5px] text-text-secondary" role="status" data-testid="approval-sent-before">
      <Check className="h-3.5 w-3.5 shrink-0 text-status-success" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">Sent{item.answerSummary ? ` “${item.answerSummary}”` : ''} to {item.source.name}</span>
      {item.state === 'sent' && <button type="button" className="shrink-0 font-medium text-interactive hover:underline" onClick={onUndo} data-testid="approval-sent-undo">Undo</button>}
      <span className="shrink-0 tabular-nums text-text-tertiary" data-testid="approval-left">{left} left</span>
    </div>
  );
}

function Chip({ chip, testId }: { chip: NonNullable<CardChip>; testId?: string }) {
  const tone = chip.tone === 'info' ? 'bg-status-info/10 text-status-info-on-tint' : chip.tone === 'warning' ? 'bg-status-warning/10 text-status-warning-on-tint' : chip.tone === 'success' ? 'bg-status-success/10 text-status-success-on-tint' : 'bg-surface-tertiary text-text-secondary';
  const Icon = chip.tone === 'info' ? Sparkles : chip.tone === 'warning' ? Loader2 : chip.tone === 'success' ? Check : Loader2;
  return (
    <span className={cn('inline-flex h-[22px] min-w-0 max-w-full shrink-0 items-center gap-1 rounded-full px-2 text-[12px] font-medium', tone)} data-testid={testId ?? 'approval-chip'} data-tone={chip.tone} title={chip.text}>
      <span className="flex h-3 w-3 shrink-0 items-center justify-center" aria-hidden="true"><Icon className="h-3 w-3" /></span>
      <span className="truncate">{chip.text}</span>
    </span>
  );
}

export { Chip as ApprovalChip, KeyTip as ApprovalKeyTip, SentBefore as ApprovalSentBefore };

function ColumnHeader({ index, total, groupLabel, closeLabel, onClose, onStep, dots, chip, narrow = false }: {
  index: number; total: number; groupLabel: string; closeLabel?: string; onClose?: () => void; onStep: (direction: 1 | -1) => void;
  dots: ReturnType<typeof dotTone>[]; chip: CardChip; narrow?: boolean;
}) {
  const stepButton = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border-secondary text-text-secondary hover:bg-surface-hover disabled:opacity-40';
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border-primary px-3 text-[13px]" data-testid="approval-column-header">
      <Tooltip content={<KeyTip label="Previous approval" keys="←" />} side="bottom">
        <button type="button" className={stepButton} aria-label="Previous approval" disabled={total < 2} onClick={() => onStep(-1)} {...approvalStepProps('previous')}><ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /></button>
      </Tooltip>
      <span className="shrink-0 font-semibold tabular-nums text-text-primary" data-testid="approval-pager">{total > 0 ? `${index + 1} of ${total}` : '0 of 0'}</span>
      <Tooltip content={<KeyTip label="Next approval" keys="→" />} side="bottom">
        <button type="button" className={stepButton} aria-label="Next approval" disabled={total < 2} onClick={() => onStep(1)} {...approvalStepProps('next')}><ChevronRight className="h-3.5 w-3.5" aria-hidden="true" /></button>
      </Tooltip>
      {!narrow && <span className="min-w-0 truncate text-text-tertiary">{groupLabel}</span>}
      <span className={cn('shrink-0 items-center gap-1', narrow ? 'hidden' : 'flex')} aria-hidden="true" data-testid="approval-dots">
        {dots.map((tone, at) => (
          // Fixed box: a dot swaps colour, never size.
          <span key={at} className="flex h-2 w-2 items-center justify-center" data-tone={tone}>
            <span className={cn('h-1.5 w-1.5 rounded-full', tone === 'current' ? 'bg-text-primary' : tone === 'info' ? 'bg-status-info' : tone === 'warning' ? 'bg-status-warning' : 'bg-border-hover')} />
          </span>
        ))}
      </span>
      {/* Narrow, the Decide tab says it's ready again; the header keeps to the pager and ✕. */}
      {chip && chip.tone !== 'success' && !narrow && <Chip chip={chip} />}
      {onClose && closeLabel && (
        <button type="button" onClick={onClose} aria-label={closeLabel} title={closeLabel}
          className="ml-auto inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded px-1.5 py-1 text-text-secondary hover:bg-surface-hover hover:text-text-primary" data-testid="approval-column-close">
          <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {!narrow && <span className="max-w-[220px] truncate">{closeLabel}</span>}
        </button>
      )}
    </div>
  );
}

const REFERENCE_CHIP = 'inline-flex max-w-[260px] items-center gap-1.5 rounded-md border border-border-secondary px-2 py-1 text-[13px] text-interactive hover:bg-surface-hover';

function tabIcon(tab: CardTab) {
  if (tab.kind === 'summary') return BookOpen;
  if (tab.kind === 'origin') return MessageSquare;
  if (tab.kind === 'link') {
    if ('approval' in tab.link) return CircleAlert;
    if (isTabLink(tab.link)) return AppWindow;
    if ('url' in tab.link) return /\/pull\/\d+/.test(tab.link.url) ? GitPullRequest : Globe;
    return FileText;
  }
  return null;
}

/** A page, file or the Explainer: what can expand to fill the main content (T-161). A Pane tab expands from its own Pane. */
function canExpand(tab: CardTab): boolean {
  return tab.kind === 'summary' || (tab.kind === 'link' && !('approval' in tab.link) && !isTabLink(tab.link));
}

function TabBar({ tabs, active, focused, onPick, menuFor, trailing }: { tabs: CardTab[]; active: string; focused?: boolean; onPick: (key: string) => void; menuFor?: (tab: CardTab) => DropdownItem[]; trailing?: ReactNode }) {
  return (
    // Tabs wrap onto a second row rather than scroll out of sight in a narrow column.
    <div role="tablist" aria-label="Approval" className="flex min-h-10 shrink-0 flex-wrap items-stretch border-b border-border-primary" data-testid="approval-tabs">
      {tabs.map((tab) => {
        const Icon = tabIcon(tab);
        const selected = tab.key === active;
        const button = (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onPick(tab.key)}
            className={cn('-mb-px inline-flex h-10 min-w-0 items-center gap-1.5 border-b-2 px-3 text-[13px]', selected ? cn('font-semibold text-text-primary', focused === false ? 'border-transparent' : 'border-interactive') : 'border-transparent text-text-secondary hover:text-text-primary')}
            data-testid="approval-tab"
            data-approval-tab
            data-focused={selected && focused !== undefined ? focused : undefined}
          >
            {tab.kind === 'qa'
              ? <span className="flex h-2 w-2 items-center justify-center" aria-hidden="true"><span className="h-1.5 w-1.5 rounded-full bg-status-warning" /></span>
              : Icon && <Icon className="h-3.5 w-3.5 text-text-tertiary" aria-hidden="true" />}
            <span className="max-w-[180px] truncate">{tab.label}</span>
          </button>
        );
        // Right-click: the tab's menu, like Pane's other tabs (T-153).
        const items = menuFor?.(tab) ?? [];
        return items.length > 0
          ? <Dropdown key={tab.key} className="contents" contextMenu menuLabel={`${tab.label} actions`} width="sm" trigger={button} items={items} />
          : button;
      })}
      {trailing && <span className="ml-auto flex items-center">{trailing}</span>}
    </div>
  );
}

/** Decide: who asks, the question, how it changed, its options and the one reply box. */
/** Whether a card's command finishes it, and how: an answer is sent, a Close closes it (D-121). */
function finishes(command: NotifyCommand): Exclude<ApprovalDone, 'dismissed'> | null {
  if (command.type === 'answer') return 'sent';
  if (command.type === 'close') return 'closed';
  return null;
}

/** The Decide tab's root: ⇧↩ inside it is its own; the card routes the rest to it. */
const DECIDE_ROOT = '[data-approval-decide]';

function QuestionsTab({ item, onDone, tabs, onOpenTab, menuFor, fromCard }: {
  item: NotifyItem; onDone?: ApprovalColumnProps['onDone']; tabs: CardTab[]; onOpenTab: (key: string) => void;
  /** A reference's right-click menu (T-153). */
  menuFor?: (tab: CardTab) => DropdownItem[];
  /** Set to this tab's ⇧↩ handler, for keys pressed elsewhere on its card (not given to a nested card). */
  fromCard?: React.MutableRefObject<((event: React.KeyboardEvent) => void) | null>;
}) {
  const now = useNow();
  const questions = useMemo(() => markedQuestions(item), [item]);
  // The draft lives in its own store, so it survives paging away, a reload, a new version and a refused Send (F-4).
  // Nothing starts selected, recommended or not (D-385): only the person's own picks show.
  const reply = useApprovalReply(item);
  const { picks, text } = reply;
  // Files sent with the reply (T-152), copied to the asking Pane on its machine as a chat's are.
  const attachTarget = replyAttachTarget(item);
  const canAttach = 'paneId' in attachTarget;
  const attach = useReplyAttachments(item.id, attachTarget);
  const { dropProps, overlay: dropOverlay } = useReplyDrop(attach, canAttach);
  const [sending, setSending] = useState(false);
  // Paged away while Send was pending: the column already shows something else, so nothing moves it (F-15).
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);
  const waiting = item.state === 'waiting';
  // What the column has no form of its own for: a secret, a lease, a prompt the terminal now holds, an update, a machine health card.
  const plain = item.ui === 'secret' || item.lease || item.ui === 'info' || item.agentPrompt?.inTerminal || item.relay || item.machineHealth;
  // Answered or closed: its receipt, Reopen and Override are the card's own.
  const ended = item.state === 'answered' || item.state === 'expired';
  const [closing, setClosing] = useState(false);
  const line = replyLine(item);
  // Every button and key sends through here: what is picked and typed, once a dictation's words and the files are in.
  const send = async () => {
    if (attach.copying || reply.finishDictation()) return;
    // Read from the store: dictated words may have joined the box since this render.
    const sent = approvalDraft(item.id);
    const going = standingPicks(item, sent);
    const words = pickedWords(item, going, sent);
    const wordless = going.findIndex((pick, at) => needsText(item, at, pick) && !words[at].trim());
    if (wordless >= 0) {
      focusWords(wordless);
      return;
    }
    // Attached files go as their paths after the words, as a chat message carries them (T-152).
    const attached = attach.attachments;
    const typed = replyWithAttachments(sent.text, attached);
    if (sending || !canSendReply(item, going, words, typed)) return;
    const answer = pickedAnswer(item, going, words, typed);
    if (!answer) return;
    setSending(true);
    let accepted = false;
    try {
      accepted = await sendNotify(notifyAnswerCommand(item, answer));
    } finally {
      setSending(false);
    }
    // Refused (machine offline, already answered, still reading): the words and picks stay.
    if (!accepted) return;
    // Only what was sent is cleared: words or picks changed while Send was pending stay in the box (F-15).
    // Files attached while Send was pending weren't in the reply, so their chips stay (F-1).
    attach.clear(attached);
    if (!reply.clear(sent)) return;
    // Send closes a chat's column; the chat's status line says who reads it (P7, D-344).
    if (shown.current) onDone?.('sent');
  };
  // Every other way of finishing a card moves on as Send does (D-121): the column's own Close
  // form, and a plain card's Close and answer buttons. Once accepted, and only while this card
  // still shows; a refused one leaves the card, and its Close form with the reason typed, as it was.
  // It relies on the run reply arriving before the snapshot that drops the card from Waiting:
  // NotifyService.scheduleBroadcast defers that snapshot with setImmediate. Were the broadcast to
  // go out first, the Approvals screen would fall back to its top card before this ran.
  const finishWith = async (command: NotifyCommand): Promise<boolean> => {
    const done = finishes(command);
    if (!done) {
      runNotify(command);
      return true;
    }
    if (!await sendNotify(command)) return false;
    if (shown.current) onDone?.(done);
    return true;
  };
  const closeItem = async (command: NotifyCommand) => {
    if (await finishWith(command)) setClosing(false);
  };
  const before = previousVersion(item);
  const earlier = [...item.versions ?? []].reverse();
  const [showSent, setShowSent] = useState(false);
  const replyBox = useRef<HTMLTextAreaElement>(null);
  const references = tabs.filter((candidate): candidate is Extract<CardTab, { kind: 'link' }> => candidate.kind === 'link');
  // The tab the asker says the person must act in (a worker's --act-in): the card's main action.
  const actIn = mainTabLink(item.links);
  const actInTab = actIn && references.find((reference) => reference.link === actIn);
  const more = item.todo?.moreAttachments ?? 0;
  const tidied = item.asSent;
  // ⌘↩ (the send-approval command) sends from anywhere in the approval: an option, the reply box.
  const rootRef = useRef<HTMLDivElement>(null);
  const latestSend = useCommittedRef(send);
  const sendable = !plain && !ended && waiting;
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !sendable) return;
    return registerApprovalSend(root, () => void latestSend.current());
  }, [sendable, latestSend]);
  const sendKeys = useHotkeyStore((state) => state.hotkeys.get('send-approval')?.keys ?? '');
  // A picked option's own box takes the focus once it is drawn. The arrow keys leave it on the options.
  const focusWords = (at: number) => {
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-option-words="${at}"] textarea`)?.focus());
  };
  // Tab from the last question goes on to the reply box, past the links that repeat the tabs.
  const toReplyBox = () => {
    if (!replyBox.current) return false;
    replyBox.current.focus();
    return true;
  };

  // 1 to 9 pick that option of the question with focus, else of the first (T-88). Never while typing.
  const pickByNumber = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!sendable || item.relay || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!/^[1-9]$/.test(event.key) || isTypingTarget(event.target)) return;
    const groups = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radiogroup"]'));
    const group = groups.find((candidate) => candidate.contains(document.activeElement)) ?? groups[0];
    const option = group?.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')[Number(event.key) - 1];
    const label = option?.dataset.choice;
    if (!option || label === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    pickOption(groups.indexOf(group), label, option);
  };
  /** Picks for a key press, and puts the focus where the next one belongs: the option, or the box it opens. */
  const pickOption = (at: number, label: string, option?: HTMLElement | null) => {
    reply.pick(at, label);
    if (needsText(item, at, label)) focusWords(at);
    else option?.focus();
  };

  // J/K move the highlight within the question with focus, else the first (T-113), and stop at the
  // ends; the option they land on takes the focus (roving tabindex). Enter on an option
  // picks it, and on the one already picked sends the card. Never while typing, nor with ⌘/Ctrl/⌥ held.
  const [highlights, setHighlights] = useState<number[]>(() => questions.map((question, at) => highlightOf(question.choices.findIndex((choice) => choice.label === picks[at]), question.choices)));
  const highlight = (at: number, index: number) => setHighlights((current) => (current[at] === index ? current : Object.assign([...current], { [at]: index })));
  const moveHighlight = (event: React.KeyboardEvent, root: HTMLElement | null) => {
    const step = choiceStep(event);
    if (step === null || !sendable || item.relay || event.defaultPrevented || !root) return;
    const groups = Array.from(root.querySelectorAll<HTMLElement>('[role="radiogroup"]'));
    const group = groups.find((candidate) => candidate.contains(document.activeElement)) ?? groups[0];
    const options = group ? Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')) : [];
    const at = group ? groups.indexOf(group) : -1;
    if (at < 0 || options.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = stepHighlight(highlights[at] ?? -1, options.length, step);
    highlight(at, next);
    options[next]?.focus({ focusVisible: true });
  };
  const enterOnOption = (event: React.KeyboardEvent) => {
    if (!isChoiceEnter(event) || event.defaultPrevented) return;
    // Only on an option: Enter on Send, Close… or a reference keeps clicking that button.
    const option = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="radiogroup"] [role="radio"]') : null;
    const group = option?.closest('[role="radiogroup"]');
    const label = option?.dataset.choice;
    if (!option || !group || label === undefined) return;
    if (enterHeld()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!sendable || item.relay || item.unreachable || closing) return;
    // Taken even when it does nothing, so the focused option isn't clicked (and its pick cleared).
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    // Only what is picked and shown goes (D-13): the first press picks, the next one sends.
    holdEnterUntilReleased();
    const at = Array.from(rootRef.current?.querySelectorAll('[role="radiogroup"]') ?? []).indexOf(group);
    if (picks[at] === label) void send();
    else pickOption(at, label, option);
  };

  // ⇧↩ picks each question's recommended option while nothing is picked or typed (T-88, D-385
  // holds: nothing is preselected). With a pick of the person's own it does nothing special, and
  // with a question that has no recommendation it says so instead. Never while typing or
  // composing, nor while the Close form is open (its reason isn't an answer).
  const recommended = sendable && !item.relay && !item.unreachable && !closing ? reply.recommended : null;
  const [noRecommended, setNoRecommended] = useState<number[] | null>(null);
  useEffect(() => { setNoRecommended(null); }, [picks, text]);
  const pickRecommended = (event: React.KeyboardEvent) => {
    if (event.key !== 'Enter' || !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
    if (enterHeld()) {
      // Still the press that answered the card before: its repeats never answer this one.
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (isImeComposing(event) || !sendable || item.relay || closing || isTypingTarget(event.target)) return;
    // Taken even when it picks nothing, so a focused option or button isn't clicked by it.
    event.preventDefault();
    event.stopPropagation();
    if (!recommended || event.repeat) return;
    if ('missing' in recommended) {
      setNoRecommended(recommended.missing);
      return;
    }
    holdEnterUntilReleased();
    reply.pickRecommended();
    // ↩ sends from here.
    const [first] = rootRef.current?.querySelectorAll('[role="radiogroup"]') ?? [];
    Array.from(first?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []).find((option) => option.dataset.choice === recommended.picks[0])?.focus();
  };
  const fromCardKeys = (event: React.KeyboardEvent) => {
    moveHighlight(event, rootRef.current);
    pickRecommended(event);
  };
  const latestCardKeys = useCommittedRef(fromCardKeys);
  useEffect(() => {
    if (!fromCard) return;
    const route = (event: React.KeyboardEvent) => latestCardKeys.current(event);
    fromCard.current = route;
    return () => { if (fromCard.current === route) fromCard.current = null; };
  }, [fromCard, latestCardKeys]);
  const recommendedKey = recommended && 'picks' in recommended ? formatKeyDisplay('shift+Enter') : undefined;
  // The reply box: a question an agent asks in its own words takes a reply, a permission prompt or options-only one doesn't.
  const composing = !plain && !ended && waiting && !item.agentPrompt && !item.optionsOnly;
  const wordsMissing = missesWords(item, picks, reply.words);
  const hasAnswer = reply.canSend || (attach.attachments.length > 0 && !wordsMissing && canSendReply(item, picks, reply.words, replyWithAttachments(text, attach.attachments)));
  const sendDisabled = sending || attach.copying || !hasAnswer || !!item.unreachable;
  const sendTip = <KeyTip label={attach.copying ? 'Send, once the files are copied' : wordsMissing ? 'Say what to change first' : 'Send'} keys={sendKeys ? formatKeyDisplay(sendKeys) : ''} />;
  // Without a reply box, the row below has a Send button of its own.
  const sendButton = (
    <Tooltip content={sendTip} side="top">
      <button type="button" disabled={sendDisabled} onClick={() => void send()}
        className="inline-flex h-8 shrink-0 items-center rounded-lg bg-interactive px-4 text-[13.5px] font-medium text-text-on-interactive hover:bg-interactive-hover disabled:opacity-50" data-testid="approval-send">
        Send
      </button>
    </Tooltip>
  );

  return (
    <div ref={rootRef} className="group/decide relative flex h-full min-h-0 flex-col" data-approval-decide="" onKeyDown={(event) => { pickByNumber(event); moveHighlight(event, event.currentTarget); enterOnOption(event); pickRecommended(event); }} {...(composing ? dropProps : {})}>
      {composing && dropOverlay}
      <div className="pane-copyable min-h-0 flex-1 overflow-y-auto px-6 py-5" data-testid="approval-qa">
        <p className="text-[13px] text-text-tertiary">{[...askedBy(item), relativeAge(item.createdAt, now)].join(' · ')}</p>
        <h2 className="mt-1.5 text-[19px] font-semibold leading-snug text-text-primary" data-testid="approval-title">{item.title}</h2>
        {tidied && (
          <div className="mt-2 rounded-lg bg-status-warning/10 px-3 py-2 text-[13px] text-status-warning-on-tint" data-testid="approval-tidied">
            <div className="flex items-start gap-2">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">Tidied by Pane: sent as one {[...tidied.title].length}-character question and split by rule. Show as sent has it exactly as written.</span>
              <button type="button" className="shrink-0 font-medium hover:underline" aria-expanded={showSent} onClick={() => setShowSent((shown) => !shown)} data-testid="approval-show-as-sent">
                {showSent ? 'Hide' : 'Show as sent'}
              </button>
            </div>
            {showSent && (
              <div className="mt-2 rounded-md bg-surface-primary px-3 py-2 text-text-primary" data-testid="approval-as-sent">
                <p className="whitespace-pre-wrap font-semibold">{tidied.title}</p>
                {tidied.context && <p className="mt-1 whitespace-pre-wrap text-text-secondary">{tidied.context}</p>}
              </div>
            )}
          </div>
        )}
        {item.context && (item.todo?.kind === 'review'
          ? <ReviewSubtitle text={item.context} />
          : <p className="mt-1.5 whitespace-pre-wrap text-[14px] leading-relaxed text-text-secondary" data-testid="approval-subtitle">{item.context}</p>)}
        {actInTab && waiting && (
          <button type="button" onClick={() => onOpenTab(actInTab.key)} data-testid="approval-act-in"
            className="mt-3 inline-flex h-8 max-w-full items-center gap-1.5 rounded-lg bg-interactive px-4 text-[13.5px] font-medium text-text-on-interactive hover:bg-interactive-hover">
            <AppWindow className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{actInTab.label}</span>
          </button>
        )}
        {item.revision && waiting && (
          <section className="mt-4 rounded-xl border border-status-info/30 bg-status-info/10 p-4" data-testid="approval-revision">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-text-primary">
              <Sparkles className="h-4 w-4 text-status-info" aria-hidden="true" />
              <span className="min-w-0 flex-1">{item.revision.asked ? 'Updated after your question' : 'Updated'}{item.readyAgain !== undefined ? ' · ready again' : ''}</span>
              <span className="rounded-full bg-surface-primary px-2 py-px text-[12px] font-semibold text-status-info-on-tint">v{item.version ?? 2}</span>
            </div>
            {/* The asker's own update (a loop's next run, say) answers no question of yours. */}
            {item.revision.asked && (
              <blockquote className="mt-3 rounded-lg border-l-[3px] border-status-info bg-surface-primary px-3 py-2">
                <div className="text-[12px] text-text-tertiary">You asked</div>
                <div className="text-[14px] text-text-primary">“{item.revision.asked}”</div>
              </blockquote>
            )}
            <div className="mt-3 text-[13.5px] text-text-primary"><span className="font-semibold">What changed</span> · {item.revision.by}</div>
            <ul className="mt-1 list-disc pl-5 text-[13.5px] leading-relaxed text-text-primary" data-testid="approval-what-changed">
              {item.revision.whatChanged.map((change, at) => <li key={at}>{change}</li>)}
            </ul>
          </section>
        )}
        {item.relay ? (
          <p className="mt-4 text-[13px] text-text-tertiary" data-testid="approvals-read-only">{relayReadOnlyLine(item)}</p>
        ) : plain || ended ? (
          <div className="mt-4">
            <NotifyCard item={item} view={waiting ? 'question' : item.state === 'sent' ? 'sent' : item.state === 'expired' ? 'expired' : 'answered'} form="inbox" menuPlacement="below" onCommand={finishWith} />
          </div>
        ) : (
          <>
            {questions.map((question, at) => (
              <QuestionBlock
                key={`${at}:${question.title}`}
                question={question}
                label={questions.length > 1 ? `Question ${at + 1} of ${questions.length}` : 'Question'}
                picked={picks[at]}
                highlighted={highlights[at] ?? -1}
                onHighlight={(index) => highlight(at, index)}
                disabled={!waiting}
                onPick={(label) => {
                  const next = picks[at] === label ? '' : label;
                  reply.pick(at, next);
                  if (needsText(item, at, next)) focusWords(at);
                }}
                onChoose={(label) => reply.pick(at, label)}
                words={composing && needsText(item, at, picks[at]) ? { card: reply.card, box: optionBox(item, at, picks[at]), at, canSend: !sendDisabled, sendTip, onSend: () => void send() } : undefined}
                onTabOut={at === questions.length - 1 && !needsText(item, at, picks[at]) ? toReplyBox : undefined}
                recommendedKey={recommendedKey}
                showTitle={questions.length > 1 || question.title !== item.title}
              />
            ))}
            {item.todo?.kind === 'reminder' && waiting && <ReminderSnoozeLink item={item} />}
            {item.ui === 'approve' && item.detail && (
              <details className="mt-3 rounded-lg border border-border-secondary">
                <summary className="cursor-pointer px-3 py-2 text-[13px] text-text-secondary">{item.detailLabel ?? 'Show details'}</summary>
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap border-t border-border-secondary px-3 py-2 font-mono text-[12px] text-text-primary">{item.detail}</pre>
              </details>
            )}
            {item.ui === 'ask' && (item.suggestions?.length ?? 0) > 0 && waiting && (
              <div className="mt-4 flex flex-wrap gap-1.5">
                {item.suggestions?.map((suggestion) => (
                  <button key={suggestion} type="button" onClick={() => setBoxText(item.id, 'reply', suggestion)} className="rounded-lg border border-border-secondary px-2.5 py-1 text-[13px] text-text-primary hover:bg-surface-hover">{suggestion}</button>
                ))}
              </div>
            )}
            {(references.length > 0 || more > 0) && (
              <div className="mt-4 flex flex-wrap items-center gap-1.5" data-testid="approval-references" data-link-pane={item.source.paneId ?? ''}>
                <span className="mr-1 text-[13px] text-text-tertiary">References</span>
                {references.map((reference) => {
                  const Icon = tabIcon(reference) ?? FileText;
                  const chip = (
                    <button key={reference.key} type="button" onClick={() => onOpenTab(reference.key)} data-link-url={'url' in reference.link && !isTabLink(reference.link) ? reference.link.url : undefined} data-link-panel={isTabLink(reference.link) ? reference.link.panel : undefined}
                      className={REFERENCE_CHIP} data-testid="approval-reference">
                      <Icon className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
                      <span className="truncate">{reference.label}</span>
                    </button>
                  );
                  const items = menuFor?.(reference) ?? [];
                  return items.length > 0
                    ? <Dropdown key={reference.key} className="contents" contextMenu menuLabel={`${reference.label} actions`} width="sm" trigger={chip} items={items} />
                    : chip;
                })}
                {/* A review's other attachments are on its to-do's page (T-154). */}
                {more > 0 && (
                  <button type="button" onClick={() => openItemTodo(item)} className={REFERENCE_CHIP} title={`Open ${todoRefOfItem(item)} to see all its attachments`} data-testid="approval-references-more">
                    <span className="truncate">+{more} more</span>
                  </button>
                )}
              </div>
            )}
            <button type="button" onClick={() => onOpenTab('summary')} className="mt-3 inline-flex items-center gap-0.5 text-left text-[13.5px] text-interactive hover:underline" data-testid="approval-read-summary">
              Read the Explainer: what’s being decided, the trade-offs and where things stand <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            {before && earlier.length > 0 && (
              <section className="mt-4 rounded-xl border border-border-secondary" data-testid="approval-earlier">
                {earlier.map((version) => (
                  <details key={version.version} className="border-b border-border-secondary last:border-b-0">
                    <summary className="cursor-pointer px-4 py-2.5 text-[13.5px] text-text-secondary">
                      Earlier version · v{version.version}{version.version === 1 ? ', as first asked' : ''}
                    </summary>
                    <div className="px-4 pb-3 text-[13.5px] text-text-primary">
                      {version.title !== item.title && <p className="font-semibold">{version.title}</p>}
                      {questionsOf({ ui: item.ui, title: version.title, choices: version.choices, questions: version.questions }).map((question, at) => (
                        <div key={at} className="mt-2">
                          <p className="font-semibold">{question.title}</p>
                          <ul className="mt-1 list-disc pl-5 leading-relaxed">
                            {question.choices.map((choice) => (
                              <li key={choice.label}><span className="font-semibold">{choice.label}</span>{choice.recommended ? ' (recommended)' : ''}{choice.detail ? `: ${choice.detail}` : ''}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                      {version.context && (<><p className="mt-2 font-semibold">Why it matters</p><p className="whitespace-pre-wrap text-text-secondary">{version.context}</p></>)}
                    </div>
                  </details>
                ))}
              </section>
            )}
          </>
        )}
      </div>
      {ended && line && <div className="shrink-0 border-t border-border-primary px-5 pb-1 pt-3"><ReplyNotice item={item} /></div>}
      {!plain && !ended && (
        // Above the card as it moves (approvalMotion.ts): the reply box never moves or is crossed.
        <div className="relative z-[4] shrink-0 border-t border-border-primary bg-bg-primary px-5 pb-4 pt-3" data-testid="approval-reply">
          {line && <ReplyNotice item={item} />}
          {item.state === 'sent' && (
            <div className="mb-2 flex items-center gap-2 rounded-lg bg-surface-tertiary px-3 py-2 text-[13px] text-text-secondary">
              <Check className="h-3.5 w-3.5" aria-hidden="true" /> <span className="min-w-0 flex-1">Sent: {item.answerSummary}</span>
              <button type="button" className="font-medium text-interactive hover:underline" onClick={() => runNotify({ type: 'undo', id: item.id })}>Undo</button>
            </div>
          )}
          {composing && (
            <ReplyBox card={item.id} box="reply" label="Reply" placeholder="Reply, or ask about it" boxRef={replyBox} attach={attach} canAttach={canAttach}
              onSend={() => void send()} canSend={!sendDisabled} sendTip={sendTip} testId="approval-composer" fieldTestId={APPROVAL_REPLY_BOX_ID} sendTestId="approval-send" />
          )}
          {waiting && closing && <ItemCloseForm item={item} onCommand={(command) => { void closeItem(command); }} onCancel={() => setClosing(false)} className="mt-2" />}
          {waiting && !closing && (
            <div className="mt-2 flex items-center gap-3">
              <p className="min-w-0 flex-1 text-[12.5px] text-text-tertiary" role="status" data-testid="approval-reply-hint">
                {noRecommended ? noRecommendedLine(noRecommended, questions.length, sendKeys ? formatKeyDisplay(sendKeys) : 'Send')
                  : item.agentPrompt ? 'A permission prompt takes one of its options.' : item.optionsOnly ? 'This question takes one of its options.'
                  : replyBeingRead(item) ? `${sentenceStart(item.reply?.reader?.name ?? item.source.name)} is reading your last reply. You can send another once it says how it took it, or pick an option now.`
                    : questions.length > 0 ? <>Pick an option (<Kbd size="xs">J</Kbd> <Kbd size="xs">K</Kbd> move, <Kbd size="xs">↩</Kbd> picks, then sends), or reply in your own words: an answer, or a question about it.</>
                    : 'Pick an option, or reply in your own words: an answer, or a question about it.'}
              </p>
              {!item.agentPrompt && (
                <button type="button" onClick={() => setClosing(true)} className="shrink-0 text-[12.5px] text-text-tertiary hover:text-text-primary" data-testid="approval-close-item">Close…</button>
              )}
              {!composing && sendButton}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A review summary's labelled lines (T-157), shown with their label in bold. */
const REVIEW_LABEL = /^(Try it:|Accept means:)\s*/iu;

/**
 * A to-do review card's subtitle (T-157): its headline, then "Try it:" and "Accept means:", one
 * per line as the orchestrator wrote them, so the person decides from the card alone.
 */
function ReviewSubtitle({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div className="mt-1.5 text-[14px] leading-relaxed text-text-secondary" data-testid="approval-subtitle">
      {lines.map((line, at) => {
        const label = REVIEW_LABEL.exec(line);
        if (label) {
          return (
            <p key={at} className="mt-1.5 whitespace-pre-wrap" data-review-part={label[1].toLowerCase().startsWith('try') ? 'try' : 'accept'}>
              <span className="font-semibold text-text-primary">{label[1]}</span> {line.slice(label[0].length)}
            </p>
          );
        }
        return <p key={at} className={cn('whitespace-pre-wrap', at === 0 && 'font-medium text-text-primary')} data-review-part={at === 0 ? 'headline' : undefined}>{line}</p>;
      })}
    </div>
  );
}

/** How the reply on this approval was taken, with its one-click fix. Shown only on its own approval (Q-343.3). */
function ReplyNotice({ item }: { item: NotifyItem }) {
  const line = replyLine(item);
  if (!line) return null;
  const Icon = line.tone === 'success' ? Check : line.tone === 'warning' ? CircleAlert : Loader2;
  return (
    <div className={cn('mb-2 flex items-start gap-2 rounded-lg px-3 py-2 text-[13px]', TONE_BOX[line.tone])} role="status" data-testid="approval-reply-line" data-tone={line.tone}>
      <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center" aria-hidden="true"><Icon className={cn('h-3.5 w-3.5', TONE_TEXT[line.tone])} /></span>
      <span className={cn('min-w-0 flex-1 leading-snug', TONE_TEXT[line.tone])}>{line.text}</span>
      {line.fix && (
        <button type="button" className="shrink-0 font-medium text-interactive hover:underline" data-testid="approval-fix"
          onClick={() => runNotify({ type: 'fix-reply', id: item.id, as: line.fix?.as ?? 'answer' })}>
          {line.fix.label}
        </button>
      )}
    </div>
  );
}

/** Why ⇧↩ sent nothing: the questions with no recommended option, by number when there are several. */
function noRecommendedLine(missing: number[], count: number, sendKey: string): string {
  if (count === 1) return `Nothing here is recommended: pick an option, then ${sendKey} sends it.`;
  const names = missing.map((at) => String(at + 1));
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `Question ${list} ${names.length === 1 ? 'has' : 'have'} no recommended option: pick an option for each question, then ${sendKey} sends.`;
}

/** A tooltip's words and the key that does the same ("Send ⌘↩"). */
function KeyTip({ label, keys }: { label: string; keys: string }) {
  return (
    <span className="inline-flex items-center gap-2" data-testid="approval-key-tip">
      {label}
      {keys && <Kbd size="xs">{keys}</Kbd>}
    </span>
  );
}

/**
 * One question's options are a radio group (WAI-ARIA): one Tab stop, ↑↓ move and pick, Space picks
 * the focused option. ← → stay put, so they never page away from a focused option. A click on the
 * picked option still clears it.
 */
function radioGroupKey(event: React.KeyboardEvent<HTMLDivElement>, onChoose: (label: string) => void, onTabOut?: () => boolean): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'));
  const at = options.findIndex((option) => option === document.activeElement);
  if (at === -1) return;
  if (event.key === 'Tab') {
    if (!event.shiftKey && onTabOut?.()) event.preventDefault();
    return;
  }
  if (event.shiftKey) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    event.stopPropagation();
    const next = options[(at + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length];
    next.focus();
    onChoose(next.dataset.choice ?? '');
    return;
  }
  if (event.key === ' ') {
    // Picks, never clears: Space on the picked option leaves it picked.
    event.preventDefault();
    event.stopPropagation();
    onChoose(options[at].dataset.choice ?? '');
  }
}

function QuestionBlock({ question, label, picked, highlighted, onHighlight, disabled, onPick, onChoose, onTabOut, showTitle, recommendedKey, words }: {
  question: CardQuestion; label: string; picked?: string; disabled: boolean; onPick: (label: string) => void;
  /** The option J/K move to and Enter picks (T-113); ringed while the card has the keyboard. */
  highlighted: number; onHighlight: (index: number) => void;
  onChoose: (label: string) => void; onTabOut?: () => boolean; showTitle: boolean;
  /** ⇧↩ would pick the recommended options now: the chip names the key (T-88). */
  recommendedKey?: string;
  /** The picked option asks for the person's words: the box it opens, and the card's Send. */
  words?: { card: string; box: string; at: number; canSend: boolean; sendTip: React.ReactNode; onSend: () => void };
}) {
  // Roving focus: the picked option is the group's one Tab stop, else the highlighted one (T-113).
  const stop = question.choices.some((choice) => choice.label === picked) ? picked : (question.choices[highlighted] ?? question.choices[0])?.label;
  // The pick before the last click: the double click that only selects a word puts it back.
  const pickedBefore = useRef(picked);
  return (
    <section className="mt-4 rounded-xl border border-border-secondary p-4" data-testid="approval-question">
      <div className="text-[12px] font-medium uppercase tracking-wide text-text-tertiary">{label}</div>
      {showTitle && <p className="mt-1 text-[15px] font-semibold text-text-primary">{question.title}</p>}
      {question.why && <p className="mt-0.5 text-[13px] leading-relaxed text-text-secondary" data-testid="approval-question-why">{question.why}</p>}
      <div className="mt-2 flex flex-col gap-2" role="radiogroup" aria-label={question.title} onKeyDown={(event) => radioGroupKey(event, onChoose, onTabOut)}>
        {question.choices.map((choice, at) => {
          const selected = picked === choice.label;
          const lit = at === highlighted && !disabled;
          // 1 to 9 pick an option of the question with focus (T-88); the number shows on the option.
          const digit = at < 9 ? String(at + 1) : undefined;
          return (
            <div
              key={choice.label}
              className={cn(
                'rounded-lg border',
                selected ? 'border-interactive bg-interactive/5' : 'border-border-secondary',
                choice.mark === 'new' && 'border-l-[3px] border-l-status-success',
                choice.mark === 'reworded' && 'border-l-[3px] border-l-status-info',
              )}
            >
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              tabIndex={choice.label === stop ? 0 : -1}
              data-choice={choice.label}
              data-highlighted={lit || undefined}
              onFocus={() => onHighlight(at)}
              // Space picks on key down (above); its key-up click would clear the pick again.
              onKeyUp={(event) => { if (event.key === ' ') event.preventDefault(); }}
              // A drag across its label or note selects the text to copy, and picks nothing (T-180).
              data-copyable=""
              onMouseDown={notePress}
              onClick={(event) => {
                if (!endsTextSelection(event)) {
                  pickedBefore.current = picked;
                  onPick(choice.label);
                } else if (event.detail === 2) onChoose(pickedBefore.current ?? '');
              }}
              className={cn(
                'flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive disabled:cursor-default disabled:hover:bg-transparent',
                // The highlight shows while the card has the keyboard; a focused option draws its own ring.
                lit && 'group-focus-within/decide:[&:not(:focus-visible)]:ring-2 group-focus-within/decide:[&:not(:focus-visible)]:ring-focus-ring-subtle',
              )}
              data-testid="approval-choice"
              data-mark={choice.mark}
              aria-keyshortcuts={digit}
            >
              {/* Fixed box: the radio swaps its fill, never its size. */}
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 border-border-hover" aria-hidden="true">
                <span className={cn('h-2 w-2 rounded-full', selected ? 'bg-interactive' : 'bg-transparent')} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-[14.5px] font-semibold text-text-primary">{choice.label}</span>
                  {choice.recommended && (
                    <span className="rounded bg-status-success/10 px-1.5 py-px text-[11.5px] font-medium text-status-success-on-tint" data-testid="approval-recommended">
                      Recommended{recommendedKey ? ` · ${recommendedKey} picks` : ''}
                    </span>
                  )}
                  {choice.mark === 'new' && <span className="rounded bg-status-success/10 px-1.5 py-px text-[11px] font-semibold uppercase tracking-wide text-status-success-on-tint" data-testid="approval-mark">New</span>}
                  {choice.mark === 'reworded' && <span className="rounded bg-status-info/10 px-1.5 py-px text-[11px] font-semibold uppercase tracking-wide text-status-info-on-tint" data-testid="approval-mark">Reworded</span>}
                </span>
                {choice.detail && <span className="mt-0.5 block text-[13px] leading-relaxed text-text-secondary">{choice.detail}</span>}
                {choice.before && (
                  <span className="mt-1 block text-[12.5px] leading-relaxed text-text-tertiary line-through" data-testid="approval-was">
                    was: {choice.before.label !== choice.label ? `${choice.before.label}${choice.before.detail ? `: ${choice.before.detail}` : ''}` : choice.before.detail ?? ''}
                  </span>
                )}
              </span>
              {digit && !disabled && <Kbd size="xs" className="mt-0.5 shrink-0 text-text-tertiary">{digit}</Kbd>}
            </button>
            {selected && words && (
              // Outside the radio button, so its own text box and mic are controls of their own.
              <div className="pb-3 pl-10 pr-3 pt-1.5" data-option-words={words.at}>
                <ReplyBox card={words.card} box={words.box} label={choice.label} placeholder="What should change?" onSend={words.onSend} canSend={words.canSend} sendTip={words.sendTip}
                  testId="approval-option-words" fieldTestId="approval-option-words-text" sendTestId="approval-option-send" />
              </div>
            )}
            </div>
          );
        })}
        {question.removed.map((removed) => (
          <div key={removed} className="flex items-center gap-3 rounded-lg border border-dashed border-border-secondary px-3 py-2.5 text-[14px] text-text-tertiary" data-testid="approval-removed">
            <span className="rounded bg-surface-tertiary px-1.5 py-px text-[11px] font-semibold uppercase tracking-wide">Removed</span>
            <span className="line-through">{removed}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** The machine an approval is from, when it isn't this one: the reading tabs say "on <machine>". */
function otherMachine(item: NotifyItem): string | undefined {
  return (item.machineId ?? LOCAL_MACHINE_ID) === LOCAL_MACHINE_ID ? undefined : item.machine ?? 'the asking machine';
}

/**
 * Explainer (P4): one HTML page, the asker's own or the one Pane writes from the card, read from the
 * machine that holds the approval and shown with scripts and network off, as on the phone.
 */
function SummaryTab({ item }: { item: NotifyItem }) {
  const { theme } = useTheme();
  const dark = !isLightTheme(theme);
  const [page, setPage] = useState<SummaryRead | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setPage(null);
    void readSummaryPage(item, dark ? 'dark' : 'light').then((read) => { if (current) setPage(read); });
    return () => { current = false; };
    // A new version rewrites the template; the item's other changes don't.
  }, [item.id, item.version, item.state, item.reply?.state, dark, attempt]); // oxlint-disable-line react/exhaustive-deps -- a new version rewrites the page; the item's other changes don't
  const retry = () => {
    setPage(null);
    const machineId = item.machineId ?? LOCAL_MACHINE_ID;
    const reconnect = machineId === LOCAL_MACHINE_ID ? Promise.resolve() : window.electronAPI.machines.retry(machineId).catch(() => undefined);
    void reconnect.then(() => setAttempt((current) => current + 1));
  };
  return <SummaryView item={item} page={page} onRetry={retry} />;
}

/** What the Explainer tab shows for a read: loading, the sandboxed page, or why not with Retry. */
export function SummaryView({ item, page, onRetry }: { item: NotifyItem; page: SummaryRead | null; onRetry: () => void }) {
  const label = page?.kind === 'page' ? baseName(page.path) : 'Written by Pane';
  const machine = otherMachine(item);
  return (
    <div className="absolute inset-0 flex flex-col p-3" data-testid="approval-summary">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-secondary">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border-secondary bg-surface-tertiary px-3 text-[12.5px] text-text-tertiary">
          <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate font-medium text-text-secondary" data-testid="approval-summary-source">{label}</span>
          {machine && <span className="min-w-0 shrink truncate" data-testid="approval-summary-machine">· on {machine}</span>}
          <span className="shrink-0">· sandboxed, no scripts</span>
        </div>
        {page?.kind === 'failed' ? (
          <div className="m-auto px-6 text-center text-[13px] text-text-secondary" role="status">
            <p>{page.message}</p>
            <button type="button" onClick={onRetry} className="mt-2 font-medium text-interactive hover:underline" data-testid="approval-summary-retry">Retry</button>
          </div>
        ) : <SkeletonSwap loading={page === null} skeleton={<>
          <LoadingStatus label="Loading the Explainer" />
          {/* An Explainer page: its title, a lead paragraph, then a section. */}
          <Skeleton className="flex min-h-0 w-full flex-1 flex-col gap-3 bg-surface-primary p-6">
            <Bone className="mb-2 h-6 w-1/2" />
            <Bone className="h-3.5 w-full" /><Bone className="h-3.5 w-11/12" /><Bone className="h-3.5 w-3/5" />
            <Bone className="mb-1 mt-4 h-4 w-1/3" />
            <Bone className="h-3.5 w-full" /><Bone className="h-3.5 w-4/5" />
          </Skeleton>
        </>}>
        {(page?.kind === 'page' || page?.kind === 'template') && (
          // Sandboxed: no scripts, no forms, no navigation; the page's own policy blocks the network. Same origin (never
          // with scripts) only so Pane's find can read and highlight its text.
          <iframe title={`Explainer: ${item.title}`} sandbox={SUMMARY_FRAME_SANDBOX} srcDoc={withSummaryPolicy(page.html)} data-find-frame="" className="min-h-0 w-full flex-1 border-0 bg-surface-primary" data-testid="approval-summary-frame" />
        )}
        </SkeletonSwap>}
      </div>
    </div>
  );
}

function baseName(file: string): string {
  return file.replace(/#.*$/u, '').split(/[\\/]/u).pop() ?? file;
}

/** A reference: a file in the document viewer, a URL in the in-app browser, another approval in place. */
export function LinkTab({ item, link, target, onOpenApproval }: { item: NotifyItem; link: NotifyLink; target: string | undefined; onOpenApproval: (id: string) => void }) {
  const activeMachineId = useAllMachinesStore((state) => state.entries.find((entry) => entry.active)?.id ?? LOCAL_MACHINE_ID);
  if ('approval' in link) {
    // A Q-n is searched only in this card's own Session on its own machine (resolveApprovalLink).
    if (!target) {
      return (
        <div className="p-6 text-[13.5px] text-text-secondary" data-testid="approval-link-missing">
          <p>{missingLinkWords(item, link.label, link.approval)}</p>
        </div>
      );
    }
    return (
      <div className="p-6 text-[13.5px] text-text-secondary">
        <p>{link.label} is another approval.</p>
        <button type="button" onClick={() => onOpenApproval(target)} className="mt-2 font-medium text-interactive hover:underline">Open it here</button>
      </div>
    );
  }
  if (isTabLink(link)) return <ApprovalTabLink item={item} link={link} />;
  if ('url' in link) return <div className="absolute inset-0 flex flex-col"><AutopilotWebPage key={link.url} src={link.url} title={link.label} /></div>;
  if (linkedFileReadsHere(item, activeMachineId)) return <div className="absolute inset-0 flex flex-col overflow-y-auto"><AutopilotDocument key={link.path} path={link.path} label={link.label} /></div>;
  return <MachineFileFrame item={item} label={link.label}><MachineDocument key={link.path} item={item} path={link.path} label={link.label} machine={item.machine ?? 'the asking machine'} /></MachineFileFrame>;
}

/** Where a Q-n link looks, in words, and the machine when it's another one; `undefined` when a Q-n can't be looked up. */
function sessionWords(item: NotifyItem): string | undefined {
  const scope = approvalLinkScope(item);
  if (!scope) return undefined;
  const where = scope === 'session' ? "this Session's approvals" : scope === 'pane' ? "this Pane's approvals" : "Autopilot's approvals";
  const machine = otherMachine(item);
  return machine ? `${where} on ${machine}` : where;
}

/** Why an approval link opens nothing: its card is gone, or a Q-n has no card in this one's own place. */
function missingLinkWords(item: NotifyItem, label: string, ref: string): string {
  if (leadingQn(ref) !== ref.trim()) return `${label} isn't here any more.`;
  const where = sessionWords(item);
  if (!where) return `${label} can't be opened from here: this approval was asked outside a Session or Pane, so ${ref.trim()} could be any caller's. A link by the approval's id opens it.`;
  return `${label} isn't here any more. Pane looks for ${ref.trim()} only among ${where}, so it won't open another one with that name.`;
}

/** A file read from the approval's machine, under a header naming the file and, when it's another computer, that machine. */
export function MachineFileFrame({ item, label, children }: { item: NotifyItem; label: string; children: ReactNode }) {
  const machine = otherMachine(item);
  return (
    <div className="absolute inset-0 flex flex-col p-3" data-testid="approval-machine-file">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-secondary">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border-secondary bg-surface-tertiary px-3 text-[12.5px] text-text-tertiary">
          <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate font-medium text-text-secondary">{label}</span>
          {machine && <span className="min-w-0 shrink truncate" data-testid="approval-file-machine">· on {machine}</span>}
          {/* An HTML page from another machine shows as text in a frame with no scripts (MachineDocView). */}
          <span className="shrink-0">· no scripts</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </div>
    </div>
  );
}

/** Another approval opened from a link, in place, with Back. */
function NestedApproval({ item, onBack }: { item: NotifyItem; onBack: () => void }) {
  return (
    <div className="flex h-full flex-col">
      <button type="button" onClick={onBack} className="inline-flex shrink-0 items-center gap-1.5 px-6 pt-4 text-[13px] font-medium text-interactive hover:underline" data-testid="approval-back">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Back
      </button>
      <div className="min-h-0 flex-1">
        <QuestionsTab item={item} tabs={[]} onOpenTab={() => undefined} />
      </div>
    </div>
  );
}
