import { useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Check, Clock, CornerUpLeft, ListChecks, ArrowDownLeft, ArrowUp, ArrowUpRight, Bell, Zap, AlertCircle, ChevronDown, ChevronRight, MessageSquareReply } from 'lucide-react';
import type { AgentMessageRecord } from '../../../../shared/types/agentMessages';
import { messageStatus, ownWorkerExchange, senderInitials, senderOfName, sentGroupOf, sentGroupSummary, sentRuns, threadReplies, threadRoot, type ChatAgentLine, type ChatSender, type MessageStatus } from '../../../../shared/agentMessagePresentation';
import type { ApprovalLineSaid } from '../../../../shared/notifyTabLines';
import { messageTime } from '../../../../shared/chatTabPresentation';
import { newsText } from '../../../../shared/paneNotice';
import { splitAttached } from '../../../../shared/attachedFiles';
import { CommentFiles, type OpenCommentImages } from '../approvals/CommentFiles';
import { ChatCopyButton } from './ChatCopyButton';
import { AgentMessagesContext } from './agentMessagesContext';
import { setAgentMessageGroupOpen, setAgentMessageOpen, useAgentMessageGroupOpen, useAgentMessageOpen } from './agentMessageOpenState';
import { ReferencedText } from './ReferencedText';

/**
 * Agent-sent messages and their replies in a chat (T-105, D-1 "cards, reply inside the card"):
 * a message another agent, Pane's To-dos or (before it was removed) Autopilot typed into this tab is a card with its
 * sender, and its reply sits in the card's lower half, in the receiver's chat and the sender's.
 */

function Avatar({ sender }: { sender: ChatSender }) {
  const Icon = sender.system === 'todos' ? ListChecks : sender.system === 'autopilot' ? Zap : undefined;
  // The avatar slot: initials today, a profile picture later.
  return <span className="chat-agent-avatar" data-system={sender.system} aria-hidden="true">{Icon ? <Icon /> : senderInitials(sender.name)}</span>;
}

function Time({ iso }: { iso?: string }) {
  const time = messageTime(iso);
  return time ? <time className="chat-agent-time" dateTime={iso} title={time.full}>{time.short}</time> : null;
}

/** Swapping status pills share one box shape, so the footer never shifts. */
function StatusPill({ status, compact = false }: { status: MessageStatus; compact?: boolean }) {
  switch (status.state) {
    case 'answered': return <span className="chat-agent-pill" data-state="answered"><Check aria-hidden="true" />Answered</span>;
    case 'waiting': return <span className="chat-agent-pill" data-state="waiting"><Clock aria-hidden="true" />Waiting for reply</span>;
    case 'sending': return <span className="chat-agent-pill" data-state="sending"><Clock aria-hidden="true" />Sending</span>;
    // On a one-line row the reason is in the row's own tooltip, with the rest: one tooltip, not two.
    case 'undelivered': return <span className="chat-agent-pill" data-state="undelivered" title={compact ? undefined : status.reason}><AlertCircle aria-hidden="true" />{compact ? 'Not delivered' : `Not delivered: ${status.reason}`}</span>;
  }
}

/** A status in words, for a one-line row's tooltip: the whole reason, which the row itself shortens. */
function statusText(status: MessageStatus): string {
  switch (status.state) {
    case 'answered': return 'Answered';
    case 'waiting': return 'Waiting for reply';
    case 'sending': return 'Sending';
    case 'undelivered': return `Not delivered: ${status.reason}`;
  }
}

/** A reply's own delivery: Answered once it reached the sender, else why not yet. */
function ReplyPill({ reply }: { reply: AgentMessageRecord }) {
  if (reply.state === 'undelivered') return <StatusPill status={{ state: 'undelivered', reason: reply.undeliveredReason ?? 'it could not be delivered' }} />;
  if (reply.state === 'queued') return <span className="chat-agent-pill" data-state="waiting" title="Pane types it when the sender's tab is at its prompt"><Clock aria-hidden="true" />Reply queued</span>;
  if (reply.state === 'sending') return <StatusPill status={{ state: 'sending' }} />;
  return <StatusPill status={{ state: 'answered', replies: [] }} />;
}

