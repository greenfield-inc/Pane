import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { chatTurns, type ChatTurn } from '../../../../shared/chatTabPresentation';
import type { AgentChatMessage } from '../../../../shared/types/agentChat';
import type { SavedConversation, SavedMatch, SavedMessage } from '../../../../shared/types/paneCloud';
import { ChatBlocksContext } from '../chatTab/chatRendering';
import { textsToLeavePlain } from '../chatTab/formatLimit';
import { ChatTurnView, keepOpen, type ChatTurnActions } from '../chatTab/ChatTurns';
import { LoadingStatus } from '../ui/Skeleton';
import { endsSession, More, ProblemNote, readSaved, type SavedProblem } from './savedReads';
import '../agentChat/agentChat.css';
import '../chatTab/chatTab.css';

/** Messages in one piece, and how many come before the one a search found. */
const PIECE = 100;
const BEFORE_MATCH = 20;
const HIGHLIGHT = 'pane-saved-match';
const NOTHING_WAITS: ReadonlySet<string> = new Set();
/** Nothing in it opens anything here: its files and agents are on someone else's computer. */
const NO_ACTIONS: ChatTurnActions = {};

interface Piece { messages: AgentChatMessage[]; plain: ReadonlySet<string> }
interface Loaded extends Piece { start: number; end: number }

interface SavedConversationViewProps {
  organization: string;
  session: string;
  conversation: SavedConversation;
  match?: Extract<SavedMatch, { kind: 'message' }>;
  onProblem: (problem: SavedProblem) => void;
}

/** Someone's saved conversation in the chat's own look, loaded piece by piece in both directions. */
export function SavedConversationView({ organization, session, conversation, match, onProblem }: SavedConversationViewProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<{ why: SavedProblem; retry: () => void } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  /** How far the reader was from the end when earlier messages were asked for; they push everything down by their height. */
  const fromEnd = useRef<number | null>(null);
  const idOf = useCallback((number: number) => `saved:${organization}/${session}/${conversation.id}/${number}`, [organization, session, conversation.id]);

  /** Messages `from` up to `to`; the service may answer with fewer than asked when they are long. */
  const read = useCallback(async (from: number, to: number, place: (piece: Piece, end: number) => void) => {
    setProblem(null);
    const messages: SavedMessage[] = [];
    let next = from;
    while (next < to) {
      const answer = await readSaved(window.electronAPI?.paneCloud?.messages({ organization, session, conversation: conversation.id, from: next, limit: to - next }));
      if (!live.current) return;
      if ('problem' in answer) {
        if (endsSession(answer.problem)) onProblem(answer.problem);
        else setProblem({ why: answer.problem, retry: () => void read(from, to, place) });
        return;
      }
      messages.push(...answer.data.messages);
      next = answer.data.next;
    }
    place({ messages: messages.map(message => chatMessage(message, idOf(message.number))), plain: textsToLeavePlain(messages) }, next);
  }, [organization, session, conversation.id, idOf, onProblem]);

  const { first, next: last } = conversation;
  const from = match ? Math.max(first, match.number - BEFORE_MATCH) : first;
  useEffect(() => {
    live.current = true;
    void read(from, Math.min(last, from + PIECE), (piece, end) => setLoaded({ ...piece, start: from, end }));
    return () => { live.current = false; };
  }, [read, from, last]);
  const earlier = (current: Loaded) => {
    const start = Math.max(first, current.start - PIECE);
    void read(start, current.start, piece => {
      const box = viewport.current;
      fromEnd.current = box && box.scrollHeight - box.scrollTop;
      setLoaded(now => now && { ...now, messages: [...piece.messages, ...now.messages], plain: new Set([...now.plain, ...piece.plain]), start });
    });
  };
  const later = (current: Loaded) => void read(current.end, Math.min(last, current.end + PIECE), (piece, end) => {
    setLoaded(now => now && { ...now, messages: [...now.messages, ...piece.messages], plain: new Set([...now.plain, ...piece.plain]), end });
  });

  const found = match && idOf(match.number);
  const turns = useMemo(() => {
    const all = chatTurns(loaded?.messages ?? [], { running: false });
    const step = found && stepAt(all, found);
    if (step) { keepOpen(`fold:${step.turn}`); keepOpen(step.group); }
    return { all, step };
  }, [loaded, found]);

  const rendering = useMemo(() => ({ saved: loaded?.plain }), [loaded?.plain]);
  const shown = useRef(false);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || !loaded) return;
    if (fromEnd.current !== null) { box.scrollTop = box.scrollHeight - fromEnd.current; fromEnd.current = null; }
    if (!match || !found) return;
    const place = turns.step
      ? box.querySelectorAll(`[data-anchor-id="${CSS.escape(turns.step.group)}"] .chat-step-details li`)[turns.step.at] ?? box.querySelector(`[data-anchor-id="${CSS.escape(turns.step.group)}"]`)
      : box.querySelector(`[data-anchor-id="${CSS.escape(found)}"], [data-anchor-id="${CSS.escape(found)}:0"]`);
    const ranges = place ? matchRanges(place, match) : [];
    CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
    if (shown.current) return;
    shown.current = true;
    (ranges[0]?.startContainer.parentElement ?? place)?.scrollIntoView({ block: 'center' });
  }, [loaded, turns, match, found]);
  useEffect(() => () => { CSS.highlights.delete(HIGHLIGHT); }, []);

  const trouble = problem && <ProblemNote problem={problem.why} organization={organization} onRetry={problem.retry} />;
  if (!loaded) return trouble ?? <LoadingStatus label="Loading the conversation" />;
  return (
    <div className="agent-chat chat-tab flex min-h-0 flex-1 flex-col" data-link-pane="">
      <div ref={viewport} role="region" aria-label="Saved conversation" tabIndex={0} className="chat-viewport outline-none">
        <div className="chat-column">
          {trouble}
          {loaded.start > first ? !problem && <More key={loaded.start} within={viewport} onNear={() => earlier(loaded)} />
            : first > 0 && <p className="chat-divider"><span className="chat-divider-text">Earlier messages weren’t saved</span></p>}
          {turns.all.length === 0 && <p className="text-center text-[13px] text-text-tertiary">Nothing was said here.</p>}
          <ChatBlocksContext.Provider value={rendering}>
            <div className="chat-turns">
              {turns.all.map((turn, index) => (
                <div key={turn.id} className="chat-turn-row" data-gap={index > 0 ? '' : undefined}>
                  <ChatTurnView turn={turn} waiting={NOTHING_WAITS} actions={NO_ACTIONS} />
                </div>
              ))}
            </div>
          </ChatBlocksContext.Provider>
          {loaded.end < last && !problem && <More key={loaded.end} within={viewport} onNear={() => later(loaded)} />}
        </div>
      </div>
    </div>
  );
}

