import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, CornerDownLeft, ExternalLink, Maximize2, Mic, MoreHorizontal, X } from 'lucide-react';
import { notifyAnswerCommand, type NotifyChoice, type NotifyCommand, type NotifyItem } from '../../../../shared/types/notify';
import { boxText, needsText, optionBox, type ReplyBoxName } from '../../../../shared/approvalReply';
import { compactText } from '../../../../shared/approvalCompact';
import { addBoxWords, setBoxText, useApprovalDrafts, approvalDraft } from '../../stores/approvalDrafts';
import { registerControllerTarget } from '../../controller/controllerTargets';
import { usePanelDictation } from '../dictation/DictationMic';
import { replyBoxId, useApprovalReply } from '../approvals/useApprovalReply';
import { isImeComposing } from '../../utils/ime';
import { isTypingTarget } from '../../utils/typingTarget';
import { cn } from '../../utils/cn';
import { FOCUSED_CONTROL, relativeAge, shelfAgentName, unreachableText } from './notifyFormat';
import { useChoicePictures } from './choicePictures';
import { useNow } from './useNow';

/** Letters name the options (D-52); a letter or its number picks one. */
const LETTERS = 'ABCDEFGHI';
const APPROVE: NotifyChoice[] = [{ label: 'Approve' }, { label: 'Deny' }];
const APPROVE_KEYS = ['Y', 'N'];

function KeyCap({ children, picked, className }: { children: ReactNode; picked?: boolean; className?: string }) {
  return (
    <span className={cn(
      'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border px-[5px] font-mono text-[12px] font-medium leading-none',
      picked ? 'border-text-primary bg-text-primary text-bg-primary' : 'border-border-primary bg-surface-primary text-text-tertiary',
      className,
    )}
    >
      {children}
    </span>
  );
}

function RecommendedTag({ className }: { className?: string }) {
  return <span className={cn('inline-flex h-6 shrink-0 items-center rounded-[7px] px-2 text-[12.5px] font-medium text-text-secondary', className)}>Recommended</span>;
}

/** What the note field is for: a question to the agent, a note with the pick, or what to do instead of every option. */
type NoteKind = 'ask' | 'note' | 'instead';

/** The footer's field: the card's draft, which dictation writes into as it does in Approvals. */
function NoteField({ card, box, placeholder, inputRef, onSend, onFieldFocusRequest }: {
  card: string;
  box: ReplyBoxName;
  placeholder: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onSend: () => void;
  onFieldFocusRequest?: () => Promise<void>;
}) {
  const text = useApprovalDrafts((state) => boxText(state.drafts[card] ?? approvalDraft(card), box));
  const root = useRef<HTMLDivElement>(null);
  const latestSend = useRef(onSend);
  useEffect(() => { latestSend.current = onSend; });
  useEffect(() => {
    if (!root.current) return;
    return registerControllerTarget(root.current, {
      panelId: replyBoxId(card, box),
      kind: 'reply',
      insertText: (words) => addBoxWords(card, box, words),
      send: () => latestSend.current(),
      sendsOnStop: () => true,
      jumpToBottom: () => undefined,
    });
  }, [card, box]);
  return (
    <div ref={root} className="min-w-0 flex-1">
      <input
        ref={inputRef}
        value={text}
        aria-label={placeholder}
        placeholder={placeholder}
        data-testid="shelf-note"
        onChange={(event) => setBoxText(card, box, event.target.value)}
        onMouseDown={(event) => {
          if (!onFieldFocusRequest || document.activeElement === inputRef.current) return;
          // The shelf's window takes the keyboard only when asked: ask first, then focus the field.
          event.preventDefault();
          void onFieldFocusRequest().finally(() => inputRef.current?.focus());
        }}
        onKeyDown={(event) => {
          if (isImeComposing(event) || event.key !== 'Enter') return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) onSend();
        }}
        className="h-10 w-full rounded-[10px] bg-surface-tertiary px-3 text-[15px] text-text-primary outline-none placeholder:text-text-tertiary"
      />
    </div>
  );
}

