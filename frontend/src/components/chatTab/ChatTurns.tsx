import { memo, useContext, useMemo, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { ChatBlocksContext, type ChatPhoto } from './chatRendering';
import { AlertCircle, Brain, ChevronDown, ChevronRight, Circle, CircleCheck, Eye, LoaderCircle, Pencil, Smartphone, Terminal, Wrench, XCircle, Zap } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import type { ChatRendering } from './chatRendering';
import { markdownBlocks } from './markdownBlocks';
import remarkGfm from 'remark-gfm';
import { describeChatContent } from '../../../../shared/agentChatPresentation';
import type { AgentChatMessage } from '../../../../shared/types/agentChat';
import { isEventsNotice } from '../../../../shared/paneNotice';
import { messageTime, planEntryKeys, stoppedText, turnDisplay, type WorkerNote, type ChatStep, type ChatTurn, type PlanEntry, type StepGroup, type TurnItem } from '../../../../shared/chatTabPresentation';
import { pictureBox, picturesOf, sentParts, type ChatPicture } from '../../../../shared/chatPictures';
import { responseText, userMarkdown } from '../../../../shared/chatTabMarkdown';
import { ReferencedText } from './ReferencedText';
import { ChatCopyButton } from './ChatCopyButton';
import { DeviceCard, type ChatDeviceActions } from './DeviceCard';
import { deviceMarkerOf } from '../../../../shared/deviceMarker';
import type { OpenCommentImages } from '../approvals/CommentFiles';
import { AgentLineView, NewsLine, SentMessageCards } from './AgentMessageCard';
import { useChatLine } from './agentMessagesContext';

export interface ChatTurnActions {
  /** Opens the file's diff in Pane's diff view. A diff never renders in the thread by itself. */
  onViewDiff?: (path: string) => void;
  /** Opens a file a message names, relative to the tab's folder; false when it is not there. Without it file references are not clickable. */
  onOpenFile?: (path: string) => Promise<boolean>;
  /** Opens a Session worker's Pane, at the given tab when one is named. */
  onOpenWorker?: (paneId: string, panelId?: string) => void;
  /** Opens an approval beside the chat, from the line about it; without it the title is plain text. */
  onOpenApproval?: (itemId: string) => void;
  /** Opens the pictures sent with a comment on an approval, at one of them. */
  onOpenCommentImages?: OpenCommentImages;
  /** Opens one of a message's pictures in the viewer, with the others a key away. */
  onOpenPicture?: (pictures: readonly ChatPicture[], at: number) => void;
  /** Device cards at device_open steps; without it, the step is a plain row. */
  device?: ChatDeviceActions;
}

/** A code block keeps its own copy button, for the code alone. */
function CodeBlock({ children, ...props }: React.ComponentProps<'pre'>) {
  const [element, setElement] = useState<HTMLPreElement | null>(null);
  return <div className="chat-code">
    <pre ref={setElement} {...props}>{children}</pre>
    <ChatCopyButton label="Copy code" className="chat-copy chat-code-copy" text={() => element?.innerText.replace(/\n$/, '') ?? ''} />
  </div>;
}

/** A hast node, as react-markdown hands it to a component: only what reading a code block needs. */
interface HastNode { type?: string; tagName?: string; value?: string; properties?: { className?: string[] | string }; children?: HastNode[] }
const hastText = (node: HastNode | undefined): string => node?.type === 'text' ? node.value ?? '' : (node?.children ?? []).map(hastText).join('');
function blockLanguage(node: HastNode | undefined): string | undefined {
  const code = node?.children?.find(child => child.tagName === 'code');
  const className = code?.properties?.className;
  const classes = Array.isArray(className) ? className : className ? [className] : [];
  const language = classes.find(name => name.startsWith('language-'));
  return language?.slice('language-'.length);
}

/** One set of markdown components per set of custom blocks, so a parse cached for them stays valid across mounts. */
const componentsByBlocks = new WeakMap<object, Components>();
const NO_BLOCKS = {};
const SAVED = {};
function markdownComponents({ blocks, saved }: ChatRendering): Components {
  const key = saved ? SAVED : blocks ?? NO_BLOCKS;
  let components = componentsByBlocks.get(key);
  if (!components) {
    components = {
      a: ({ children, href, ...props }: ComponentProps<'a'>) => <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
      pre: ({ node, children, ...props }: ComponentProps<'pre'> & { node?: HastNode }) => {
        const language = blockLanguage(node);
        const render = language ? blocks?.[language] : undefined;
        return render ? <>{render(hastText(node).replace(/\n$/, ''))}</> : <CodeBlock {...props}>{children}</CodeBlock>;
      },
      ...(saved && { img: ({ alt }: ComponentProps<'img'>) => <span>[{alt || 'picture'}]</span> }),
    };
    componentsByBlocks.set(key, components);
  }
  return components;
}

/**
 * Parsed markdown, kept across mounts (T-87 Phase 2): a chat shown again, or a turn
 * scrolled back into the window, reuses the elements instead of parsing again. Keyed by
 * the text, per components set; the least recently used goes first.
 */
const PARSED_LIMIT = 4000;
/** And at most this much source text in all, in UTF-16 units (about 16 MB). */
const PARSED_CHARS = 8 * 1024 * 1024;
let parsedChars = 0;
const parsed = new WeakMap<Components, Map<string, ReactElement>>();
const REMARK_PLUGINS = [remarkGfm];
function parsedMarkdown(text: string, components: Components): ReactElement {
  let cache = parsed.get(components);
  if (!cache) { cache = new Map(); parsed.set(components, cache); }
  const hit = cache.get(text);
  if (hit) {
    cache.delete(text);
    cache.set(text, hit);
    return hit;
  }
  // react-markdown's sync Markdown is a plain function of its options (no hooks): its result is the tree it would render.
  const tree = ReactMarkdown({ children: text, remarkPlugins: REMARK_PLUGINS, components });
  cache.set(text, tree);
  parsedChars += text.length;
  while (cache.size > PARSED_LIMIT || (parsedChars > PARSED_CHARS && cache.size > 1)) {
    const oldest = cache.keys().next().value!;
    cache.delete(oldest);
    parsedChars -= oldest.length;
  }
  return tree;
}

/**
 * `live`: the turn is still writing. Text that mounts while its turn writes parses block by block,
 * so each token re-parses only the block being written; text that mounts finished parses whole,
 * which mounts faster. The choice holds for the text's lifetime, so a turn ending never remounts
 * its blocks and the state inside them (a half-typed form) survives. The block still being
 * written is never cached: each token would add an entry.
 */
export const Markdown = memo(({ text, live }: { text: string; live: boolean }) => {
  const rendering = useContext(ChatBlocksContext);
  const components = markdownComponents(rendering);
  const split = useRef(live || !!rendering.saved).current;
  if (rendering.saved?.has(text)) return <div className="chat-markdown whitespace-pre-wrap">{text}</div>;
  const parts = split ? markdownBlocks(text) : [text];
  return <div className="chat-markdown">{parts.map((block, index) => <MarkdownBlock key={index} text={block} components={components} cache={!live || index < parts.length - 1} />)}</div>;
});
Markdown.displayName = 'Markdown';

/** Both modes return the same tree (react-markdown's output, with no component of its own around it), so a block that becomes cacheable as its turn ends keeps its elements, focus and state. */
const MarkdownBlock = memo(({ text, components, cache }: { text: string; components: Components; cache: boolean }) =>
  cache ? parsedMarkdown(text, components) : ReactMarkdown({ children: text, remarkPlugins: REMARK_PLUGINS, components }));
MarkdownBlock.displayName = 'MarkdownBlock';

/**
 * Folds and step groups the reader opened, by id: a turn that leaves the chat's window
 * (turnWindow.ts) and comes back, or a chat shown again, keeps them open. Bounded; the oldest goes first.
 */
const OPENED_LIMIT = 2000;
const opened = new Set<string>();
/** Shows a fold or step group open from its first render. */
export function keepOpen(id: string): void { opened.add(id); }
function useOpened(id: string): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => opened.has(id));
  return [open, next => {
    opened.delete(id);
    if (next) opened.add(id);
    while (opened.size > OPENED_LIMIT) opened.delete(opened.values().next().value!);
    setOpen(next);
  }];
}

