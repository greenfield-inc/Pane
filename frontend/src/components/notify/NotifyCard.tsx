import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { Bell, Check, Clock, ExternalLink, Info, Loader2, ShieldCheck, X } from 'lucide-react';
import { notifyAnswerCommand, type NotifyAnswer, type NotifyChoice, type NotifyCommand, type NotifyItem, type NotifyRemindAfter } from '../../../../shared/types/notify';
import { showActionError } from '../../stores/errorStore';
import { boxText, needsText, optionBox } from '../../../../shared/approvalReply';
import { approvalDraft, setBoxText } from '../../stores/approvalDrafts';
import { ReplyBox } from '../approvals/ReplyBox';
import { useApprovalReply } from '../approvals/useApprovalReply';
import { choiceStep, highlightOf, stepHighlight } from '../approvals/choiceCursor';
import { canClose, canCopyAnswer, canOverride, canReopen, decisionLine, originLine, receiptLine } from '../../../../shared/approvalReceipts';
import { cn } from '../../utils/cn';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { askedBy, leaseRemoteMachine, leaseSummary, NOTIFY_KIND_DOT, NOTIFY_KIND_LABEL, relativeAge, SECRET_KEPT_OUT, secretSavesAs, unreachableText } from './notifyFormat';
import { QuestionPicks } from './QuestionPicks';
import { ShelfChoices } from './ShelfChoices';
import { compactText } from '../../../../shared/approvalCompact';
import { useNow } from './useNow';
import { SecretValueInput } from '../ui/SecretValueInput';
import { ClampedText } from './ClampedText';
import { HealthCardBody } from '../machineHealth/HealthCardBody';
import { isHealthCard, remoteMachineName, reviewHealthCard, type HealthNotifyItem } from '../machineHealth/healthCardActions';
import { endsTextSelection, notePress } from '../../utils/textSelection';
import { isImeComposing } from '../../utils/ime';

/** The compact card inside Pane shows this many choices, then More. */
const COMPACT_CHOICE_LIMIT = 4;

export interface NotifyQueuePosition {
  /** 1-based place of this question in the queue. */
  index: number;
  total: number;
  next?: NotifyItem;
}

type NotifyCardView = 'question' | 'sent' | 'expired' | 'answered' | 'info' | 'updated';

/**
 * strip: the in-Pane strip.
 * shelf: the open card on the shelf over other apps (the shelf draws its background).
 * docked: under the asking terminal, expanded.
 * inbox: a card on the Notify page.
 */
type NotifyCardForm = 'strip' | 'shelf' | 'docked' | 'inbox';

/** The strip and the shelf: a card that pops up, rather than one in a list. */
const popsUp = (form: NotifyCardForm): boolean => form === 'strip' || form === 'shelf';

export interface NotifyCardProps {
  item: NotifyItem;
  view: NotifyCardView;
  form: NotifyCardForm;
  /** Runs a command; false when it was refused, so what the person typed is kept. */
  onCommand: (command: NotifyCommand) => void | Promise<boolean>;
  queue?: NotifyQueuePosition;
  /** First-run footer hint; the answer-all shortcut as people read it. */
  shortcutHint?: string;
  /** Updates: when the line hides (epoch ms), or null while it is held open. */
  hideAt?: number | null;
  hideAfterMs?: number;
  /** Strip: open with details shown. Showing or hiding them sends `show-details`. */
  showDetails?: boolean;
  /** Top right: a narrower strip whose chips wrap. */
  narrow?: boolean;
  /** Which side of the card the "Answer later" menu opens on. */
  menuPlacement?: 'above' | 'below';
  /** The floating strip can't take key focus until asked; called before a field focuses. */
  onFieldFocusRequest?: () => Promise<void>;
  /** Opens an update's link. */
  onOpenUrl?: (url: string) => void;
  /** Inbox: the asking machine's mark, shown before its name. */
  machineMark?: ReactNode;
  /** Approvals: the card's related links, shown under its context. */
  related?: ReactNode;
  /** Approvals: what Open in Pane does there (the card already sits in Pane). */
  onOpenInPane?: () => void;
  /** The shelf: Later (✕ or Esc) closes the card back into its thumbnail; it keeps waiting there. */
  onLater?: () => void;
  className?: string;
}

/** One card for every Notify surface: four looks, plus sent, expired, answered and the update line. */
export function NotifyCard(props: NotifyCardProps) {
  switch (props.view) {
    case 'sent':
      return <SentLine {...props} />;
    case 'info':
      return <InfoLine {...props} />;
    case 'updated':
      return <UpdatedLine {...props} />;
    case 'expired':
      return <ExpiredCard {...props} />;
    case 'answered':
      return <AnsweredCard key={props.item.id} {...props} />;
    case 'question':
      // The agent stopped waiting on Pane; its terminal still asks, and answering there clears this.
      if (props.item.agentPrompt?.inTerminal) return <InTerminalCard {...props} />;
      if (isHealthCard(props.item)) return <HealthNotifyCard {...props} item={props.item} />;
      return <QuestionCard key={props.item.id} {...props} />;
  }
}

// --- Shared pieces ---

/**
 * Every card's root is a focus target: when Dismiss (or an answer) removes the card that held the
 * focus, the surface hands it to the card shown next (the card itself, not a choice, so Enter can't answer).
 */
export const CARD_FOCUS_TARGET = '[data-notify-focus-target]';
const cardFocus = { tabIndex: -1, 'data-notify-focus-target': '' } as const;
const CARD_FOCUS_RING = 'outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle';

function cardShell(form: NotifyCardForm, narrow?: boolean, extra?: string): string {
  const className = cn(CARD_FOCUS_RING, extra);
  if (form === 'shelf') return cn('relative w-full', className);
  if (form === 'inbox') return cn('relative w-full rounded-[18px] bg-surface-primary shadow-card ring-1 ring-border-secondary', className);
  if (form === 'docked') return cn('relative w-full rounded-[24px] bg-surface-primary shadow-modal ring-1 ring-border-secondary', className);
  return cn('relative rounded-[24px] bg-surface-primary shadow-modal ring-1 ring-border-secondary', narrow ? 'w-[504px]' : 'w-[768px]', className);
}

function KindLabel({ ui }: { ui: NotifyItem['ui'] }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-[7px] font-medium text-text-secondary">
      <span className={cn('h-[7px] w-[7px] rounded-full', NOTIFY_KIND_DOT[ui])} aria-hidden="true" />
      {NOTIFY_KIND_LABEL[ui]}
    </span>
  );
}

function KeyCap({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border border-border-primary px-1 font-mono text-[11.5px] font-medium text-text-tertiary', className)}>
      {children}
    </span>
  );
}

export function ShortcutCap({ children }: { children: ReactNode }) {
  return (
    <span className="inline-block rounded-md border border-border-primary px-1.5 font-mono text-[11px] leading-[19px] text-text-tertiary">
      {children}
    </span>
  );
}

function Meta({ item }: { item: NotifyItem }) {
  const now = useNow();
  return (
    <span className="min-w-0 truncate">
      · {askedBy(item)} · {relativeAge(item.createdAt, now)}
    </span>
  );
}

const LATER_OPTIONS: Array<{ after: NotifyRemindAfter; label: string; icon: typeof Clock }> = [
  { after: '10m', label: 'In 10 minutes', icon: Clock },
  { after: '1h', label: 'In 1 hour', icon: Clock },
  { after: 'pane', label: 'When I switch to Pane', icon: Bell },
];

const SNOOZE_OPTIONS: Array<{ after: NotifyRemindAfter; label: string }> = [
  { after: '3m', label: '3 minutes' },
  { after: '5m', label: '5 minutes' },
  { after: '15m', label: '15 minutes' },
];

const LONG_PRESS_MS = 500;