function Pictures({ item, choices, selected, onPick, onSend }: {
  item: NotifyItem;
  choices: readonly NotifyChoice[];
  selected: number;
  onPick: (index: number) => void;
  onSend: () => void;
}) {
  const shown = useChoicePictures(item, choices);
  const [peek, setPeek] = useState<number | null>(null);
  /** Pictures that read but don't draw (a damaged file): their option shows its words instead. */
  const [broken, setBroken] = useState<ReadonlySet<number>>(() => new Set());
  const tall = choices.length >= 3;
  const peekUrl = peek === null ? undefined : shown.get(peek);
  return (
    <div role="radiogroup" aria-label="Choices" className="relative grid gap-2.5" style={{ gridTemplateColumns: `repeat(${choices.length}, minmax(0, 1fr))` }}>
      {choices.map((choice, index) => {
        const picture = shown.get(index);
        const failed = picture === 'failed' || broken.has(index);
        const url = picture && picture !== 'loading' && !failed ? picture : undefined;
        const picked = index === selected;
        return (
          <div key={choice.label} className="group/tile relative" style={{ height: tall ? 214 : 176 }}>
            <button
              type="button"
              role="radio"
              aria-checked={picked}
              aria-label={`${LETTERS[index]}: ${choice.label}`}
              data-testid="shelf-picture"
              onClick={(event) => (event.detail === 2 && picked ? onSend() : onPick(index))}
              className="absolute inset-0 overflow-hidden rounded-[14px] bg-surface-tertiary text-left"
            >
              {url && <img src={url} alt="" draggable={false} onError={() => setBroken((current) => new Set(current).add(index))} className="block h-full w-full object-cover" style={tall ? { objectPosition: '50% 34%' } : undefined} />}
              {failed && <span className="block px-3 pt-3 text-[13px] text-text-secondary">{choice.detail}</span>}
              <span className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-border-secondary" />
              <span className={cn('pointer-events-none absolute inset-0 rounded-[inherit] ring-[2.5px] ring-inset ring-text-primary transition-opacity duration-150', picked ? 'opacity-100' : 'opacity-0 group-hover/tile:opacity-45')} />
              {choice.recommended && <RecommendedTag className="absolute left-2 top-2 bg-surface-primary ring-1 ring-border-secondary" />}
              <span className="absolute bottom-2 left-2 inline-flex min-h-[30px] max-w-[calc(100%-16px)] items-center gap-[7px] rounded-[9px] bg-surface-primary py-1 pl-[5px] pr-2.5 text-[14px] font-semibold leading-tight text-text-primary shadow-card ring-1 ring-border-secondary">
                <KeyCap picked={picked} className="h-[18px] min-w-[18px]">{LETTERS[index]}</KeyCap>
                <span className="min-w-0 truncate">{choice.label}</span>
              </span>
            </button>
            {url && (
              <button
                type="button"
                aria-label={`See ${choice.label} bigger`}
                title="See it bigger"
                onClick={() => setPeek(index)}
                className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-lg bg-surface-primary text-text-secondary opacity-0 ring-1 ring-border-secondary transition-opacity duration-150 hover:text-text-primary focus-visible:opacity-100 group-hover/tile:opacity-100"
              >
                <Maximize2 className="h-[15px] w-[15px]" />
              </button>
            )}
          </div>
        );
      })}
      {peek !== null && peekUrl && peekUrl !== 'loading' && peekUrl !== 'failed' && (
        <button
          type="button"
          data-shelf-peek=""
          aria-label="Back to the choices"
          title="Back (Esc)"
          onClick={() => setPeek(null)}
          className="absolute inset-0 z-10 cursor-zoom-out overflow-hidden rounded-2xl bg-surface-tertiary"
        >
          <img src={peekUrl} alt={choices[peek]?.label ?? ''} className="absolute inset-0 h-full w-full object-contain" />
        </button>
      )}
    </div>
  );
}