const VERBS = { explore: ['Exploring', 'Explored'], edit: ['Edit', 'Edited'], run: ['Run', 'Ran'], think: ['Thinking', 'Thought'], other: ['Using', 'Used'] } satisfies Record<ChatStep['kind'], [string, string]>;
const ICONS = { explore: Eye, edit: Pencil, run: Terminal, think: Brain, other: Wrench };

function groupState(group: StepGroup, waiting: ReadonlySet<string>): 'waiting' | 'running' | 'failed' | 'done' {
  if (group.steps.some(step => waiting.has(step.id))) return 'waiting';
  if (group.steps.some(step => step.status === 'pending' || step.status === 'in_progress')) return 'running';
  if (group.steps.some(step => step.status === 'failed')) return 'failed';
  return 'done';
}

/** Swapping status icons share one fixed-size box, so the row never shifts. */
function StepIcon({ kind, state }: { kind: ChatStep['kind']; state: ReturnType<typeof groupState> }) {
  const Icon = state === 'waiting' ? AlertCircle : state === 'running' ? LoaderCircle : state === 'failed' ? XCircle : ICONS[kind];
  return <span className="chat-step-icon" data-state={state}><Icon aria-hidden="true" /></span>;
}

function Output({ text, live }: { text: string; live: boolean }) {
  const lines = text.split('\n');
  const shown = live ? lines.slice(-12).join('\n') : text.length > 20_000 ? `${text.slice(0, 20_000)}\n…` : text;
  return <pre className="chat-step-output" aria-live={live ? 'polite' : undefined}>{shown}</pre>;
}