/** One reply in a card's lower half; in a collapsed card, its header row and a short preview (T-139). */
function ReplySection({ reply, renderText, collapsed, onExpand }: { reply: AgentMessageRecord; renderText: (text: string) => ReactNode; collapsed: boolean; onExpand: () => void }) {
  const { panelId } = useContext(AgentMessagesContext);
  const who = reply.sender.panelId !== null && reply.sender.panelId === panelId ? 'This agent' : senderOfName(reply.sender.name).name;
  const time = messageTime(reply.createdAt);
  return <div className="chat-agent-reply" data-testid="agent-message-reply" data-ref={reply.ref}>
    <div className="chat-agent-head">
      <CornerUpLeft className="chat-agent-reply-icon" aria-hidden="true" />
      <span className="chat-agent-name">{who}</span>
      <span className="chat-agent-kind">replied{time ? ` · ${time.short}` : ''}</span>
      <span className="chat-agent-spacer" />
      <ReplyPill reply={reply} />
    </div>
    {collapsed ? <Preview text={reply.text} label={`Show all of reply ${reply.ref}`} onExpand={onExpand} /> : <div className="chat-agent-body">{renderText(reply.text)}</div>}
  </div>;
}

/** A file-pointer message's body (`Read and follow <file>`, T-104) is a path, not markdown: `__x__` in it stays as typed. */
const POINTER = /^Read and follow \S+/u;
const plainBody = (text: string) => <span className="whitespace-pre-wrap"><ReferencedText text={text} /></span>;

/** The first words of a collapsed card's text, on one line. */
const preview = (text: string, length = 240) => text.replace(/\s+/gu, ' ').trim().slice(0, length);

/**
 * A collapsed card's message or reply (T-139): its first words as plain text, clipped to two lines.
 * Clicking it opens the card. It is a click shortcut, not a disclosure of its own: the header's
 * toggle is the one control with `aria-expanded`, and the keyboard way in, so this stays out of
 * the tab order and has a short name rather than the message text.
 */
function Preview({ text, label, onExpand }: { text: string; label: string; onExpand: () => void }) {
  return <button type="button" className="chat-agent-preview-text" data-testid="agent-message-preview" tabIndex={-1} aria-label={label} onClick={onExpand}><span>{preview(text, 600)}</span></button>;
}

/** Failed sends this card's message retried (T-133): one note instead of a card each. */
function Attempts({ attempts }: { attempts: readonly AgentMessageRecord[] }) {
  const title = attempts.map(attempt => `${attempt.ref}: not delivered: ${attempt.undeliveredReason ?? 'it could not be delivered'}`).join('\n');
  const count = attempts.length === 1 ? '1 failed attempt' : `${attempts.length} failed attempts`;
  return <span className="chat-agent-attempts" data-testid="agent-message-attempts" title={title}><AlertCircle aria-hidden="true" />{count} ({attempts.map(attempt => attempt.ref).join(', ')}), sent again</span>;
}

/**
 * The card itself: header, body, then a footer (waiting) or the replies (answered). A message
 * between this Session's orchestrator and its own worker starts collapsed to one line (T-133):
 * the person opens it, and the card remembers. Every other card starts open and collapses as a
 * whole (T-139): its header rows stay (who, M-n, time, each reply's sender and Answered) with a
 * two-line preview of the message and of each reply, so one toggle shrinks the whole exchange.
 */