function Rows({ choices, keys, selected, onPick, onSend, onHover }: {
  choices: readonly NotifyChoice[];
  keys: readonly string[];
  selected: number;
  onPick: (index: number) => void;
  onSend: () => void;
  onHover: (index: number | null) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Choices" className="grid overflow-hidden rounded-xl ring-1 ring-inset ring-border-secondary" onMouseLeave={() => onHover(null)}>
      {choices.map((choice, index) => {
        const picked = index === selected;
        return (
          <button
            key={choice.label}
            type="button"
            role="radio"
            aria-checked={picked}
            aria-label={`${keys[index]}: ${choice.label}`}
            onMouseEnter={() => onHover(index)}
            onClick={(event) => (event.detail === 2 && picked ? onSend() : onPick(index))}
            className={cn(
              'relative flex h-12 items-center gap-3 px-3 text-left text-[16px] text-text-primary',
              index > 0 && 'shadow-[inset_0_1px_0_var(--color-border-secondary)]',
              picked ? 'bg-surface-tertiary' : 'hover:bg-surface-hover',
            )}
          >
            <KeyCap picked={picked}>{keys[index]}</KeyCap>
            <span className="min-w-0 flex-1 truncate">{choice.label}</span>
            {choice.recommended && <RecommendedTag className={picked ? 'bg-surface-primary ring-1 ring-border-secondary' : 'bg-surface-tertiary'} />}
          </button>
        );
      })}
    </div>
  );
}