/** device_open's step: "Opened iPhone 17 Pro · iOS 27 · This Mac" and the device's live card. */
function DeviceStepRow({ anchorId, marker, device }: { anchorId: string; marker: NonNullable<ReturnType<typeof deviceMarkerOf>>; device: ChatDeviceActions }) {
  return <div className="chat-step" data-anchor-id={anchorId} data-kind="device" data-state="done">
    <div className="chat-step-line">
      <span className="chat-step-icon" data-state="done"><Smartphone aria-hidden="true" /></span>
      <span className="chat-step-verb">Opened</span>
      <span className="chat-step-label">{[marker.name, marker.os, marker.machine].filter(Boolean).join(' · ')}</span>
    </div>
    <DeviceCard marker={marker} device={device} />
  </div>;
}

/** The device_open steps in a turn's activity, so a live device's card stays in view after the turn folds. */
function deviceMarkers(items: readonly TurnItem[]) {
  return items.flatMap(item => item.type === 'steps' ? item.groups.flatMap(group => group.steps.length === 1 ? [deviceMarkerOf(group.steps[0].output)] : []) : []).filter(marker => marker !== undefined);
}

/** Cards that stay in view under a folded turn: its own device_open steps, and on the latest turn the tabs its agent opened that no step names. */
function pinnedMarkers(items: readonly TurnItem[], openedHere: readonly NonNullable<ReturnType<typeof deviceMarkerOf>>[]) {
  const own = deviceMarkers(items);
  return [...own, ...openedHere.filter(marker => !own.some(step => step.panelId === marker.panelId))];
}

const StepGroupRow = memo(function StepGroupRow({ group, waiting, actions }: { group: StepGroup; waiting: ReadonlySet<string>; actions: ChatTurnActions }) {
  const marker = actions.device && group.steps.length === 1 && group.steps[0].status === 'completed' ? deviceMarkerOf(group.steps[0].output) : undefined;
  if (marker && actions.device) return <DeviceStepRow anchorId={group.id} marker={marker} device={actions.device} />;
  return <StepGroupLine group={group} waiting={waiting} actions={actions} />;
});

