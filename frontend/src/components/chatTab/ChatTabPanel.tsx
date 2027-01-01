import { useReadOnlyHost } from '../../stores/readOnlyHostStore';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import {
  AssistantRuntimeProvider, ComposerPrimitive, ThreadPrimitive, type ThreadMessage,
  useAuiState, useExternalStoreRuntime, useThreadViewport, useThreadViewportStore,
} from '@assistant-ui/react';
import { ArrowDown, ArrowRightToLine, ArrowUp, Eraser, ListPlus, Paperclip, Square } from 'lucide-react';
import type { AgentChatPermission, AgentChatReceipt } from '../../../../shared/types/agentChat';
import type { ChatTabClient, ChatTabSend } from '../../../../shared/types/chatTab';
import { chatTurns, messageTime, steeredMessageId, waitingToolIds, workerNotes, workingAgents, type ChatWorkerLine, type WorkingAgent } from '../../../../shared/chatTabPresentation';
import { rejectOption } from '../../../../shared/chatTabPermissions';
import { chatTabViewer, firstPaintWindow, type ChatTabViewer } from '../../../../shared/chatTabViewer';
import { switchMark } from '../../../../shared/switchMarks';
import { useSessionShow } from '../../contexts/SessionShowContext';
import type { ActiveMachine } from '../../stores/activeMachineStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { ChatProblem } from './ChatProblem';
import { ChatQuestionCard } from './ChatQuestionCard';
import { ChatPermissionCard } from './ChatPermissionCard';
import { editGeneration, messageEdit, type MessageEdit } from '../../../../shared/chatTabEdit';
import { EditMessageDialog } from './EditMessageDialog';
import { ChatTurnView, WorkerNoteLine, type ChatTurnActions } from './ChatTurns';
import { ImageViewer } from '../approvals/imageViewer/ApprovalImageViewer';
import type { ViewerImage } from '../approvals/imageViewer/approvalImages';
import { ChatBlocksContext, type ChatPhoto, type ChatRendering } from './chatRendering';
import { replyAuthors } from './replyAuthors';
import { ChatComposerMenu } from './ChatComposerMenu';
import { ChatReferencesContext, type ChatReferences } from './chatReferences';
import { ComposerHighlight } from './ComposerHighlight';
import { ChatDictationMic, ChatDictationNote, ChatDictationPreview, DictationRecording, dictationPlaceholder, hasDictationWords, usePanelDictation, type PanelDictation } from '../dictation/DictationMic';
import { CLEAR_COMMAND, isClearCommand, isResumeCommand, menuCommands } from '../../../../shared/chatCommands';
import { bulletKey, typeBulletEdit } from './composerBullets';
import { useComposerMenu } from './useComposerMenu';
import { COMPOSER_MENU_TEXT, composerPlaceholder, skillNames } from '../../../../shared/composerMentions';
import { QueuedWordsError, takeOffQueue } from '../../../../shared/chatTabQueue';
import { ChatQueue } from './ChatQueue';
import { ChatSwitchBanner } from './ChatSwitchBanner';
import { ConversationPicker } from './ConversationPicker';
import { ChatModeChip } from './ChatComposerControls';
import { ChatContextRing, ChatStatusBar, type ChatStatusPullRequest } from './ChatStatusBar';
import { sendNowEffect, sendNowKeys } from './chatKeys';
import { arrangeComposerControls } from '../../../../shared/chatComposerControls';
import { ChatAttachmentAdapter, MAX_IMAGE_BYTES, type SaveChatFile } from './chatAttachments';
import { AgentChatActions, AgentChatConfiguration } from '../agentChat/AgentChatConfiguration';
import { AttachmentAlert, ComposerAttachments } from '../agentChat/ComposerAttachments';
import { useAttachmentInput } from '../agentChat/useAttachmentInput';
import { ComposerTooltip } from '../agentChat/ComposerTooltip';
import type { UploadProgress } from '../../../../shared/chunkedUpload';
import { ChatCopyButton } from './ChatCopyButton';
import { attachAgain, clearSentMessage, draftAttachments, keptDrafts, returnSentAttachments, sentMessages, shownComposers } from './chatDrafts';
import type { DraftPlace } from './keptDrafts';
import { useDraftFill, useKeptDraft } from './useKeptDraft';
import { useChatAgents } from '../../stores/chatAgentsStore';
import { chatAgentLabel } from '../../../../shared/chatAgentMenu';
import { conversationMarkdown } from '../../../../shared/chatTabMarkdown';
import { FindBar } from '../find/FindBar';
import { useSurfaceFind } from '../find/surfaceFind';
import { useFindBarOpen } from '../find/findController';
import { leftAway, useTurnWindow } from './turnWindow';
import { takeLaunchDraft, type LaunchDraft } from '../../utils/launchOutline';
import { acceptChatDraft, chatTabShown, declineChatDraft, draftConflicts, draftNoteStays, handOverChatDraft, pendingSendStep, rememberDraftNote, rememberedDraftNote, sendDeadline, type DraftNote } from '../../utils/chatDraftHandover';
import { useWindowLink } from '../../stores/windowLink';
import { Bone, Skeleton, SkeletonSwap, LoadingStatus } from '../ui/Skeleton';
import { AgentMessagesContext, useAgentMessageRecords, useAgentMessagesView } from './agentMessagesContext';
import { routedTexts, sentMessagesByTurn } from '../../../../shared/agentMessagePresentation';
import { approvalsTypedInto } from '../../../../shared/notifyTabLines';
import { selectNotifyItems, useNotifyStore } from '../../stores/notifyStore';
import '../agentChat/agentChat.css';
import './chatTab.css';
import { noteSendConfirmed, useControllerTarget } from '../../controller/controllerTargets';
import { isImeComposing } from '../../utils/ime';
import { reportActionFailure } from '../../stores/errorStore';

const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

/**
 * The message box's one button, the same place and size in every state: Send; Stop while the agent
 * works and there is nothing to send; Queue, what Enter does then, once there is. During a
 * dictation it is on even with an empty box: the words are on their way.
 */
function SendStopQueueButton({ working, steers, dictation, disabled, onSend, onStop }: { working: boolean; steers?: boolean; dictation: PanelDictation; disabled: boolean; onSend: (event: FormEvent | MouseEvent) => void; onStop: () => void }) {
  const empty = useAuiState(state => state.composer.isEmpty);
  const dictating = dictation.phase !== 'idle';
  if (working && empty && !dictating) return <ComposerTooltip content="Stop agent turn">
    <button type="button" aria-label="Stop agent turn" className="chat-send chat-stop" onClick={onStop}><Square className="h-3.5 w-3.5 fill-current" /></button>
  </ComposerTooltip>;
  if (dictation.sending) return <ComposerTooltip content="Sending once your words are ready">
    <button type="submit" aria-label="Sending once your words are ready" aria-busy className="chat-send"><i className="chat-dictation-spinner" aria-hidden /></button>
  </ComposerTooltip>;
  const label = working ? 'Queue message' : 'Send message';
  const title = working ? `Queue message: sends after this turn (Enter). Send now (${sendNowKeys()}): ${sendNowEffect(steers)}` : label;
  const icon = working ? <ListPlus className="h-4 w-4" /> : <ArrowUp className="h-4 w-4" />;
  return <ComposerTooltip content={title}>{dictating
    ? <button type="submit" aria-label={label} disabled={disabled} className="chat-send">{icon}</button>
    : <ComposerPrimitive.Send aria-label={label} className="chat-send" onClick={onSend}>{icon}</ComposerPrimitive.Send>}
  </ComposerTooltip>;
}

/** A window scrolled back from the newest message reads the newest window again first. */
/** `follow` is set to a function that makes the thread follow its live end again (used when sending). */
function ScrollToLatest({ viewer, hasNewer, follow }: { viewer: ChatTabViewer; hasNewer: boolean; follow: RefObject<(() => void) | undefined> }) {
  const isAtBottom = useThreadViewport(state => state.isAtBottom);
  const viewport = useThreadViewportStore();
  // The viewport's own scroll-to-bottom also resets its follow state, which setting scrollTop does not.
  useEffect(() => { follow.current = () => viewport.getState().scrollToBottom({ behavior: 'instant' }); return () => { follow.current = undefined; }; }, [viewport, follow]);
  const jump = async () => {
    if (hasNewer) await viewer.jumpToLatest();
    requestAnimationFrame(() => viewport.getState().scrollToBottom({ behavior: 'instant' }));
  };
  return <button type="button" disabled={isAtBottom && !hasNewer} onClick={() => void jump()} className="chat-latest" aria-label="Scroll to latest message"><ArrowDown className="h-4 w-4" /></button>;
}

