import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, CornerDownLeft, X } from 'lucide-react';
import { notifyAnswerCommand, type NotifyCommand, type NotifyItem, type NotifySnapshot } from '../../../../shared/types/notify';
import { needsText, optionBox } from '../../../../shared/approvalReply';
import { setBoxText } from '../../stores/approvalDrafts';
import { ReplyBox } from '../approvals/ReplyBox';
import { useApprovalReply } from '../approvals/useApprovalReply';
import { cn } from '../../utils/cn';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { askedBy, leaseSummary, NOTIFY_KIND_DOT, NOTIFY_KIND_LABEL, relativeAge, SECRET_KEPT_OUT, secretSavesAs } from './notifyFormat';
import { choiceStep, highlightOf, stepHighlight } from '../approvals/choiceCursor';
import { enterHeld, holdEnterUntilReleased } from '../approvals/heldEnter';
import { LeaseRows, ShortcutCap, UnreachableNotice } from './NotifyCard';
import { useNow } from './useNow';
import { QuestionPicks } from './QuestionPicks';
import { SecretValueInput } from '../ui/SecretValueInput';
import { ClampedText } from './ClampedText';

interface NotifyRoundProps {
  snapshot: NotifySnapshot;
  /** The question the round was opened on; it starts there when it is still queued. */
  startId?: string;
  /** Runs a command; false when it was refused, so what the person typed is kept. */
  onCommand: (command: NotifyCommand) => void | Promise<boolean>;
}

/**
 * Answer all: a centered, keyboard-first panel that walks the queue. Number keys
 * or arrows choose, ↵ picks then sends, → skips, Tab opens a note and Esc closes.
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
        return onCommand(command);
      }}
    />
  );
}

interface RoundPanelProps {
  item: NotifyItem;
  position: number;
  total: number;
  /** Runs a command; false when it was refused, so what the person typed is kept. */
  onCommand: (command: NotifyCommand) => void | Promise<boolean>;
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
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

