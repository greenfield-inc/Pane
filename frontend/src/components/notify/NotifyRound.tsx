import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, CornerDownLeft, X } from 'lucide-react';
import { notifyAnswerCommand, type NotifyAnswer, type NotifyCommand, type NotifyItem, type NotifySnapshot } from '../../../../shared/types/notify';
import { useDraftChoice } from '../../stores/approvalColumnStore';
import { canReplyAlone } from '../approvals/approvalCard';
import { cn } from '../../utils/cn';
import { askedBy, cardAnswer, leaseSummary, NOTIFY_KIND_DOT, NOTIFY_KIND_LABEL, relativeAge, SECRET_KEPT_OUT, secretSavesAs } from './notifyFormat';
import { choiceStep, highlightOf, stepHighlight } from '../approvals/choiceCursor';
import { enterHeld, holdEnterUntilReleased } from '../approvals/heldEnter';
import { LeaseRows, ShortcutCap, UnreachableNotice } from './NotifyCard';
import { useNow } from './useNow';
import { SecretValueInput } from '../ui/SecretValueInput';
import { ClampedText } from './ClampedText';

interface NotifyRoundProps {
  snapshot: NotifySnapshot;
  /** The question the round was opened on; it starts there when it is still queued. */
  startId?: string;
  onCommand: (command: NotifyCommand) => void;
}

/**
 * Answer all: a centered, keyboard-first panel that walks the queue. Number keys
 * or arrows choose, ↵ sends, → skips, Tab opens a note and Esc closes.
 */
export function NotifyRound({ snapshot, startId, onCommand }: NotifyRoundProps) {
  const [pinnedId, setPinnedId] = useState(startId);
  const currentId = pinnedId && snapshot.queue.includes(pinnedId) ? pinnedId : snapshot.queue[0];
  const item = snapshot.items.find((candidate) => candidate.id === currentId);
  const empty = snapshot.queue.length === 0;
  const closedRef = useRef(false);

  // The window is reused, so each batch of questions gets one close when it empties.
  useEffect(() => {
    if (!empty) {
      closedRef.current = false;
      return;
    }
    if (closedRef.current) return;
    closedRef.current = true;
    onCommand({ type: 'close-round' });
  }, [empty, onCommand]);

  if (!item) return null;
  const position = snapshot.queue.indexOf(item.id) + 1;
  return (
    <RoundPanel
      key={item.id}
      item={item}
      position={position}
      total={snapshot.queue.length}
      onCommand={(command) => {
        if (command.type === 'answer' || command.type === 'skip') setPinnedId(undefined);
        onCommand(command);
      }}
    />
  );
}

interface RoundPanelProps {
  item: NotifyItem;
  position: number;
  total: number;
  onCommand: (command: NotifyCommand) => void;
}

interface RoundRow {
  key: string;
  label: string;
  detail?: string;
  recommended?: boolean;
}

function rowsFor(item: NotifyItem): RoundRow[] {
  if (item.ui === 'approve' && item.lease) {
    return [
      { key: 'Y', label: item.lease.renews ? 'Extend' : 'Start lease', detail: '1Password will ask once' },
      { key: 'N', label: 'Decline' },
    ];
  }
  if (item.ui === 'approve') {
    return [
      { key: 'Y', label: 'Approve' },
      { key: 'N', label: 'Deny', detail: 'You can add a reason' },
    ];
  }
  if (item.ui === 'secret') return [];
  if (item.ui === 'ask') {
    return (item.suggestions ?? []).map((suggestion, index) => ({ key: String(index + 1), label: suggestion }));
  }
  return (item.choices ?? []).map((choice, index) => ({
    key: String(index + 1),
    label: choice.label,
    detail: choice.detail,
    recommended: choice.recommended,
  }));
}

function isTextInput(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
}