function CardMenu({ item, onCommand, onClose }: { item: NotifyItem; onCommand: (command: NotifyCommand) => void; onClose: () => void }) {
  const openInPane = item.source.paneId && !item.elsewhere && !item.source.autopilot;
  const links = (item.links ?? []).map((link, index) => ({ link, index })).filter(({ link }) => 'path' in link || 'url' in link);
  return (
    <div role="menu" aria-label="Details" data-testid="shelf-card-menu" className="absolute right-3.5 top-[46px] z-20 w-[300px] rounded-[14px] bg-surface-primary p-3.5 shadow-modal ring-1 ring-border-secondary">
      <div className="text-[13.5px] font-semibold leading-[1.4] text-text-primary">{item.title}</div>
      {item.context && <div className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-line text-[13px] leading-normal text-text-secondary">{item.context}</div>}
      <div className="-ml-2 mt-2.5 flex flex-wrap gap-1">
        {links.map(({ link, index }) => (
          <button key={index} type="button" role="menuitem" onClick={() => { onCommand({ type: 'open-link', id: item.id, index }); onClose(); }} className="inline-flex h-[30px] items-center gap-[5px] rounded-lg px-2 text-[12.5px] text-text-secondary hover:bg-surface-hover hover:text-text-primary">
            {link.label}<ExternalLink className="h-3 w-3" />
          </button>
        ))}
        {openInPane && (
          <button type="button" role="menuitem" onClick={() => { onCommand({ type: 'open-in-pane', id: item.id }); onClose(); }} className="inline-flex h-[30px] items-center gap-[5px] rounded-lg px-2 text-[12.5px] text-text-secondary hover:bg-surface-hover hover:text-text-primary">
            Open in Pane<ExternalLink className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}

export interface ShelfCardProps {
  item: NotifyItem;
  onCommand: (command: NotifyCommand) => void | Promise<boolean>;
  /** ✕ or Esc: the card goes back to its thumbnail and keeps waiting. */
  onLater: () => void;
  /** The shelf's window takes the keyboard before a field focuses. */
  onFieldFocusRequest?: () => Promise<void>;
  /** The answer went: Send shows a check while the content gives way. */
  sent?: boolean;
}

/**
 * The shelf's card, in few words: the approval's headline and subhead, its options by letter, one
 * line about the picked one, and one action that names the pick. The long title, the context and the
 * links are one tap away under ···.
 */
export function ShelfCard({ item, onCommand, onLater, onFieldFocusRequest, sent }: ShelfCardProps) {
  const now = useNow();
  const rootRef = useRef<HTMLDivElement>(null);
  const noteRef = useRef<HTMLInputElement>(null);
  const reply = useApprovalReply(item);
  const approval = item.ui === 'approve';
  const choices = approval ? APPROVE : item.choices ?? [];
  const keys = approval ? APPROVE_KEYS : choices.map((_, index) => LETTERS[index]);
  const text = compactText(item);
  const pictures = !approval && choices.some((choice) => choice.image);
  const selected = choices.findIndex((choice) => choice.label === reply.picks[0]);
  const [hovered, setHovered] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const [noting, setNoting] = useState<NoteKind | null>(null);
  // A picked option that asks for words takes them in the note field.
  const optionWords = selected >= 0 && needsText(item, 0, choices[selected].label);
  const box: ReplyBoxName = optionWords ? optionBox(item, 0, choices[selected].label) : 'reply';
  const takesWords = !item.agentPrompt && !item.optionsOnly;
  const note = useApprovalDrafts((state) => boxText(state.drafts[reply.card] ?? approvalDraft(reply.card), box)).trim();
  const dictation = usePanelDictation(replyBoxId(reply.card, box), false);
  const agent = shelfAgentName(item);

  const focusNote = () => requestAnimationFrame(() => {
    if (onFieldFocusRequest) void onFieldFocusRequest().finally(() => noteRef.current?.focus());
    else noteRef.current?.focus();
  });
  const pick = (index: number) => {
    const label = choices[index]?.label;
    if (!label) return;
    reply.pick(0, label);
    if (needsText(item, 0, label)) { setNoting('note'); focusNote(); }
    else if (noting === 'instead') setNoting(null);
  };
  const startNote = (kind: NoteKind) => {
    if (kind === 'instead') reply.pick(0, '');
    setNoting(kind);
    focusNote();
  };
  const send = () => {
    if (sent || reply.finishDictation()) return;
    const { answer, sent: draft } = reply.read();
    if (!answer) return;
    void Promise.resolve(onCommand(notifyAnswerCommand(item, answer))).then((accepted) => { if (accepted !== false) reply.clear(draft); });
  };
  const mic = () => {
    if (!noting) setNoting('note');
    dictation.toggle();
  };

  // Keys while the card has them: a letter or number picks, arrows move, Enter sends. Capture runs
  // first, so Esc closes the menu before the shelf takes it as Later. Attached as the card commits,
  // so a key pressed the moment it opens (the shortcut, then B) still lands.
  useLayoutEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (sent || event.defaultPrevented || event.isComposing || rootRef.current?.closest('[inert]')) return;
      if (event.key === 'Escape' && menu) { event.preventDefault(); setMenu(false); return; }
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      const key = event.key.toUpperCase();
      const at = approval ? APPROVE_KEYS.indexOf(key) : /^[1-9]$/.test(key) ? Number(key) - 1 : LETTERS.indexOf(key);
      if (key.length === 1 && at >= 0 && at < choices.length) { event.preventDefault(); pick(at); return; }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : choices.length - 1;
        pick(((selected < 0 ? (event.key === 'ArrowDown' ? -1 : 0) : selected) + step) % choices.length);
        return;
      }
      if (event.key === 'Enter') {
        // A focused control (Details, Later, Ask, None of these, a choice) keeps its own Enter; only Send sends.
        if (event.target instanceof HTMLElement && event.target !== rootRef.current && event.target.closest(FOCUSED_CONTROL)) return;
        event.preventDefault();
        if (!event.repeat) send();
      }
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  });

  const shown = hovered ?? selected;
  const line = shown >= 0 && !approval ? choices[shown] : undefined;
  const label = sent ? null
    : selected >= 0 ? (approval ? choices[selected].label : `Go with ${LETTERS[selected]}`)
      : note ? (noting === 'ask' ? 'Ask' : 'Send note') : 'Pick one';
  const canSend = reply.canSend && !item.unreachable;

  return (
    <div
      ref={rootRef}
      className="relative w-full outline-none"
      data-testid="notify-card"
      data-notify-ui={item.ui}
      data-notify-focus-target=""
      tabIndex={-1}
      onPointerDown={() => void onFieldFocusRequest?.()}
    >
      <div className="flex min-w-0 items-center gap-1.5 pl-6 pr-4 pt-5 text-[13px] text-text-tertiary">
        <span className="inline-flex shrink-0 items-center gap-[7px] font-medium text-text-secondary">
          <i className="h-[7px] w-[7px] rounded-[2px] bg-interactive" aria-hidden="true" />Waiting on you
        </span>
        <span className="min-w-0 flex-1 truncate">· {agent} · {relativeAge(item.createdAt, now)}</span>
        <button type="button" aria-label="Details" aria-expanded={menu} title="Details" onClick={() => setMenu((shown) => !shown)} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-text-tertiary hover:bg-surface-hover hover:text-text-primary">
          <MoreHorizontal className="h-4 w-4" />
        </button>
        <button type="button" aria-label="Later" title="Later (Esc): it keeps waiting on the shelf" data-testid="notify-later" onClick={onLater} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-text-tertiary hover:bg-surface-hover hover:text-text-primary">
          <X className="h-4 w-4" />
        </button>
      </div>
      {menu && <CardMenu item={item} onCommand={(command) => void onCommand(command)} onClose={() => setMenu(false)} />}
      <div id={`shelf-title-${item.id}`} title={item.title} className="px-6 pt-4 text-[20px] font-semibold leading-[1.3] tracking-[-0.015em] text-text-primary [text-wrap:pretty]">
        {text.headline.text}
      </div>
      {text.subhead && <div className="line-clamp-2 px-6 pt-2 text-[15.5px] leading-normal text-text-secondary [text-wrap:pretty]">{text.subhead.text}</div>}
      <div className={cn('px-6 pt-6', noting === 'instead' && '[&_img]:opacity-45 [&_[role=radio]]:text-text-tertiary')}>
        {pictures
          ? <Pictures item={item} choices={choices} selected={selected} onPick={pick} onSend={send} />
          : <Rows choices={choices} keys={keys} selected={selected} onPick={pick} onSend={send} onHover={setHovered} />}
      </div>
      {!approval && (
        <div className="mx-6 mt-4 h-6 truncate text-[15.5px] leading-6 text-text-secondary" aria-live="polite" data-testid="shelf-choice-detail">
          {line && (
            <>
              <b className="font-semibold text-text-primary">{line.label}.</b>
              {line.detail ? ` ${line.detail}` : ''}
            </>
          )}
        </div>
      )}
      {item.unreachable && <div className="px-6 pt-3 text-[13px] text-text-tertiary">{unreachableText(item)}</div>}
      <div className="mt-6 flex items-center gap-2 p-4 shadow-[inset_0_1px_0_var(--color-border-secondary)]">
        {noting || optionWords ? (
          <NoteField
            key={box}
            card={reply.card}
            box={box}
            placeholder={optionWords ? 'What should change?' : noting === 'ask' ? `Ask ${agent}` : noting === 'instead' ? 'What should it do instead?' : 'Add a note'}
            inputRef={noteRef}
            onSend={send}
            onFieldFocusRequest={onFieldFocusRequest}
          />
        ) : takesWords && (
          <div className="flex items-center gap-0.5">
            <button type="button" onClick={() => startNote('ask')} className="inline-flex h-10 items-center rounded-[9px] px-2.5 text-[15px] text-text-secondary hover:bg-surface-hover hover:text-text-primary">Ask</button>
            <button type="button" onClick={() => startNote('note')} className="inline-flex h-10 items-center rounded-[9px] px-2.5 text-[15px] text-text-secondary hover:bg-surface-hover hover:text-text-primary">Note</button>
          </div>
        )}
        {takesWords && dictation.ready && (
          <button type="button" aria-label={dictation.phase === 'idle' ? 'Dictate' : 'Stop dictating'} title="Dictate" onClick={mic} className={cn('inline-flex h-10 items-center rounded-[9px] px-2.5 hover:bg-surface-hover hover:text-text-primary', dictation.phase === 'idle' ? 'text-text-secondary' : 'text-status-error')}>
            <Mic className="h-4 w-4" />
          </button>
        )}
        {takesWords && !approval && (
          <button type="button" onClick={() => startNote('instead')} className={cn('h-10 shrink-0 whitespace-nowrap rounded-xl px-4 text-[15px] text-text-secondary ring-1 ring-inset ring-border-primary hover:bg-surface-hover hover:text-text-primary', !(noting || optionWords) && 'ml-auto')}>
            None of these
          </button>
        )}
        <button
          type="button"
          disabled={!sent && !canSend}
          onClick={send}
          data-testid="shelf-send"
          className={cn(
            'inline-flex h-10 min-w-[132px] shrink-0 items-center justify-center gap-2 rounded-xl pl-4 pr-3 text-[15px] font-semibold',
            'bg-text-primary text-bg-primary hover:opacity-90 disabled:bg-surface-tertiary disabled:text-text-tertiary disabled:hover:opacity-100',
            (!takesWords || approval) && !(noting || optionWords) && 'ml-auto',
          )}
        >
          {sent ? <Check className="h-4 w-4" strokeWidth={3} aria-label="Sent" /> : (
            <>
              <span className="truncate">{label}</span>
              <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-md border border-current px-1 opacity-60" aria-hidden="true">
                <CornerDownLeft className="h-3 w-3" />
              </span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