function StepGroupLine({ group, waiting, actions }: { group: StepGroup; waiting: ReadonlySet<string>; actions: ChatTurnActions }) {
  const { saved } = useContext(ChatBlocksContext);
  const state = groupState(group, waiting);
  const [open, setOpen] = useOpened(group.id);
  const single = group.steps.length === 1 ? group.steps[0] : undefined;
  const verb = VERBS[group.kind][state === 'running' || state === 'waiting' ? 0 : 1];
  const liveOutput = single?.kind === 'run' && state === 'running' && single.output;
  const expandable = group.kind !== 'edit' && (group.steps.length > 1 || !!single?.output || (group.kind === 'other' && single?.input !== undefined));
  return <div className="chat-step" data-anchor-id={group.id} data-kind={group.kind} data-state={state}>
    <div className="chat-step-line">
      <StepIcon kind={group.kind} state={state} />
      <span className="chat-step-verb">{verb}</span>
      {group.kind === 'run' && single
        ? <code className="chat-step-mono" title={single.command}>{single.command}</code>
        : group.kind === 'edit'
          ? <code className="chat-step-mono" title={group.steps[0].path}>{group.label}</code>
          : <span className="chat-step-label" title={group.label}>{group.label}</span>}
      {group.kind === 'run' && !single && group.detail && <span className="chat-step-detail" title={group.detail}>· {group.detail}</span>}
      {group.kind === 'edit' && (group.added > 0 || group.removed > 0) && <span className="chat-step-counts"><span className="chat-added">+{group.added}</span> <span className="chat-removed">−{group.removed}</span></span>}
      {group.kind === 'edit' && group.steps[0].path && actions.onViewDiff && <button type="button" className="chat-link" onClick={() => actions.onViewDiff!(group.steps[0].path!)}>View diff</button>}
      {state === 'waiting' && <span className="chat-step-detail">· waiting for you</span>}
      {state === 'failed' && <span className="chat-step-detail chat-removed">· failed</span>}
      {group.steps.some(step => step.approvedBy === 'pane') && <span className="chat-step-detail" title="This tab has full access, so Pane allowed this step once for you">· Approved by Pane</span>}
      {expandable && <button type="button" className="chat-step-toggle" aria-expanded={open} aria-label={open ? 'Hide steps' : 'Show steps'} onClick={() => setOpen(!open)}>{open ? <ChevronDown /> : <ChevronRight />}</button>}
    </div>
    {liveOutput && <Output text={liveOutput} live />}
    {open && <div className="chat-step-details">
      {group.steps.length > 1 && <ul>{group.steps.map(step => <li key={step.id}><span className="chat-step-mono">{step.kind === 'run' ? step.command : step.path ?? step.title}</span>{step.status === 'failed' && <span className="chat-removed"> · failed</span>}{saved && step.output && <Output text={step.output} live={false} />}</li>)}</ul>}
      {single?.output && <Output text={single.output} live={false} />}
      {single && !single.output && single.input !== undefined && <pre className="chat-step-output">{JSON.stringify(single.input, null, 2)}</pre>}
    </div>}
  </div>;
}

function TodoList({ entries }: { entries: PlanEntry[] }) {
  const done = entries.filter(entry => entry.status === 'completed').length;
  const keys = planEntryKeys(entries);
  return <section className="chat-todo" aria-label="Agent's to-do list">
    <p className="chat-todo-title">To-do · {done} of {entries.length} done</p>
    <ul>{entries.map((entry, position) => <li key={keys[position]} data-status={entry.status}>
      <span className="chat-step-icon">{entry.status === 'completed' ? <CircleCheck aria-hidden="true" /> : entry.status === 'in_progress' ? <LoaderCircle aria-hidden="true" /> : <Circle aria-hidden="true" />}</span>
      <span>{entry.content}</span>
    </li>)}</ul>
  </section>;
}