/** Closes an open card menu on a click outside it or Escape. */
function useMenuDismiss(menuOpen: boolean, setMenuOpen: (open: boolean) => void, rootRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (!menuOpen) return;
    const closeOutside = (event: MouseEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      setMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [menuOpen, setMenuOpen, rootRef]);
}

function CardMenu({ label, placement, children }: { label: string; placement: 'above' | 'below'; children: ReactNode }) {
  return (
    <div
      role="menu"
      aria-label={label}
      data-notify-menu=""
      className={cn(
        'absolute right-0 z-20 w-[250px] rounded-2xl bg-surface-primary p-1.5 text-[13px] text-text-primary shadow-modal ring-1 ring-border-secondary',
        placement === 'above' ? 'bottom-full mb-2' : 'top-full mt-2',
      )}
    >
      <div className="px-2.5 pb-0.5 pt-1.5 text-[11.5px] text-text-tertiary">{label}</div>
      {children}
    </div>
  );
}

function CardMenuItem({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" className="flex w-full items-center gap-2 rounded-[9px] px-2.5 py-[7px] text-left hover:bg-surface-hover" onClick={onClick}>
      {children}
    </button>
  );
}

function KeepsWaiting({ item }: { item: NotifyItem }) {
  return (
    <>
      <div className="mx-1.5 my-1 h-px bg-border-secondary" />
      <div className="px-2.5 py-[7px] text-text-tertiary">{item.source.agent} keeps waiting meanwhile</div>
    </>
  );
}

/** ✕ dismisses the question without answering it (it stays in Approvals); right-click or a long press offers a reminder instead. */
export function CloseButton({ item, onCommand, menuPlacement = 'above' }: Pick<NotifyCardProps, 'item' | 'onCommand' | 'menuPlacement'>) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pressTimer = useRef<number | null>(null);
  const openedByPress = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useMenuDismiss(menuOpen, setMenuOpen, rootRef);

  const cancelPress = () => {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  return (
    <div ref={rootRef} className="relative ml-auto shrink-0">
      <button
        type="button"
        aria-label="Dismiss"
        title="Dismiss: it stays in Approvals (right-click to answer later)"
        data-testid="notify-dismiss"
        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary"
        onPointerDown={() => {
          openedByPress.current = false;
          cancelPress();
          pressTimer.current = window.setTimeout(() => {
            openedByPress.current = true;
            setMenuOpen(true);
          }, LONG_PRESS_MS);
        }}
        onPointerUp={cancelPress}
        onPointerLeave={cancelPress}
        onContextMenu={(event) => {
          event.preventDefault();
          cancelPress();
          setMenuOpen(true);
        }}
        onClick={() => {
          if (openedByPress.current) return;
          onCommand({ type: 'dismiss', id: item.id });
        }}
      >
        <X className="h-4 w-4" />
      </button>
      {menuOpen && (
        <CardMenu label="Answer later" placement={menuPlacement}>
          {LATER_OPTIONS.map(({ after, label, icon: Icon }) => (
            <CardMenuItem
              key={after}
              onClick={() => {
                setMenuOpen(false);
                onCommand({ type: 'remind', id: item.id, after });
              }}
            >
              <Icon className="h-3.5 w-3.5 text-text-secondary" />
              {label}
            </CardMenuItem>
          ))}
          <KeepsWaiting item={item} />
        </CardMenu>
      )}
    </div>
  );
}

/** The footer's clock: hides the question for a few minutes, then it comes back in its place. */
function SnoozeButton({ item, onCommand, menuPlacement = 'above' }: Pick<NotifyCardProps, 'item' | 'onCommand' | 'menuPlacement'>) {
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useMenuDismiss(menuOpen, setMenuOpen, rootRef);
  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        aria-label="Snooze"
        title="Snooze"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary"
      >
        <Clock className="h-4 w-4" />
      </button>
      {menuOpen && (
        <CardMenu label="Snooze" placement={menuPlacement}>
          {SNOOZE_OPTIONS.map(({ after, label }) => (
            <CardMenuItem
              key={after}
              onClick={() => {
                setMenuOpen(false);
                onCommand({ type: 'remind', id: item.id, after });
              }}
            >
              {label}
            </CardMenuItem>
          ))}
          <KeepsWaiting item={item} />
        </CardMenu>
      )}
    </div>
  );
}