/**
 * The dock (cards, input, status row) floats over the conversation, which shows through the
 * gaps around it (T-137). The conversation pads its end by the dock's height so its last line
 * scrolls fully above it, and the input may grow to 40% of the chat's height.
 */
function useDockSize(rootRef: RefObject<HTMLElement | null>, footerRef: RefObject<HTMLElement | null>) {
  const [phone, setPhone] = useState(false);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const footer = footerRef.current;
    if (!root || !footer) return;
    // Reserve the dock before useTurnWindow restores the last line. The first
    // ResizeObserver delivery comes after that scroll position has been chosen.
    root.style.setProperty('--chat-dock-height', `${footer.offsetHeight}px`);
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const dock = entry.target === footer;
        root.style.setProperty(dock ? '--chat-dock-height' : '--chat-height', `${entry.borderBoxSize[0].blockSize}px`);
        // Measure the footer because switching layouts changes the row's own width (D-118).
        if (dock) setPhone(entry.contentRect.width < 480);
      }
    });
    observer.observe(root);
    observer.observe(footer, { box: 'border-box' });
    return () => observer.disconnect();
  }, [rootRef, footerRef]);
  return phone;
}

/**
 * Where the browser doesn't size the input (`GROWING_INPUT`), it fits its height to its text only when it
 * renders or the window resizes, so a draft also renders again when the chat gets narrower or wider (a side
 * panel, a split).
 */
function useDraftRefit(inputRef: RefObject<HTMLTextAreaElement | null>) {
  const [, refit] = useState(0);
  useEffect(() => {
    const input = inputRef.current;
    if (!input || GROWING_INPUT) return;
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      if (input.value) refit(width);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [inputRef]);
}

interface ScrollAnchor {
  /** Rows on screen, nearest the middle first, each with its offset from the viewport's top. */
  rows: Array<{ id: string; offset: number }>;
  /** Following the live end (the bottom of a window with nothing newer): nothing to keep. */
  atBottom: boolean;
}

/**
 * The rows on screen (steps, replies, user messages; whole turns only when nothing
 * finer is there), nearest the middle first. Several are kept because a page added
 * to the start of a turn can merge into the first visible step group and rename it.
 */
function readAnchor(viewport: HTMLElement, hasNewer: boolean): ScrollAnchor {
  const box = viewport.getBoundingClientRect();
  const middle = box.top + box.height / 2;
  const visible = (selector: string) => [...viewport.querySelectorAll<HTMLElement>(selector)].flatMap(element => {
    const rect = element.getBoundingClientRect();
    if (rect.bottom < box.top || rect.top > box.bottom) return [];
    const distance = rect.top <= middle && rect.bottom >= middle ? 0 : Math.min(Math.abs(rect.top - middle), Math.abs(rect.bottom - middle));
    return [{ id: element.dataset.anchorId!, offset: rect.top - box.top, distance }];
  });
  const rows = visible('[data-anchor-id]:not(.chat-turn)');
  const candidates = (rows.length ? rows : visible('.chat-turn[data-anchor-id]')).sort((a, b) => a.distance - b.distance).slice(0, 12);
  return { rows: candidates.map(({ id, offset }) => ({ id, offset })), atBottom: !hasNewer && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 4 };
}

/**
 * Keeps the reader's place while the bounded window pages in or trims messages
 * at either end (the viewport sets overflow-anchor:none, so the browser will not).
 * Whether the reader was at the live end is read before the change: once the
 * window shrinks, the browser has already clamped the scroll position to the bottom.
 */
function useWindowAnchor(viewport: RefObject<HTMLElement | null>, start: number | undefined, length: number, hasNewer: boolean) {
  const anchor = useRef<ScrollAnchor | undefined>(undefined);
  const newer = useRef(hasNewer);
  newer.current = hasNewer;
  const recordRaf = useRef(0);
  const recordImmediate = useCallback(() => {
    if (recordRaf.current) {
      cancelAnimationFrame(recordRaf.current);
      recordRaf.current = 0;
    }
    if (viewport.current) anchor.current = readAnchor(viewport.current, newer.current);
  }, [viewport]);
  const record = useCallback(() => {
    if (recordRaf.current) return;
    recordRaf.current = requestAnimationFrame(() => {
      recordRaf.current = 0;
      if (viewport.current) anchor.current = readAnchor(viewport.current, newer.current);
    });
  }, [viewport]);
  useEffect(() => () => {
    if (recordRaf.current) {
      cancelAnimationFrame(recordRaf.current);
      recordRaf.current = 0;
    }
  }, []);
  const previous = useRef({ start, length });
  /** Hold the restored row while the newly paged turns settle. A gesture releases it. */
  const held = useRef<{ id: string; offset: number; frames: number } | undefined>(undefined);
  const hold = useCallback(() => {
    const element = viewport.current;
    const row = held.current;
    if (!element || !row) return false;
    const target = element.querySelector<HTMLElement>(`[data-anchor-id="${CSS.escape(row.id)}"]`);
    if (!target) return false;
    const drift = target.getBoundingClientRect().top - element.getBoundingClientRect().top - row.offset;
    if (Math.abs(drift) >= 1) element.scrollTop += drift;
    return true;
  }, [viewport]);
  useLayoutEffect(() => {
    const element = viewport.current;
    const moved = previous.current.start !== start || (previous.current.length > length);
    previous.current = { start, length };
    if (element && moved && anchor.current && !anchor.current.atBottom) {
      for (const row of anchor.current.rows) {
        const target = element.querySelector<HTMLElement>(`[data-anchor-id="${CSS.escape(row.id)}"]`);
        if (!target) continue;
        element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - row.offset;
        held.current = { id: row.id, offset: row.offset, frames: 10 };
        break;
      }
      recordImmediate();
    }
    // Not re-read otherwise: right after new content renders, a chat that follows the
    // live end has not scrolled yet, and reading then would mistake it for a reader.
  }, [viewport, start, length, recordImmediate]);
  // Every commit while held, and each frame until the hold ends: put the row back. A gesture ends the hold.
  useLayoutEffect(() => { if (held.current) hold(); });
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    let frame = 0;
    const tick = () => {
      const row = held.current;
      if (!row) return;
      hold();
      row.frames -= 1;
      if (row.frames <= 0) { held.current = undefined; record(); return; }
      frame = requestAnimationFrame(tick);
    };
    const onScroll = () => { if (held.current && !hold()) held.current = undefined; };
    const release = () => { held.current = undefined; };
    // Capture: on the viewport itself it runs before the turn window's own listener, which would otherwise render the wrong turns for the moved position first.
    element.addEventListener('scroll', onScroll, { passive: true, capture: true });
    for (const gesture of ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const) element.addEventListener(gesture, release, { passive: true });
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener('scroll', onScroll, { capture: true });
      for (const gesture of ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const) element.removeEventListener(gesture, release);
    };
  }, [viewport, hold, record, start, length]);
  return { record, recordImmediate };
}

/** Where a fresh conversation started after /clear: "Cleared · 2:04 PM". */
function ClearedDivider({ at }: { at: string }) {
  const time = messageTime(at);
  return <p className="chat-divider" role="separator" title={time?.full}><span>{time ? `Cleared · ${time.short}` : 'Cleared'}</span></p>;
}