function RoundPanel({ item, position, total, onCommand }: RoundPanelProps) {
  const now = useNow();
  const rows = rowsFor(item);
  const approval = item.ui === 'approve';
  const secret = item.ui === 'secret';
  const lease = item.lease !== undefined;
  // A secret takes typed text like a free-text question, but masked and without suggestions or a note.
  const ask = item.ui === 'ask' || secret;
  // Nothing starts chosen, recommended or not (D-385): Enter sends only what the person picked or typed.
  // The picks and words are the card's draft, the same one its card in Pane shows.
  const reply = useApprovalReply(item);
  const labels = ask ? [] : approval ? ['Approve', 'Deny'] : rows.map((row) => row.label);
  const picked = reply.picks[0];
  const selected = ask ? rows.findIndex((row) => row.label === reply.text) : picked ? labels.indexOf(picked) : -1;
  // An options card's highlight (T-113): where J/K left it, else the pick, else the recommended
  // choice, else the first. J/K move it and stop at the ends, but never pick (D-385): a pick is
  // only the person's own click, number or arrow.
  const choiceRows = !ask && !approval;
  const several = Boolean(item.questions?.length);
  const [cursor, setCursor] = useState<number | null>(null);
  const box = needsText(item, 0, picked) ? optionBox(item, 0, picked) : 'reply';
  const [noteOpen, setNoteOpen] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const focusField = () => { requestAnimationFrame(() => fieldRef.current?.focus()); };
  const setSelected = (index: number) => {
    if (ask) {
      // A suggestion fills the field; ↵ sends it.
      setBoxText(reply.card, 'reply', rows[index]?.label ?? '');
      return;
    }
    const label = labels[index] ?? '';
    reply.pick(0, label);
    setCursor(null);
    if (needsText(item, 0, label)) focusField();
  };
  const lit = choiceRows ? cursor ?? highlightOf(selected, rows) : selected;
  // The secret typed on a secret card; it is never kept.
  const [text, setText] = useState('');
  const secretRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (ask) (fieldRef.current ?? secretRef.current)?.focus(); }, [ask]);
  useEffect(() => { if (noteOpen) fieldRef.current?.focus(); }, [noteOpen]);

  /** Every button and key sends through here: only what is picked and typed, once a dictation's words are in. */
  const send = () => {
    if (secret) {
      // Sent as typed, and dropped from state at once.
      if (text) void onCommand(notifyAnswerCommand(item, { text }));
      setText('');
      return;
    }
    // A lease answer is the bare approval main intercepts.
    if (item.lease) {
      if (selected >= 0) void onCommand(notifyAnswerCommand(item, { approved: selected === 0 }));
      return;
    }
    if (reply.finishDictation()) return;
    const { answer, sent } = reply.read();
    if (!answer) {
      if (box !== 'reply') focusField();
      return;
    }
    // A refused answer keeps the words; only what was sent is cleared.
    void Promise.resolve(onCommand(notifyAnswerCommand(item, answer))).then((accepted) => { if (accepted !== false) reply.clear(sent); });
  };
  /** A plain Enter outside a text field: the first picks the highlighted choice, and one on the picked choice, or with only words typed and J/K untouched, sends (D-13). */
  const enter = () => {
    if (choiceRows && lit >= 0 && lit !== selected && !(cursor === null && reply.canSend)) setSelected(lit);
    else send();
  };

  // Read the latest state from the key handler without re-binding it each render.
  const sendRef = useRef(send);
  const enterRef = useRef(enter);
  const pickRecommendedRef = useRef(reply.pickRecommended);
  const stateRef = useRef({ selected, lit, box, setSelected, setCursor });
  useLayoutEffect(() => {
    sendRef.current = send;
    enterRef.current = enter;
    pickRecommendedRef.current = reply.pickRecommended;
    stateRef.current = { selected, lit, box, setSelected, setCursor };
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
        // ⇧↩ is a new line in a box, and on the choices picks the recommended one, as in the column. It never sends.
        const recommends = event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (recommends && typing) return;
        event.preventDefault();
        // A held Enter that answered the last card never answers this one (review F-1).
        if (event.repeat || enterHeld()) return;
        holdEnterUntilReleased();
        if (recommends) {
          pickRecommendedRef.current();
          stateRef.current.setCursor(null);
          return;
        }
        const plain = !typing && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
        if (plain) enterRef.current();
        else sendRef.current();
        return;
      }
      // A picked option that needs words keeps its box open, so Tab moves on from it as usual.
      if (event.key === 'Tab' && !ask && !lease && stateRef.current.box === 'reply') {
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
  }, [approval, ask, choiceRows, item.id, lease, onCommand, rows.length]);

  const canSend = !item.unreachable && (secret ? text.trim().length > 0 : lease ? selected >= 0 : reply.canSend);
  const action = canSend ? (secret ? 'Save securely' : `Send to ${item.source.agent}`)
    : ask ? 'Type your answer' : box !== 'reply' ? 'Say what to change' : approval ? 'Press Y or N' : several ? 'Choose in Pane' : 'Pick a choice';
  const replyBox = (label: string, placeholder: string) => (
    <div className="px-[26px] pb-3">
      <ReplyBox key={box} card={reply.card} box={box} label={label} placeholder={box === 'reply' ? placeholder : 'What should change?'} boxRef={fieldRef}
        onSend={send} canSend={canSend} enterSends testId="notify-round-reply" />
    </div>
  );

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
        {secret ? 'The secret' : ask ? 'Your answer' : several ? 'Its questions' : 'Choose one'}
      </div>
      <QuestionPicks item={item} reply={reply} className="px-[26px] pb-3.5" />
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
      {ask && !secret && replyBox('Your answer', 'Type your answer')}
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
                setSelected(index);
                if (ask) fieldRef.current?.focus();
              }}
              className={cn(
                'flex h-[50px] w-full items-center gap-3.5 rounded-xl px-3.5 text-left text-[16px]',
                index === selected ? 'bg-surface-tertiary' : 'hover:bg-surface-hover',
                // Highlighted, not picked: a ring, so nothing reads as chosen for the person (D-385).
                choiceRows && index === lit && index !== selected && 'ring-2 ring-inset ring-focus-ring-subtle',
              )}
            >
              <span className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-md border border-border-primary font-mono text-[11px] font-medium text-text-tertiary">{row.key}</span>
              <span className="text-text-primary">{needsText(item, 0, row.label) ? `${row.label}…` : row.label}</span>
              {row.detail && <span className="min-w-0 truncate text-[14px] text-text-muted">{row.detail}</span>}
              {row.recommended && <span className="ml-auto shrink-0 text-[13px] text-text-tertiary">Recommended{reply.recommended && 'picks' in reply.recommended ? ` · ${formatKeyDisplay('shift+Enter')} picks` : ''}</span>}
              {/* The return icon keeps its box on every row so selection never shifts the text. */}
              <CornerDownLeft className={cn('h-4 w-4 shrink-0 text-text-tertiary', !row.recommended && 'ml-auto', index !== (choiceRows ? lit : selected) && 'invisible')} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {!ask && !lease && (noteOpen || box !== 'reply') && replyBox('Note', approval ? `Reason for ${item.source.agent}, or a reply on its own` : `Add a note for ${item.source.agent}, or reply on its own`)}

      <div className="flex items-center gap-[22px] border-t border-border-secondary px-[26px] py-3.5 text-[13.5px] text-text-tertiary">
        <FooterKey label="Close" cap="Esc" onClick={() => onCommand({ type: 'close-round' })} />
        <FooterKey label="Skip" cap={<ArrowRight className="inline h-3 w-3" />} onClick={() => onCommand({ type: 'skip', id: item.id })} />
        {!ask && !lease && box === 'reply' && <FooterKey label="Note" cap="Tab" onClick={() => setNoteOpen((open) => !open)} />}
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
            onClick={send}
            className="inline-flex items-center gap-[7px] font-medium text-text-primary disabled:cursor-default"
          >
            {action}
            {canSend && <ShortcutCap><CornerDownLeft className="inline h-3 w-3" /></ShortcutCap>}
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