function Card({ anchorId, messageRef, who, compactWho, compactLabel, meta, body, record, hint, copyText, renderText, outgoing = false }: {
  anchorId: string; messageRef?: string; who: ReactNode; compactWho?: ReactNode;
  /** The one-line row's `compactWho` in words ("Sent to T-104 worker"), for its tooltip. */
  compactLabel?: string;
  meta: ReactNode; body: string; record?: AgentMessageRecord; hint?: ReactNode; copyText: string;
  renderText: (text: string) => ReactNode; outgoing?: boolean;
}) {
  const { byRef, panelId, attempts } = useContext(AgentMessagesContext);
  const status = record ? messageStatus(record, byRef) : undefined;
  const collapsible = record !== undefined && ownWorkerExchange(record, panelId);
  const ref = record?.ref ?? messageRef;
  // Kept per tab and M-n. A card with no M-n (a To-dos line) keeps its choice only while it is
  // shown: its anchor changes when the agent restarts, so storing it would only crowd out M-n choices.
  const [open, setOpen] = useAgentMessageOpen(panelId, ref, !collapsible);
  const toggle = useRef<HTMLButtonElement>(null);
  const line = useRef<HTMLButtonElement>(null);
  // The clicked preview goes away as the card opens, so focus moves to the toggle, which stays.
  const expand = () => { setOpen(true); toggle.current?.focus(); };
  // An own worker's one line and its open card replace each other, so the button just pressed is gone
  // after the render: focus moves to the control that took its place (the card's chevron, or the line),
  // and Tab carries on from there instead of from the top of the page.
  const moved = useRef(false);
  const swap = (next: boolean) => { moved.current = true; setOpen(next); };
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (open ? toggle.current : line.current)?.focus();
  }, [open]);
  const failed = record ? attempts.get(record.ref) : undefined;
  // Without a record (the PWA, the phone) the reply hint still shows: the card hides the line Pane added.
  const footHint = status ? status.state === 'waiting' && hint : hint;
  const card = { className: 'chat-agent-card', tabIndex: -1, 'data-pane-part': 'chat-message', 'data-anchor-id': anchorId, 'data-testid': 'agent-message-card', 'data-ref': record?.ref, 'data-state': status?.state } as const;
  const actions = <div className="chat-message-actions"><ChatCopyButton label="Copy message" text={() => copyText} /></div>;
  if (collapsible && !open) {
    // One quiet line, in the family of the tool rows and "Worked for" (not a card): who and the first
    // words lead, the state and the chevron end it, and the end drops to a second line before anything
    // in it is cut. The time and the full state are in the tooltip; Copy shows on hover, with no row of its own.
    const title = [compactLabel, record.ref, messageTime(record.createdAt)?.full, status && statusText(status)].filter(Boolean).join(' · ');
    return <div className="chat-agent-row" data-outgoing={outgoing}>
      <div {...card} data-collapsed="true">
        <button ref={line} type="button" className="chat-agent-compact" aria-expanded={false} aria-label={`Show message ${record.ref}`} title={title} onClick={() => swap(true)}>
          <span className="chat-agent-compact-lead">
            <span className="chat-agent-who">{compactWho ?? who}</span>
            <span className="chat-agent-preview">{preview(body)}</span>
          </span>
          <span className="chat-agent-compact-end">
            <Ref value={record.ref} />
            {status && <StatusPill status={status} compact />}
            <ChevronRight className="chat-agent-chevron" aria-hidden="true" />
          </span>
        </button>
        <span className="chat-message-actions chat-agent-compact-copy"><ChatCopyButton label="Copy message" text={() => copyText} /></span>
      </div>
    </div>;
  }
  // An own worker's open card collapses back to one line; any other card to its preview.
  const previewed = !collapsible && !open;
  const label = `${open ? 'Collapse' : 'Expand'} message${ref ? ` ${ref}` : ''}`;
  return <div className="chat-agent-row" data-outgoing={outgoing}>
    <div {...card} data-collapsed={previewed ? 'preview' : undefined}>
      <div className="chat-agent-head">{who}<span className="chat-agent-spacer" />
        {/* M-n, time and the chevron wrap together, so the chevron never sits on a line of its own. */}
        <span className="chat-agent-head-end">{meta}
          <button ref={toggle} type="button" className="chat-agent-toggle" aria-expanded={open} aria-label={label} title={label} onClick={() => (collapsible ? swap(!open) : setOpen(!open))}>{open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}</button>
        </span>
      </div>
      {previewed ? <Preview text={body} label={`Show all of message${ref ? ` ${ref}` : ''}`} onExpand={expand} /> : <div className="chat-agent-body">{POINTER.test(body) ? plainBody(body) : renderText(body)}</div>}
      {((status && status.state !== 'answered') || footHint || failed) && <div className="chat-agent-foot">{status && status.state !== 'answered' && <StatusPill status={status} />}{footHint}{failed && <Attempts attempts={failed} />}</div>}
      {status?.state === 'answered' && threadReplies(status.replies, byRef).map(reply => <ReplySection key={reply.ref} reply={reply} renderText={renderText} collapsed={previewed} onExpand={expand} />)}
    </div>
    {actions}
  </div>;
}

