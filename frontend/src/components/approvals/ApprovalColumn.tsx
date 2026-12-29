import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { AppWindow, ArrowLeft, BookOpen, Check, ChevronLeft, ChevronRight, CircleAlert, FileText, GitBranch, GitPullRequest, Globe, Loader2, MessageSquare, Sparkles, X } from 'lucide-react';
import { isTabLink, mainTabLink, notifyAnswerCommand, type NotifyCommand, type NotifyItem, type NotifyLink } from '../../../../shared/types/notify';
import { ApprovalTabLink } from './ApprovalTabLink';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { cn } from '../../utils/cn';
import { runNotify, sendNotify, useNotifyStore } from '../../stores/notifyStore';
import { canAdvanceTo } from './approvalAdvance';
import { todoRefOfItem } from '../../stores/todosStore';
import { approvalLinkScope, resolveApprovalLink } from './approvalLink';
import { approvalTime } from '../../../../shared/approvalOrder';
import { leadingQn } from '../../../../shared/leadingQn';
import { useAllMachinesStore } from '../../stores/allMachinesStore';
import { useApprovalColumnStore, type ApprovalSurface } from '../../stores/approvalColumnStore';
import { DocumentView, WebPage } from '../documents/DocumentView';
import { isLightTheme, useTheme } from '../../contexts/ThemeContext';
import { readSummaryPage, type SummaryRead } from './summaryPage';
import { MachineDocument } from './MachineContext';
import { ApprovalPageArea } from './ApprovalPageArea';
import { ApprovalPageFrame, walledOffHere } from './ApprovalPageFrame';
import { CardWebPage } from './CardWebPage';
import { restartCardPage } from './cardWebPages';
import { ApprovalImageViewer } from './imageViewer/ApprovalImageViewer';
import { noteSentFiles } from './commentImages';
import { openImageViewer } from './imageViewer/imageViewerStore';
import { SUMMARY_TAB_KEY, linkTabKey } from './imageViewer/useApprovalImages';
import { DownloadButton } from '../documents/DownloadButton';
import { downloadApprovalFile, linkedFileReadsHere } from './machineDoc';
import { ItemCloseForm, NotifyCard } from '../notify/NotifyCard';
import { approvalPlace, relayReadOnlyLine, type ApprovalPlace } from './approvalGroups';
import { openApprovalPlace } from './tabLinkOpen';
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
  askedBy, backAt, cardTabs, headerTabs, isBeingRead, replyLine,
  type CardChip, type CardTab, type HeaderTab, type LinkCardTab, type ReplyLine,
} from './approvalCard';
import { carriedDraft, canSendReply, joined, pickedAnswer, questionsOf, sendingWords, standingPicks } from '../../../../shared/approvalReply';
import { approvalDraft, setBoxText } from '../../stores/approvalDrafts';
import { APPROVAL_COLUMN_ID, APPROVAL_REPLY_BOX_ID, approvalStepProps } from './approvalDom';
import { ApprovalCardMotion } from './ApprovalCardMotion';
import { noteSwitchIntent, type ApprovalDone } from './approvalMotion';
import { AddComment, ApprovalConversation, HeldIcon, openCommentImages } from './ApprovalConversation';
import { CommentFiles } from './CommentFiles';
import { QuestionBlock } from './ApprovalOptions';
import { ReplyBox } from './ReplyBox';
import { splitAttached, withoutPaths } from '../../../../shared/attachedFiles';
import { noAnswerYet, waitingSince } from '../../../../shared/approvalStatus';
import { agentTrouble, answersFirst, askingAgent, submitCommand, submittedLine, troubleHelp, troubleWords, wordsReader } from '../../../../shared/approvalTalk';
import { noteSaid, useApprovalReply, wordsGoing } from './useApprovalReply';
import { useReplyDrop } from './useReplyDrop';
import { replyAttachTarget, replyWithAttachments, useReplyAttachments } from './replyAttachments';

/**
 * The approval column (P3, D-243): one tabbed column, shared by a Session and the
 * Approvals screen. Decide first, with the pager and one reply box; then Explainer
 * and each reference. Go to Session, or Go to Pane, opens the place it came from.
 */