const Item = memo(function Item({ item, waiting, actions, live }: { item: TurnItem; waiting: ReadonlySet<string>; actions: ChatTurnActions; live: boolean }) {
  switch (item.type) {
    case 'text': return <div data-pane-part="chat-message" data-anchor-id={item.id}><Markdown text={item.text} live={live} /></div>;
    case 'user': return <SteeredMessage id={item.id} message={item.message} actions={actions} />;
    case 'thought': return <details className="chat-thought"><summary><Brain aria-hidden="true" />Thinking</summary><div className="whitespace-pre-wrap">{item.text}</div></details>;
    case 'image': return <img className="chat-image" alt="Sent by the agent" src={`data:${item.mimeType};base64,${item.data}`} />;
    case 'plan': return <TodoList entries={item.entries} />;
    case 'steps': return <div className="chat-steps">{item.groups.map(group => <StepGroupRow key={group.id} group={group} waiting={waiting} actions={actions} />)}</div>;
    case 'content': {
      const content = describeChatContent(item.content);
      return <details className="chat-thought"><summary>{content.label}</summary>{content.uri && <p className="break-all">{content.uri}</p>}{content.text && <pre>{content.text}</pre>}<pre>{content.details}</pre></details>;
    }
  }
});

const LARGEST_PICTURE = { width: 320, height: 240 };
/** A thumbnail's side and gap when there is room for all; a narrower bubble wraps them into rows (chatTab.css). */
const THUMBNAIL = 120;
const THUMBNAIL_GAP = 6;

/** One picture whole; several as square thumbnails in rows. */
function UserPictures({ pictures, onOpen }: { pictures: readonly ChatPicture[]; onOpen: (picture: ChatPicture) => void }) {
  if (pictures.length === 1) {
    const { width, height } = pictureBox(pictures[0], LARGEST_PICTURE);
    return <button type="button" className="chat-picture" style={{ width, aspectRatio: `${width} / ${height}` }} onClick={() => onOpen(pictures[0])}>
      <img alt="Attached to your message" src={pictures[0].src} />
    </button>;
  }
  return <div className="chat-pictures" style={{ width: pictures.length * (THUMBNAIL + THUMBNAIL_GAP) - THUMBNAIL_GAP, gap: THUMBNAIL_GAP }}>
    {pictures.map((picture, index) => <button key={index} type="button" className="chat-picture" onClick={() => onOpen(picture)}>
      <img alt={`Attached to your message, ${index + 1} of ${pictures.length}`} src={picture.src} />
    </button>)}
  </div>;
}

function UserParts({ message, actions }: { message: AgentChatMessage; actions: ChatTurnActions }) {
  const parts = useMemo(() => sentParts(message), [message]);
  const open = (picture: ChatPicture) => {
    const pictures = picturesOf(parts);
    actions.onOpenPicture?.(pictures, pictures.indexOf(picture));
  };
  return <>{parts.map((part, index) => 'text' in part
    ? <ReferencedText key={index} text={part.text} />
    : <UserPictures key={index} pictures={part.pictures} onOpen={open} />)}</>;
}

const renderAgentText = (text: string) => <Markdown text={text} live={false} />;

const messageText = (message: AgentChatMessage) => message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');

/** Pane and other agents type text only: a message with an attachment is the person's, drawn with its parts (review F-2). */
const textOnly = (message: AgentChatMessage) => message.parts.every(part => part.type === 'text');

/** A message sent into a running turn (Send now): drawn like any other, an agent's as its sender's card (T-105). */
function SteeredMessage({ id, message, actions }: { id: string; message: AgentChatMessage; actions: ChatTurnActions }) {
  const text = messageText(message);
  const line = useChatLine(text);
  const { agent } = useContext(ChatBlocksContext);
  if (isEventsNotice(message)) return <NewsLine anchorId={id} agent={agent} />;
  if (line && textOnly(message)) return <AgentLineView line={line} anchorId={id} text={text} renderText={renderAgentText} onOpenApproval={actions.onOpenApproval} onOpenImages={actions.onOpenCommentImages} />;
  return <div className="chat-user-row"><div className="chat-user" data-pane-part="chat-message" data-anchor-id={id}><UserParts message={message} actions={actions} /></div></div>;
}