function Ref({ value }: { value: string }) {
  return <span className="chat-agent-ref">{value}</span>;
}

/** A message typed into this tab by another agent, Pane's To-dos or Autopilot. */
function IncomingCard({ line, anchorId, startedAt, text, renderText }: { line: Extract<ChatAgentLine, { type: 'message' }>; anchorId: string; startedAt?: string; text: string; renderText: (text: string) => ReactNode }) {
  const { byRef } = useContext(AgentMessagesContext);
  const record = line.ref ? byRef.get(line.ref) : undefined;
  const hint = line.ref && <span className="chat-agent-hint"><CornerUpLeft aria-hidden="true" />reply with <code>runpane reply {line.ref}</code></span>;
  return <Card anchorId={anchorId} messageRef={line.ref} body={line.body} record={record} hint={hint} copyText={text} renderText={renderText} who={<>
    <Avatar sender={line.sender} />
    <span className="chat-agent-name">{line.sender.name}</span>
    {line.sender.kind && <span className="chat-agent-kind">{line.sender.kind}</span>}
  </>} compactLabel={`From ${line.sender.name}`} compactWho={<>
    <span className="chat-step-icon" aria-hidden="true"><ArrowDownLeft /></span>
    <span className="chat-agent-kind">From</span>
    <span className="chat-agent-name">{line.sender.name}</span>
  </>} meta={<>
    {line.ref && <Ref value={line.ref} />}
    <Time iso={record?.createdAt ?? startedAt} />
  </>} />;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const listed = (names: readonly string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * Two or more messages in a row to this Session's own workers, under one header (D-92): how many, to
 * whom, and in words how many were not delivered, still wait or are still being sent, so closing the group hides none.
 * Open, it shows each message's own row, indented, in the order sent. The header is a row of the same
 * family, and stays where it is when pressed, so focus stays on it.
 */
function SentGroup({ firstRef, records, children }: { firstRef: string; records: readonly AgentMessageRecord[]; children: ReactNode }) {
  const { byRef, panelId } = useContext(AgentMessagesContext);
  // The newest M-n this tab has now: a choice made here is the default only for groups that come after it.
  const newest = useMemo(() => Math.max(0, ...[...byRef.values()].map(record => record.number)), [byRef]);
  const refs = useMemo(() => records.map(record => record.ref), [records]);
  const [open, setOpen] = useAgentMessageGroupOpen(panelId, firstRef, refs, newest);
  const { messages, agents, undelivered, waiting, sending, answered } = sentGroupSummary(records, byRef);
  const to = agents.length === 1 ? agents[0] : plural(agents.length, 'agent');
  const states = [undelivered && `${undelivered} not delivered`, waiting && `${waiting} waiting`, sending && `${sending} sending`, answered === messages && 'All answered'].filter(Boolean);
  const title = [`${plural(messages, 'message')} to ${listed(agents)}`, ...states].join(' · ');
  return <div className="chat-agent-group" data-testid="agent-message-group" data-ref={firstRef} data-open={open}>
    <button type="button" className="chat-agent-compact chat-agent-group-head" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>
      <span className="chat-agent-compact-lead">
        <span className="chat-agent-who">
          <span className="chat-step-icon" aria-hidden="true"><ArrowUpRight /></span>
          <span className="chat-agent-count">{plural(messages, 'message')}</span>
          <span className="chat-agent-kind">to</span>
          <span className={agents.length === 1 ? 'chat-agent-name' : 'chat-agent-kind'}>{to}</span>
        </span>
      </span>
      <span className="chat-agent-compact-end">
        {undelivered > 0 && <span className="chat-agent-pill" data-state="undelivered"><AlertCircle aria-hidden="true" />{undelivered} not delivered</span>}
        {waiting > 0 && <span className="chat-agent-pill" data-state="waiting"><Clock aria-hidden="true" />{waiting} waiting</span>}
        {sending > 0 && <span className="chat-agent-pill" data-state="sending"><Clock aria-hidden="true" />{sending} sending</span>}
        {answered === messages && <span className="chat-agent-pill" data-state="answered"><Check aria-hidden="true" />All answered</span>}
        {open ? <ChevronDown className="chat-agent-chevron" aria-hidden="true" /> : <ChevronRight className="chat-agent-chevron" aria-hidden="true" />}
      </span>
    </button>
    {open && <div className="chat-agent-group-body">{children}</div>}
  </div>;
}

/** The messages this tab's agent sent, at the end of the turn that sent them; each one's reply fills in below it. */
export function SentMessageCards({ turnId, renderText }: { turnId: string; renderText: (text: string) => ReactNode }) {
  const { sentByTurn, panelId } = useContext(AgentMessagesContext);
  const sent = sentByTurn.get(turnId);
  if (!sent?.length) return null;
  return <>{sentRuns(sent, panelId).map(run => {
    const cards = run.records.map(record => <SentCard key={record.ref} record={record} renderText={renderText} />);
    return run.group ? <SentGroup key={`group:${run.group}`} firstRef={run.group} records={run.records}>{cards}</SentGroup> : cards;
  })}</>;
}

function SentCard({ record, renderText }: { record: AgentMessageRecord; renderText: (text: string) => ReactNode }) {
  const to = senderOfName(record.receiver.name);
  return <Card outgoing anchorId={`agent-message:${record.ref}`} body={record.text} record={record} copyText={record.text} renderText={renderText} who={<>
      <Avatar sender={senderOfName(record.sender.name)} />
      <span className="chat-agent-kind">Sent to</span>
      <span className="chat-agent-name">{to.name}</span>
    </>} compactLabel={`Sent to ${to.name}`} compactWho={<>
      <span className="chat-step-icon" aria-hidden="true"><ArrowUpRight /></span>
      <span className="chat-agent-kind">Sent to</span>
      <span className="chat-agent-name">{to.name}</span>
    </>} meta={<>
      <Ref value={record.ref} />
      <Time iso={record.createdAt} />
    </>} />;
}

/** A reply arriving here: when its message's card is in this chat the reply shows there, so this is one line that jumps to it. */
function ReplyArrival({ line, anchorId, startedAt, text, renderText }: { line: Extract<ChatAgentLine, { type: 'reply' }>; anchorId: string; startedAt?: string; text: string; renderText: (text: string) => ReactNode }) {
  const { byRef, sentByTurn, shownHere, panelId } = useContext(AgentMessagesContext);
  // The card that holds this reply: the thread's first message, when its card is loaded in this chat.
  const root = threadRoot(line.replyTo, byRef);
  const first = byRef.get(root);
  const cardHere = [...sentByTurn.values()].some(sent => sent.some(record => record.ref === root)) || shownHere.has(root);
  // Only a reply that card's thread really shows becomes a jump; anything else keeps its own text here.
  const shown = cardHere && first !== undefined && threadReplies(first.replies.flatMap(ref => byRef.get(ref) ?? []), byRef).some(reply => reply.ref === line.ref);
  if (shown) {
    const jump = () => {
      const selector = `[data-testid="agent-message-card"][data-ref="${CSS.escape(root)}"]`;
      const scroll = () => {
        const card = document.querySelector<HTMLElement>(selector);
        if (!card) return;
        const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        card.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
        card.focus({ preventScroll: true });
      };
      // A collapsed card (an own worker's one line, T-133, or any card's preview, T-139) opens first, then scrolls once it has its full height.
      // Without a tab id the card's choice is its own local state, which this can't reach: it scrolls to the card still collapsed,
      // where the reply's preview shows.
      const openCard = () => {
        if (panelId && document.querySelector<HTMLElement>(selector)?.dataset.collapsed) {
          setAgentMessageOpen(panelId, root, true);
          requestAnimationFrame(scroll);
        } else scroll();
      };
      // A closed group (D-92) doesn't draw its messages: it opens first, and stays open. Only that group: a jump is not
      // the person saying how new groups should start, so the tab's default and every other group stay as they are.
      const group = panelId && !document.querySelector(selector) ? sentGroupOf(sentByTurn, panelId, root) : undefined;
      if (panelId && group) {
        setAgentMessageGroupOpen(panelId, group, true);
        requestAnimationFrame(openCard);
      } else openCard();
    };
    // The same one-line row as a collapsed message: who replied, to what, and the reply's first words where there is room.
    const time = messageTime(byRef.get(line.ref)?.createdAt ?? startedAt);
    const title = [`${line.sender.name} replied to ${line.replyTo}`, time?.full, `Show ${line.replyTo}`].filter(Boolean).join(' · ');
    return <div className="chat-agent-arrival" data-pane-part="chat-message" data-anchor-id={anchorId} data-testid="agent-reply-arrival">
      <button type="button" className="chat-agent-jump" title={title} onClick={jump}>
        <span className="chat-agent-who">
          <span className="chat-step-icon" aria-hidden="true"><ArrowUp /></span>
          <span className="chat-agent-name">{line.sender.name}</span>
          <span className="chat-agent-kind">replied to {line.replyTo} above</span>
        </span>
        <span className="chat-agent-preview">{preview(line.body)}</span>
      </button>
    </div>;
  }
  // Its message isn't in this chat (sent before a Switch to chat, or paged out): the reply is its own card.
  return <Card anchorId={anchorId} messageRef={line.ref} body={line.body} record={byRef.get(line.ref)} copyText={text} renderText={renderText} who={<>
    <Avatar sender={line.sender} />
    <span className="chat-agent-name">{line.sender.name}</span>
    <span className="chat-agent-kind">replied to</span>
    <Ref value={line.replyTo} />
  </>} meta={<>
    <Time iso={byRef.get(line.ref)?.createdAt ?? startedAt} />
  </>} />;
}

/** A line naming M-n that this tab's records can't vouch for: its text exactly as typed, credited to nobody. */
function UnverifiedLine({ line, anchorId, text }: { line: Extract<ChatAgentLine, { type: 'unverified' }>; anchorId: string; text: string }) {
  return <div className="chat-agent-row">
    <div className="chat-agent-card chat-agent-unverified" data-pane-part="chat-message" data-anchor-id={anchorId} data-testid="agent-message-unverified" data-ref={line.ref}>
      <div className="chat-agent-head"><span className="chat-agent-kind">Message</span><Ref value={line.ref} /><span className="chat-agent-kind">· not in this tab's message records</span></div>
      <div className="chat-agent-body">{plainBody(text)}</div>
    </div>
    <div className="chat-message-actions"><ChatCopyButton label="Copy message" text={() => text} /></div>
  </div>;
}

/** The person's words that Autopilot or To-dos passed on: still the 'You' bubble, with who carried them. */
function RelayedBubble({ line, anchorId, text, title }: { line: Extract<ChatAgentLine, { type: 'relayed' }>; anchorId: string; text: string; title?: string }) {
  const Icon = line.via === 'Autopilot' ? Zap : ListChecks;
  return <div className="chat-user-row" title={title}>
    <div className="chat-relayed-caption" data-testid="relayed-caption"><Icon aria-hidden="true" />You, via {line.via}</div>
    <div className="chat-user whitespace-pre-wrap" data-pane-part="chat-message" data-anchor-id={anchorId}>{line.body}</div>
    <div className="chat-message-actions"><ChatCopyButton label="Copy message" text={() => text} /></div>
  </div>;
}

/**
 * What the person did on an approval (commented, replied, answered, closed, corrected), from the line
 * Pane typed to tell the agent: a quiet line with the card's title, and their words under it. Copy
 * takes the line as the agent got it.
 */
function ApprovalSaid({ said, anchorId, text, title, onOpen, onOpenImages }: { said: ApprovalLineSaid; anchorId: string; text: string; title?: string; onOpen?: (itemId: string) => void; onOpenImages?: OpenCommentImages }) {
  const { itemId } = said;
  const { approvals } = useContext(AgentMessagesContext);
  const { words, files } = splitAttached(said.words);
  return <div className="chat-approval-said" data-pane-part="chat-message" data-anchor-id={anchorId} data-testid="pane-approval-said" title={title}>
    <div className="chat-approval-said-head">
      <span className="chat-step-icon" aria-hidden="true"><MessageSquareReply /></span>
      <span className="chat-approval-said-lead">{said.lead}</span>
      {itemId && onOpen
        ? <button type="button" className="chat-approval-said-title" title={said.title} aria-label={`Open approval: ${said.title}`} onClick={() => onOpen(itemId)}>{said.title}</button>
        : <span className="chat-approval-said-title" title={said.title}>{said.title}</span>}
      <span className="chat-message-actions"><ChatCopyButton label="Copy message" text={() => text} /></span>
    </div>
    {(said.words || said.picked) && <div className="chat-approval-said-body">
      {words && <p className="whitespace-pre-wrap">{words}</p>}
      <CommentFiles item={approvals.find(item => item.id === itemId)} files={files} onOpen={onOpenImages} />
      {said.picked && <p className="chat-approval-said-picked">Picked {said.picked}</p>}
    </div>}
  </div>;
}

/** A line about an approval that its record vouches for, but not in every part: as typed, not the person's bubble (T-133). */
function PaneLine({ anchorId, text, title }: { anchorId: string; text: string; title?: string }) {
  return <div className="chat-pane-line" data-pane-part="chat-message" data-anchor-id={anchorId} data-testid="pane-approval-line" title={title}>
    <span className="chat-pane-line-icon" aria-hidden="true"><MessageSquareReply /></span>
    <span className="chat-pane-line-who">Pane</span>
    <span className="chat-pane-line-text">{text}</span>
    <span className="chat-message-actions"><ChatCopyButton label="Copy message" text={() => text} /></span>
  </div>;
}

/** Pane's notice that events wait, in words for the person: the agent got other text (shared/paneNotice.ts). */
export function NewsLine({ anchorId, agent = 'the agent', startedAt }: { anchorId: string; agent?: string; startedAt?: string }) {
  return <div className="chat-pane-line" data-pane-part="chat-message" data-anchor-id={anchorId} data-testid="pane-news-line" title={messageTime(startedAt)?.full}>
    <span className="chat-pane-line-icon" aria-hidden="true"><Bell /></span>
    <span className="chat-pane-line-text"><span className="chat-pane-line-who">Pane</span> {newsText(agent)}</span>
  </div>;
}

/** A message Pane or another agent typed into this tab, drawn by what it is. */
export function AgentLineView({ line, anchorId, startedAt, text, renderText, onOpenApproval, onOpenImages }: { line: ChatAgentLine; anchorId: string; startedAt?: string; text: string; renderText: (text: string) => ReactNode; onOpenApproval?: (itemId: string) => void; onOpenImages?: OpenCommentImages }) {
  switch (line.type) {
    case 'message': return <IncomingCard line={line} anchorId={anchorId} startedAt={startedAt} text={text} renderText={renderText} />;
    case 'reply': return <ReplyArrival line={line} anchorId={anchorId} startedAt={startedAt} text={text} renderText={renderText} />;
    case 'unverified': return <UnverifiedLine line={line} anchorId={anchorId} text={text} />;
    case 'relayed': return <RelayedBubble line={line} anchorId={anchorId} text={text} title={messageTime(startedAt)?.full} />;
    case 'pane': return line.said
      ? <ApprovalSaid said={line.said} anchorId={anchorId} text={text.trim()} title={messageTime(startedAt)?.full} onOpen={onOpenApproval} onOpenImages={onOpenImages} />
      : <PaneLine anchorId={anchorId} text={text.trim()} title={messageTime(startedAt)?.full} />;
  }
}
