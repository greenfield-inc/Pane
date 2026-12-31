import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, CornerDownLeft, X } from 'lucide-react';
import { approvalTime } from '../../../../shared/approvalOrder';
import { askingAgent } from '../../../../shared/approvalTalk';
import { notifyAnswerCommand, type NotifyCommand, type NotifyItem, type NotifySnapshot } from '../../../../shared/types/notify';
import { setBoxText } from '../../stores/approvalDrafts';
import { ReplyBox } from '../approvals/ReplyBox';
import { useApprovalReply } from '../approvals/useApprovalReply';
import { cn } from '../../utils/cn';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { askedBy, leaseSummary, NOTIFY_KIND_DOT, NOTIFY_KIND_LABEL, relativeAge, SECRET_KEPT_OUT, secretSavesAs } from './notifyFormat';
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
        if (command.type === 'answer' || command.type === 'comment' || command.type === 'skip') setPinnedId(undefined);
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
  const several = Boolean(item.questions?.length);
  // Pane asks about a profile update itself, so no agent would read a note.
  const takesNote = !ask && !lease && !item.profileUpdate;
  const [noteOpen, setNoteOpen] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const setSelected = (index: number) => {
    if (ask) {
      // A suggestion fills the field; ↵ sends it.
      setBoxText(reply.card, 'reply', rows[index]?.label ?? '');
      return;
    }
    const label = labels[index] ?? '';
    reply.pick(0, label);
  };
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
    const { command, sent } = reply.read();
    if (!command) return;
    // A refused answer keeps the words; only what was sent is cleared.
    void Promise.resolve(onCommand(command)).then((accepted) => { if (accepted !== false) reply.clearAfter(command, sent); });
  };
  // Read the latest state from the key handler without re-binding it each render.
  const sendRef = useRef(send);
  const stateRef = useRef({ selected, setSelected });
  useLayoutEffect(() => {
    sendRef.current = send;
    stateRef.current = { selected, setSelected };
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const typing = isTextInput(event.target);
      if (event.key === 'Escape') {
        event.preventDefault();
        onCommand({ type: 'close-round' });
        return;
      }
      // ⌘↩ (Ctrl+↩) sends from anywhere in the round; the reply box and the secret field also send on Enter themselves.
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        if (!event.repeat) sendRef.current();
        return;
      }
      if (event.key === 'Tab' && takesNote) {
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
  }, [approval, ask, item.id, lease, onCommand, rows.length, takesNote]);

  const canSend = !item.unreachable && (secret ? text.trim().length > 0 : lease ? selected >= 0 : reply.canSend);
  const action = canSend ? (secret ? 'Save securely' : `Send to ${askingAgent(item)}`)
    : ask ? 'Type your answer' : approval ? 'Press Y or N' : several ? 'Choose in Pane' : 'Pick a choice';
  const replyBox = (label: string, placeholder: string) => (
    <div className="px-[26px] pb-3">
      <ReplyBox card={reply.card} box="reply" label={label} placeholder={placeholder} boxRef={fieldRef}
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
        <span className="truncate">{askedBy(item)} · {approvalTime(item, at => relativeAge(at, now))}</span>
      </div>
      {item.unreachable && <UnreachableNotice item={item} className="px-[26px] pt-2" />}
      {/* What a profile update can do is read whole before it is accepted. */}
      {item.context && (item.profileUpdate
        ? <div className="mx-[26px] my-1.5 max-h-[360px] overflow-y-auto whitespace-pre-line text-[14.5px] text-text-tertiary">{item.context}</div>
        : <ClampedText text={item.context} className="px-[26px] py-1.5 text-[14.5px] text-text-tertiary" />)}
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
              onClick={() => {
                setSelected(index);
                if (ask) fieldRef.current?.focus();
              }}
              className={cn(
                'flex h-[50px] w-full items-center gap-3.5 rounded-xl px-3.5 text-left text-[16px]',
                index === selected ? 'bg-surface-tertiary' : 'hover:bg-surface-hover',
              )}
            >
              <span className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-md border border-border-primary font-mono text-[11px] font-medium text-text-tertiary">{row.key}</span>
              <span className="text-text-primary">{row.label}</span>
              {row.detail && <span className="min-w-0 truncate text-[14px] text-text-muted">{row.detail}</span>}
              {row.recommended && <span className="ml-auto shrink-0 text-[13px] text-text-tertiary">Recommended</span>}
              {/* The return icon keeps its box on every row so selection never shifts the text. */}
              <CornerDownLeft className={cn('h-4 w-4 shrink-0 text-text-tertiary', !row.recommended && 'ml-auto', index !== selected && 'invisible')} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {takesNote && noteOpen && replyBox('Note', approval ? `Reason for ${askingAgent(item)}, or a reply on its own` : `Add a note for ${askingAgent(item)}, or reply on its own`)}

      <div className="flex items-center gap-[22px] border-t border-border-secondary px-[26px] py-3.5 text-[13.5px] text-text-tertiary">
        <FooterKey label="Close" cap="Esc" onClick={() => onCommand({ type: 'close-round' })} />
        <FooterKey label="Skip" cap={<ArrowRight className="inline h-3 w-3" />} onClick={() => onCommand({ type: 'skip', id: item.id })} />
        {takesNote && <FooterKey label="Note" cap="Tab" onClick={() => setNoteOpen((open) => !open)} />}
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
            {canSend && <ShortcutCap>{formatKeyDisplay('mod+Enter')}</ShortcutCap>}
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