/** "Back at 3:42 PM": when a snoozed question returns to the strip. */
function snoozedLabel(until: number): string {
  return `Back at ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

function CardHeader({ item, form, queue, onCommand, menuPlacement, machineMark, onLater }: Pick<NotifyCardProps, 'item' | 'form' | 'queue' | 'onCommand' | 'menuPlacement' | 'machineMark' | 'onLater'>) {
  const now = useNow();
  if (form === 'inbox') {
    return (
      <div className="flex items-center gap-2 px-3.5 pt-3 text-[12px] text-text-tertiary">
        <span className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] bg-text-primary text-[10px] font-bold text-bg-primary" aria-hidden="true">P</span>
        {/* The origin line, with the machine apart so it keeps its mark. */}
        <span className="truncate font-medium text-text-secondary" data-testid="notify-card-origin">{originLine(item, '')}</span>
        {item.machine && (
          <span className="inline-flex min-w-0 shrink items-center gap-1" data-testid="notify-card-machine">
            · {machineMark}<span className="truncate">{item.machine}</span>
          </span>
        )}
        {/* The same time as the item's row in the list: when it ended, else when it was asked. */}
        <span className="ml-auto shrink-0">{relativeAge(item.resolvedAt ?? item.createdAt, now)}</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 pl-[22px] pr-4 pt-4 text-[13px] text-text-tertiary">
      <KindLabel ui={item.ui} />
      <Meta item={item} />
      {queue && queue.total > 1 && <span className="ml-auto shrink-0 tabular-nums">{queue.index} of {queue.total}</span>}
      {onLater ? (
        <button
          type="button"
          aria-label="Later"
          title="Later (Esc): it keeps waiting on the shelf"
          data-testid="notify-later"
          onClick={onLater}
          className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary"
        >
          <X className="h-4 w-4" />
        </button>
      ) : <CloseButton item={item} onCommand={onCommand} menuPlacement={menuPlacement} />}
    </div>
  );
}

function focusAfterRequest(input: HTMLElement | null, request?: () => Promise<void>) {
  if (!input) return;
  if (!request) {
    input.focus();
    return;
  }
  void request().finally(() => input.focus());
}

interface TextFieldProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  placeholder: string;
  onFieldFocusRequest?: () => Promise<void>;
  autoFocus?: boolean;
  /** A secret: a password field that keeps a pasted value's line breaks. */
  masked?: boolean;
}

function TextField({ value, onChange, onSubmit, placeholder, onFieldFocusRequest, autoFocus, masked }: TextFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const secretRef = useRef<HTMLInputElement>(null);
  const field = () => inputRef.current ?? secretRef.current;
  useEffect(() => {
    if (autoFocus) focusAfterRequest(field(), onFieldFocusRequest);
    // oxlint-disable-next-line react/exhaustive-deps -- focuses when the field appears, not on every prop change
  }, []);
  const fieldProps = {
    value,
    placeholder,
    'aria-label': placeholder,
    className: 'h-full min-w-0 flex-1 bg-transparent text-[14.5px] text-text-primary outline-none placeholder:text-text-muted',
    onMouseDown: (event: ReactMouseEvent) => {
      if (!onFieldFocusRequest || document.activeElement === field()) return;
      // The floating strip can't take keys yet: ask for focus first, then focus the field.
      event.preventDefault();
      focusAfterRequest(field(), onFieldFocusRequest);
    },
  };
  return (
    <div className="flex h-[42px] items-center gap-2 rounded-xl bg-surface-tertiary pl-3.5 pr-2 focus-within:ring-[1.5px] focus-within:ring-inset focus-within:ring-border-hover">
      {masked ? (
        <SecretValueInput
          ref={secretRef}
          appearance="bare"
          {...fieldProps}
          onValueChange={onChange}
          onEnter={onSubmit}
        />
      ) : (
        <input
          ref={inputRef}
          {...fieldProps}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isImeComposing(event)) {
              event.preventDefault();
              onSubmit();
            }
          }}
        />
      )}
    </div>
  );
}

interface ChipProps {
  keyLabel: string;
  label: string;
  detail?: string;
  /** The person's pick, on a chip that can be picked; Send sends it. */
  selected?: boolean;
  /** Picking it asks for words, so its label ends in an ellipsis. */
  needsText?: boolean;
  /** Marked "Recommended" on a tall chip; never selected for the person (D-385). */
  recommended?: boolean;
  onClick: () => void;
  /** The second click of the double click that selects a word: puts back the pick its first click changed. */
  onUndoClick?: () => void;
  tall?: boolean;
  inbox?: boolean;
  /**
   * Where J/K are (T-113): Enter picks it. Ringed while the pointer or focus is on the card. The
   * card's keys work without focus (the strip never takes it), so it is `aria-current`, not focus.
   */
  highlighted?: boolean;
}

function Chip({ keyLabel, label, detail, selected, needsText: asksForWords, recommended, onClick, onUndoClick, tall, inbox, highlighted }: ChipProps) {
  const shown = asksForWords ? `${label}…` : label;
  return (
    <button
      type="button"
      // A tall chip's label and note can be selected to copy; that drag picks nothing (T-180).
      data-copyable={tall ? '' : undefined}
      onMouseDown={tall ? notePress : undefined}
      onClick={(event) => {
        if (!tall || !endsTextSelection(event)) onClick();
        else if (event.detail === 2) onUndoClick?.();
      }}
      aria-current={highlighted || undefined}
      data-highlighted={highlighted || undefined}
      aria-pressed={selected}
      title={tall ? undefined : label}
      className={cn(
        'inline-flex min-w-0 max-w-full rounded-xl text-left text-text-secondary hover:bg-surface-hover',
        tall ? 'items-start gap-2.5 px-3.5 py-3' : 'h-[42px] items-center gap-2.5 whitespace-nowrap pl-3 pr-4',
        inbox ? 'text-[14.5px]' : 'text-[15px]',
        selected !== undefined && 'border',
        selected ? 'border-interactive bg-interactive/5 text-text-primary hover:bg-interactive/5' : selected === false && 'border-border-secondary',
        highlighted && 'group-hover/card:ring-2 group-hover/card:ring-focus-ring-subtle group-focus-within/card:ring-2 group-focus-within/card:ring-focus-ring-subtle',
      )}
    >
      <KeyCap className={tall ? 'mt-px' : undefined}>{keyLabel}</KeyCap>
      {tall ? (
        <span className="min-w-0">
          <span className="block break-words">{shown}</span>
          {recommended && <span className="block text-[12px] font-normal text-status-success-on-tint">Recommended</span>}
          {detail && <span className="block text-[12px] font-normal leading-snug text-text-tertiary">{detail}</span>}
        </span>
      ) : <span className="min-w-0 truncate">{shown}</span>}
    </button>
  );
}

function FooterLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1.5 whitespace-nowrap hover:text-text-primary">
      {children}
    </button>
  );
}

function QueueSegments({ queue }: { queue: NotifyQueuePosition }) {
  return (
    <span className="flex shrink-0 gap-1" aria-hidden="true">
      {Array.from({ length: queue.total }, (_, index) => (
        <i
          key={index}
          className={cn(
            'block h-1 w-5 rounded-sm',
            index + 1 === queue.index ? 'bg-status-info' : index + 1 < queue.index ? 'bg-text-muted' : 'bg-border-primary',
          )}
        />
      ))}
    </span>
  );
}

// --- The question card ---

/**
 * Keys for the card the person is acting on: the pointer is over it, or (the floating strip) it
 * was clicked and its window has the keyboard. Runs before the page's own handlers, such as a
 * terminal's, and ignores keys typed into any field and chords with modifiers.
 */
const FOCUSED_CONTROL = 'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"]';

function useCardKeys(rootRef: RefObject<HTMLDivElement | null>, floating: 'strip' | 'shelf' | false, onKey: (key: string, event: KeyboardEvent) => boolean): void {
  const handler = useRef(onKey);
  useEffect(() => {
    handler.current = onKey;
  });
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // Only a pointer moved onto the card counts: a card that appears under a resting pointer
    // must not catch what the person is typing elsewhere.
    let hovering = false;
    // The floating strip: clicked, and its window still has the keyboard.
    let clicked = false;
    const enter = () => { hovering = true; };
    const leave = () => { hovering = false; };
    const press = () => { clicked = Boolean(floating); };
    const blur = () => { clicked = false; };
    const keydown = (event: KeyboardEvent) => {
      // The shelf's window has the keyboard only when the person gave it: its open card takes the keys.
      // A card closing or sent back into its thumbnail is inert, and takes none.
      if (floating === 'shelf' ? root.closest('[inert]') : !hovering && !clicked) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.repeat) return;
      // A field has the keyboard (the card's own, a terminal, a chat composer): the keys are its.
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      // A focused control (Dismiss, a choice, a link) keeps its own Enter: it clicks that control, never sends.
      if (event.key === 'Enter' && target instanceof HTMLElement && target.closest(FOCUSED_CONTROL)) return;
      if (!handler.current(event.key, event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    root.addEventListener('pointermove', enter);
    root.addEventListener('pointerleave', leave);
    root.addEventListener('pointerdown', press);
    window.addEventListener('blur', blur);
    window.addEventListener('keydown', keydown, true);
    return () => {
      root.removeEventListener('pointermove', enter);
      root.removeEventListener('pointerleave', leave);
      root.removeEventListener('pointerdown', press);
      window.removeEventListener('blur', blur);
      window.removeEventListener('keydown', keydown, true);
    };
  }, [rootRef, floating]);
}

/** An approval's two answers, in the order its chips show. */
const APPROVE_CHOICES: NotifyChoice[] = [{ label: 'Deny' }, { label: 'Approve' }];

function recommendedIndex(choices: NotifyChoice[]): number {
  return choices.findIndex((choice) => choice.recommended);
}

function QuestionCard({
  item, form, queue, shortcutHint, showDetails, narrow, menuPlacement, onCommand, onFieldFocusRequest, machineMark, related, onOpenInPane, onLater, className, onCancelOverride,
}: NotifyCardProps & { onCancelOverride?: () => void }) {
  // Details: the choices with notes, or an approval's detail.
  const [expanded, setExpanded] = useState(form === 'docked' || (form === 'strip' && Boolean(showDetails)));
  const approval = item.ui === 'approve' && !item.lease;
  const choices: NotifyChoice[] = approval ? APPROVE_CHOICES : item.choices ?? [];
  // Nothing starts selected, recommended or not (D-385); the person's own pick and words are kept in the draft.
  const reply = useApprovalReply(item, Boolean(onCancelOverride));
  const selected = choices.findIndex((choice) => choice.label === reply.picks[0]);
  // J/K move a highlight over the choices shown (T-113), from the pick, else the recommended one,
  // else the first; they stop at the ends. A click or number key moves it to that pick.
  const [cursor, setCursor] = useState<number | null>(null);
  const shownChoices = approval || expanded || onCancelOverride ? choices.length : Math.min(choices.length, COMPACT_CHOICE_LIMIT);
  const lit = cursor !== null && cursor < shownChoices ? cursor : highlightOf(selected, choices.slice(0, shownChoices));
  // The pick before the last click on a tall chip, for the double click that only selects a word.
  const selectedBefore = useRef(selected);
  // One box: the picked option's own words when it needs them, else the reply.
  const box = needsText(item, 0, reply.picks[0]) ? optionBox(item, 0, reply.picks[0]) : 'reply';
  const replyField = useRef<HTMLTextAreaElement>(null);
  // Once drawn: picking an option that needs words swaps the box.
  const focusBox = () => { requestAnimationFrame(() => focusAfterRequest(replyField.current, onFieldFocusRequest)); };
  const select = (index: number) => {
    const label = choices[index]?.label ?? '';
    reply.pick(0, label);
    setCursor(null);
    if (needsText(item, 0, label)) focusBox();
  };
  // The shelf: the reply box shows in place of the detail line once asked for.
  const [replying, setReplying] = useState(false);
  // The secret typed on a secret card; it is never kept.
  const [text, setText] = useState('');
  const [closing, setClosing] = useState(false);
  const titleClass = form === 'inbox'
    ? 'px-3.5 pt-1 text-[14.5px] font-semibold leading-snug text-text-primary'
    : 'px-[22px] pt-1.5 text-[18px] font-semibold leading-[1.35] tracking-[-0.015em] text-text-primary';
  const contextClass = form === 'inbox'
    ? 'px-3.5 pt-0.5 text-[13px] text-text-tertiary'
    : 'px-[22px] pt-1 text-[14px] text-text-tertiary';
  const actionsClass = form === 'inbox' ? 'px-2 pb-3 pt-2.5' : 'px-3.5 py-3';
  const fieldPad = form === 'inbox' ? 'px-3.5 pb-3.5 pt-3' : 'px-[22px] pb-[18px] pt-3';

  const sendAnswer = (answer: NotifyAnswer) => onCommand(notifyAnswerCommand(item, answer));
  // Every button and key sends through here: what's picked and typed (a pick alone is the answer,
  // anything typed a reply, P1), once a dictation's words are in.
  const sendReply = () => {
    if (reply.finishDictation()) return;
    const { answer, sent } = reply.read();
    if (!answer) {
      if (box !== 'reply') focusBox();
      return;
    }
    // A refused answer keeps the words; only what was sent is cleared.
    void Promise.resolve(sendAnswer(answer)).then((accepted) => { if (accepted !== false) reply.clear(sent); });
  };
  // A lease card's Start lease waits on 1Password in main: busy until the item changes state, error or
  // attempt count (leaseAttempt rises on each finished attempt, so the same error twice still ends it).
  const [leasePress, setLeasePress] = useState<string | null>(null);
  const leaseKey = `${item.state}|${item.leaseError ?? ''}|${item.leaseAttempt ?? 0}`;
  const leaseBusy = leasePress === leaseKey;
  const startLease = () => {
    if (leaseBusy) return;
    setLeasePress(leaseKey);
    sendAnswer({ approved: true });
  };
  const declineLease = () => sendAnswer({ approved: false });
  // A secret is sent as typed, and leaves this card's state at once.
  const saveSecret = () => {
    if (!text) return;
    onCommand(notifyAnswerCommand(item, { text }));
    setText('');
  };
  const showDetailsChange = (shown: boolean) => {
    setExpanded(shown);
    if (popsUp(form)) onCommand({ type: 'show-details', shown });
  };
  const rootRef = useRef<HTMLDivElement>(null);
  // The card's own keys, matching the key on each chip.
  useCardKeys(rootRef, form === 'shelf' ? 'shelf' : Boolean(onFieldFocusRequest) && 'strip', (key, event) => {
    const index = /^[1-9]$/.test(key) ? Number(key) - 1 : -1;
    if (item.ui === 'options') {
      if (index >= 0 && index < shownChoices) {
        select(index);
        return true;
      }
      const step = choiceStep(event);
      if (step !== null && shownChoices > 0) {
        setCursor(stepHighlight(lit, shownChoices, step));
        return true;
      }
      if (key !== 'Enter' || (lit < 0 && !item.questions?.length)) return false;
      // A held Enter never answers again (review F-1).
      if (event.repeat) return true;
      // ⇧↩ picks the recommended choice, as in the column, and shows it when it is under More. It never sends.
      if (event.shiftKey) {
        if (recommended >= shownChoices) showDetailsChange(true);
        reply.pickRecommended();
        setCursor(null);
        return true;
      }
      // Enter picks the highlighted choice, and on the picked one sends it with any words (D-13).
      // Words typed with no pick, and J/K untouched, go on their own (D-385, review F-2).
      if (lit !== selected && !(cursor === null && reply.canSend)) select(lit);
      else sendReply();
      return true;
    }
    if (item.ui === 'approve' && item.lease) {
      if (key.toLowerCase() === 'y') startLease();
      else if (key.toLowerCase() === 'n') declineLease();
      else return false;
      return true;
    }
    if (approval) {
      if (key.toLowerCase() === 'y') select(choices.findIndex((choice) => choice.label === 'Approve'));
      else if (key.toLowerCase() === 'n') select(choices.findIndex((choice) => choice.label === 'Deny'));
      else if (key === 'Enter' && selected >= 0) sendReply();
      else return false;
      return true;
    }
    if (item.ui === 'ask') {
      const suggestion = index >= 0 ? item.suggestions?.[index] : undefined;
      if (suggestion === undefined && key.length !== 1) return false;
      // A suggestion fills the field, as a click does; any other character starts the answer.
      setBoxText(reply.card, 'reply', suggestion ?? boxText(approvalDraft(reply.card), 'reply') + key);
      focusBox();
      return true;
    }
    return false;
  });
  // Autopilot's own items live in its hidden owner Pane; only a surface that knows where Autopilot is offers to open it.
  const openInPane = item.source.paneId && !item.elsewhere && !item.source.autopilot && popsUp(form)
    ? () => onCommand({ type: 'open-in-pane', id: item.id })
    : undefined;

  const showContext = Boolean(item.context) && (expanded || item.ui === 'approve' || item.ui === 'secret' || form === 'inbox' || form === 'shelf');
  const recommended = recommendedIndex(choices);

  // A permission prompt, or a question that takes only its options, takes a note with its pick, under Details.
  const takesReply = !item.agentPrompt && !item.optionsOnly;
  const replyBox = (placeholder: string) => (
    <ReplyBox
      key={box}
      card={reply.card}
      box={box}
      label={box === 'reply' ? 'Reply' : choices[selected]?.label ?? 'Reply'}
      placeholder={box === 'reply' ? placeholder : 'What should change?'}
      onSend={sendReply}
      canSend={reply.canSend && !item.unreachable}
      sendTip={item.unreachable ? unreachableText(item) : reply.canSend ? 'Send reply · Enter' : 'Send reply'}
      enterSends
      boxRef={replyField}
      onFieldFocusRequest={onFieldFocusRequest}
      testId="notify-reply"
    />
  );
  const sendButton = (
    <button
      type="button"
      disabled={!reply.canSend || !!item.unreachable}
      onClick={() => sendReply()}
      className="h-[30px] rounded-[10px] bg-interactive px-3 text-[12.5px] font-medium text-text-on-interactive hover:bg-interactive-hover disabled:opacity-50"
    >
      Send
    </button>
  );

  let body: ReactNode = null;
  if (form === 'shelf' && item.ui === 'options' && !item.questions?.length) {
    const words = compactText(item).words.map((word) => word.text);
    body = (
      <ShelfChoices
        item={item}
        choices={choices}
        words={choices.map((choice, index) => words[index] ?? choice.label)}
        selected={selected}
        lit={lit}
        needsWords={(choice) => needsText(item, 0, choice.label)}
        onSelect={select}
        onSend={sendReply}
        box={box !== 'reply' || replying ? <div className="px-4 pt-2.5">{replyBox(takesReply ? 'Reply, or ask about it' : `Add a note for ${item.source.agent}`)}</div> : undefined}
      />
    );
  } else if (item.ui === 'options' && expanded && !item.questions?.length) {
    body = (
      <>
        <div role="group" aria-label="Choices" className={cn('grid gap-x-3 gap-y-2.5 px-3.5 pb-4 pt-3', form === 'inbox' ? 'grid-cols-1' : narrow ? 'grid-cols-2' : 'grid-cols-3')}>
          {choices.map((choice, index) => (
            <Chip
              key={choice.label}
              tall
              keyLabel={String(index + 1)}
              label={choice.label}
              detail={choice.detail}
              selected={index === selected}
              needsText={needsText(item, 0, choice.label)}
              recommended={choice.recommended}
              highlighted={index === lit}
              onClick={() => { selectedBefore.current = selected; select(index); }}
              onUndoClick={() => select(selectedBefore.current)}
            />
          ))}
        </div>
        <div className="px-4 pb-3.5">{replyBox(takesReply ? 'Reply, or ask about it' : `Add a note for ${item.source.agent}`)}</div>
      </>
    );
  } else if (item.ui === 'options') {
    // An Override can't open the round (the item no longer waits), so every choice shows.
    const visible = onCancelOverride ? choices : choices.slice(0, COMPACT_CHOICE_LIMIT);
    // On Approvals the card opens in place: the round holds only fresh waiting items, and choices' notes need room.
    // An Override shows every choice already: nothing to open.
    const opensInPlace = form === 'inbox' && !onCancelOverride;
    const more = choices.length > visible.length ? 'More' : opensInPlace && choices.some((choice) => choice.detail) ? 'Details' : undefined;
    body = item.questions?.length ? (
      <>
        <QuestionPicks item={item} reply={reply} className={form === 'inbox' ? 'px-3.5 py-2.5' : 'px-[22px] py-3'} />
        <div className="px-4 pb-3.5">{takesReply ? replyBox('Reply, or ask about it') : sendButton}</div>
      </>
    ) : (
      <>
        <div role="group" aria-label="Choices" className={cn('flex flex-wrap items-center gap-2', actionsClass)}>
          {visible.map((choice, index) => (
            <Chip
              key={choice.label}
              keyLabel={String(index + 1)}
              label={choice.label}
              inbox={form === 'inbox'}
              selected={index === selected}
              needsText={needsText(item, 0, choice.label)}
              highlighted={index === lit}
              onClick={() => select(index)}
            />
          ))}
          {more && (
            <button
              type="button"
              onClick={() => (opensInPlace ? showDetailsChange(true) : onCommand({ type: 'open-round', id: item.id }))}
              className="inline-flex h-[42px] items-center rounded-xl px-3.5 text-[15px] text-text-secondary hover:bg-surface-hover"
            >
              {more}
            </button>
          )}
          <span className="ml-auto inline-flex items-center gap-1 pr-2 text-[13px] text-text-tertiary" data-testid="notify-choice-keys">
            <KeyCap>J</KeyCap><KeyCap>K</KeyCap> move · <KeyCap>↩</KeyCap> picks, then sends{recommended < 0 ? '' : recommended < shownChoices ? ` · ${recommended + 1} is recommended${reply.recommended && 'picks' in reply.recommended ? ` (${formatKeyDisplay('shift+Enter')} picks it)` : ''}` : ` · the recommended one is under ${more ?? 'More'}`}
          </span>
          {!takesReply && sendButton}
        </div>
        {takesReply && <div className="px-4 pb-3.5">{replyBox('Reply, or ask about it')}</div>}
      </>
    );
  } else if (item.ui === 'approve' && item.lease) {
    body = (
      <LeaseBody
        item={item}
        busy={leaseBusy}
        inbox={form === 'inbox'}
        className={fieldPad}
        onStart={startLease}
        onDecline={declineLease}
      />
    );
  } else if (approval) {
    body = (
      <>
        <div role="group" aria-label="Choices" className={cn('flex flex-wrap items-center gap-2', actionsClass)}>
          {choices.map((choice, index) => (
            <Chip key={choice.label} keyLabel={choice.label === 'Approve' ? 'Y' : 'N'} label={choice.label} selected={index === selected} inbox={form === 'inbox'} onClick={() => select(index)} />
          ))}
          {item.detail && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => showDetailsChange(!expanded)}
              className="ml-auto pr-2 text-[13px] text-text-tertiary hover:text-text-primary"
            >
              {expanded ? 'Hide details' : item.detailLabel?.trim() || 'Show details'}
            </button>
          )}
        </div>
        {item.detail && expanded && (
          <pre className={cn('mb-3.5 max-h-48 overflow-auto rounded-xl bg-surface-tertiary px-3.5 py-2.5 font-mono text-[12px] leading-relaxed text-text-secondary', form === 'inbox' ? 'mx-3.5' : 'mx-[22px]')}>
            {item.detail}
          </pre>
        )}
        <div className="px-4 pb-3.5">{replyBox(reply.picks[0] === 'Deny' ? `Reason for ${item.source.agent} (optional)` : 'Reply, or ask about it')}</div>
      </>
    );
  } else if (item.ui === 'ask') {
    const suggestions = item.suggestions ?? [];
    body = (
      <>
        {suggestions.length > 0 && (
          <div className={cn('flex flex-wrap items-center gap-2', form === 'inbox' ? 'px-2 pt-2.5' : 'px-3.5 pt-3')}>
            {suggestions.map((suggestion, index) => (
              <Chip key={suggestion} keyLabel={String(index + 1)} label={suggestion} inbox={form === 'inbox'} onClick={() => {
                // A suggestion is a starting point: it fills the field, and Send or ↵ answers.
                setBoxText(reply.card, 'reply', suggestion);
                focusBox();
              }} />
            ))}
          </div>
        )}
        <div className={cn('px-4 pb-3.5', suggestions.length > 0 ? 'pt-2' : 'pt-3')}>{replyBox(popsUp(form) ? 'Click to type your answer' : 'Type your answer')}</div>
      </>
    );
  } else if (item.ui === 'secret') {
    body = (
      <div className={cn(fieldPad, 'space-y-2.5')}>
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <TextField
              masked
              value={text}
              onChange={setText}
              onSubmit={saveSecret}
              placeholder={popsUp(form) ? 'Click to type the secret' : 'Type the secret'}
              onFieldFocusRequest={onFieldFocusRequest}
            />
          </div>
          <button
            type="button"
            disabled={!text}
            onClick={saveSecret}
            className="h-[42px] shrink-0 rounded-xl bg-interactive px-4 text-[14px] font-medium text-text-on-interactive hover:bg-interactive-hover disabled:opacity-50"
          >
            Save securely
          </button>
        </div>
        {/* A failed save swaps in for the destination line, in the same one-line box. */}
        {item.secretError ? (
          <div className="h-[18px] truncate text-[12.5px] leading-[18px] text-status-error" role="alert" title={item.secretError} data-testid="notify-secret-error">{item.secretError}</div>
        ) : (
          <div className="h-[18px] truncate text-[12.5px] leading-[18px] text-text-tertiary" title={secretSavesAs(item)} data-testid="notify-secret-target">{secretSavesAs(item)}</div>
        )}
        <div className="flex items-center gap-2 text-[12.5px] text-text-tertiary">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{SECRET_KEPT_OUT}</span>
          <button
            type="button"
            onClick={() => { setText(''); void sendAnswer({ approved: false }); }}
            className="h-[30px] shrink-0 rounded-[10px] px-2.5 text-[12.5px] font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary"
          >
            Decline
          </button>
        </div>
      </div>
    );
  }

  const queued = queue && queue.total > 1 ? queue : undefined;
  const shelfSend = form === 'shelf' && item.ui === 'options' && !item.questions?.length;
  // Snooze hides a card from the strip, so a card docked in its terminal has none.
  const snooze = form === 'docked' ? null : <SnoozeButton item={item} onCommand={onCommand} menuPlacement={menuPlacement} />;
  let footer: ReactNode = null;
  const detailsInRow = form === 'inbox' && item.ui === 'options' && expanded;
  if (form === 'shelf') {
    footer = (
      <div className="flex items-center gap-1 pb-[18px] pl-4 pr-[18px] pt-3.5 text-[12.5px] text-text-tertiary">
        {openInPane && <button type="button" onClick={openInPane} className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-[9px] px-2 hover:bg-surface-hover hover:text-text-primary">Open in Pane<ExternalLink className="h-[13px] w-[13px]" /></button>}
        {shelfSend && takesReply && box === 'reply' && !replying && (
          <button type="button" onClick={() => { setReplying(true); focusBox(); }} className="inline-flex h-9 items-center whitespace-nowrap rounded-[9px] px-2 hover:bg-surface-hover hover:text-text-primary">Reply</button>
        )}
        {snooze}
        <button type="button" onClick={onLater} className="ml-auto inline-flex h-9 items-center gap-[7px] whitespace-nowrap rounded-[10px] px-2.5 text-[13px] hover:bg-surface-hover hover:text-text-primary">
          <KeyCap>Esc</KeyCap>Later
        </button>
        {shelfSend && (
          <button
            type="button"
            disabled={!reply.canSend || !!item.unreachable}
            onClick={() => sendReply()}
            data-testid="shelf-send"
            className="inline-flex h-9 w-[156px] items-center justify-center gap-2 rounded-[11px] bg-interactive px-2.5 text-[13.5px] font-semibold text-text-on-interactive hover:bg-interactive-hover disabled:bg-surface-tertiary disabled:text-text-tertiary"
          >
            <span className="truncate">{selected >= 0 ? (compactText(item).words[selected]?.text ?? choices[selected].label) : reply.canSend ? 'Send' : 'Pick one'}</span>
            <KeyCap className="h-[18px] min-w-[18px] border-current opacity-80">↩</KeyCap>
          </button>
        )}
      </div>
    );
  } else if (form !== 'inbox' && item.ui === 'options' && expanded) {
    footer = (
      <CardFooter
        left={<span className="inline-flex items-center gap-1">Pick a choice (<KeyCap>J</KeyCap><KeyCap>K</KeyCap> move, <KeyCap>↩</KeyCap> picks, then sends) or type a reply, then Send</span>}
        right={(
          <>
            <FooterLink onClick={() => showDetailsChange(false)}>Hide details</FooterLink>
            {openInPane && !narrow && <FooterLink onClick={openInPane}>Open in Pane</FooterLink>}
            {snooze}
          </>
        )}
      />
    );
  } else if (form === 'strip' || (form === 'docked' && (item.ui === 'options' || queued || shortcutHint))) {
    const left = queued ? (
      <>
        <QueueSegments queue={queued} />
        {queued.next && <span className="min-w-0 truncate">Next: {queued.next.title} · {queued.next.source.name}</span>}
      </>
    ) : shortcutHint ? (
      <span className="min-w-0 truncate">Click to answer · <ShortcutCap>{shortcutHint}</ShortcutCap> to use keys</span>
    ) : null;
    footer = (
      <CardFooter
        left={left}
        right={(
          <>
            {item.ui === 'options' && <FooterLink onClick={() => showDetailsChange(true)}>Details</FooterLink>}
            {openInPane && !(narrow && item.ui === 'options') && <FooterLink onClick={openInPane}>Open in Pane</FooterLink>}
            {snooze}
          </>
        )}
      />
    );
  }

  return (
    <div
      ref={rootRef}
      {...cardFocus}
      className={cn('group/card', cardShell(form, narrow, className))}
      data-testid="notify-card" data-pane-part="notify-card"
      data-notify-ui={item.ui}
      // The floating strip takes the keyboard only when clicked, so typing elsewhere never answers it.
      onPointerDown={() => void onFieldFocusRequest?.()}
    >
      <CardHeader item={item} form={form} queue={queue} onCommand={onCommand} menuPlacement={menuPlacement} machineMark={machineMark} onLater={onLater} />
      <div className={cn(titleClass, !expanded && 'line-clamp-3')} title={item.title} id={form === 'shelf' ? `shelf-title-${item.id}` : undefined}>{item.title}</div>
      {/* An agent prompt's context is a command or a plan: its line breaks carry meaning. */}
      {/* An agent prompt's context is a command or plan to read whole; any other is clamped with Show more. */}
      {showContext && item.context && (item.agentPrompt
        ? <div className={cn(contextClass, 'max-h-[40vh] overflow-y-auto whitespace-pre-line')}>{item.context}</div>
        : <ClampedText text={item.context} className={contextClass} testId="notify-card-context" />)}
      {form === 'inbox' && (onCancelOverride
        ? <div className={contextClass} data-testid="notify-override-hint">Your answer goes to {item.source.agent} as a correction.</div>
        : <ReceiptLines item={item} className={contextClass} />)}
      {related}
      {body}
      {item.unreachable && <UnreachableNotice item={item} className={form === 'inbox' ? 'px-3.5 pb-3' : 'px-[22px] pb-3'} />}
      {form === 'inbox' && (onCancelOverride ? (
        <div className="flex items-center justify-end px-3.5 pb-3 text-[12.5px] text-text-tertiary">
          <FooterLink onClick={onCancelOverride}>Cancel</FooterLink>
        </div>
      ) : closing ? (
        <ItemCloseForm item={item} onCommand={onCommand} onCancel={() => setClosing(false)} className="px-3.5 pb-3.5" />
      ) : (
        <div className="flex items-center gap-3 px-3.5 pb-3 text-[12.5px] text-text-tertiary">
          {detailsInRow && <FooterLink onClick={() => showDetailsChange(false)}>Hide details</FooterLink>}
          {item.snoozedUntil !== undefined && <span className="min-w-0 truncate">{snoozedLabel(item.snoozedUntil)}</span>}
          <div className="ml-auto flex shrink-0 items-center gap-3">
            {item.source.paneId && !item.elsewhere && (!item.source.autopilot || onOpenInPane) && (
              <FooterLink onClick={onOpenInPane ?? (() => onCommand({ type: 'open-in-pane', id: item.id }))}>
                <ExternalLink className="h-3.5 w-3.5" /> Open in Pane
              </FooterLink>
            )}
            {canClose(item) && !item.unreachable && (
              <button type="button" onClick={() => setClosing(true)} data-testid="notify-close" title={`Close this: ${item.source.agent} is told`} className="whitespace-nowrap hover:text-text-primary">
                Close
              </button>
            )}
            {snooze}
          </div>
        </div>
      ))}
      {footer}
    </div>
  );
}

/** A lease's names, each with its 1Password reference or a warning that it has none there. */
export function LeaseRows({ item, className }: { item: NotifyItem; className?: string }) {
  const lease = item.lease;
  if (!lease) return null;
  const host = leaseRemoteMachine(item) ?? lease.machine ?? 'this computer';
  return (
    <ul className={cn('space-y-1 text-[13px]', className)}>
      {lease.names.map((name) => {
        const reference = lease.references?.[name];
        return (
          <li key={name} className="flex min-w-0 items-baseline gap-3" data-testid="notify-lease-row">
            <span className="w-[38%] shrink-0 truncate font-mono text-text-primary" title={name}>{name}</span>
            {reference
              ? <span className="min-w-0 break-all font-mono text-text-tertiary">{reference}</span>
              : <span className="min-w-0 truncate text-status-warning">not a 1Password reference on {host}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** A lease card: each name with its 1Password reference, where the lease goes and when it ends, then Start lease or Decline. */
function LeaseBody({ item, busy, inbox, className, onStart, onDecline }: {
  item: NotifyItem;
  busy: boolean;
  inbox: boolean;
  className: string;
  onStart: () => void;
  onDecline: () => void;
}) {
  const now = useNow();
  const lease = item.lease;
  if (!lease) return null;
  const remote = leaseRemoteMachine(item);
  const host = remote ?? lease.machine ?? 'this computer';
  return (
    <div className={cn(className, 'space-y-2.5')} data-testid="notify-lease">
      <LeaseRows item={item} />
      <div className="text-[12.5px] text-text-tertiary" data-testid="notify-lease-summary">
        {leaseSummary(item, now)}
        {lease.memoryOnly && <span className="block">{host === 'this computer' ? 'This computer' : host} holds it in memory only</span>}
      </div>
      {item.leaseError && (
        <div className="text-[12.5px] leading-[18px] text-status-error" role="alert" data-testid="notify-lease-error">{item.leaseError}</div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Chip keyLabel="N" label="Decline" inbox={inbox} onClick={onDecline} />
        {/* The spinner keeps its box while idle, so the button never changes size. */}
        <button
          type="button"
          onClick={onStart}
          disabled={busy}
          aria-busy={busy}
          className={cn(
            'inline-flex h-[42px] items-center gap-2.5 whitespace-nowrap rounded-xl bg-surface-tertiary pl-3 pr-4 font-medium text-text-primary disabled:cursor-default',
            inbox ? 'text-[14.5px]' : 'text-[15px]',
          )}
        >
          <KeyCap>Y</KeyCap>
          {lease.renews ? 'Extend' : 'Start lease'}
          <Loader2 className={cn('h-4 w-4 animate-spin text-text-tertiary', !busy && 'invisible')} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/** What happened to an item so far: its receipt and the decision it was recorded as. */
function ReceiptLines({ item, className }: { item: NotifyItem; className?: string }) {
  const lines = [receiptLine(item), decisionLine(item)].filter(Boolean);
  if (lines.length === 0) return null;
  return <div className={className} data-testid="notify-receipt">{lines.join(' · ')}</div>;
}

/** Close: an optional reason, then the item ends and its asker is told. Laid out as Deny's reason is. */
export function ItemCloseForm({ item, onCommand, onCancel, className }: { item: NotifyItem; onCommand: (command: NotifyCommand) => void; onCancel: () => void; className?: string }) {
  const [reason, setReason] = useState('');
  const close = () => {
    const trimmed = reason.trim();
    onCommand(trimmed ? { type: 'close', id: item.id, reason: trimmed } : { type: 'close', id: item.id });
  };
  return (
    <div className={cn('flex items-center gap-2', className)} data-testid="notify-close-form">
      <div className="min-w-0 flex-1">
        <TextField value={reason} onChange={setReason} onSubmit={close} placeholder="Reason (optional)" autoFocus />
      </div>
      <button type="button" onClick={onCancel} className="h-[30px] rounded-[10px] px-2.5 text-[12.5px] font-medium text-text-tertiary hover:text-text-primary">
        Cancel
      </button>
      <button type="button" onClick={close} className="h-[30px] rounded-[10px] bg-interactive px-3 text-[12.5px] font-medium text-text-on-interactive hover:bg-interactive-hover">
        Close
      </button>
    </div>
  );
}

function CardFooter({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 border-t border-border-secondary px-[22px] py-3 text-[13px] text-text-tertiary">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">{left}</div>
      <div className="flex shrink-0 items-center gap-3">{right}</div>
    </div>
  );
}

// --- Sent, expired and the update line ---

function SentLine({ item, onCommand }: NotifyCardProps) {
  return (
    <div {...cardFocus} className={cn('flex w-max min-w-[360px] max-w-[560px] items-center gap-2 rounded-[24px] bg-surface-primary py-3 pl-4 pr-3.5 text-[13px] text-text-tertiary shadow-modal ring-1 ring-border-secondary', CARD_FOCUS_RING)} data-testid="notify-card" data-pane-part="notify-card" data-notify-view="sent">
      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-status-success text-text-on-status-success" aria-hidden="true">
        <Check className="h-3 w-3" strokeWidth={3} />
      </span>
      <span className="shrink-0 text-[14px] font-semibold text-text-primary">{item.answeredOn ? `Answered on ${item.answeredOn}` : `Sent to ${item.source.agent}`}</span>
      {item.answerSummary && <span className="min-w-0 truncate">· {item.answerSummary}</span>}
      <button
        type="button"
        onClick={() => onCommand({ type: 'undo', id: item.id })}
        className="ml-auto h-[30px] shrink-0 rounded-[10px] px-2.5 text-[12.5px] font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary"
      >
        Undo
      </button>
    </div>
  );
}

/** One line of status inside a card, in place of its answers. */
function NoticePill({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="flex items-center gap-2 rounded-[9px] bg-surface-tertiary px-3 py-2.5 text-[13px] text-text-secondary" data-testid={testId}>
      <Info className="h-3.5 w-3.5 shrink-0" />
      {children}
    </div>
  );
}

/** The host that asked is out of reach: an answer now would not be sent. */
export function UnreachableNotice({ item, className }: { item: NotifyItem; className?: string }) {
  return (
    <div className={className}>
      <NoticePill testId="notify-unreachable">{unreachableText(item)}</NoticePill>
    </div>
  );
}

function InTerminalCard({ item, form, queue, narrow, onCommand, menuPlacement, machineMark, onLater, className }: NotifyCardProps) {
  const inbox = form === 'inbox';
  return (
    <div {...cardFocus} className={cardShell(form, narrow, className)} data-testid="notify-card" data-pane-part="notify-card" data-notify-ui={item.ui} data-notify-view="in-terminal">
      <CardHeader item={item} form={form} queue={queue} onCommand={onCommand} menuPlacement={menuPlacement} machineMark={machineMark} onLater={onLater} />
      <div
        className={cn(inbox ? 'px-3.5 pt-1 text-[14.5px] font-semibold leading-snug' : 'px-[22px] pt-1.5 text-[18px] font-semibold leading-[1.35] tracking-[-0.015em]', 'line-clamp-3 text-text-primary')}
        title={item.title}
      >
        {item.title}
      </div>
      <div className={inbox ? 'px-3.5 pb-3.5 pt-3' : 'px-[22px] pb-[18px] pt-3'}>
        <NoticePill testId="notify-in-terminal">
          <span className="min-w-0 flex-1">{item.source.agent} is asking in the terminal now.</span>
          {item.source.paneId && !item.elsewhere && (
            <FooterLink onClick={() => onCommand({ type: 'open-in-pane', id: item.id })}>Open</FooterLink>
          )}
        </NoticePill>
      </div>
    </div>
  );
}

function ExpiredCard({ item, form, narrow, onCommand, menuPlacement, machineMark, related, onLater, className }: NotifyCardProps) {
  const reopen = form === 'inbox' && canReopen(item) && !item.unreachable;
  return (
    <div {...cardFocus} className={cardShell(form, narrow, className)} data-testid="notify-card" data-pane-part="notify-card" data-notify-view="expired">
      <CardHeader item={item} form={form} onCommand={onCommand} menuPlacement={menuPlacement} machineMark={machineMark} onLater={onLater} />
      {/* On Approvals, the same type and inset as the answered and waiting cards beside it. */}
      <div className={form === 'inbox' ? 'line-clamp-3 px-3.5 pt-1 text-[14.5px] font-semibold leading-snug text-text-tertiary' : 'line-clamp-3 px-[22px] pt-1.5 text-[18px] font-semibold leading-[1.35] tracking-[-0.015em] text-text-tertiary'}>{item.title}</div>
      <div className={form === 'inbox' ? 'px-3.5 pb-3 pt-2.5' : 'px-[22px] pb-[18px] pt-3'}>
        <NoticePill testId="notify-receipt">{receiptLine(item) ?? `${item.source.agent} stopped waiting. Nothing to answer.`}</NoticePill>
      </div>
      {related}
      {reopen && (
        <div className="flex items-center justify-end px-3.5 pb-3 text-[12.5px] text-text-tertiary">
          <FooterLink onClick={() => onCommand({ type: 'reopen', id: item.id })}>Reopen</FooterLink>
        </div>
      )}
    </div>
  );
}

/** An item already answered, opened on Approvals: its receipt, and an Override with the card's own answers. */
function AnsweredCard(props: NotifyCardProps) {
  const { item, form, narrow, onCommand, menuPlacement, machineMark, related, onLater, className } = props;
  const [overriding, setOverriding] = useState(false);
  const [copied, setCopied] = useState(false);
  if (overriding) {
    return (
      <QuestionCard
        {...props}
        view="question"
        // The same controls as when it waited: what they answer goes out as a correction.
        item={{ ...item, state: 'waiting' }}
        onCommand={(command) => {
          if (command.type !== 'answer') return undefined;
          setOverriding(false);
          return onCommand({ type: 'override', id: item.id, answer: command.answer });
        }}
        onCancelOverride={() => setOverriding(false)}
      />
    );
  }
  const correction = item.corrections?.at(-1);
  return (
    <div {...cardFocus} className={cardShell(form, narrow, className)} data-testid="notify-card" data-pane-part="notify-card" data-notify-view="answered">
      <CardHeader item={item} form={form} onCommand={onCommand} menuPlacement={menuPlacement} machineMark={machineMark} onLater={onLater} />
      <div className="px-3.5 pt-1 text-[14.5px] font-semibold leading-snug text-text-tertiary">{item.title}</div>
      <div className="px-3.5 pb-3 pt-2.5">
        <NoticePill testId="notify-receipt">
          <span className="min-w-0">
            {[item.answerSummary, receiptLine(item) ?? (item.answeredOn ? `Answered on ${item.answeredOn}` : 'Answered'), decisionLine(item)].filter(Boolean).join(' · ')}
            {correction && <span className="block" data-testid="notify-correction">You corrected it: {correction.summary}</span>}
          </span>
        </NoticePill>
      </div>
      {related}
      {((canOverride(item) && !item.unreachable) || canCopyAnswer(item)) && (
        <div className="flex items-center justify-end gap-4 px-3.5 pb-3 text-[12.5px] text-text-tertiary">
          {canCopyAnswer(item) && (
            <FooterLink onClick={() => {
              void navigator.clipboard.writeText(item.answerSummary ?? '').then(() => setCopied(true)).catch(cause => showActionError('Could not copy the answer', cause));
            }}>
              {/* One box for both labels, so Copied doesn't shift Override. */}
              <span className="inline-block w-[5.5rem] text-right">{copied ? 'Copied' : 'Copy answer'}</span>
            </FooterLink>
          )}
          {canOverride(item) && !item.unreachable && <FooterLink onClick={() => setOverriding(true)}>Override</FooterLink>}
        </div>
      )}
    </div>
  );
}

/** The countdown line under an update: runs to hideAt, holds still while hideAt is null. */
function Countdown({ hideAt, hideAfterMs }: { hideAt: number | null; hideAfterMs: number }) {
  const heldFraction = useRef(1);
  const remaining = hideAt === null ? 0 : Math.max(0, hideAt - Date.now());
  const fraction = hideAt === null ? heldFraction.current : Math.min(1, remaining / hideAfterMs);
  useEffect(() => {
    if (hideAt === null) return;
    // Remember where the line will be if a hover holds it.
    const timer = window.setInterval(() => {
      heldFraction.current = Math.min(1, Math.max(0, hideAt - Date.now()) / hideAfterMs);
    }, 100);
    return () => window.clearInterval(timer);
  }, [hideAt, hideAfterMs]);
  return (
    <div className="h-0.5 overflow-hidden rounded-b-[24px]" aria-hidden="true">
      <i
        key={hideAt ?? 'held'}
        className="block h-0.5 w-full origin-left bg-border-hover"
        style={hideAt === null
          ? { transform: `scaleX(${fraction})` }
          : { transform: `scaleX(${fraction})`, animation: `pane-notify-countdown ${remaining}ms linear forwards` }}
      />
    </div>
  );
}

/** The quiet notice when an approval comes back after the person's question (D-244): no chime, and Open it. */
function UpdatedLine({ item, onCommand, hideAt = null, hideAfterMs = 6000 }: NotifyCardProps) {
  return (
    <div
      {...cardFocus}
      className={cn('w-max min-w-[360px] max-w-[560px] overflow-hidden rounded-[24px] bg-surface-primary shadow-modal ring-1 ring-border-secondary', CARD_FOCUS_RING)}
      data-testid="notify-card" data-pane-part="notify-card"
      data-notify-view="updated"
      onMouseEnter={() => onCommand({ type: 'hover-info', id: item.id, hovering: true })}
      onMouseLeave={() => onCommand({ type: 'hover-info', id: item.id, hovering: false })}
    >
      <div className="flex items-center gap-2 py-3 pl-4 pr-3.5 text-[13px] text-text-tertiary">
        <span className="shrink-0 rounded-full bg-status-info/10 px-2 py-px text-[12px] font-medium text-status-info-on-tint">Updated · ready again</span>
        <span className="min-w-0 truncate text-[14px] font-semibold text-text-primary">{item.title}</span>
        <button
          type="button"
          onClick={() => onCommand({ type: 'open-in-pane', id: item.id })}
          className="ml-auto h-[30px] shrink-0 rounded-[10px] bg-surface-tertiary px-2.5 text-[12.5px] font-medium text-text-primary hover:bg-surface-hover"
          data-testid="notify-updated-open"
        >
          Open it
        </button>
      </div>
      <Countdown hideAt={hideAt} hideAfterMs={hideAfterMs} />
    </div>
  );
}

function InfoLine({ item, onCommand, hideAt = null, hideAfterMs = 6000, onOpenUrl }: NotifyCardProps) {
  const action = item.action;
  return (
    <div
      {...cardFocus}
      className={cn('w-max min-w-[360px] max-w-[560px] overflow-hidden rounded-[24px] bg-surface-primary shadow-modal ring-1 ring-border-secondary', CARD_FOCUS_RING)}
      data-testid="notify-card" data-pane-part="notify-card"
      data-notify-view="info"
      onMouseEnter={() => onCommand({ type: 'hover-info', id: item.id, hovering: true })}
      onMouseLeave={() => onCommand({ type: 'hover-info', id: item.id, hovering: false })}
    >
      <div className="flex items-center gap-2 py-3 pl-4 pr-3.5 text-[13px] text-text-tertiary">
        <KindLabel ui="info" />
        <span className="min-w-0 truncate text-[14px] font-semibold text-text-primary">{item.title}</span>
        <span className="shrink-0">· {item.source.name}</span>
        {action && (
          <button
            type="button"
            onClick={() => onOpenUrl?.(action.url)}
            className="ml-auto h-[30px] shrink-0 rounded-[10px] bg-surface-tertiary px-2.5 text-[12.5px] font-medium text-text-primary hover:bg-surface-hover"
          >
            {action.label}
          </button>
        )}
      </div>
      <Countdown hideAt={hideAt} hideAfterMs={hideAfterMs} />
    </div>
  );
}

/** A machine health card on a Notify surface: the same body as the in-window dialog. Ask an agent runs in the main window, which shows the Session. */
function HealthNotifyCard({ item, form, onCommand, className }: NotifyCardProps & { item: HealthNotifyItem }) {
  return (
    <div {...cardFocus} className={cn('rounded-xl border border-border-primary bg-surface-primary p-4', CARD_FOCUS_RING, className)}>
      <HealthCardBody
        item={item}
        compact={popsUp(form)}
        machineName={remoteMachineName(item)}
        onAnswer={choice => onCommand(notifyAnswerCommand(item, { choice }))}
        onAskAgent={() => onCommand({ type: 'ask-agent', id: item.id })}
        onReview={() => { if (popsUp(form)) onCommand({ type: 'open-resources', id: item.id }); else void reviewHealthCard(item); }}
      />
    </div>
  );
}