/** A step's line; a longer text has its own box under it. */
const TITLE = 80;

/** A saved message as the chat draws one. A tool's is only text, so it is a step with that text as its output. */
function chatMessage({ role, text }: SavedMessage, id: string): AgentChatMessage {
  if (role !== 'tool') return { id, role, parts: [{ type: 'text', text }] };
  const line = text.trim().split('\n', 1)[0];
  const title = line.length > TITLE ? `${line.slice(0, TITLE)}…` : line;
  return { id, role: 'assistant', parts: [{ type: 'tool', id, title, status: 'completed', ...(title !== text.trim() && { output: text }) }] };
}

/** Where a tool's message is drawn: in a turn's fold, in a group of steps. */
function stepAt(turns: readonly ChatTurn[], id: string): { turn: string; group: string; at: number } | undefined {
  for (const turn of turns) for (const item of turn.items) {
    if (item.type !== 'steps') continue;
    for (const group of item.groups) {
      const at = group.steps.findIndex(step => step.id === id);
      if (at >= 0) return { turn: turn.id, group: group.id, at };
    }
  }
  return undefined;
}

/** More marks than anyone looks at only slow the page. */
const MOST_MARKS = 1000;

/** The found words inside `place`, the found phrase first. Matched in the text itself: lower-casing it can change its length. */
function matchRanges(place: Element, { snippet, marks }: Pick<SavedMatch, 'snippet' | 'marks'>): Range[] {
  const words = new Set(marks.map(([from, to]) => snippet.slice(from, to)).filter(Boolean));
  if (words.size === 0) return [];
  const phrase = snippet.slice(marks[0][0], marks[marks.length - 1][1]);
  const ranges: Range[] = [];
  const find = (wanted: string[]) => {
    const pattern = new RegExp(wanted.map(text => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('|'), 'giu');
    const nodes = document.createTreeWalker(place, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      for (const found of (nodes.currentNode.textContent ?? '').matchAll(pattern)) {
        if (ranges.length === MOST_MARKS) return;
        const range = document.createRange();
        range.setStart(nodes.currentNode, found.index);
        range.setEnd(nodes.currentNode, found.index + found[0].length);
        ranges.push(range);
      }
    }
  };
  if (phrase) find([phrase]);
  find([...words]);
  return ranges;
}