export interface ChatTabPanelProps {
  panelId: string;
  client: ChatTabClient;
  connected?: boolean;
  /** The machine the tab's agent runs on, named on an approval for a remote one. */
  machine?: ActiveMachine | null;
  actions?: ChatTurnActions;
  /** Shown in the empty box as given; without it the box names what it can mention. */
  placeholder?: string;
  /** A Session orchestrator's chat, for the empty box's text. */
  session?: boolean;
  /** The Session's workers (the orchestrator's chat). */
  workers?: ChatWorkerLine[];
  /** Copies a dropped, pasted or picked file to the chat's machine (D-139); without it only images attach. */
  saveFile?: SaveChatFile;
  /** Fenced blocks rendered as UI instead of code and person's messages shown another way. */
  rendering?: ChatRendering;
  /**
   * Shown instead of the stopped notice when the tab was stopped on purpose (no action to take).
   * With one set, a stopped tab's own Restart is hidden too: its owner restarts it (the reason still shows).
   */
  stoppedNotice?: ReactNode;
  /** Above the composer, below the conversation. */
  dock?: ReactNode;
  /** A Session's own tab: Reload profile, offered when Agent Farm refused the Session's snapshot (T-110). */
  onReloadProfile?: () => Promise<void>;
  /**
   * Offers /clear (a fresh conversation in this tab).
   */
  clearable?: boolean;
  /** The Pane's pull request, for the status bar. */
  pr?: ChatStatusPullRequest;
  /**
   * The agents working, for the status bar's "N working" (D-276). Defaults to the working tabs
   * of `workers`.
   */
  working?: readonly WorkingAgent[];
  /** The agent's photo beside its replies, or with its name at the top of a narrow chat (T-63 round 5). */
  photo?: ChatPhoto;
  /**
   * Shown read-only from another machine (T-116 PR 6): nothing here acts on the chat. The message
   * box reads `placeholder` and takes no text; with `note` instead, the note replaces it; with
   * `composer`, that box replaces it (PR 7: typing there engages the Session on its machine).
   */
  watchOnly?: { placeholder: string } | { note: ReactNode } | { composer: ReactNode };
  /** Keeps the unsent message on this computer through a restart (the desktop); without it, only while Pane runs. */
  draftPlace?: DraftPlace;
  /** Shown instead of "Earlier messages" when they exist but can't be read from here yet (another machine's chat, D-19). */
  earlierNote?: ReactNode;
}

/** Input that arrives whole: pasted or dropped text opens no menu. */
const PASTE_INPUTS: ReadonlySet<string> = new Set(['insertFromPaste', 'insertFromDrop', 'insertFromYank']);
/**
 * The message box where the browser grows it with its text (`field-sizing` in agentChat.css). Elsewhere
 * assistant-ui's own box measures a hidden copy of the text, which lays the page out on every render.
 */
const GROWING_INPUT = globalThis.CSS?.supports?.('field-sizing', 'content') ? <textarea /> : undefined;

/** A chat tab: one agent conversation over ACP, with no terminal (D-20). */
const NO_ACTIONS: ChatTurnActions = {};
const NO_MESSAGES: ThreadMessage[] = [];
/** How long after the handover an Enter pressed before the chat loaded may still send. */
const LAUNCH_SEND_MS = 5_000;
const NO_RENDERING: ChatRendering = {};

/** Two turns shaped like ChatTurnView: the person's bubble, then the reply's lines. */
function TurnsSkeleton() {
  return <>
    <LoadingStatus label="Loading conversation" />
    <Skeleton className="flex flex-col">
      {['w-56', 'w-40'].map((bubble, turn) => <div key={turn} className="chat-turn">
        <Bone className={`self-end h-10 rounded-2xl ${bubble}`} />
        <div className="flex flex-col gap-2"><Bone className="h-4 w-full" /><Bone className="h-4 w-11/12" /><Bone className="h-4 w-2/3" /></div>
      </div>)}
    </Skeleton>
  </>;
}

/** Sends given up with Edit instead: one that then fails reached nobody. */
const givenUp = new WeakSet<ChatTabSend>();