export interface ApprovalColumnProps {
  surface: ApprovalSurface;
  /** The approval shown. */
  itemId: string;
  /** What the pager walks, in order. */
  order: readonly string[];
  onSelect: (itemId: string) => void;
  /** ✕'s words ("Back to doozy-overhaul", "Close split", "Back to the Stack"); none: no ✕. */
  closeLabel?: string;
  onClose?: () => void;
  /** The panel the person is already in: an approval it asked has nowhere to go to. */
  inChat?: string;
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

/** Below this width the header's ✕ drops its words, and its tabs sit closer. */
const NARROW_PX = 560;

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

export function ApprovalColumn({ surface, itemId, order, onSelect, closeLabel, onClose, inChat, focused, items: given, onDone }: ApprovalColumnProps) {
  const stored = useNotifyStore((state) => state.snapshot?.items);
  const items = given ?? stored;
  const byId = useMemo(() => new Map((items ?? []).map((item) => [item.id, item])), [items]);
  const open = useApprovalColumnStore((state) => state.open[surface]);
  const setTab = useApprovalColumnStore((state) => state.setTab);
  const openNested = useApprovalColumnStore((state) => state.openNested);
  const item = byId.get(itemId);
  const nested = open?.itemId === itemId && open.nested ? byId.get(open.nested) : undefined;
  const allTabs = useMemo(() => (item ? cardTabs(item) : []), [item]);
  const tab = allTabs.find((candidate) => candidate.key === (open?.itemId === itemId ? open.tab : 'qa')) ?? allTabs[0];
  const files = allTabs.filter((candidate): candidate is LinkCardTab => candidate.kind === 'link');
  const shownTabs = headerTabs(allTabs, item?.todo?.moreAttachments);
  const grouped = shownTabs.some((candidate) => candidate.kind === 'files');
  // Files opens on the file last looked at in this approval, else the first.
  const [lastFile, setLastFile] = useState('');
  // Refresh on a page's tab shows it again from the start.
  const [reloads, setReloads] = useState<Record<string, number>>({});
  const activeMachineId = useAllMachinesStore((state) => state.entries.find((entry) => entry.active)?.id ?? LOCAL_MACHINE_ID);
  const pickTab = (picked: string) => {
    const key = picked === 'files' ? (files.find((file) => file.key === lastFile) ?? files[0]).key : picked;
    if (files.some((file) => file.key === key)) setLastFile(key);
    setTab(surface, itemId, key);
  };
  const menuFor = (candidate: CardTab): DropdownItem[] => {
    if (!item || candidate.kind !== 'link') return [];
    const { key, link } = candidate;
    return approvalTabMenu(link, {
      paneId: item.source.paneId,
      fileHere: linkedFileReadsHere(item, activeMachineId),
      machine: otherMachine(item),
      revealLabel: REVEAL_LABEL,
      refresh: 'url' in link && !isTabLink(link) ? () => { restartCardPage(item.id, link.url); setReloads((current) => ({ ...current, [key]: (current[key] ?? 0) + 1 })); } : undefined,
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
  const seenReplies = useApprovalColumnStore((state) => state.seenReplies);
  const back = pager.flatMap((id) => byId.get(id) ?? [])
    .filter((other) => other.id !== itemId && backAt(other) !== undefined && seenReplies[other.id] !== backAt(other))
    .sort((a, b) => (backAt(b) ?? 0) - (backAt(a) ?? 0))[0];
  const seenAt = item && (backAt(item) ?? item.readyAgain);
  useEffect(() => {
    if (item && seenAt !== undefined) useApprovalColumnStore.getState().noteReplySeen(item.id, seenAt);
  }, [item?.id, seenAt]);
  const [rootRef, narrow] = useNarrow();
  const cardKey = (event: React.KeyboardEvent<HTMLDivElement>) => pagerKey(event, step);
  // A page, file or the Explainer can expand to fill the main content (T-161); the Decide tab and a link to another approval can't.
  const expandId = tab && canExpand(tab) ? approvalExpandId(surface, item?.id ?? itemId, tab.key) : undefined;
  // ⌘F searches what the column shows; on the Approvals screen, the screen searches it with its list.
  useSurfaceFind(approvalFindId(surface), rootRef, surface !== 'approvals');
  const expanded = useIsExpanded(expandId ?? '');
  const file = tab?.kind === 'link' && 'path' in tab.link ? tab.link.path : undefined;
  const expandedBar = expanded && <FindBar panelId={approvalFindId(surface)} />;
  // A card opened here (from a chat's card, the list, the pager) is what ⌘F searches next.
  useEffect(() => { noteFindInteraction(approvalFindId(surface)); }, [surface, itemId]);

  if (!item) {
    return (
      // No tabs to mark: a thin accent edge along the top says it has focus.
      <div className={cn('flex min-h-0 flex-1 flex-col bg-bg-primary', focused && 'shadow-[inset_0_2px_0_0_var(--color-interactive-primary)]')} data-testid={APPROVAL_COLUMN_ID} data-focused={focused}>
        <ColumnHeader index={0} total={0} closeLabel={closeLabel} onClose={onClose} onStep={step} />
        <p className="m-auto px-6 text-center text-[13px] text-text-tertiary">That approval is no longer here: it was answered or closed.</p>
      </div>
    );
  }

  const place = approvalPlace(item);
  return (
    // Focusable, so its ← → keys belong to it alone; clicking anywhere in it gives it focus.
    <div ref={rootRef} role="region" aria-label={`Approval: ${item.title}`} tabIndex={-1} data-focus-entry={focused !== undefined || undefined} onKeyDown={cardKey} className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-bg-primary outline-none" data-testid={APPROVAL_COLUMN_ID} data-surface={surface} data-item-id={item.id} data-narrow={narrow || undefined}>
      <ColumnHeader narrow={narrow} index={index} total={pager.length} closeLabel={closeLabel} onClose={onClose} onStep={step}
        goTo={place && place.panelId !== inChat ? { place, onGo: () => void openApprovalPlace(place, item.machineId ?? activeMachineId, activeMachineId) } : undefined}>
        <TabBar tabs={shownTabs} active={grouped && tab?.kind === 'link' ? 'files' : tab?.key ?? 'qa'} focused={focused} narrow={narrow} onPick={pickTab} menuFor={menuFor} trailing={expandId && <>
          {file && <DownloadButton path={file} read={() => downloadApprovalFile(item, file)} />}
          <ExpandButton id={expandId} className="mr-1 self-center" />
        </>} />
      </ColumnHeader>
      {grouped && tab?.kind === 'link' && <FileChips item={item} files={files} active={tab.key} onPick={pickTab} menuFor={menuFor} />}
      <ApprovalCardMotion surface={surface} itemId={itemId} order={pager} className="relative min-h-0 flex-1 overflow-hidden">
        {/* Expanded, a page covers the column and makes it inert: its bar shows inside the page instead. */}
        {surface !== 'approvals' && !expanded && <FindBar panelId={approvalFindId(surface)} />}
        {(tab?.kind ?? 'qa') === 'qa' && (
          nested
            ? <NestedApproval item={nested} onBack={() => openNested(surface, itemId, undefined)} />
            // A new version starts afresh: its options may have changed under the picks. Where the person
            // comments, one is the reply they are watching for: the card stays put, and picks carry over.
            : <QuestionsTab key={item.takesComments ? item.id : `${item.id}:${item.version ?? 1}`} item={item} onDone={onDone} left={left} tabs={allTabs} onOpenTab={pickTab}
                sent={<>
                  {back && <BackElsewhere item={back} onOpen={() => select(back.id)} />}
                  {sentBefore && (sentBefore.state !== 'waiting' || isBeingRead(sentBefore)) && <SentBefore item={sentBefore} left={left} onUndo={() => { runNotify({ type: 'undo', id: sentBefore.id }); select(sentBefore.id); }} />}
                </>} />
        )}
        {tab?.kind === 'summary' && expandId && <ExpandableRegion id={expandId} label={`Explainer: ${item.title}`}><SummaryTab key={item.id} item={item} />{expandedBar}{expanded && <ApprovalImageViewer item={item} />}</ExpandableRegion>}
        {tab?.kind === 'link' && 'approval' in tab.link && <LinkTab key={`${tab.key}:${reloads[tab.key] ?? 0}`} item={item} link={tab.link} target={resolveApprovalLink(items ?? [], item, tab.link.approval)} onOpenApproval={(id) => openNested(surface, itemId, id)} />}
        {tab?.kind === 'link' && isTabLink(tab.link) && <ApprovalTabLink key={tab.key} item={item} link={tab.link} />}
        {tab?.kind === 'link' && !('approval' in tab.link) && expandId && <ExpandableRegion id={expandId} label={tab.label}><LinkTab key={`${tab.key}:${reloads[tab.key] ?? 0}`} item={item} link={tab.link} target={undefined} onOpenApproval={(id) => openNested(surface, itemId, id)} />{expandedBar}{expanded && <ApprovalImageViewer item={item} />}</ExpandableRegion>}
      </ApprovalCardMotion>
      {/* Pane's image viewer covers the approval's own split; inside an expanded page, the page (D-680). */}
      {!expanded && <ApprovalImageViewer item={item} />}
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
 * The line above the reply box of the card the column moved on to after a Send (T-88): what was sent and to whom, Undo
 * while its hold lasts, and how many approvals are left here.
 */
function SentBefore({ item, left, onUndo }: { item: NotifyItem; left: number; onUndo: () => void }) {
  return (
    <div className="relative z-[4] flex shrink-0 items-center gap-2 border-t border-border-primary bg-surface-tertiary px-5 py-1.5 text-[12.5px] text-text-secondary" role="status" data-testid="approval-sent-before">
      <Check className="h-3.5 w-3.5 shrink-0 text-status-success" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{item.state === 'waiting' ? submittedLine(item) : <>Sent{item.answerSummary ? ` “${withoutPaths(item.answerSummary)}”` : ''} to {item.source.name}</>}</span>
      {item.state === 'sent' && <button type="button" className="shrink-0 font-medium text-interactive hover:underline" onClick={onUndo} data-testid="approval-sent-undo">Undo</button>}
      <span className="shrink-0 tabular-nums text-text-tertiary" data-testid="approval-left">{left} left</span>
    </div>
  );
}

/** The one line that offers to take the person back to a card whose agent replied, or can't, while they were on this one. It never moves them. */
function BackElsewhere({ item, onOpen }: { item: NotifyItem; onOpen: () => void }) {
  const trouble = agentTrouble(item) !== undefined;
  return (
    <div className={cn('relative z-[4] flex shrink-0 items-center gap-2 border-t border-border-primary px-5 py-1.5 text-[12.5px]', trouble ? 'bg-status-warning/10 text-status-warning-on-tint' : 'bg-surface-tertiary text-text-secondary')} role="status" data-testid="approval-replied-elsewhere">
      {trouble ? <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-info" aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate">{trouble ? troubleWords(item) : `${wordsReader(item)} replied`} on “{item.title}”</span>
      <button type="button" className="shrink-0 font-medium text-interactive hover:underline" onClick={onOpen} data-testid="approval-replied-open">Open</button>
    </div>
  );
}

function Chip({ chip, testId }: { chip: NonNullable<CardChip>; testId?: string }) {
  const tone = chip.tone === 'info' ? 'bg-status-info/10 text-status-info-on-tint' : 'bg-status-success/10 text-status-success-on-tint';
  const Icon = chip.tone === 'info' ? Sparkles : Check;
  return (
    <span className={cn('inline-flex h-[22px] min-w-0 max-w-full shrink-0 items-center gap-1 rounded-full px-2 text-[12px] font-medium', tone)} data-testid={testId ?? 'approval-chip'} data-tone={chip.tone} title={chip.text}>
      <span className="flex h-3 w-3 shrink-0 items-center justify-center" aria-hidden="true"><Icon className="h-3 w-3" /></span>
      <span className="truncate">{chip.text}</span>
    </span>
  );
}

export { Chip as ApprovalChip, KeyTip as ApprovalKeyTip, SentBefore as ApprovalSentBefore };

/** The one row above the card: its place among the others, its tabs, and the way out. */
function ColumnHeader({ index, total, closeLabel, onClose, onStep, goTo, narrow = false, children }: {
  index: number; total: number; closeLabel?: string; onClose?: () => void; onStep: (direction: 1 | -1) => void; goTo?: { place: ApprovalPlace; onGo: () => void }; narrow?: boolean; children?: ReactNode;
}) {
  const goLabel = goTo?.place.kind === 'session' ? 'Go to Session' : 'Go to Pane';
  const GoIcon = goTo?.place.kind === 'session' ? MessageSquare : GitBranch;
  const headerButton = 'my-[5px] inline-flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded px-1.5 text-text-secondary hover:bg-surface-hover hover:text-text-primary';
  const stepButton = cn('inline-flex h-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-40', narrow ? 'w-6' : 'w-7');
  return (
    <div className="flex shrink-0 items-start bg-column px-2.5 text-[13px] [container-type:inline-size]" data-testid="approval-column-header">
      <div className={cn('flex h-[38px] shrink-0 items-center', narrow ? 'mr-1' : 'mr-3 gap-0.5')}>
        <Tooltip content={<KeyTip label="Previous approval" keys="←" />} side="bottom">
          <button type="button" className={stepButton} aria-label="Previous approval" disabled={total < 2} onClick={() => onStep(-1)} {...approvalStepProps('previous')}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
        </Tooltip>
        <span className="shrink-0 font-semibold tabular-nums text-text-primary" data-testid="approval-pager">{total > 0 ? `${index + 1} of ${total}` : '0 of 0'}</span>
        <Tooltip content={<KeyTip label="Next approval" keys="→" />} side="bottom">
          <button type="button" className={stepButton} aria-label="Next approval" disabled={total < 2} onClick={() => onStep(1)} {...approvalStepProps('next')}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
        </Tooltip>
      </div>
      {children}
      {goTo && (
        <button type="button" onClick={goTo.onGo} aria-label={goLabel} title={`${goLabel}: ${goTo.place.name}`} className={cn(headerButton, 'ml-auto')} data-testid="approval-go-to">
          <GoIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden [@container(min-width:440px)]:inline">{goLabel}</span>
        </button>
      )}
      {onClose && closeLabel && (
        <button type="button" onClick={onClose} aria-label={closeLabel} title={closeLabel}
          className={cn(headerButton, !goTo && 'ml-auto')} data-testid="approval-column-close">
          <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {!narrow && <span className="max-w-[180px] truncate">{closeLabel}</span>}
        </button>
      )}
    </div>
  );
}

const isPullRequest = (url: string) => /\/pull\/\d+/.test(url);

function tabIcon({ link }: LinkCardTab) {
  if ('approval' in link) return CircleAlert;
  if (isTabLink(link)) return AppWindow;
  if ('url' in link) return isPullRequest(link.url) ? GitPullRequest : Globe;
  return FileText;
}

/** A page, file or the Explainer: what can expand to fill the main content (T-161). A Pane tab expands from its own Pane. */
function canExpand(tab: CardTab): boolean {
  return tab.kind === 'summary' || (tab.kind === 'link' && !('approval' in tab.link) && !isTabLink(tab.link));
}

function TabBar({ tabs, active, focused, narrow, onPick, menuFor, trailing }: { tabs: HeaderTab[]; active: string; focused?: boolean; narrow?: boolean; onPick: (key: string) => void; menuFor: (tab: CardTab) => DropdownItem[]; trailing?: ReactNode }) {
  return (
    // In a narrow column tabs wrap onto a second row rather than scroll out of sight.
    <div role="tablist" aria-label="Approval" className={cn('approval-tab-strip flex min-w-0 flex-1 flex-wrap items-stretch', focused === false && 'panel-tab-strip-dimmed')} data-testid="approval-tabs">
      {tabs.map((tab) => {
        const selected = tab.key === active;
        const button = (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onPick(tab.key)}
            className={cn('inline-flex h-[38px] min-w-0 items-center gap-1.5 text-[13px]', narrow ? 'px-1' : 'px-3', selected ? 'font-semibold text-text-primary' : 'text-text-secondary hover:text-text-primary')}
            data-testid="approval-tab"
            data-approval-tab
            data-focused={selected && focused !== undefined ? focused : undefined}
          >
            <span className="max-w-[180px] truncate">{tab.label}</span>
            {tab.kind === 'files' && <span className="font-normal tabular-nums text-text-tertiary">{tab.count}</span>}
          </button>
        );
        return tab.kind === 'link' ? <TabMenu key={tab.key} label={tab.label} items={menuFor(tab)}>{button}</TabMenu> : button;
      })}
      {trailing && <span className="ml-auto flex items-center">{trailing}</span>}
    </div>
  );
}

/** Right-click: the tab's menu, like Pane's other tabs (T-153). */
function TabMenu({ label, items, children }: { label: string; items: DropdownItem[]; children: ReactElement }) {
  if (items.length === 0) return children;
  return <Dropdown className="contents" contextMenu menuLabel={`${label} actions`} width="sm" trigger={children} items={items} />;
}

/** Under the header while Files is open: each of the card's files, and the to-do's others. */
function FileChips({ item, files, active, onPick, menuFor }: { item: NotifyItem; files: LinkCardTab[]; active: string; onPick: (key: string) => void; menuFor: (tab: CardTab) => DropdownItem[] }) {
  const more = item.todo?.moreAttachments ?? 0;
  const chip = 'inline-flex h-[30px] max-w-[260px] items-center gap-1.5 rounded-lg border px-2.5 text-[13px]';
  const quiet = 'border-border-secondary text-text-secondary hover:bg-surface-hover';
  return (
    <div role="tablist" aria-label="Files" className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pt-3" data-testid="approval-references" data-link-pane={item.source.paneId ?? ''}>
      {files.map((file) => {
        const Icon = tabIcon(file);
        const selected = file.key === active;
        return (
          <TabMenu key={file.key} label={file.label} items={menuFor(file)}>
            <button type="button" role="tab" aria-selected={selected} onClick={() => onPick(file.key)} data-link-url={'url' in file.link && !isTabLink(file.link) ? file.link.url : undefined} data-link-panel={isTabLink(file.link) ? file.link.panel : undefined}
              className={cn(chip, selected ? 'border-transparent bg-surface-selected font-semibold text-text-primary' : quiet)} data-testid="approval-reference">
              <Icon className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
              <span className="truncate">{file.label}</span>
            </button>
          </TabMenu>
        );
      })}
      {/* A review's other attachments are on its to-do's page (T-154). */}
      {more > 0 && (
        <button type="button" onClick={() => openItemTodo(item)} className={cn(chip, quiet)} title={`Open ${todoRefOfItem(item)} to see all its attachments`} data-testid="approval-references-more">
          +{more} more
        </button>
      )}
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

function QuestionsTab({ item, onDone, left = 0, tabs, onOpenTab, sent }: {
  item: NotifyItem; onDone?: ApprovalColumnProps['onDone']; /** The others that wait on the person here. */ left?: number; tabs: CardTab[]; onOpenTab: (key: string) => void;
  /** What the column just sent, when it moved on to this card by itself. */
  sent?: ReactNode;
}) {
  const now = useNow();
  const questions = questionsOf(item);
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
  // An older machine's card takes none: it keeps its one Send.
  const talks = item.takesComments === true;
  const line = replyLine(item);
  // Every button and key sends through here: what is picked and typed, once a dictation's words and the files are in.
  const send = async () => {
    if (attach.copying || reply.finishDictation()) return;
    // Read from the store: dictated words may have joined the box since this render.
    const sent = approvalDraft(item.id);
    const going = standingPicks(item, sent);
    // Attached files go as their paths after the words, as a chat message carries them (T-152).
    const attached = attach.attachments;
    const typed = replyWithAttachments(sent.text, attached);
    if (sending || !canSendReply(item, going, typed)) return;
    const answer = pickedAnswer(item, going, typed);
    if (!answer) return;
    noteSentFiles(attached);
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
    if (!reply.clear(sent, typed)) return;
    // Send closes a chat's column; the chat's status line says who reads it (P7, D-344).
    if (shown.current) onDone?.('sent');
  };
  const [saying, setSaying] = useState<{ text: string; after: number }>();
  // A dictation under way when Submit was pressed: the box sends once its words are in, as the button meant.
  const submitNext = useRef(false);
  // Where the card takes comments: Comment leaves it here, and Submit sends the picks and the box and moves on.
  const say = async (submit: boolean) => {
    if (attach.copying || sending || (submit && wordsGoing(item))) return;
    if (reply.finishDictation()) {
      submitNext.current = submit;
      return;
    }
    const sent = approvalDraft(item.id);
    const going = standingPicks(item, carriedDraft(item, sent));
    const attached = attach.attachments;
    const typed = replyWithAttachments(sent.text, attached);
    const command: NotifyCommand | null = submit ? submitCommand(item, going, typed)
      : typed.trim() ? { type: 'comment', id: item.id, text: typed, version: item.version ?? 1 } : null;
    if (!command) return;
    noteSentFiles(attached);
    setSending(true);
    // The words show in the card at once; the box gets them back if they are refused.
    if (typed.trim() && !submit) {
      setSaying({ text: typed.trim(), after: item.talk?.length ?? 0 });
      setBoxText(item.id, 'reply', '');
    }
    let accepted = false;
    try {
      accepted = await sendNotify(command);
    } finally {
      setSending(false);
    }
    if (!accepted) {
      setSaying(undefined);
      if (!submit) setBoxText(item.id, 'reply', joined(sent.text, approvalDraft(item.id).text));
      return;
    }
    attach.clear(attached);
    if (command.type === 'comment' && command.text) noteSaid(item);
    if (!submit) return;
    if (command.type === 'answer') {
      if (!reply.clear(sent)) return;
    } else {
      // The card comes back with its picks as they were.
      if (approvalDraft(item.id).text !== sent.text) return;
      setBoxText(item.id, 'reply', '');
    }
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
  // Closing from the reply box: what it holds goes as the close's note, and only once accepted is it cleared.
  const closeWithNote = async () => {
    if (reply.finishDictation()) return;
    const sent = approvalDraft(item.id);
    const note = sent.text.trim();
    if (!await finishWith(note ? { type: 'close', id: item.id, reason: note } : { type: 'close', id: item.id })) return;
    reply.clear(sent);
    setClosing(false);
  };
  const [showSent, setShowSent] = useState(false);
  const replyBox = useRef<HTMLTextAreaElement>(null);
  // The note's box opens in the bar, wherever the comment box was.
  useEffect(() => {
    if (closing) replyBox.current?.focus();
  }, [closing]);
  // The tab the asker says the person must act in (a worker's --act-in): the card's main action.
  const actIn = mainTabLink(item.links);
  const actInTab = actIn && tabs.find((candidate) => candidate.kind === 'link' && candidate.link === actIn);
  const tidied = item.asSent;
  // The reply box: a question an agent asks in its own words takes a reply, a permission prompt or options-only one doesn't.
  const composing = !plain && !ended && waiting && !item.agentPrompt && !item.optionsOnly;
  const going = replyWithAttachments(text, attach.attachments);
  const hasAnswer = reply.canSend || (attach.attachments.length > 0 && canSendReply(item, picks, going));
  const held = isBeingRead(item);
  const nextInstead = held && !hasAnswer && left > 0 && onDone !== undefined;
  // ⌘↩ (the send-approval command) sends from anywhere in the approval: an option, the reply box.
  const rootRef = useRef<HTMLDivElement>(null);
  // In the reply box's closing state (composing && closing), sending closes the card.
  const latestSend = useCommittedRef(closing && !item.agentPrompt && !item.optionsOnly ? closeWithNote : nextInstead ? async () => onDone?.('next') : talks ? () => say(true) : send);
  const sendable = !plain && !ended && waiting;
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !sendable) return;
    return registerApprovalSend(root, () => void latestSend.current());
  }, [sendable, latestSend]);
  const sendKeys = useHotkeyStore((state) => state.hotkeys.get('send-approval')?.keys ?? '');
  // Tab from the last question goes on to the reply box, past the links that repeat the tabs. The
  // arrow keys leave the focus on the options.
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
  /** Picks for a key press, and keeps the focus on the option. */
  const pickOption = (at: number, label: string, option?: HTMLElement | null) => {
    reply.pick(at, label);
    option?.focus();
  };

  const trouble = agentTrouble(item) !== undefined;
  const sendDisabled = sending || attach.copying || !hasAnswer || !!item.unreachable;
  const sendTip = <KeyTip label={attach.copying ? 'Send, once the files are copied' : 'Send'} keys={sendKeys ? formatKeyDisplay(sendKeys) : ''} />;
  const submitDisabled = sending || wordsGoing(item) || attach.copying || !!item.unreachable || !hasAnswer;
  const first = answersFirst(item, picks, going);
  // Without a reply box, the row below has a Send button of its own.
  const sendButton = (
    <Tooltip content={sendTip} side="top">
      <button type="button" disabled={sendDisabled} onClick={() => void send()}
        className="inline-flex h-8 shrink-0 items-center rounded-lg bg-interactive px-4 text-[13.5px] font-medium text-text-on-interactive hover:bg-interactive-hover disabled:opacity-50" data-testid="approval-send">
        Send
      </button>
    </Tooltip>
  );
  // With its agent, and nothing picked or typed: there is nothing to submit, so the button goes on to the next one.
  const nextButton = (
    <Tooltip content={<KeyTip label="Next approval" keys={sendKeys ? formatKeyDisplay(sendKeys) : ''} />} side="top">
      <button type="button" onClick={() => onDone?.('next')}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-interactive px-4 text-[13.5px] font-medium text-text-on-interactive hover:bg-interactive-hover" data-testid="approval-next">
        Next approval <span className="font-normal tabular-nums">· {left} left</span>
      </button>
    </Tooltip>
  );
  const submitButton = (
    <Tooltip content={<KeyTip label={attach.copying ? 'Submit, once the files are copied' : 'Submit'} keys={sendKeys ? formatKeyDisplay(sendKeys) : ''} />} side="top">
      <button type="button" disabled={submitDisabled} onClick={() => void say(true)}
        className="inline-flex h-8 shrink-0 items-center rounded-lg bg-interactive px-4 text-[13.5px] font-medium text-text-on-interactive hover:bg-interactive-hover disabled:opacity-50" data-testid="approval-submit">
        {questions.length > 0 && going.trim() ? 'Submit with comment' : 'Submit'}
      </button>
    </Tooltip>
  );

  // Under the options, where the talk ends. Without options, typing is the answer: the box stays open.
  const commentWords = questions.length > 0 ? 'Add a comment' : 'Ask or comment';
  const commentBox = composing && talks && !closing && (
    <AddComment onOpen={() => replyBox.current?.focus()}>
      <ReplyBox card={item.id} box="reply" label={commentWords} placeholder={commentWords} boxRef={replyBox} attach={attach} canAttach={canAttach} comments rests={questions.length > 0}
        onSend={() => { const submit = submitNext.current; submitNext.current = false; void say(submit); }}
        canSend={!sending && !attach.copying && !item.unreachable && (going.trim() !== '' || reply.dictating)} sendTip={<KeyTip label={`Comment: ${askingAgent(item)} replies and the card stays`} keys="↩" />}
        testId="approval-composer" fieldTestId={APPROVAL_REPLY_BOX_ID} sendTestId="approval-comment" />
    </AddComment>
  );

  return (
    <div ref={rootRef} className="group/decide relative flex h-full min-h-0 flex-col" data-approval-decide="" onKeyDown={pickByNumber} {...(composing ? dropProps : {})}>
      {composing && dropOverlay}
      <div className="pane-copyable min-h-0 flex-1 overflow-y-auto px-6 py-5" data-testid="approval-qa">
        <p className="text-[13px] text-text-tertiary">{[...askedBy(item), approvalTime(item, (at) => relativeAge(at, now))].join(' · ')}</p>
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
        {item.relay ? (
          <p className="mt-4 text-[13px] text-text-tertiary" data-testid="approvals-read-only">{relayReadOnlyLine(item)}</p>
        ) : plain || ended ? (
          <div className="mt-4">
            <NotifyCard item={item} view={waiting ? 'question' : item.state === 'sent' ? 'sent' : item.state === 'expired' ? 'expired' : 'answered'} form="inbox" menuPlacement="below" onCommand={finishWith}
              related={item.state === 'answered' && <AnswerFiles item={item} />} />
          </div>
        ) : (
          <>
            {questions.map((question, at) => (
              <QuestionBlock
                key={`${at}:${question.title}`}
                item={item}
                question={question}
                number={questions.length > 1 ? at + 1 : undefined}
                picked={picks[at]}
                disabled={!waiting}
                onPick={(label) => {
                  reply.pick(at, picks[at] === label ? '' : label);
                }}
                onChoose={(label) => reply.pick(at, label)}
                onTabOut={at === questions.length - 1 ? toReplyBox : undefined}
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
          </>
        )}
        {!ended && <ApprovalConversation item={item} now={now} saying={saying && (item.talk?.length ?? 0) <= saying.after ? saying.text : undefined} add={commentBox || undefined} />}
      </div>
      {sent}
      {ended && line && <div className="shrink-0 border-t border-border-primary px-5 pb-1 pt-3"><ReplyNotice item={item} /></div>}
      {!plain && !ended && (
        // Above the card as it moves (approvalMotion.ts): the reply box never moves or is crossed.
        <div className="relative z-[4] shrink-0 border-t border-border-primary bg-bg-primary px-5 pb-4 pt-3" data-testid="approval-reply">
          {line && <ReplyNotice item={item} />}
          {item.state === 'sent' && (
            <div className="mb-2 flex items-center gap-2 rounded-lg bg-surface-tertiary px-3 py-2 text-[13px] text-text-secondary">
              <Check className="h-3.5 w-3.5" aria-hidden="true" /> <span className="min-w-0 flex-1">Sent: {withoutPaths(item.answerSummary ?? '')}</span>
              <button type="button" className="font-medium text-interactive hover:underline" onClick={() => runNotify({ type: 'undo', id: item.id })}>Undo</button>
            </div>
          )}
          {composing && (closing ? (
            // Close turns the reply box itself into the close's note (optional), tinted so it reads as closing.
            <ReplyBox card={item.id} box="reply" label="Note before closing" placeholder="Add a note before closing (optional)" boxRef={replyBox} closing
              onSend={() => void closeWithNote()} canSend onCancel={() => setClosing(false)} testId="approval-composer" fieldTestId={APPROVAL_REPLY_BOX_ID} sendTestId="approval-close-send" />
          ) : !talks && (
            <ReplyBox card={item.id} box="reply" label="Reply" placeholder={questions.length > 0 ? 'Comment, or ask about it' : 'Reply, or ask about it'} boxRef={replyBox} attach={attach} canAttach={canAttach}
              onSend={() => void send()} canSend={!sendDisabled} sendTip={sendTip} testId="approval-composer" fieldTestId={APPROVAL_REPLY_BOX_ID} sendTestId="approval-send" />
          ))}
          {waiting && closing && composing && (
            <p className="mt-2 text-[12.5px] text-status-warning-on-tint" role="status" data-testid="approval-close-hint">Closing this: {askingAgent(item)} is told. A note is optional.</p>
          )}
          {waiting && closing && !composing && <ItemCloseForm item={item} onCommand={(command) => { void closeItem(command); }} onCancel={() => setClosing(false)} className="mt-2" />}
          {waiting && !closing && (
            <div className={cn('flex flex-wrap items-center justify-end gap-x-3 gap-y-2', !(composing && talks) && 'mt-2')}>
              {/* A column too narrow for the line beside the buttons gives it a row of its own. */}
              <p className="min-w-0 flex-1 basis-[160px] text-[12.5px] text-text-tertiary" role="status" data-testid="approval-reply-hint">
                {!hasAnswer && item.agentPrompt ? 'A permission prompt takes one of its options.' : !hasAnswer && item.optionsOnly ? 'This question takes one of its options.'
                  : first ? first
                  : !hasAnswer && held ? <HeldBy item={item} now={now} />
                  : !hasAnswer && trouble ? <span className="flex items-start gap-1.5 text-status-warning-on-tint"><CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0">{troubleHelp(item)}</span></span>
                  : hasAnswer ? <>{sendKeys ? <><Kbd size="xs">{formatKeyDisplay(sendKeys)}</Kbd> {talks ? 'submits' : 'sends'}</> : talks ? 'Submits' : 'Sends'} {sendingWords(item, picks, going) ?? 'your comment'}</>
                    : questions.length > 0 ? <><Kbd size="xs">1</Kbd>–<Kbd size="xs">9</Kbd> picks</>
                      : 'Reply in your own words: an answer, or a question about it.'}
              </p>
              {!item.agentPrompt && (
                <button type="button" onClick={() => setClosing(true)} className="shrink-0 text-[12.5px] text-text-tertiary hover:text-text-primary" data-testid="approval-close-item">Close…</button>
              )}
              {composing ? talks && (nextInstead ? nextButton : submitButton) : sendButton}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Beside the buttons of a card that waits on its agent: who has it, for how long, and that it can still be answered. */
function HeldBy({ item, now }: { item: NotifyItem; now: number }) {
  const late = noAnswerYet(item, now);
  return (
    <span className={cn('flex items-start gap-1.5', late && 'text-status-warning-on-tint')} data-testid="approval-held-by">
      <span className="mt-0.5 shrink-0"><HeldIcon late={late} /></span>
      <span className="min-w-0">{late ? 'No answer yet from' : 'Waiting on'} {wordsReader(item)} · {relativeAge(waitingSince(item), now)}. You can still {item.ui === 'ask' ? 'answer' : 'pick'}.</span>
    </span>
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

/** How the reply on this approval was taken. Shown only on its own approval (Q-343.3). */
/** The files sent with the person's answer, and with their latest correction of it, under a finished approval's receipt. */
function AnswerFiles({ item }: { item: NotifyItem }) {
  const sent = [item.answerSummary, item.corrections?.at(-1)?.summary].map((text) => splitAttached(text ?? '').files);
  return sent.map((files, at) => files.length > 0 && <div key={at} className="px-3.5 pb-3"><CommentFiles item={item} files={files} onOpen={openCommentImages} /></div>);
}

function ReplyNotice({ item }: { item: NotifyItem }) {
  const line = replyLine(item);
  if (!line) return null;
  const Icon = line.tone === 'success' ? Check : line.tone === 'warning' ? CircleAlert : Loader2;
  return (
    <div className={cn('mb-2 flex items-start gap-2 rounded-lg px-3 py-2 text-[13px]', TONE_BOX[line.tone])} role="status" data-testid="approval-reply-line" data-tone={line.tone}>
      <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center" aria-hidden="true"><Icon className={cn('h-3.5 w-3.5', TONE_TEXT[line.tone])} /></span>
      <span className={cn('min-w-0 flex-1 leading-snug', TONE_TEXT[line.tone])}>{line.text}</span>
    </div>
  );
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
    // A new version rewrites the template, and a relay can bring a page without one; the item's other changes don't.
  }, [item.id, item.version, item.summaryPage, item.state, item.reply?.state, dark, attempt]); // oxlint-disable-line react/exhaustive-deps -- a new version rewrites the page; the item's other changes don't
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
    <ApprovalPageArea item={item} label={label} icon={BookOpen} machine={machine} testIds={{ area: 'approval-summary', label: 'approval-summary-source', machine: 'approval-summary-machine' }}>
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
          // Scripts on, walled off on the desktop; scripts off in the web app (ApprovalPageFrame, D-680).
          <ApprovalPageFrame item={item} html={page.html} title={`Explainer: ${item.title}`} tabKey={SUMMARY_TAB_KEY} tabLabel="Explainer" source={SUMMARY_SOURCE} testId="approval-summary-frame" />
        )}
        </SkeletonSwap>}
    </ApprovalPageArea>
  );
}

const SUMMARY_SOURCE = { kind: 'summary' } as const;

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
  // The web app has no <webview> to keep.
  if ('url' in link && walledOffHere()) return <CardWebPage key={link.url} item={item} url={link.url} label={link.label} bar={!isPullRequest(link.url)} />;
  if ('url' in link) return <div className="absolute inset-0 flex flex-col"><WebPage key={link.url} src={link.url} title={link.label} /></div>;
  const tabKey = linkTabKey(link.path);
  const page = { item, tabKey, tabLabel: link.label, source: { kind: 'link', path: link.path } } as const;
  // A page is shown the same way from every machine (D-680): read as text, with its files inline, and run walled off.
  if (linkedFileReadsHere(item, activeMachineId) && !/\.html?$/iu.test(link.path)) {
    return <div className="absolute inset-0 flex flex-col overflow-y-auto"><DocumentView key={link.path} path={link.path} label={link.label} onOpenImage={(src) => openImageViewer({ itemId: item.id, tabKey, src })} /></div>;
  }
  return <MachineFileFrame key={`${item.id}:${link.path}`} item={item} label={link.label}><MachineDocument key={link.path} item={item} path={link.path} label={link.label} machine={item.machine ?? 'this machine'} page={page} /></MachineFileFrame>;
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
  return (
    <ApprovalPageArea item={item} label={label} icon={FileText} machine={otherMachine(item)} testIds={{ area: 'approval-machine-file', machine: 'approval-file-machine' }}>
      {children}
    </ApprovalPageArea>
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