function UserMessage({ turn, actions }: { turn: ChatTurn; actions: ChatTurnActions }) {
  const { userMessage, fromTrigger, agent, saved } = useContext(ChatBlocksContext);
  const text = turn.user ? messageText(turn.user) : '';
  // T-105: a message Pane or another agent typed here is drawn with its sender, not as the person's own.
  const chatLine = useChatLine(text);
  const line = saved ? undefined : chatLine;
  if (!turn.user) return null;
  const custom = userMessage?.(text);
  if (custom !== undefined) return <>{custom}</>;
  if (!saved && isEventsNotice(turn.user)) return <NewsLine anchorId={turn.user.id} agent={agent} startedAt={turn.startedAt} />;
  if (line && textOnly(turn.user)) return <AgentLineView line={line} anchorId={turn.user.id} startedAt={turn.startedAt} text={text} renderText={renderAgentText} onOpenApproval={actions.onOpenApproval} onOpenImages={actions.onOpenCommentImages} />;
  return <div className="chat-user-row" title={messageTime(turn.startedAt)?.full}>
    <div className="chat-user" data-pane-part="chat-message" data-anchor-id={turn.user.id}><UserParts message={turn.user} actions={actions} /></div>
    {userMarkdown(turn) && <div className="chat-message-actions"><ChatCopyButton label="Copy message" text={() => userMarkdown(turn)} /></div>}
    <TriggerLine text={fromTrigger?.(text, turn.startedAt)} />
  </div>;
}

/** Under a message a trigger sent: where it came from. */
function TriggerLine({ text }: { text: string | undefined }) {
  if (!text) return null;
  return <p className="chat-trigger-line" data-testid="chat-trigger-line"><Zap aria-hidden />{text}</p>;
}

/** A folded turn keeps its device's card in view while the device is live; a closed one folds away. */
function PinnedDeviceCard({ marker, device }: { marker: NonNullable<ReturnType<typeof deviceMarkerOf>>; device: ChatDeviceActions }) {
  return device.phase(marker.panelId) === 'live' ? <div className="chat-steps"><DeviceStepRow anchorId={`device:${marker.panelId}`} marker={marker} device={device} /></div> : null;
}

/** A worker the latest turn has news of, as one compact line with Open (D-201). */
export function WorkerNoteLine({ note, onOpen }: { note: WorkerNote; onOpen?: (paneId: string) => void }) {
  return <p className="chat-worker-note" data-state={note.worker.state}>
    <span className="chat-worker-note-text" title={note.text}>{note.text}</span>
    {onOpen && note.worker.state !== 'missing' && <> · <button type="button" className="chat-link" onClick={() => onOpen(note.worker.paneId)} aria-label={`Open ${note.worker.name}`}>Open</button></>}
  </p>;
}

/**
 * One turn (D-192): the agent's text, with its activity folded into one row. While
 * the turn runs the row says what it's doing now; afterwards, how long it worked.
 */
export const ChatTurnView = memo(function ChatTurnView({ turn, waiting, actions, latest = false, photo, author }: {
  turn: ChatTurn; waiting: ReadonlySet<string>; actions: ChatTurnActions; latest?: boolean;
  /** The agent's photo (T-63 round 5); without it, replies and dividers carry none. */
  photo?: ChatPhoto;
  /** The profile that wrote this reply; none: no photo beside it. */
  author?: string;
}) {
  if (turn.divider) return <ProfileDivider text={turn.divider.text} at={turn.divider.at} mark={photo && turn.divider.profile ? photo.avatar(turn.divider.profile, 16) : undefined} />;
  return <ChatTurnBody turn={turn} waiting={waiting} actions={actions} latest={latest} mark={photo && author ? photo.avatar(author, 28) : undefined} />;
});