export default function ChatTabPanel({ panelId, client, connected = true, machine, actions = NO_ACTIONS, placeholder, session, workers, saveFile, rendering = NO_RENDERING, stoppedNotice, dock, onReloadProfile, clearable = true, pr, working: workingOverride, photo, watchOnly, earlierNote, draftPlace }: ChatTabPanelProps) {
  const viewer: ChatTabViewer = useMemo(() => chatTabViewer(client, panelId), [client, panelId]);
  // A Session the sidebar cursor only shows (T-87): its chat reads never start the agent,
  // and it paints the window the Session's one open or peek call returned.
  const show = useSessionShow();
  const primed = show.entry?.chat?.panelId === panelId ? show.entry.chat : undefined;
  useMemo(() => {
    viewer.setStartOnRead(show.startsAgents);
    // Only passed over by the cursor: the newest 30 first, so a key repeat never waits on 200 (D-6); its own read brings the rest.
    if (primed && show.entry) viewer.prime(show.peeking ? firstPaintWindow(primed) : primed, show.entry.readAt);
  }, [viewer, show.startsAgents, show.peeking, show.entry, primed]);
  const catalog = useChatAgents(client);
  const snapshot = useSyncExternalStore(viewer.subscribe, viewer.snapshot, viewer.snapshot);
  const view = snapshot.view;
  const keptDraft = useKeptDraft(viewer, draftPlace);
  const [busy, setBusy] = useState(false);
  /** Paged with Earlier or Newer messages: stay put until the reader scrolls back to the live end, even once the window reaches it. */
  const [paged, setPaged] = useState(() => leftAway(panelId));
  /** "Continue a past conversation", from /resume or the Switch to chat banner's "Pick another" (D-277). */
  const [picking, setPicking] = useState(false);
  const loadConversations = useCallback(() => client.conversations(panelId), [client, panelId]);
  const resumeConversation = useCallback((sessionId: string) => client.resume(panelId, sessionId), [client, panelId]);
  const messages = useMemo(() => snapshot.transcript?.messages ?? [], [snapshot.transcript?.messages]);
  useEffect(() => { switchMark('chat:mount', { panelId }); }, [panelId]);
  useLayoutEffect(() => { switchMark('chat:commit', { panelId, n: messages.length }); }, [panelId, messages.length]);
  const followLiveEnd = useRef<(() => void) | undefined>(undefined);
  /** The sent message's transcript ID: when the host's copy of it renders, the chat follows the live end once more. */
  const followSent = useRef<string | undefined>(undefined);
  useEffect(() => {
    const sent = followSent.current;
    if (!sent || !messages.some(message => message.id === `user:${sent}` || message.id === steeredMessageId(sent))) return;
    followSent.current = undefined;
    followLiveEnd.current?.();
  }, [messages]);
  const viewportRef = useRef<HTMLDivElement>(null);
  // ⌘F searches the whole loaded conversation and the cards docked under it (approvals, questions).
  const findRootRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const phone = useDockSize(findRootRef, footerRef);
  useSurfaceFind(panelId, findRootRef);
  const { record: recordAnchor, recordImmediate } = useWindowAnchor(viewportRef, snapshot.transcript?.start, messages.length, !!snapshot.hasNewer);
  const onViewportScroll = () => {
    recordAnchor();
    const element = viewportRef.current;
    if (paged && element && !snapshot.hasNewer && element.scrollHeight - element.scrollTop - element.clientHeight < 2) setPaged(false);
  };
  const working = view?.status === 'working' || view?.status === 'blocked';
  const turns = useMemo(() => chatTurns(messages, { running: working }), [messages, working]);
  // The tab's profile names the newest replies only when the window shows the live end of the conversation
  // the view describes, and it is the profile this run of the agent started with: a Switch publishes its
  // launch before the agent restarts, and the restart's view before its replayed transcript (QA #1789).
  const [runProfile, setRunProfile] = useState({ generation: view?.generation, current: photo?.current });
  // Taken at a new run, or once the profile is first known (Profiles' config can load after the chat).
  if (runProfile.generation !== view?.generation || (!runProfile.current && photo?.current)) setRunProfile({ generation: view?.generation, current: photo?.current });
  const liveEnd = !snapshot.hasNewer && view?.status !== 'starting' && snapshot.transcript?.generation === view?.generation;
  const trusted = liveEnd ? runProfile.current : undefined;
  const authors = useMemo(() => photo ? replyAuthors(turns, trusted) : undefined, [photo, trusted, turns]);
  // Only the turns on screen render (T-87 Phase 2); every turn while find is open, since it searches the page.
  const listRef = useRef<HTMLDivElement>(null);
  const [, setListVersion] = useState(0);
  const attachList = useCallback((element: HTMLDivElement | null) => {
    if (listRef.current === element) return;
    listRef.current = element;
    // The transcript can arrive behind a held skeleton. Its release mounts the list without rendering
    // this panel, so ask useTurnWindow to commit again and restore the live end (or remembered place).
    if (element) setListVersion(version => version + 1);
  }, []);
  const findOpen = useFindBarOpen(panelId);
  const turnWindow = useTurnWindow({ chatId: panelId, turns, viewportRef, listRef, all: findOpen, follows: !snapshot.hasNewer && !paged });
  // A reopen can prepend older messages to the cached tail before the first
  // scroll event. Capture the restored row while it is still in place.
  useLayoutEffect(() => {
    if (turnWindow.restoredAway) recordImmediate();
  }, [turnWindow.restoredAway, recordImmediate]);
  const waiting = useMemo(() => waitingToolIds(view?.permissions, view?.questions), [view?.permissions, view?.questions]);
  // T-105: messages this tab sent and received (M-n), for their senders, state and replies.
  // Read far enough back to cover the oldest turn loaded, which moves when the reader pages back.
  const oldestTurnStart = turns.find(turn => turn.startedAt)?.startedAt;
  const agentMessageRecords = useAgentMessageRecords(panelId, oldestTurnStart);
  const sentByTurn = useMemo(() => sentMessagesByTurn(turns, agentMessageRecords.records, panelId), [turns, agentMessageRecords, panelId]);
  const routed = useMemo(() => routedTexts(turns.flatMap(turn => [turn.user, ...turn.items.flatMap(item => item.type === 'user' ? [item.message] : [])]
    .flatMap(message => message ? [message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')] : []))), [turns]);
  // T-133: the approvals whose `answer:` / `reply:` lines Pane types into this tab, so those lines show as Pane's.
  const notifyItems = useNotifyStore(selectNotifyItems);
  const approvals = useMemo(() => approvalsTypedInto(notifyItems, panelId), [notifyItems, panelId]);
  const agentMessages = useAgentMessagesView(panelId, agentMessageRecords, sentByTurn, routed, approvals);
  const notes = useMemo(() => workerNotes(turns, workers ?? []), [turns, workers]);
  const agentsWorking = useMemo(() => workingOverride ?? workingAgents(workers), [workingOverride, workers]);
  const [copies, setCopies] = useState<ReadonlyMap<string, UploadProgress>>(new Map());
  const copying = copies.size;
  const canAttachImages = !!view?.canAttachImages;
  const [imagesInside] = useState(() => new Map<string, number>());
  const attachments = useMemo(() => {
    const onProgress = (id: string, progress: UploadProgress | null) => setCopies(current => {
      const next = new Map(current);
      if (progress) next.set(id, progress);
      else next.delete(id);
      return next;
    });
    const options = { images: canAttachImages, saveFile, onProgress, panelId, inside: imagesInside };
    return ChatAttachmentAdapter.available(options) ? new ChatAttachmentAdapter(options) : undefined;
  }, [canAttachImages, saveFile, panelId, imagesInside]);
  const stopped = view?.status === 'stopped';
  const hostReadOnly = useReadOnlyHost();
  const readOnly = hostReadOnly || watchOnly !== undefined;
  const disabled = !connected || stopped || !view || readOnly;
  // Reading a chat starts no agent for a read-only viewer, so one nobody opened has no transcript to wait for.
  const notRunning = readOnly && !snapshot.transcript && !view?.problem && (view?.status === 'idle' || view?.status === 'stopped');
  const agentName = view ? chatAgentLabel(catalog, view.agent) : 'the agent';
  const commands = useMemo(() => menuCommands(view?.commands ?? [], clearable), [view?.commands, clearable]);
  // The same set while the names stay the same, so a published view does not re-render every message.
  const skillsRef = useRef<{ key: string; set: ReadonlySet<string> }>({ key: '', set: new Set() });
  const skills = useMemo(() => {
    const names = [...skillNames(view?.commands ?? [])].sort();
    const key = names.join('\0');
    if (skillsRef.current.key === key) return skillsRef.current.set;
    const next = new Set(names);
    skillsRef.current = { key, set: next };
    return next;
  }, [view?.commands]);
  const { onOpenFile } = actions;
  const references = useMemo<ChatReferences>(() => ({
    skills,
    // A read-only viewer sees references marked, with no link: opening a file is the owner's.
    openFile: onOpenFile && !readOnly ? (path => void onOpenFile(path).then(
      opened => viewer.setError(opened ? undefined : COMPOSER_MENU_TEXT.fileGone),
      error => viewer.setError(ipcErrorMessage(error, 'The file could not be opened.')),
    )) : undefined,
  }), [skills, onOpenFile, readOnly, viewer]);
  /** Cmd/Ctrl+Enter: the message being sent goes ahead of the queue and interrupts the turn (D-211, D-222 item 7). */
  const sendNowNext = useRef(false);
  /** /clear while a turn runs asks first. */
  const [confirmClear, setConfirmClear] = useState(false);
  const composerRow = useMemo(() => arrangeComposerControls(view?.controls ?? []), [view?.controls]);
  const openMode = useRef<() => void>(null);
  const settingsLocked = disabled || view?.status !== 'idle' || !!view.permissions.length;

  const isPending = (request: ChatTabSend) => viewer.snapshot().pendingDelivery?.operationId === request.operationId;
  /** True when the host took the message. */
  const settle = (request: ChatTabSend, receipt: AgentChatReceipt): boolean => {
    // Settled when its message arrived: a late answer must not touch what was written since.
    if (!isPending(request)) return receipt.state !== 'failed' || !givenUp.has(request);
    viewer.setPendingDelivery(undefined);
    viewer.setError(receipt.state === 'failed' ? receipt.error : undefined);
    if (receipt.state === 'failed') { void returnSentAttachments(viewer); return false; }
    return delivered();
  };
  const delivered = (): boolean => {
    composerMenu.clearPicks();
    const rest = clearSentMessage(viewer);
    // The box the chat has now: it may have been left, and shown again, since the send.
    (shownComposers.get(viewer) ?? runtime.thread.composer).setText(rest);
    keptDrafts?.sent(viewer);
    noteSendConfirmed(panelId);
    return true;
  };
  useEffect(() => {
    viewer.onDelivered = delivered;
    return () => { viewer.onDelivered = undefined; };
  });
  const deliver = (request: ChatTabSend, retry: boolean): Promise<boolean> => viewer.confirmDelivery(request, async () => {
    try {
      if (retry) await keptDrafts?.beforeSend(viewer);
      if (!isPending(request)) return !givenUp.has(request);
      const receipt = retry ? await client.send(panelId, request) : await client.receipt(panelId, request.operationId);
      if (!receipt) { viewer.setError('Pane has no record of that message yet. Retry sends it once, with the same ID.'); return false; }
      return settle(request, receipt);
    } catch (error) {
      if (!isPending(request)) return !givenUp.has(request);
      const reason = ipcErrorMessage(error, 'The message may not have been sent.');
      // Pane refused it (too large, the chat stopped): with no record of it, nothing was sent, so the
      // composer is free again with the message still in it. Unreachable, it may have gone through.
      const known = await client.receipt(panelId, request.operationId).then(receipt => ({ receipt }), () => undefined);
      if (!isPending(request)) return !givenUp.has(request);
      if (known && !known.receipt) { viewer.setPendingDelivery(undefined); viewer.setError(reason); void returnSentAttachments(viewer); return false; }
      if (known?.receipt) return settle(request, known.receipt);
      viewer.setError(`${reason} Check delivery before sending again.`);
      return false;
    }
  });

  /** Gives an unconfirmed message back to edit, whatever the host knows of it: no lost answer may hold the box. */
  const editInstead = (request: ChatTabSend) => {
    givenUp.add(request);
    client.withdraw?.(request.operationId);
    viewer.setPendingDelivery(undefined);
    viewer.setError('Your message is back in the box. The first one may still have arrived: check the conversation before you send it again.');
    void returnSentAttachments(viewer);
  };

  // A restored file not back in the box yet would be left out of the message.
  const sendDisabled = disabled || !!snapshot.pendingDelivery || copying > 0 || (keptDraft.filesDue && !!attachments);
  const runtime = useExternalStoreRuntime({
    // ChatTurnView renders the transcript. The composer and viewport need no second
    // message tree for assistant-ui to reconcile on every streaming update.
    messages: NO_MESSAGES,
    // The host queues a message sent while the agent works, so the composer never locks
    // for a running turn; Stop is Pane's own button below.
    isRunning: false,
    isLoading: !snapshot.transcript && view?.status !== 'stopped',
    // A file still copying to the chat's machine has no path yet to send.
    isSendDisabled: sendDisabled,
    unstable_persistsHistory: true, unstable_enableToolInvocations: false,
    adapters: attachments ? { attachments } : undefined,
    onNew: async message => {
      const parts = [...message.content, ...(message.attachments ?? []).flatMap(attachment => attachment.content)];
      const text = parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
      const now = sendNowNext.current;
      sendNowNext.current = false;
      // The Send button with "/clear" typed: Pane's own command, never sent to the agent.
      if (clearable && isClearCommand(text) && !message.attachments?.length) { requestClear(); return; }
      // Exactly /resume is Pane's: it opens the picker and never reaches the agent.
      if (isResumeCommand(text) && !message.attachments?.length) { openPicker(); return; }
      const imageParts = parts.flatMap(part => {
        if (part.type !== 'image') return [];
        const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/s.exec(part.image);
        if (!match) throw new Error('This image could not be read. Attach it again.');
        return [{ mimeType: match[1], data: match[2] }];
      });
      const typed = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
      sentMessages.set(viewer, { text: typed, attachments: message.attachments ?? [] });
      // The composer clears before onNew; keep the text until the host confirms it, as it was typed:
      // the paths of its files stay with `sentMessages`.
      viewer.setDraft(typed);
      runtime.thread.composer.setText(typed);
      const waitingPermissions = view?.permissions ?? [];
      // Sending returns to the live end, wherever the reader had paged to.
      setPaged(false);
      if (viewer.snapshot().hasNewer) await viewer.jumpToLatest();
      requestAnimationFrame(() => followLiveEnd.current?.());
      const operationId = crypto.randomUUID();
      const request: ChatTabSend = { operationId, text: composerMenu.prompt(text), images: imageParts };
      // Send now only means something while a turn runs; otherwise it is a plain send.
      if (now && working) request.now = true;
      followSent.current = operationId;
      if (!await deliver(request, true)) return;
      // Typing while an approval waits tells the agent what to do instead (round 2): once the message is in.
      await Promise.all(waitingPermissions.map(permission => {
        const reject = rejectOption(permission);
        return reject ? client.permission(panelId, permission.id, reject).catch(() => undefined) : undefined;
      }));
    },
  });
  /**
   * The draft's attachments going back into this runtime's composer: once, though development
   * mode runs the effect twice. `mounted` counts the effect runs still in place.
   */
  const restore = useRef<{ runtime: typeof runtime; done: boolean; mounted: number } | undefined>(undefined);
  // A layout effect: its cleanup runs as the panel leaves, before assistant-ui disposes the
  // composer (a microtask queued on unmount) and cancels the adds still waiting.
  useLayoutEffect(() => {
    const composer = runtime.thread.composer;
    const save = () => {
      const { attachments: inBox, submission } = composer.getState();
      // Sending takes them out of the box a moment before the message is ready to go (`onNew`).
      draftAttachments.set(viewer, submission ? [...submission.attachments, ...inBox] : inBox);
      keptDrafts?.changed(viewer);
    };
    if (restore.current?.runtime !== runtime) {
      const restoring: NonNullable<typeof restore.current> = { runtime, done: false, mounted: 0 };
      restore.current = restoring;
      composer.setText(viewer.snapshot().draft);
      const saved = draftAttachments.get(viewer) ?? [];
      // In their order: a file already copied to the chat's machine comes back with its path; an
      // image (or a file still copying) is added again from the file itself. One the chat now
      // refuses says why through the attachmentAddError handler in useAttachmentInput.
      void (async () => {
        for (const { id, type, name, contentType, content, file } of saved) {
          const restored = type === 'image' && file ? file : content ? { id, type, name, contentType, content } : file;
          // On to the next once this one shows, without waiting for a file to copy again.
          if (restored) await attachAgain(composer, restored);
        }
        restoring.done = true;
        // Left before every attachment was back: the saved list stays whole for next time.
        if (restoring.mounted > 0) save();
      })();
    }
    const run = restore.current;
    run.mounted += 1;
    shownComposers.set(viewer, composer);
    // Sending empties the composer's attachments, and with them the saved ones.
    const unsubscribe = composer.subscribe(() => { if (run.done) save(); });
    return () => {
      run.mounted -= 1;
      unsubscribe();
      if (shownComposers.get(viewer) === composer) shownComposers.delete(viewer);
    };
  }, [runtime, viewer]);
  useDraftFill(keptDraft, {
    viewer, runtime, canAttach: !!attachments,
    onUnsure: text => setDraftNote({ text, note: 'Pane closed while this message was being sent and could not check whether it arrived. Look for it in the conversation before you send it again.' }),
  });
  // A game controller's dictation (added to the draft), Send (Y) and jump to bottom (frontend/src/controller).
  useControllerTarget(findRootRef, {
    panelId,
    kind: 'chat',
    // Also once this tab has left the screen: the words then wait in its draft, as anything typed there does.
    insertText: text => {
      const current = viewer.snapshot().draft.trimEnd();
      const next = current ? `${current} ${text}` : text;
      viewer.setDraft(next);
      shownComposers.get(viewer)?.setText(next);
    },
    send: () => {
      if (sendDisabled || !runtime.thread.composer.getState().text.trim()) return;
      void runtime.thread.composer.send();
    },
    sendsOnStop: () => true,
    jumpToBottom: () => followLiveEnd.current?.(),
  });
  // The launch outline's message box (index.html) hands over as this tab first paints: its text and
  // caret, focus when it had it, and an Enter pressed before the chat loaded, which sends that text
  // once (D-62) if the chat can send it soon after; an edit or a chat that stays unable drops it.
  const launchSend = useRef<{ text: string; until: number; expiredNote?: string } | null>(null);
  // Why a handed-over text is in the box unsent. It stays until that text is edited or sent, not
  // only until the chat's next read clears its error (QA 1781 F-2, D-22).
  const [draftNote, setShownDraftNote] = useState<DraftNote | null>(() => rememberedDraftNote(panelId));
  // Remembered per tab, so a remount (a reconnect redraws the chat) keeps showing it.
  const setDraftNote = useCallback((note: DraftNote | null) => {
    rememberDraftNote(panelId, note);
    setShownDraftNote(note);
  }, [panelId]);
  const linkUp = useWindowLink(state => state.up);
  /** Re-runs the launch send check: the handover can land after mount, once the box settles, and the send window closes. */
  const [launchTick, setLaunchTick] = useState(0);
  const watching = watchOnly !== undefined;
  useLayoutEffect(() => {
    // A chat shown read-only from another machine takes no draft: the live chat there does (T-132).
    if (watching) return undefined;
    const input = () => document.querySelector<HTMLTextAreaElement>(`textarea[data-chat-composer="${CSS.escape(panelId)}"]`);
    const take = (draft: LaunchDraft) => {
      switchMark('chat:draft', { panelId, status: draft.send ? 'send' : 'text' });
      const left = { text: viewer.snapshot().draft, attachments: draftAttachments.get(viewer)?.length ?? 0 };
      // Nothing was typed there: the message restored in this box stays, and takes the focus.
      if (!draft.text && (left.text || left.attachments)) {
        const box = input();
        if (!box || !draft.focused) return;
        box.value = left.text;
        box.focus({ preventScroll: true });
        box.setSelectionRange(left.text.length, left.text.length);
        return;
      }
      // A restored message is neither replaced nor sent along: it waits, and comes back once this one is sent.
      const conflicts = draftConflicts(draft.text, left) || keptDrafts?.state(viewer).filesDue;
      if (conflicts && keptDrafts?.setAside(viewer)) void runtime.thread.composer.clearAttachments();
      viewer.setDraft(draft.text);
      runtime.thread.composer.setText(draft.text);
      if (draft.send) launchSend.current = { text: draft.text, until: sendDeadline(draft, LAUNCH_SEND_MS), expiredNote: draft.expiredNote };
      setDraftNote(draft.note ? { text: draft.text, note: draft.note } : null);
      setLaunchTick(tick => tick + 1);
      const box = input();
      if (!box) return;
      // Set here, not on React's next render, so the text and caret show in the same frame.
      box.value = draft.text;
      if (!draft.focused) return;
      box.focus({ preventScroll: true });
      box.setSelectionRange(draft.selectionStart, draft.selectionEnd);
    };
    // What was typed into this Session on another machine while the window switched here (T-132).
    // It never replaces a draft the person left here, nor goes out with that draft's attachments:
    // the box stays as it was, and the typed text is kept unsent beside the Session (#1781 review F-1).
    const takeHandedOver = (draft: LaunchDraft) => {
      const box = runtime.thread.composer.getState();
      const attachments = Math.max(box.attachments.length, draftAttachments.get(viewer)?.length ?? 0, keptDrafts?.state(viewer).filesDue ? 1 : 0);
      if (draftConflicts(draft.text, { text: box.text || viewer.snapshot().draft, attachments })) {
        switchMark('chat:draft', { panelId, status: 'declined' });
        declineChatDraft(panelId, draft);
        return;
      }
      take(draft);
    };
    const stopAccepting = acceptChatDraft(panelId, takeHandedOver);
    const stopLaunch = takeLaunchDraft(panelId, input, take);
    return () => {
      stopAccepting();
      stopLaunch();
      // An Enter still waiting to send outlives this instance (a reconnect redraws the chat): the
      // next one to show this tab sends it, once.
      const pending = launchSend.current;
      if (pending && pending.until > Date.now()) {
        launchSend.current = null;
        handOverChatDraft(panelId, { text: pending.text, selectionStart: pending.text.length, selectionEnd: pending.text.length, focused: false, send: true, sendBy: pending.until });
      }
    };
  }, [panelId, runtime, setDraftNote, viewer, watching]);
  // The live chat painted: an engage waiting on it lets the mirror's view go (T-132).
  const painted = !watching && view !== undefined;
  useLayoutEffect(() => {
    if (painted) chatTabShown(panelId);
  }, [painted, panelId]);
  useEffect(() => {
    const pending = launchSend.current;
    if (!pending) return;
    const step = pendingSendStep(pending, { edited: runtime.thread.composer.getState().text !== pending.text, now: Date.now(), sendDisabled, linkUp });
    if (step === 'edited' || step === 'expired') {
      switchMark('chat:draft-send', { panelId, status: step });
      launchSend.current = null;
      // The Enter pressed before the chat could send is not lost silently: the text stays, with why (T-132).
      if (step === 'expired') setDraftNote({ text: pending.text, note: pending.expiredNote ?? 'Not sent: the chat could not take your message in time (its connection may have dropped). It is still here; press Enter to send it.' });
      return;
    }
    if (step === 'wait') {
      // Re-checked when the window closes, so a chat that never becomes able to send never sends.
      const timer = setTimeout(() => setLaunchTick(tick => tick + 1), pending.until - Date.now() + 1);
      return () => clearTimeout(timer);
    }
    launchSend.current = null;
    switchMark('chat:draft-send', { panelId, status: 'sent' });
    void runtime.thread.composer.send();
  }, [runtime, sendDisabled, linkUp, launchTick, setDraftNote, viewer]);
  useEffect(() => {
    if (!draftNote) return undefined;
    const composer = runtime.thread.composer;
    return composer.subscribe(() => { if (!draftNoteStays(draftNote, composer.getState().text)) setDraftNote(null); });
  }, [draftNote, runtime, setDraftNote]);
  const upload = useAttachmentInput(runtime.thread.composer, !!attachments, disabled || !!snapshot.pendingDelivery, agentName);
  const missingFiles = keptDraft.missing.map(name => `${name} is missing from your unsent message: Pane could not bring it back. Attach it again.`);

  const act = async <Result,>(operation: () => Promise<Result>) => {
    setBusy(true);
    try { await operation(); viewer.setError(undefined); } catch (error) { viewer.setError(ipcErrorMessage(error, 'Pane did not say why.')); } finally { setBusy(false); }
  };
  /** The whole conversation, not only the window on screen. */
  const copyConversation = async () => {
    try {
      return conversationMarkdown(chatTurns(await viewer.allMessages(), { running: working }), agentName);
    } catch (error) {
      viewer.setError(`Could not copy the conversation: ${ipcErrorMessage(error, 'Pane did not say why.')}`);
      throw error;
    }
  };
  const configure = (id: string, value: string) => void act(() => client.configure(panelId, id, value));
  const answerPermission = (permission: AgentChatPermission, optionId: string) => void act(() => client.permission(panelId, permission.id, optionId));
  const clearConversation = () => {
    setConfirmClear(false);
    void act(() => client.clear(panelId));
  };
  const requestClear = () => {
    if (disabled) return;
    // The command is taken: the draft and its command menu go, so they never cover the question below.
    composerMenu.clearPicks();
    viewer.setDraft('');
    runtime.thread.composer.setText('');
    if (working) setConfirmClear(true);
    else clearConversation();
  };
  /** Messages on their way from the queue to the box: a second press on Edit would put the words in twice. */
  const takenBack = useRef(new Set<string>());
  /** The words of a message that may be nowhere else, until the person closes them. */
  const [unsureWords, setUnsureWords] = useState<string>();
  const editQueued = (operationId: string, text: string) => void act(async () => {
    if (takenBack.current.has(operationId)) return;
    takenBack.current.add(operationId);
    try {
      await takeOffQueue(client, panelId, { operationId, text });
    } catch (error) {
      takenBack.current.delete(operationId);
      if (!(error instanceof QueuedWordsError)) throw error;
      setUnsureWords(error.message);
      return;
    }
    const { draft } = viewer.snapshot();
    const next = draft.trim() ? `${draft}\n${text}` : text;
    viewer.setDraft(next);
    // The box on screen now: the person may have left the chat and come back while the computer answered.
    (shownComposers.get(viewer) ?? runtime.thread.composer).setText(next);
    document.querySelector<HTMLTextAreaElement>(`textarea[data-chat-composer="${CSS.escape(panelId)}"]`)?.focus();
  });
  function openPicker() {
    composerMenu.clearPicks();
    viewer.setDraft('');
    runtime.thread.composer.setText('');
    setPicking(true);
  }
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useDraftRefit(inputRef);
  // The mic: its words show dimmed in the box while listening, then join the draft (the controller target above).
  const dictation = usePanelDictation(panelId, disabled || readOnly || !!snapshot.pendingDelivery);
  const dictatedWords = hasDictationWords(dictation);
  /** True when the send waits for this chat's dictation, which then sends the box itself (the controller target above). */
  const sendWaits = (now: boolean): boolean => {
    if (dictation.sending) return true;
    sendNowNext.current = now;
    return !sendDisabled && dictation.finishAndSend();
  };
  const onSend = (event: FormEvent | MouseEvent) => { if (sendWaits(false)) event.preventDefault(); };
  const composerMenu = useComposerMenu({
    client, panelId, view, draft: snapshot.draft, commands, skills, input: inputRef,
    setText: text => { viewer.setDraft(text); runtime.thread.composer.setText(text); },
    runPaneCommand: openPicker, sessions: clearable && !!view, hostId: machine?.id, draftOwner: viewer,
  });
  const [viewing, setViewing] = useState<{ images: ViewerImage[]; at: number }>();
  const [editing, setEditing] = useState<MessageEdit>();
  const editable = !disabled && !busy && client.editMessage ? editGeneration(view, snapshot.transcript?.generation) : undefined;
  const turnActions = useMemo<ChatTurnActions>(() => ({
    ...actions,
    onEditMessage: editable === undefined ? undefined : message => setEditing(messageEdit(message, editable)),
    onOpenPicture: (pictures, at) => setViewing({ images: pictures.map(({ src }, index) => ({ src, caption: 'Attached to your message', tab: '', tabKey: String(index) })), at }),
  }), [actions, editable]);
  const menuOpen = !!composerMenu.menu;
  const composer = runtime.thread.composer;
  // The composer owns attachments and in-flight image submissions. The viewer also keeps draft text while delivery is pending.
  const composerReadyForSuggestion = () => {
    const state = composer.getState();
    return state.isEmpty && !state.submission;
  };
  const composerEmpty = useSyncExternalStore(composer.subscribe, composerReadyForSuggestion, composerReadyForSuggestion);
  const suggestion = view?.status === 'idle' && !sendDisabled && !busy && !snapshot.draft && !snapshot.suggestionDismissed
    && composerEmpty && !keptDraft.filesDue && !upload.dragging && dictation.phase === 'idle' && !menuOpen && !confirmClear && !picking
    ? view.promptSuggestion?.trim() : undefined;
  const suggestionAnnouncementRef = useRef<HTMLSpanElement>(null);
  const announcedSuggestionTurn = useRef<string | undefined>(undefined);
  const suggestionTurnKey = suggestion ? `${view?.generation ?? 0}:${view?.messageCount ?? 0}` : undefined;
  useEffect(() => {
    if (view?.status !== 'idle') announcedSuggestionTurn.current = undefined;
    const live = suggestionAnnouncementRef.current;
    if (!live) return;
    if (!suggestionTurnKey) {
      live.textContent = '';
      return;
    }
    if (announcedSuggestionTurn.current === suggestionTurnKey) return;
    announcedSuggestionTurn.current = suggestionTurnKey;
    if (document.activeElement === inputRef.current) {
      live.textContent = 'Suggested prompt available. Press Tab or Right Arrow to use, or Escape to dismiss.';
    }
  }, [suggestionTurnKey, view?.status]);
  const acceptSuggestion = () => {
    const input = inputRef.current;
    // A kept draft, pasted attachment, or image submission can arrive between painting the button and pressing it.
    if (!suggestion || !input || input.value || viewer.snapshot().draft || !composerReadyForSuggestion()) return;
    viewer.setDraft(suggestion);
    composer.setText(suggestion);
    input.value = suggestion;
    input.focus({ preventScroll: true });
    input.setSelectionRange(suggestion.length, suggestion.length);
  };

  return <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Root ref={findRootRef} className="agent-chat chat-tab relative flex h-full min-h-0 flex-col" data-photo={photo ? "" : undefined} data-status={view?.status ?? 'starting'} data-link-pane={rendering.paneId} {...upload.dragProps}>
      <FindBar panelId={panelId} />
      {viewing && <ImageViewer list={viewing.images} start={viewing.images[viewing.at]} onClose={() => setViewing(undefined)} />}
      {upload.dragging && <div className="chat-drop" aria-hidden>
        <div className="chat-drop-card">
          <Paperclip className="chat-drop-icon" />
          <p className="chat-drop-title">Drop to attach</p>
          <p className="chat-drop-detail">{saveFile
            ? `Images up to ${megabytes(MAX_IMAGE_BYTES)} in one message go to the agent as images; the rest, of any size, are copied to the chat's machine.`
            : `PNG, JPEG, WebP or GIF images up to ${megabytes(MAX_IMAGE_BYTES)}.`}</p>
        </div>
      </div>}
      {view?.problem && stoppedNotice && stopped && !view.problem.action ? stoppedNotice : view?.problem && <ChatProblem problem={view.problem} agent={agentName} busy={busy || !connected || readOnly}
        restart={!readOnly && !(stoppedNotice && stopped)}
        onRestart={() => void act(() => client.restart(panelId))}
        onSignIn={() => void act(() => client.signIn(panelId))}
        onInstall={url => void reportActionFailure('Could not open the link', window.electronAPI?.openExternal(url))}
        onReloadProfile={onReloadProfile ? () => void act(onReloadProfile) : undefined} />}
      {view?.banner && <ChatSwitchBanner banner={view.banner} busy={busy || !connected || readOnly}
        onPickAnother={() => setPicking(true)} onDismiss={() => void act(() => client.dismissBanner(panelId))} />}
      {snapshot.error && <div role="alert" className="chat-alert">{snapshot.error}</div>}
      {unsureWords && <div role="alert" className="chat-alert">{unsureWords} <button type="button" className="underline" onClick={() => setUnsureWords(undefined)}>Close</button></div>}
      {draftNote && <div role="alert" className="chat-alert" data-testid="chat-draft-note">{draftNote.note}</div>}
      {keptDraft.olderWaits && <div role="status" className="chat-alert chat-alert-calm" data-testid="chat-older-draft">Another unsent message is kept for this chat. It comes back here once you send this one.</div>}
      {editing && client.editMessage && <EditMessageDialog edit={editing} disabled={editable !== editing.generation}
        onClose={() => setEditing(undefined)}
        onSend={text => client.editMessage!(panelId, editing.generation, editing.messageId, text)} />}
      {picking && <ConversationPicker load={loadConversations} onResume={resumeConversation} onClose={() => setPicking(false)} />}
      <AttachmentAlert problems={[...missingFiles, ...upload.problems]} dismiss={() => {
        upload.dismiss();
        keptDrafts?.dismissMissing(viewer);
      }} />
      {turns.length > 0 && <div className="chat-header-bar">
        {/* A narrow chat has no room beside its replies: the photo and name sit here instead (chatTab.css). */}
        {photo?.current && <div className="chat-header-who" data-testid="chat-header-who">{photo.avatar(photo.current, 22)}{photo.heading}</div>}
        {clearable && <button type="button" className="needs-full-access chat-copy chat-copy-all" disabled={disabled} title="Start a fresh conversation in this tab (/clear)" onClick={requestClear}>
          <Eraser className="h-3.5 w-3.5" aria-hidden /><span>Clear</span>
        </button>}
        <ChatCopyButton label="Copy conversation" className="chat-copy chat-copy-all" showLabel text={copyConversation} />
      </div>}
      <ThreadPrimitive.Viewport ref={viewportRef} onScroll={onViewportScroll} aria-label="Conversation messages" role="region" className="chat-viewport" scrollToBottomOnRunStart={false} scrollToBottomOnInitialize={!turnWindow.restoredAway} autoScroll={!snapshot.hasNewer && !paged}>
        <div className="chat-column">
          {(snapshot.transcript?.start ?? 0) > 0 && earlierNote && <p role="status" className="chat-notice self-center" data-testid="chat-earlier-note">{earlierNote}</p>}
          {(snapshot.transcript?.start ?? 0) > 0 && !earlierNote && <button type="button" className="chat-button chat-button-outline self-center" disabled={snapshot.loadingEarlier} onClick={() => { recordAnchor(); setPaged(true); void viewer.loadEarlier(); }}>
            {snapshot.loadingEarlier ? 'Loading…' : `Earlier messages (${snapshot.transcript?.start})`}
          </button>}
          {view?.clearedAt && (snapshot.transcript?.start ?? 0) === 0 && <ClearedDivider at={view.clearedAt} />}
          {notRunning && <p role="status" className="chat-notice">This chat isn’t running. Its messages show here once its owner opens it.</p>}
          {view?.openingMessage && !messages.length && (
            <div className="chat-user-row"><div className="chat-user whitespace-pre-wrap">{view.openingMessage}</div></div>
          )}
          {!snapshot.transcript && !view?.problem && (view?.status === 'starting' || !view) && <p role="status" className="chat-notice">Starting {agentName}…</p>}
          <SkeletonSwap loading={!snapshot.transcript && !view?.problem && !!view && view.status !== 'starting' && !notRunning} skeleton={<TurnsSkeleton />}>
            <ChatBlocksContext.Provider value={rendering}><ChatReferencesContext.Provider value={references}><AgentMessagesContext.Provider value={agentMessages}>
              {turns.length > 0 && <div ref={attachList} className="chat-turns">
                {turnWindow.before > 0 && <div key="before" aria-hidden style={{ height: turnWindow.before }} />}
                {turns.slice(turnWindow.range.start, turnWindow.range.end).map((turn, offset) => {
                  const index = turnWindow.range.start + offset;
                  return <div key={turn.id} className="chat-turn-row" data-turn-key={turn.id} data-turn-index={index} data-gap={index > 0 || undefined}>
                    <ChatTurnView turn={turn} latest={turn === turns.at(-1)} waiting={waiting} actions={turnActions} photo={photo} author={authors?.get(turn.id)} />
                  </div>;
                })}
                {turnWindow.after > 0 && <div key="after" aria-hidden style={{ height: turnWindow.after }} />}
              </div>}
            </AgentMessagesContext.Provider></ChatReferencesContext.Provider></ChatBlocksContext.Provider>
          </SkeletonSwap>
          {notes.map(note => <WorkerNoteLine key={note.worker.paneId} note={note} onOpen={actions.onOpenWorker} />)}
          {snapshot.hasNewer && <button type="button" className="chat-button chat-button-outline self-center" disabled={snapshot.loadingNewer} onClick={() => { recordAnchor(); setPaged(true); void viewer.loadNewer(); }}>
            {snapshot.loadingNewer ? 'Loading…' : 'Newer messages'}
          </button>}
          {!snapshot.hasNewer && view?.notice && <p role="status" className="chat-notice">{view.notice}</p>}
        </div>
      </ThreadPrimitive.Viewport>
      <div ref={footerRef} className="chat-composer-footer">
        <ScrollToLatest viewer={viewer} hasNewer={snapshot.hasNewer} follow={followLiveEnd} />
        {dock}
        {snapshot.pendingDelivery && !snapshot.confirmingDelivery && <div className="needs-full-access chat-dock" role="status">
          <span>Delivery is unconfirmed.</span>
          <button type="button" className="chat-button chat-button-outline" disabled={!connected} onClick={() => void deliver(snapshot.pendingDelivery!, false)}>Check delivery</button>
          <button type="button" className="chat-button chat-button-outline" disabled={!connected} onClick={() => void deliver(snapshot.pendingDelivery!, true)}>Retry same message</button>
          <button type="button" className="chat-button chat-button-outline" onClick={() => editInstead(snapshot.pendingDelivery!)}>Edit instead</button>
        </div>}
        {view?.questions.map(question => <ChatQuestionCard key={question.id} question={question} disabled={disabled || busy} onAnswer={answer => void act(() => client.answer(panelId, question.id, answer))} />)}
        {view?.permissions.map(permission => <ChatPermissionCard key={permission.id} permission={permission} agent={agentName} machine={machine && !machine.local ? machine.name : undefined}
          disabled={disabled || busy} composerEmpty={!snapshot.draft.trim()} onAnswer={answerPermission} />)}
        {/* A non-modal dialog inside the footer: the conversation above stays readable. */}
        {confirmClear && <dialog open className="chat-dock chat-confirm" role="alertdialog" aria-label="Clear the conversation?">
          <span>{agentName} is working. Clearing stops this turn and starts a fresh conversation.</span>
          <button type="button" className="chat-button chat-button-outline" onClick={() => setConfirmClear(false)}>Cancel</button>
          <button type="button" className="chat-button chat-button-primary" disabled={disabled} onClick={clearConversation}>Clear</button>
        </dialog>}
        <ChatQueue queue={view?.queue ?? []} working={working} steers={view?.sendNowSteers} disabled={disabled} label={rendering.queued}
          onRemove={operationId => void act(() => client.unqueue(panelId, operationId))}
          onSendNow={operationId => void act(() => client.sendNow(panelId, operationId))}
          onEdit={editQueued} />
        {readOnly && !watchOnly && <p role="status" className="chat-notice">Read only: you can watch this chat, and its owner sends the messages.</p>}
        <ChatDictationNote dictation={dictation} />
        {watchOnly && 'composer' in watchOnly ? watchOnly.composer : watchOnly && 'note' in watchOnly ? <div role="status" className="chat-notice" data-testid="chat-watch-note">{watchOnly.note}</div> : <ComposerPrimitive.Root className="needs-full-access chat-composer" data-pane-part="chat-composer" data-dragging={upload.dragging || undefined} onSubmit={onSend}>
          {composerMenu.menu && <ChatComposerMenu id={composerMenu.listId} menu={composerMenu.menu} active={composerMenu.active} onHover={composerMenu.hover} onPick={composerMenu.pick} />}
          <ComposerAttachments picker={upload.picker} copies={copies} />
          <div className="chat-input-box" data-dictating={dictatedWords || undefined}>
          {dictatedWords && <ChatDictationPreview draft={snapshot.draft} dictation={dictation} />}
          {!dictatedWords && <ComposerHighlight input={inputRef} text={snapshot.draft} marks={composerMenu.marks} className="chat-input" />}
          <ComposerPrimitive.Input ref={inputRef} render={GROWING_INPUT} {...composerMenu.inputProps} data-chat-composer={panelId} readOnly={!!snapshot.pendingDelivery || dictatedWords || dictation.sending || watchOnly !== undefined} aria-label={`Message ${agentName}`}
            aria-description={suggestion ? `Press Tab or Right Arrow to use this suggestion, or Escape to dismiss it. ${suggestion}` : undefined}
            placeholder={dictationPlaceholder(dictation.phase) ?? (watchOnly && 'placeholder' in watchOnly ? watchOnly.placeholder : undefined) ?? placeholder ?? composerPlaceholder(view?.mentions, { session, phone })} rows={1}
            addAttachmentOnPaste={false} onPaste={upload.onPaste}
            onChange={event => { composerMenu.changed(event.target, PASTE_INPUTS.has('inputType' in event.nativeEvent ? String(event.nativeEvent.inputType) : '')); viewer.setDraft(event.target.value); }}
            onSelect={event => composerMenu.caretMoved(event.currentTarget)}
            onKeyDown={event => {
              // Keys that pick an IME candidate are the input method's. Safari reports the commit
              // Enter with isComposing false and keyCode 229, as assistant-ui's own guard knows.
              if (isImeComposing(event)) return;
              upload.onKeyDown(event);
              if (event.defaultPrevented) return;
              // Esc ends a recording before it means anything else; the words heard go into the box.
              if (event.key === 'Escape' && dictation.phase === 'listening') {
                event.preventDefault();
                dictation.toggle();
                return;
              }
              // Sending exactly /resume opens the picker, also while sending is off (a stopped chat).
              if (event.key === 'Enter' && !event.shiftKey && isResumeCommand(snapshot.draft) && !runtime.thread.composer.getState().attachments.length) {
                event.preventDefault();
                openPicker();
                return;
              }
              // Esc stops the turn, as it does for the agent in a terminal.
              if (event.key === 'Escape' && working && !menuOpen) {
                event.preventDefault();
                void act(() => client.cancel(panelId));
                return;
              }
              if (clearable && event.key === 'Enter' && !event.shiftKey && isClearCommand(snapshot.draft) && (!composerMenu.active || ('command' in composerMenu.active && composerMenu.active.command.name === CLEAR_COMMAND.name))) {
                event.preventDefault();
                requestClear();
                return;
              }
              // Cmd/Ctrl+Enter sends now (sendNowEffect) while a turn runs; otherwise it is a plain send.
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
                event.preventDefault();
                if (!sendWaits(true)) void runtime.thread.composer.send();
                return;
              }
              if (composerMenu.keyDown(event)) return;
              if (suggestion && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
                && (event.key === 'Tab' || event.key === 'ArrowRight' || event.key === 'Escape')) {
                if (event.key !== 'Escape' && !composerReadyForSuggestion()) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Escape') viewer.dismissPromptSuggestion();
                else acceptSuggestion();
                return;
              }
              // Bullet lists: Enter continues one and Tab indents it; off a bullet, both keep their usual meaning.
              const box = event.currentTarget;
              const bullet = !event.altKey && !event.metaKey && !event.ctrlKey && !box.readOnly
                ? bulletKey(box.value, box.selectionStart, box.selectionEnd, event.key, event.shiftKey) : undefined;
              if (bullet) {
                event.preventDefault();
                typeBulletEdit(box, bullet);
              }
            }}
            className="chat-input" />
          {suggestion && <div className="chat-input chat-prompt-suggestion">
            <span aria-hidden>{suggestion}</span>
            <button type="button" aria-label="Accept suggested prompt" title={suggestion} aria-keyshortcuts="Tab ArrowRight"
              onMouseDown={event => event.preventDefault()} onClick={acceptSuggestion}>
              <ArrowRightToLine aria-hidden />Tab
            </button>
          </div>}
          <span ref={suggestionAnnouncementRef} role="status" aria-live="polite" aria-atomic="true" className="sr-only" />
          </div>
          <div className="chat-composer-actions" data-layout={phone ? 'phone' : 'desktop'} data-working={working || undefined} data-dictating={dictation.phase !== 'idle' || undefined}>
            <AgentChatActions upload={upload.open} files={!!saveFile} refresh={disabled ? undefined : () => void viewer.refresh()} />
            <ChatModeChip controls={composerRow} disabled={settingsLocked || dictation.phase !== 'idle'} onOpen={() => openMode.current?.()} />
            <div className="chat-composer-end">
              {dictation.phase !== 'idle' && <DictationRecording dictation={dictation} />}
              <ChatContextRing context={view?.context} onClear={clearable && !disabled ? requestClear : undefined} />
              <AgentChatConfiguration controls={composerRow} disabled={settingsLocked} configure={configure} openModeRef={openMode} />
              {!readOnly && !stopped && <ChatDictationMic dictation={dictation} onSetupHidden={() => inputRef.current?.focus()} />}
              <SendStopQueueButton working={working} steers={view?.sendNowSteers} dictation={dictation} disabled={sendDisabled} onSend={onSend} onStop={() => void act(() => client.cancel(panelId))} />
            </div>
          </div>
        </ComposerPrimitive.Root>}
        {/* Where the box is hidden (read-only access) or replaced (a chat you only watch), the ring sits on the row under it. */}
        <ChatStatusBar context={hostReadOnly || (watchOnly && !('placeholder' in watchOnly)) ? view?.context : undefined} tasks={view?.tasks} pr={pr} agents={agentsWorking} onOpenAgent={actions.onOpenWorker} phone={phone}
          onStopTask={taskId => void act(() => client.stopTask(panelId, taskId))} />
      </div>
    </ThreadPrimitive.Root>
  </AssistantRuntimeProvider>;
}