function RoundPanel({ item, position, total, onCommand }: RoundPanelProps) {
  const now = useNow();
  const rows = rowsFor(item);
  const approval = item.ui === 'approve';
  const secret = item.ui === 'secret';
  // A secret takes typed text like a free-text question, but masked and without suggestions or a note.
  const ask = item.ui === 'ask' || secret;
  // Nothing starts chosen, recommended or not (D-385): Enter sends only what the person picked, or a
  // note typed with no pick as a reply. A pick on an approval or options card is kept in its draft.
  const [draftPick, setDraftPick] = useDraftChoice(item, ask ? [] : rows.map((row) => row.label));
  const [askPick, setAskPick] = useState(-1);
  const selected = ask ? askPick : draftPick;
  // An options card's highlight (T-113): where J/K left it, else the pick, else the recommended
  // choice, else the first. J/K move it and stop at the ends, but never pick (D-385): a pick is
  // only the person's own click, number or arrow.
  const choiceRows = !ask && !approval;
  const [cursor, setCursor] = useState<number | null>(null);
  const setSelected = (index: number) => {
    (ask ? setAskPick : setDraftPick)(index);
    setCursor(null);
  };
  const lit = choiceRows ? cursor ?? highlightOf(selected, rows) : selected;
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  const [text, setText] = useState('');
  const noteRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLInputElement>(null);
  const secretRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (ask) (textRef.current ?? secretRef.current)?.focus(); }, [ask]);
  useEffect(() => { if (noteOpen) noteRef.current?.focus(); }, [noteOpen]);

  /**
   * `highlight`: whether a press with nothing picked may send the highlighted choice. Send and a
   * fresh, plain Enter outside a text field may; a repeat, a chord or Enter in the note never does.
   */
  const send = (index = selected, { highlight = true }: { highlight?: boolean } = {}) => {
    const trimmedNote = note.trim();
    if (secret) {
      // Sent as typed, and dropped from state at once.
      if (text) onCommand(notifyAnswerCommand(item, { text }));
      setText('');
      return;
    }
    // Anything typed is a reply its asker reads (P1); a pick alone is the answer.
    const sendAnswer = (answer: NotifyAnswer | null) => { if (answer) onCommand(notifyAnswerCommand(item, answer)); };
    if (ask) {
      sendAnswer(cardAnswer(item, null, (index >= 0 ? rows[index]?.label : text) ?? ''));
      return;
    }
    if (index < 0 && trimmedNote) {
      // Words with no pick are a reply on their own: an answer or a question (D-245). The highlight
      // never joins them: it isn't a pick.
      if (canReplyAlone(item)) sendAnswer(cardAnswer(item, null, trimmedNote));
      return;
    }
    // Nothing typed: an options card sends its highlighted choice (T-113), where J/K moved it or,
    // with nothing picked, where it starts.
    if (choiceRows && !trimmedNote && highlight && (cursor !== null || index < 0) && lit >= 0) {
      const highlighted = rows[lit]?.label;
      if (highlighted) sendAnswer(cardAnswer(item, { choice: highlighted }, ''));
      return;
    }
    if (index < 0) return;
    // A lease answer is the bare approval main intercepts, so a note never turns it into a reply.
    if (approval && item.lease) {
      sendAnswer({ approved: index === 0 });
      return;
    }
    if (approval) {
      sendAnswer(cardAnswer(item, { approved: index === 0 }, trimmedNote));
      return;
    }
    const label = rows[index]?.label;
    if (label) sendAnswer(cardAnswer(item, { choice: label }, trimmedNote));
  };

  // Read the latest state from the key handler without re-binding it each render.
  const sendRef = useRef(send);
  const stateRef = useRef({ selected, lit, noteOpen, setSelected, setCursor });
  useLayoutEffect(() => {
    sendRef.current = send;
    stateRef.current = { selected, lit, noteOpen, setSelected, setCursor };
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const typing = isTextInput(event.target);
      if (event.key === 'Escape') {
        event.preventDefault();
        onCommand({ type: 'close-round' });
        return;
      }
      // The secret field sends on Enter itself.
      if (event.key === 'Enter' && !event.isComposing && !event.defaultPrevented) {
        // Enter on a focused control outside the choices (Close, Skip, Send, a link) is that
        // control's own: it never answers with the highlight (review F-1).
        const control = event.target instanceof Element ? event.target.closest('button, a[href], [role="button"], select, summary') : null;
        if (control && !control.closest('[role="listbox"]')) return;
        event.preventDefault();
        // A held Enter that answered the last card never answers this one (review F-1).
        if (event.repeat || enterHeld()) return;
        holdEnterUntilReleased();
        const plain = !typing && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
        sendRef.current(undefined, { highlight: plain });
        return;
      }
      if (event.key === 'Tab' && !ask) {
        event.preventDefault();
        setNoteOpen((open) => !open);
        return;
      }
      if (typing) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        onCommand({ type: 'skip', id: item.id });
        return;
      }
      if (approval) {
        if (event.key === 'y' || event.key === 'Y') stateRef.current.setSelected(0);
        if (event.key === 'n' || event.key === 'N') stateRef.current.setSelected(1);
        return;
      }
      const step = choiceRows ? choiceStep(event) : null;
      if (step !== null && rows.length > 0) {
        event.preventDefault();
        stateRef.current.setCursor(stepHighlight(stateRef.current.lit, rows.length, step));
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const current = stateRef.current.selected;
        stateRef.current.setSelected(current < 0 ? 0 : (current + step + rows.length) % rows.length);
        return;
      }
      const digit = Number.parseInt(event.key, 10);
      if (digit >= 1 && digit <= rows.length) stateRef.current.setSelected(digit - 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [approval, ask, choiceRows, item.id, onCommand, rows.length]);

  const replyAlone = !ask && selected < 0 && note.trim().length > 0 && canReplyAlone(item);
  // The highlight sends only with nothing typed: words with no pick go as a reply or not at all (D-385).
  const canSend = ask ? text.trim().length > 0 : selected >= 0 || replyAlone || (choiceRows && lit >= 0 && note.trim().length === 0);
  const unpicked = !ask && !canSend;
  const action = approval && unpicked ? 'Press Y or N' : unpicked ? 'Pick a choice' : secret ? 'Save securely' : `Send to ${item.source.agent}`;

  return (
    <div className="w-[700px] overflow-hidden rounded-[24px] bg-surface-primary shadow-modal ring-1 ring-border-secondary" data-testid="notify-round">
      <div className="flex items-start gap-2.5 pb-1 pl-[26px] pr-[22px] pt-[22px]">
        <h1 className="flex-1 text-[22px] font-semibold leading-[1.3] tracking-[-0.02em] text-text-primary">{item.title}</h1>
        <button
          type="button"
          aria-label="Close"
          onClick={() => onCommand({ type: 'close-round' })}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex items-center gap-2 px-[26px] text-[13px] text-text-tertiary">
        <span className="inline-flex items-center gap-[7px] font-medium text-text-secondary">
          <span className={cn('h-[7px] w-[7px] rounded-full', NOTIFY_KIND_DOT[item.ui])} aria-hidden="true" />
          {NOTIFY_KIND_LABEL[item.ui]}
        </span>
        <span className="truncate">{askedBy(item)} · {relativeAge(item.createdAt, now)}</span>
      </div>
      {item.unreachable && <UnreachableNotice item={item} className="px-[26px] pt-2" />}
      {item.context && <ClampedText text={item.context} className="px-[26px] py-1.5 text-[14.5px] text-text-tertiary" />}
      {item.lease && (
        <div className="space-y-1 px-[26px] pt-1.5 text-[13px]" data-testid="notify-round-lease">
          <LeaseRows item={item} />
          <div className="text-text-tertiary">{leaseSummary(item, now)}</div>
          {item.leaseError && <div className="text-status-error" role="alert">{item.leaseError}</div>}
        </div>
      )}
      {item.ui === 'approve' && item.detail && (
        <pre className="mx-[26px] mb-1 mt-1.5 max-h-40 overflow-auto rounded-xl bg-surface-tertiary px-3.5 py-2.5 font-mono text-[12px] leading-relaxed text-text-secondary">{item.detail}</pre>
      )}

      <div className="mt-2.5 border-t border-border-secondary px-[26px] pb-1.5 pt-3.5 text-[13px] text-text-tertiary">
        {secret ? 'The secret' : ask ? 'Your answer' : 'Choose one'}
      </div>
      {secret && (
        <div className="px-[26px] pb-2">
          <SecretValueInput
            ref={secretRef}
            appearance="bare"
            value={text}
            onValueChange={setText}
            onEnter={() => sendRef.current()}
            placeholder="Type the secret"
            aria-label="The secret"
            className="h-[46px] w-full rounded-xl bg-surface-tertiary px-3.5 py-0 text-[16px] leading-[46px] text-text-primary outline-none placeholder:text-text-muted focus:ring-[1.5px] focus:ring-inset focus:ring-border-hover"
          />
        </div>
      )}
      {ask && !secret && (
        <div className="px-[26px] pb-2">
          <input
            ref={textRef}
            value={text}
            onChange={(event) => { setText(event.target.value); setSelected(-1); }}
            placeholder="Type your answer"
            aria-label="Your answer"
            className="h-[46px] w-full rounded-xl bg-surface-tertiary px-3.5 text-[16px] text-text-primary outline-none placeholder:text-text-muted focus:ring-[1.5px] focus:ring-inset focus:ring-border-hover"
          />
        </div>
      )}
      {secret && (
        <div className="space-y-1 px-[26px] pb-3 text-[13px] text-text-tertiary">
          {/* A failed save swaps in for the destination line, in the same one-line box. */}
          {item.secretError
            ? <div className="h-5 truncate leading-5 text-status-error" role="alert" title={item.secretError}>{item.secretError}</div>
            : <div className="h-5 truncate leading-5">{secretSavesAs(item)}</div>}
          <div>{SECRET_KEPT_OUT}</div>
        </div>
      )}
      {rows.length > 0 && (
        <div className="px-3 pb-3" role="listbox" aria-label={ask ? 'Suggestions' : 'Choices'}>
          {rows.map((row, index) => (
            <button
              key={row.key}
              type="button"
              role="option"
              aria-selected={index === selected}
              // The panel's keys work on the window, not a focused row: the highlight is aria-current.
              aria-current={(choiceRows && index === lit) || undefined}
              data-highlighted={(choiceRows && index === lit) || undefined}
              onClick={() => {
                if (!ask) {
                  setSelected(index);
                  return;
                }
                // A suggestion fills the field; ↵ sends it.
                setText(row.label);
                setSelected(-1);
                textRef.current?.focus();
              }}
              onDoubleClick={() => { if (!ask) send(index); }}
              className={cn(
                'flex h-[50px] w-full items-center gap-3.5 rounded-xl px-3.5 text-left text-[16px]',
                index === selected ? 'bg-surface-tertiary' : 'hover:bg-surface-hover',
                // Highlighted, not picked: a ring, so nothing reads as chosen for the person (D-385).
                choiceRows && index === lit && index !== selected && 'ring-2 ring-inset ring-focus-ring-subtle',
              )}
            >
              <span className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-md border border-border-primary font-mono text-[11px] font-medium text-text-tertiary">{row.key}</span>
              <span className="text-text-primary">{row.label}</span>
              {row.detail && <span className="min-w-0 truncate text-[14px] text-text-muted">{row.detail}</span>}
              {row.recommended && <span className="ml-auto shrink-0 text-[13px] text-text-tertiary">Recommended</span>}
              {/* The return icon keeps its box on every row so selection never shifts the text. */}
              <CornerDownLeft className={cn('h-4 w-4 shrink-0 text-text-tertiary', !row.recommended && 'ml-auto', index !== (choiceRows ? lit : selected) && 'invisible')} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {noteOpen && !ask && (
        <div className="px-[26px] pb-3">
          <input
            ref={noteRef}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={approval ? `Reason for ${item.source.agent}, or a reply on its own` : `Add a note for ${item.source.agent}, or reply on its own`}
            aria-label="Note"
            className="h-[42px] w-full rounded-xl bg-surface-tertiary px-3.5 text-[14.5px] text-text-primary outline-none placeholder:text-text-muted focus:ring-[1.5px] focus:ring-inset focus:ring-border-hover"
          />
        </div>
      )}

      <div className="flex items-center gap-[22px] border-t border-border-secondary px-[26px] py-3.5 text-[13.5px] text-text-tertiary">
        <FooterKey label="Close" cap="Esc" onClick={() => onCommand({ type: 'close-round' })} />
        <FooterKey label="Skip" cap={<ArrowRight className="inline h-3 w-3" />} onClick={() => onCommand({ type: 'skip', id: item.id })} />
        {!ask && <FooterKey label="Note" cap="Tab" onClick={() => setNoteOpen((open) => !open)} />}
        {choiceRows && rows.length > 1 && <span className="inline-flex items-center gap-[7px]" data-testid="notify-round-jk">Move <ShortcutCap>J</ShortcutCap><ShortcutCap>K</ShortcutCap></span>}
        {secret && (
          <button type="button" onClick={() => { setText(''); onCommand(notifyAnswerCommand(item, { approved: false })); }} className="hover:text-text-primary">
            Decline
          </button>
        )}
        <div className="ml-auto flex items-center gap-[22px]">
          <span className="tabular-nums">{position} of {total}</span>
          <button
            type="button"
            disabled={!canSend}
            onClick={() => send()}
            className="inline-flex items-center gap-[7px] font-medium text-text-primary disabled:cursor-default"
          >
            {action}
            {!unpicked && <ShortcutCap><CornerDownLeft className="inline h-3 w-3" /></ShortcutCap>}
          </button>
        </div>
      </div>
    </div>
  );
}

function FooterKey({ label, cap, onClick }: { label: string; cap: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-[7px] hover:text-text-primary">
      {label} <ShortcutCap>{cap}</ShortcutCap>
    </button>
  );
}