/** Where the Session's profile changed (T-63): "Switched to Greenfield planner · conversation kept", with the new profile's photo. */
function ProfileDivider({ text, at, mark }: { text: string; at: string; mark?: ReactNode }) {
  const time = messageTime(at);
  return <p className="chat-divider" role="separator" data-testid="chat-profile-divider" title={time?.full}><span className="chat-divider-text">{mark}{text}</span></p>;
}

function ChatTurnBody({ turn, waiting, actions, latest, mark }: { turn: ChatTurn; waiting: ReadonlySet<string>; actions: ChatTurnActions; latest: boolean; mark?: ReactNode }) {
  const [open, setOpen] = useOpened(`fold:${turn.id}`);
  // D-202, T-138: each finished turn shows when it finished on hover; the latest one keeps it in view.
  const { before, after, activity, fold: row, ended } = turnDisplay(turn, { latest, waiting });
  // The icon box stays after the turn ends, so the label never shifts.
  const icon = <span className="chat-step-icon" data-state={row?.waiting ? 'waiting' : turn.running ? 'running' : 'done'}>
    {row?.waiting ? <AlertCircle aria-hidden="true" /> : turn.running ? <LoaderCircle aria-hidden="true" /> : null}
  </span>;
  const fold = row && <div key="fold" className="chat-fold-row" data-running={turn.running}>
    {activity.length > 0
      ? <button type="button" className="chat-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        {icon}
        <span className="chat-fold-label" title={ended?.full ?? row.label}>{row.label}</span>
        {open ? <ChevronDown className="chat-fold-chevron" /> : <ChevronRight className="chat-fold-chevron" />}
      </button>
      : <p className="chat-fold">{icon}<span className="chat-fold-label">{row.label}</span></p>}
    {open && <div className="chat-fold-body">{activity.map(item => <Item key={item.id} item={item} waiting={waiting} actions={actions} live={turn.running} />)}</div>}
  </div>;
  return <div className="chat-turn" data-anchor-id={turn.id} data-running={turn.running}>
    <UserMessage turn={turn} actions={actions} />
    {/* Beside the reply's first line, left of the column; shown only when the chat is wide enough (chatTab.css). */}
    {mark && (before.length > 0 || fold || after.length > 0) && <div className="chat-reply-photo" data-testid="chat-reply-photo"><span className="chat-reply-photo-mark">{mark}</span></div>}
    <div className="contents" title={ended?.full}>{before.map(item => <Item key={item.id} item={item} waiting={waiting} actions={actions} live={turn.running} />)}</div>
    {fold}
    {!open && actions.device && pinnedMarkers(activity, latest ? actions.device.openedHere : []).map(marker => <PinnedDeviceCard key={marker.panelId} marker={marker} device={actions.device!} />)}
    <div className="contents" title={ended?.full}>{after.map(item => <Item key={item.id} item={item} waiting={waiting} actions={actions} live={turn.running} />)}</div>
    {!turn.running && (responseText(turn) || (ended && !(latest && activity.length))) && <div className="chat-message-actions chat-response-actions">
      {responseText(turn) && <ChatCopyButton label="Copy response" text={() => responseText(turn)} />}
      {/* T-138: every finished agent turn shows its time at the row's end on hover; the latest
          turn keeps it in view (D-202), here or in its fold row ("Worked for 27s · 2:04 PM"). */}
      {ended && !(latest && activity.length) && <span className="chat-turn-time" data-pinned={latest} title={ended.full}>{ended.short}</span>}
    </div>}
    {/* After the reply's own Copy and time, which belong to its text: under the messages they read as a second timestamp for them. */}
    <SentMessageCards turnId={turn.id} renderText={renderAgentText} />
    {stoppedText(turn) && <p className="chat-turn-stopped">{stoppedText(turn)}</p>}
  </div>;
}
