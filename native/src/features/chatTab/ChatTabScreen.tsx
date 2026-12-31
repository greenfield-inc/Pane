import { AssistantRuntimeProvider, ThreadPrimitive, useExternalStoreRuntime, type AppendMessage, type ThreadMessage } from '@assistant-ui/react-native';
import type { LegendListRef } from '@legendapp/list/react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { use, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import { File } from 'expo-file-system';
import { Alert, StyleSheet, View, type TextInput } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { editGeneration, messageEdit, type MessageEdit } from '@shared/chatTabEdit';
import { chatAgentLabel } from '@shared/chatAgentMenu';
import { isClearCommand, isResumeCommand } from '@shared/chatCommands';
import { arrangeComposerControls, choiceName, isRiskyMode, paneFullAccessOn, triggerLabels } from '@shared/chatComposerControls';
import { applyPick, commandText, composerPlaceholder, fileReference, messageReferences, moveMarks, skillNames, type ComposerMark } from '@shared/composerMentions';
import { chatTurns, waitingToolIds, type ChatWorkerLine } from '@shared/chatTabPresentation';
import { rejectOption } from '@shared/chatTabPermissions';
import { QueuedWordsError, takeOffQueue } from '@shared/chatTabQueue';
import type { ChatTabSend } from '@shared/types/chatTab';
import type { NotifyItem } from '@shared/types/notify';
import type { SessionFile } from '@shared/types/sessionFiles';

import type { ReceivedContent } from '../../../modules/pane-content';

import { useDaemon, useReadOnlyHost } from '@/daemon';
import { LegendList } from '@/features/layout/scrollBar';
import { useJourneyMark, useLiveMarks, useScreenJourney } from '@/features/perf/usePerfMarks';
import { useTheme } from '@/theme';
import { EmptyState, ErrorState, failureHaptic, Icon, KeyboardList, LatestButton, SkeletonSwap, Text } from '@/ui';

import { ComposerSheet } from '../composer/ComposerSheet';
import { ColumnActive } from '../controller/focusContext';
import { rumbleOnConfirm } from '../controller/rumble';
import { useControllerActions } from '../controller/useControllerActions';
import { DictationSheets, useDictationSheets, VoiceSavedNotice } from '../voice/DictationSheets';
import { useVoiceDictation } from '../voice/useVoiceDictation';
import { VoiceAudio } from '../voice/VoiceAudio';
import { VoiceMessage } from '../voice/VoiceMessage';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { useDuo } from '../duo/duoStore';
import { FloatTop } from '../layout/floating';
import type { PagePicture } from '../pages/pagePictures';
import { PictureViewer } from '../pages/PictureViewer';

import { ChatCommandList, type ChatMenuPick } from './ChatCommandList';
import { ChatTabComposer } from './ChatTabComposer';
import { onChatSettingsRequest } from './chatSettingsRequest';
import { nativeMenus, presentSettings, updateSettings } from '../../../modules/pane-menu';
import { ChatTabSettings, settingsSheetGroups } from './ChatTabSettings';
import { CLOSED_MENU, menuAfterCaret, menuAfterEdit, type ComposerMenuState } from './composerMenu';
import { ApprovalCard, DockButton, ProblemBanner, QuestionCard, QueueList } from './ChatTabDock';
import { CHAT_LIST, ChatRowsSkeleton, ChatRowView, type ChatRowActions } from './ChatTabRows';
import { chatBody } from './chatBody';
import { clearChat, clearQuestion, isWorking } from './chatClear';
import { chatRows, whileLive, type ChatRowOptions } from './chatRows';
import { awayFromLatest, openingAt, placeShown } from './chatScroll';
import { chatAttachmentAdapter, chatFileAttachment, chatImageAttachment, chatSendFromComposer, composedText, restorableAttachments, sendingMessage } from './chatThread';
import { firstMessageWaiting } from './firstMessage';
import { EditMessageSheet, ResumeSheet } from './ChatHistorySheets';
import { MessageTextSheet } from './MessageTextSheet';
import { isLateCorrection, messageOnItsWay, sendingPrompt, stillQueued } from './chatComposer';
import { pickChatImages } from './pickChatImages';
import { ContentReceiver } from '../receive/ContentReceiver';
import { ANY_FILE, chatAttachmentsFrom, IMAGES_ONLY } from '../receive/received';
import { useTakeShare } from '../receive/useTakeShare';
import { addToChatDraft, chatIsReading, onChatDraftAdded, onChatReading, readForChat, takeChatDraftAddition } from './chatDraftAdditions';
import { chatDrafts } from './chatDraftFiles';
import { chatPlaces } from './chatPlaces';
import { AT_END, keyboardFollow } from './keyboardFollow';
import { useChatAgents, useChatTab } from './useChatTab';
import { insertAtSelection } from '../composer/insertText';
import { isDemoProfile } from '../demo/demoHost';
import { AttachSheet } from '../upload/AttachSheet';
import { pickFiles, toPickedFile, type AttachSource, type PickedFile } from '../upload/pickFiles';
import { UploadReceipts } from '../upload/UploadReceipts';
import type { useUploads } from '../upload/useUploads';

function newOperationId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface ChatTabScreenProps {
  panelId: string;
  /** The tab's Pane and its uploads: with them, + takes any file, copied to the host with its path sent in the message. */
  paneId?: string;
  uploads?: ReturnType<typeof useUploads>;
  /** The Session orchestrator's chat (D-18): finished turns fold, only the current step shows. */
  workers?: ChatWorkerLine[];
  onOpenWorker?: (paneId: string) => void;
  onOpenDevice?: (panelId: string) => void;
  onOpenApproval?: (itemId: string) => void;
  onViewDiff?: (path: string) => void;
  /** The Session orchestrator's chat, for its placeholder. */
  session?: boolean;
  /** A fixed placeholder; without one, the box names what @, $ and / do. */
  placeholder?: string;
  /** Opens a file a sent message names, under the tab's folder; the reason it could not, for the chat to show. */
  onOpenFile?: (path: string) => Promise<string | undefined>;
  /** Fenced blocks this screen draws itself, by language. */
  blocks?: Readonly<Record<string, (content: string) => ReactNode>>;
  /** A person's message shown as a short notice instead, '' to hide it, or undefined to keep it. */
  /** A queued message's label instead of its raw text, or undefined to keep it. */
  queuedLabel?: (text: string) => string | undefined;
  userNotice?: (text: string) => string | undefined;
  /** A message as Pane's own line about an approval, not the person's. */
  paneLine?: ChatRowOptions['paneLine'];
  /** The Session's approvals, shown where they were asked and drawn by `renderApproval`. */
  approvals?: readonly NotifyItem[];
  renderApproval?: (item: NotifyItem) => ReactNode;
  /** The Session's files, shown where they were added and drawn by `renderFiles`. */
  files?: readonly SessionFile[];
  renderFiles?: (files: readonly SessionFile[], more: number) => ReactNode;
  /** Stands in for the message box while the computer can't be reached. */
  offline?: ReactNode;
  /** Shown while the conversation has nothing in it, in place of the plain "Start the conversation". */
  empty?: ReactNode;
}

/**
 * A chat tab on the phone: the same host conversation the desktop shows. As on
 * desktop, an assistant-ui external-store runtime owns the composer; Pane draws the
 * rows (Legend List over chatRows), the dock and the composer's parts.
 */
export function ChatTabScreen({ panelId, paneId, uploads, workers, onOpenWorker, onOpenDevice, onOpenApproval, onViewDiff, onOpenFile, session, placeholder, blocks, userNotice, queuedLabel, paneLine, approvals, renderApproval, files, renderFiles, offline, empty }: ChatTabScreenProps) {
  const theme = useTheme();
  useScreenJourney('chat');
  const { chat, viewer, snapshot, unsentNotice, returned, whenConnected } = useChatTab(panelId);
  const { live } = useConnectionPresence();
  const { profile } = useDaemon();
  const readOnly = useReadOnlyHost();
  const catalog = useChatAgents();
  const view = snapshot.view;
  const [open, setOpen] = useState(() => chatPlaces.opened(viewer));
  const [busy, setBusy] = useState(false);
  /** The message just sent, shown as sending until the conversation or its queue holds it. */
  const [leaving, setLeaving] = useState<ChatTabSend>();
  /** The queued message Send now was pressed on, until it leaves the queue or stays in it. */
  const [sendingNow, setSendingNow] = useState<string>();
  /** The send that emptied the box, until the box changes again. */
  const emptiedBy = useRef<{ text: string; at: number }>(undefined);
  /** What the phone says about the last command itself, until the next typing or send: the viewer's error would read as a failed load. */
  const [note, setNote] = useState<string>();
  const shown = useRef(false);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
  const [settings, setSettings] = useState(false);
  /** Why the last change in the system settings sheet failed: the chat's banner is behind the sheet. */
  const [configureError, setConfigureError] = useState<string>();
  // A Pane's "…" menu can open the sheet too.
  useEffect(() => onChatSettingsRequest(panelId, () => setSettings(true)), [panelId]);
  const [menu, setMenu] = useState<ComposerMenuState>(CLOSED_MENU);
  /** The picked references tinted in the box, for exactly this text; undefined until the draft is first edited or restored. */
  const [marked, setMarked] = useState<{ text: string; marks: readonly ComposerMark[] }>();
  const [caret, setCaret] = useState<number>();
  // On the unfolded Duo on its side the composer floats over the chat with no band behind it (round 3):
  // the conversation runs to the screen's bottom and keeps its last message clear of the box.
  const floats = useDuo(state => state.active);
  const floatTop = use(FloatTop);
  const [dockHeight, setDockHeight] = useState(lastDockHeight);
  const contentHeight = useSharedValue(0);
  const working = isWorking(view);
  const messages = snapshot.transcript?.messages ?? [];
  const waiting = waitingToolIds(view?.permissions, view?.questions);
  const sending = messageOnItsWay(snapshot, { leaving, returned, working });
  if (leaving && sending !== leaving) setLeaving(undefined);
  // Where the computer will put it: the conversation, or behind the running turn.
  const sendingRow = sending && !working && !snapshot.hasNewer ? sendingMessage(sending) : undefined;
  const agent = view ? chatAgentLabel(catalog, view.agent) : 'the agent';
  const rows = chatRows(chatTurns(sendingRow ? [...messages, sendingRow] : messages, { running: working }), { sending: sendingRow, open, workers, waiting, blocks: new Set(Object.keys(blocks ?? {})), notice: userNotice, agent, paneLine, approvals, files, hasEarlier: (snapshot.transcript?.start ?? 0) > 0 });
  const commands = useMemo(() => view?.commands ?? [], [view?.commands]);
  // A view carries its whole command list each time; rows re-render only when a skill's name changes.
  const skillKey = [...skillNames(commands)].sort().join('\n');
  const skills = useMemo(() => new Set(skillKey ? skillKey.split('\n') : []), [skillKey]);
  const openFile = useMemo(() => onOpenFile && ((path: string) => { void onOpenFile(path).then(problem => viewer.setError(problem)); }), [onOpenFile, viewer]);
  const [editing, setEditing] = useState<MessageEdit>();
  const [picking, setPicking] = useState(false);
  const editable = live && !readOnly && !busy && chat.editMessage ? editGeneration(view, snapshot.transcript?.generation) : undefined;
  const [selecting, setSelecting] = useState<string>();
  const [viewing, setViewing] = useState<{ pictures: PagePicture[]; at: number }>();
  // Stable across streamed events, so rows that kept their identity skip rendering.
  const rowActions = useMemo<ChatRowActions>(() => whileLive(live, {
    onEditMessage: editable === undefined ? undefined : message => setEditing(messageEdit(message, editable)),
    onToggle: key => setOpen(chatPlaces.toggle(viewer, key)),
    onViewDiff, onOpenWorker, onOpenDevice, onOpenApproval, skills, onOpenFile: openFile, onSelectText: setSelecting, onOpenPicture: (pictures, at) => setViewing({ pictures: pictures.map(({ src }, index) => ({ src, label: `Attached image ${index + 1}` })), at }),
    renderBlock: (language, content) => blocks?.[language]?.(content), renderApproval, renderFiles,
  }), [live, viewer, editable, onViewDiff, onOpenWorker, onOpenDevice, onOpenApproval, skills, openFile, blocks, renderApproval, renderFiles]);
  const starting = view?.status === 'starting';
  const body = chatBody(snapshot, rows.length, readOnly);
  const queued = [...stillQueued(view?.queue ?? [], messages).filter(item => item.operationId !== sending?.operationId), ...(sending && working ? [sendingPrompt(sending)] : [])];
  const first = firstMessageWaiting(panelId, { rows: rows.length, queued: view?.queue.length ?? 0 });
  // The message New sent stands in for a conversation that hasn't begun; a chat that stopped or can't be read says so instead.
  const showFirst = first !== undefined && (body === 'loading' || body === 'empty' || body === 'problem');
  // Full strength and typing while the connection comes back; a send waits for it.
  const disabled = !live || !view || view.status === 'stopped';
  useJourneyMark('chat', 'messages', messages.length > 0);
  // Opening a Session (D-659): its chat's messages on screen, and each time they go and come back (a blank-and-redraw).
  useJourneyMark('session', 'messages', messages.length > 0);
  useJourneyMark('session', `shown=${messages.length > 0 ? 1 : 0}`, true, true);
  useJourneyMark('chat', 'live', !disabled);
  useLiveMarks('chat', !disabled);
  /** A restored draft has no picks of its own: its references are found as a sent message's are. */
  const marksOf = (text: string): readonly ComposerMark[] => marked ? (marked.text === text ? marked.marks : []) : messageReferences(text, skills);
  const pending = !!snapshot.pendingDelivery;
  const canAttachImages = !!view?.canAttachImages;
  const canUploadFiles = !!paneId && !!uploads && !isDemoProfile(profile);
  const canAttach = canAttachImages || canUploadFiles;
  const [attaching, setAttaching] = useState(false);
  const receipts = uploads?.receipts.filter(receipt => receipt.target.box === panelId) ?? [];
  // State rather than a store's snapshot, so that it ends in the render that shows the uploads it started.
  const [reading, setReading] = useState(() => chatIsReading(panelId));
  useEffect(() => {
    const read = () => setReading(chatIsReading(panelId));
    read();
    return onChatReading(read);
  }, [panelId]);
  /** Something attached can't be sent yet: it is still being picked or read, or has no path on the computer. */
  const attachmentsPending = reading || receipts.some(receipt => receipt.state !== 'done' && receipt.state !== 'failed');

  const act = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    try { await operation(); viewer.setError(undefined); }
    catch (error) { failureHaptic(); viewer.setError(errorText(error)); }
    finally { setBusy(false); }
  };
  /** The message just sent is what the person looks at next; why the agent wouldn't take one shows there too. */
  const showSent = () => {
    follow.sent();
    if (snapshot.hasNewer) void viewer.jumpToLatest();
    else if (away) requestAnimationFrame(toLatest);
  };
  const sendNow = async (operationId: string) => {
    setSendingNow(operationId);
    showSent();
    const over = () => setSendingNow(current => current === operationId ? undefined : current);
    await act(async () => {
      try { await chat.sendNow(panelId, operationId); }
      catch (error) { over(); throw error; }
      // The agent takes it within moments of the answer; if not, it still waits in the queue.
      setTimeout(over, SHOWS_WITHIN_MS);
    });
  };
  /**
   * One request per message; a lost answer is resolved by its receipt, never by sending again blind.
   * `check` only asks. Otherwise the message leaves the box at once, or stays there for a retry.
   */
  const deliver = async (request: ChatTabSend, kind: 'send' | 'retry' | 'check') => {
    await viewer.confirmDelivery(request, async () => {
      if (kind !== 'check') chatDrafts.leaving(viewer, request);
      try {
        // A message tapped while the connection comes back waits for it.
        await whenConnected();
      } catch (error) {
        if (viewer.snapshot().pendingDelivery !== request) return;
        // A send that never left gives its text back; a retried or checked one may be on the host already.
        failureHaptic();
        if (kind === 'send') chatDrafts.notSent(viewer, request, `${errorText(error)} Your message is still in the box.`);
        else viewer.setError(kind === 'retry'
          ? `${errorText(error)} Your message is still in the box.`
          : 'Delivery could not be checked: the connection is not back. The message is still unconfirmed; check again once it reconnects.');
        return;
      }
      try {
        // Typing while an approval waits tells the agent what to do instead.
        if (kind === 'send') for (const permission of view?.permissions ?? []) {
          const reject = rejectOption(permission);
          if (reject) await chat.permission(panelId, permission.id, reject).catch(() => undefined);
        }
        const receipt = kind === 'check' ? await chat.receipt(panelId, request.operationId) : await chat.send(panelId, request);
        const delivered = chatDrafts.settle(viewer, request, receipt);
        if (delivered === false) failureHaptic();
        else if (delivered) rumbleOnConfirm();
      } catch (error) {
        if (viewer.snapshot().pendingDelivery !== request) return;
        failureHaptic();
        viewer.setError(`${errorText(error)} Not sent, or not confirmed: check delivery before sending again.`);
      }
    });
    // The conversation shows it within moments of the answer; if not, it waits in the queue.
    setTimeout(() => setLeaving(current => current === request ? undefined : current), SHOWS_WITHIN_MS);
  };
  /** /clear, as on the desktop: a fresh conversation in this tab. It asks first while a turn or background tasks run. */
  const requestClear = async (text: string) => {
    viewer.setError(undefined);
    try {
      await clearChat({
        whenConnected,
        question: async () => {
          await viewer.refresh();
          const now = viewer.snapshot();
          if (now.error) throw new Error(now.error);
          return clearQuestion(now.view, agent);
        },
        ask: question => new Promise((resolve, reject) => {
          // Never over another chat.
          if (!shown.current) return reject(new Error('Nothing was cleared: you left the chat before Pane could ask.'));
          Alert.alert('Clear the conversation?', question, [
            { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
            { text: 'Clear', style: 'destructive', onPress: () => resolve(true) },
          ], { onDismiss: () => resolve(false) });
        }),
        clear: () => chat.clear(panelId),
      });
    } catch (error) {
      failureHaptic();
      // Back in the box for another try, unless something else was typed there meanwhile.
      if (!viewer.snapshot().draft) {
        viewer.setDraft(text);
        if (shown.current) runtime.thread.composer.setText(text);
      }
      viewer.setError(errorText(error));
    }
  };
  /** The composer's send. It emptied the box; a message that can't go goes back in. */
  const send = async (composed: AppendMessage) => {
    setMenu(CLOSED_MENU);
    setNote(undefined);
    const text = composedText(composed);
    // Pane's own commands, never sent to the agent.
    if (!disabled && !pending && !composed.attachments?.length && (isClearCommand(text) || isResumeCommand(text))) {
      emptiedBy.current = { text, at: Date.now() };
      viewer.setDraft('');
      if (isClearCommand(text)) return requestClear(text);
      setPicking(true);
      return;
    }
    let request: ChatTabSend | undefined;
    try { request = chatSendFromComposer(chatDrafts.operationId(viewer, text) ?? newOperationId(), composed); }
    catch (error) { failureHaptic(); viewer.setError(errorText(error)); }
    if (disabled || pending || !request) {
      runtime.thread.composer.setText(text);
      for (const attachment of restorableAttachments(composed)) await runtime.thread.composer.addAttachment(attachment);
      return;
    }
    // The same tap the terminal's Send gives.
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setLeaving(request);
    emptiedBy.current = { text, at: Date.now() };
    viewer.setError(undefined);
    showSent();
    await deliver(request, 'send');
  };

  const runtime = useExternalStoreRuntime({
    // Pane draws the conversation itself: handing it over converted every message each time a chat opened.
    messages: NO_MESSAGES,
    // The host queues a message sent while the agent works, so the composer never
    // locks for a running turn; Stop is Pane's own button.
    isRunning: false,
    isSendDisabled: disabled || pending || attachmentsPending,
    unstable_enableToolInvocations: false,
    adapters: canAttach ? { attachments: chatAttachmentAdapter } : undefined,
    onNew: send,
  });
  // The draft lives with the host's viewer (it survives leaving the tab and a restart); the composer
  // starts from it, and reads it again once a send settles or goes back in the box, which can happen without a tap here.
  const unconfirmed = snapshot.confirmingDelivery ? undefined : snapshot.pendingDelivery;
  useEffect(() => {
    if (unconfirmed) chatDrafts.giveBack(viewer, unconfirmed);
    runtime.thread.composer.setText(viewer.snapshot().draft);
  }, [runtime, viewer, pending, unconfirmed]);
  // Its photos go back with it, and leave once the computer turns out to have them.
  useEffect(() => {
    const images = returned ? chatDrafts.returnedPhotos(viewer) : [];
    const { composer } = runtime.thread;
    for (const image of images) void composer.addAttachment(image).catch(() => undefined);
    return () => {
      for (const { id } of images) {
        const at = composer.getState().attachments.findIndex(attachment => attachment.id === id);
        if (at >= 0) void composer.getAttachmentByIndex(at).remove();
      }
    };
  }, [runtime, viewer, returned]);
  // The box's photos stay with the chat while another tab or column shows instead, as its text does.
  useEffect(() => {
    const { composer } = runtime.thread;
    for (const photo of chatDrafts.takePhotos(viewer)) void composer.addAttachment(photo).catch(() => undefined);
    return () => chatDrafts.keepPhotos(viewer, restorableAttachments(composer.getState()));
  }, [runtime, viewer]);
  const box = useRef<TextInput>(null);
  const [focusBox, setFocusBox] = useState(false);
  const inView = use(ColumnActive);
  // Once the screen it was asked from has slid away, or the keyboard opens under it.
  useEffect(() => {
    if (!focusBox || !inView) return undefined;
    const timer = setTimeout(() => {
      box.current?.focus();
      setFocusBox(false);
    }, FOCUS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [focusBox, inView]);
  // An agent takes only images inside a message: anything else is copied to the host by the Pane screen's uploads, which keep
  // going while another tab is shown, and the file reaches this chat's draft whether or not it is shown then.
  // One the Pane closed on goes back to the draft, to be copied again when the chat is next shown; by then this screen no longer listens.
  const upload = (files: readonly PickedFile[]) => {
    if (paneId && files.length) uploads?.attachFiles(files, {
      card: `chat:${panelId}`, box: panelId, paneId, keepName: true,
      start: file => ({
        land: path => addToChatDraft(panelId, { images: [], files: [{ name: file.name, mimeType: file.mimeType, size: file.size, path }] }),
        end: () => undefined, again: () => undefined,
        interrupted: () => queueMicrotask(() => addToChatDraft(panelId, { images: [], uploads: [file] })),
      }),
    });
  };
  const uploadAdded = useEffectEvent(upload);
  // What the device tab's Screenshot to chat, a New Session whose first message wasn't sent, Ask about a file or a finished upload added goes into the composer, unsent.
  useEffect(() => {
    const take = () => {
      const { draft, images, files, uploads: unsent, focus } = takeChatDraftAddition(viewer, panelId);
      if (focus) setFocusBox(true);
      if (draft !== undefined) runtime.thread.composer.setText(draft);
      for (const attachment of [...images.map(chatImageAttachment), ...files.map(chatFileAttachment)]) void runtime.thread.composer.addAttachment(attachment).catch(() => undefined);
      uploadAdded(unsent);
    };
    take();
    return onChatDraftAdded(take);
  }, [runtime, viewer, panelId]);

  const draftChanged = (text: string) => {
    const previous = snapshot.draft;
    if (text === previous) return;
    const emptied = emptiedBy.current;
    emptiedBy.current = undefined;
    if (emptied && isLateCorrection(text, { sent: emptied.text, sinceMs: Date.now() - emptied.at })) {
      // Once the input has taken the change, so that this one replaces it.
      setTimeout(() => runtime.thread.composer.setText(viewer.snapshot().draft), 0);
      return;
    }
    if (text) setNote(undefined);
    setCaret(undefined);
    setMenu(state => menuAfterEdit(state, previous, text));
    setMarked({ text, marks: moveMarks(marksOf(previous), previous, text) });
    viewer.setDraft(text);
  };
  const caretMoved = (start: number, end: number) => {
    // Any selection event hands the caret back to the input: iOS reports none for the one a pick set,
    // so waiting for the pick's own position would pin the caret there.
    setCaret(undefined);
    setMenu(state => start === end ? menuAfterCaret(state, viewer.snapshot().draft, end) : CLOSED_MENU);
  };
  const pick = (picked: ChatMenuPick) => {
    if (!menu.open) return;
    const draft = snapshot.draft;
    const result = applyPick(draft, menu.open, 'file' in picked ? fileReference(picked.file) : commandText(picked.command));
    setMenu(CLOSED_MENU);
    // A plain command is the agent's own word; files and skills are marked.
    const added = 'file' in picked || picked.command.skill ? [result.mark] : [];
    setMarked({ text: result.text, marks: [...moveMarks(marksOf(draft), draft, result.text), ...added].sort((a, b) => a.start - b.start) });
    setCaret(result.cursor);
    viewer.setDraft(result.text);
    runtime.thread.composer.setText(result.text);
  };
  const attachImages = () => readForChat(panelId, async () => {
    try {
      const picked = await pickChatImages();
      addToChatDraft(panelId, { images: picked.images });
      viewer.setError(picked.problem);
    } catch (error) {
      failureHaptic();
      viewer.setError(`${errorText(error)} No image was attached: try again, or choose another image.`);
    }
  });

  /** Through the chat's draft, which has them for the next visit when another tab is shown by now. `unread` is why some of what came could not be read. */
  const attachFiles = async (picked: readonly PickedFile[], unread?: string) => {
    const { images, files, problem } = await chatAttachmentsFrom(picked, { images: canAttachImages, files: canUploadFiles }, uri => new File(uri).base64());
    addToChatDraft(panelId, { images, uploads: files });
    viewer.setError(problem ?? unread);
  };
  const pickFrom = (source: AttachSource) => readForChat(panelId, async () => {
    try {
      const picked = await pickFiles(source);
      if (picked.length) await attachFiles(picked);
    } catch (error) {
      failureHaptic();
      viewer.setError(`${errorText(error)} Nothing was attached.`);
    }
  });
  // Files dropped on the composer, pasted into it, sent from the keyboard or shared into Pane.
  const receive = ({ files, error: unread }: ReceivedContent) => readForChat(panelId, async () => {
    if (!files.length) return viewer.setError(unread);
    try {
      await attachFiles(files.map(file => toPickedFile(file.uri, file.name, file.mimeType)), unread);
    } catch (error) {
      viewer.setError(`${errorText(error)} Nothing was attached: try again, or attach it with the + button.`);
    }
  });
  useTakeShare(use(ColumnActive) && !disabled, shared => {
    if (shared.text) {
      const next = insertAtSelection(viewer.snapshot().draft, null, shared.text).text;
      viewer.setDraft(next);
      runtime.thread.composer.setText(next);
    }
    void receive(shared);
  });

  // A controller: Y sends like Send, R2 dictates into the box (the words wait for Y), the right stick scrolls.
  // The mic dictates into the box too; with "Send when I stop" on, a clean recording sends.
  const list = useRef<LegendListRef>(null);
  /** Scrolled up, out of reach of the newest message: Latest shows. */
  const [away, setAway] = useState(false);
  const toLatest = () => void list.current?.scrollToEnd({ animated: true });
  const [follow] = useState(() => keyboardFollow(() => list.current));
  useEffect(() => follow.listen(), [follow]);
  const jumpToLatest = () => { if (!snapshot.hasNewer) void list.current?.scrollToEnd({ animated: false }); };
  // An agent that started again gives its messages new ids, and the list loses its place with them: a chat at its newest message stays there.
  const run = snapshot.transcript?.generation;
  /** The list has drawn and stands where it opened; before that it finds its own place. */
  const placed = useRef(false);
  /** Where the list opens, settled as it comes on screen: where the person left it scrolled up, or its newest message. */
  const [opening, setOpening] = useState<{ at?: ReturnType<typeof openingAt>; on: typeof snapshot.transcript }>();
  if ((body === 'messages') !== !!opening) {
    const at = body === 'messages' ? openingAt(rows, chatPlaces.left(viewer)) : undefined;
    setOpening(body === 'messages' ? { at, on: snapshot.transcript } : undefined);
    setAway(!!at);
  }
  /** The opening whose messages were read again. */
  const reread = useRef<typeof opening>(undefined);
  // A chat opens on the messages it kept, then reads them again: after a long run, or a restart, the place can be gone from them.
  const keepPlace = useEffectEvent(() => {
    if (!opening || reread.current === opening) return;
    if (snapshot.transcript !== opening.on) reread.current = opening;
    const place = chatPlaces.left(viewer);
    if (!place || openingAt(rows, place)) return;
    chatPlaces.leave(viewer, undefined);
    setAway(false);
    if (placed.current) jumpToLatest();
  });
  useEffect(() => keepPlace(), [opening, snapshot.transcript]);
  /** What the list draws before its first row, besides its padding. */
  const headerHeight = useRef(0);
  const onNewRun = useEffectEvent(() => { if (placed.current && !follow.held()) jumpToLatest(); });
  useEffect(() => onNewRun(), [run]);
  // An alert about this chat, tapped while it was open further back.
  const onNewest = useEffectEvent(() => {
    // Paged back so far that the phone let go of the newest messages: they are read again first, and drawn before the list goes to its end.
    if (snapshot.hasNewer) void viewer.jumpToLatest().then(() => setTimeout(() => void list.current?.scrollToEnd({ animated: false }), 0));
    else if (placed.current) jumpToLatest();
  });
  useEffect(() => chatPlaces.onNewest(viewer, () => onNewest()), [viewer]);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    if (!live) return;
    setRefreshing(true);
    void viewer.refresh().catch(() => undefined).then(() => setRefreshing(false));
  };
  const voice = useVoiceDictation((text, send) => {
    if (text) {
      const next = insertAtSelection(viewer.snapshot().draft, null, text).text;
      viewer.setDraft(next);
      runtime.thread.composer.setText(next);
    }
    if (send) runtime.thread.composer.send();
  });
  // The recording stops with the screen: the words that have come in stay in the box.
  const keepSpoken = useEffectEvent(() => {
    if (voice.phase === 'listening' && voice.preview) viewer.setDraft(insertAtSelection(viewer.snapshot().draft, null, voice.preview).text);
  });
  useEffect(() => () => keepSpoken(), []);
  const dictation = useDictationSheets();
  const scrollBy = (by: number) => {
    const current = list.current;
    if (current) void current.scrollToOffset({ offset: Math.max(0, current.getState().scroll + by), animated: false });
  };
  useControllerActions('tab', {
    'send-draft': () => (readOnly ? false : voice.phase === 'idle' ? runtime.thread.composer.send() : voice.finish(true)),
    'dictate-hold': event => {
      if (readOnly || !voice.loaded) return false;
      // With no voice key on the host, R2 opens setup as the mic does.
      if (!voice.available) {
        if (event.phase === 'start') dictation.openSetup();
        return;
      }
      if (event.phase === 'start') voice.hold();
      else voice.release();
    },
    'scroll-focused-surface-up': () => scrollBy(-SCROLL_STEP),
    'scroll-focused-surface-down': () => scrollBy(SCROLL_STEP),
    'jump-to-bottom': toLatest,
  }, use(ColumnActive));

  /** The messages on their way from the queue to the box. */
  const [takingBack, setTakingBack] = useState<readonly string[]>([]);
  /** Its words go to the chat's box, also when the person left and came back while the computer answered. */
  const editQueued = (operationId: string, text: string) => void act(async () => {
    setTakingBack(ids => [...ids, operationId]);
    try {
      await takeOffQueue(chat, panelId, { operationId, text });
    } catch (error) {
      setTakingBack(ids => ids.filter(id => id !== operationId));
      if (!(error instanceof QueuedWordsError)) throw error;
      // Not on the chat's error line, which the next read clears.
      failureHaptic();
      Alert.alert('Is the message still queued?', error.message, [{ text: 'Copy the words', onPress: () => void Clipboard.setStringAsync(text) }, { text: 'OK' }]);
      return;
    }
    addToChatDraft(panelId, { text: viewer.snapshot().draft.trim() ? `\n${text}` : text, images: [], focus: true });
  });

  // A failed load says its own error in the conversation's place.
  const error = note ?? (body === 'failed' ? undefined : snapshot.error ?? unsentNotice);
  const arranged = arrangeComposerControls(view?.controls ?? []);
  // On iPhone the settings open as the system's sheet: it drags closed from anywhere and wears the system's material.
  const settingsDisabled = disabled || busy || view?.status !== 'idle';
  const sheetConfig = { title: 'Model and options', disabled: settingsDisabled, groups: settingsSheetGroups(arranged), error: configureError, scheme: theme.scheme, tint: theme.colors.accent };
  const sheetJson = JSON.stringify(sheetConfig);
  const configureRef = useRef<(id: string, value: string) => void>(() => undefined);
  useEffect(() => {
    configureRef.current = (id, value) => void act(async () => {
      setConfigureError(undefined);
      try { await chat.configure(panelId, id, value); }
      catch (error) { setConfigureError(errorText(error)); throw error; }
    });
  });
  useEffect(() => {
    if (!settings || !nativeMenus) return;
    // SAFETY: sheetJson is this render's own config, serialized above.
    return presentSettings(JSON.parse(sheetJson) as typeof sheetConfig, { onChange: (id, value) => configureRef.current(id, value), onDismiss: () => { setSettings(false); setConfigureError(undefined); } });
    // The open sheet takes later values through updateSettings, below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);
  useEffect(() => {
    // SAFETY: as above.
    if (settings && nativeMenus) updateSettings(JSON.parse(sheetJson) as typeof sheetConfig);
  }, [settings, sheetJson]);
  const labels = triggerLabels(arranged);
  // The never-asks marker: the agent's own bypass mode, or Pane's Full access answering approvals for it.
  const riskyMode = arranged.mode && isRiskyMode(arranged.mode) ? choiceName(arranged.mode) : paneFullAccessOn(view?.controls ?? [])?.name;
  const footer = snapshot.hasNewer
    ? <DockButton testID="chat-newer" title="Newer messages" disabled={!live} busy={snapshot.loadingNewer} onPress={() => void viewer.loadNewer()} style={styles.newer} />
    : view?.notice ? <Text variant="footnote" style={{ color: theme.chat.mutedForeground }}>{view.notice}</Text> : null;
  // A banner stands clear of the floating ‹ and the conversation starts under it; without one, messages scroll under ‹.
  const banner = !!view?.problem || !!error;
  const listTop = styles.rows.paddingTop + (banner ? 0 : floatTop);
  return <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Root testID="chat-tab" style={[styles.fill, { backgroundColor: theme.chat.background, paddingTop: banner ? floatTop : 0 }]}>
      {view?.problem && <View style={styles.pad}><ProblemBanner problem={view.problem} agent={agent} busy={busy || !live} readOnly={readOnly}
        onRestart={() => void act(() => chat.restart(panelId))} onSignIn={() => void act(() => chat.signIn(panelId))} /></View>}
      {error && <View accessibilityLiveRegion="polite" testID="chat-error" style={[styles.error, { backgroundColor: theme.chat.dangerSoft, borderColor: theme.chat.danger }]}>
        <Text selectable variant="subhead" style={{ color: theme.chat.danger }}>{error}</Text>
      </View>}
      <View style={styles.fill}>
        <SkeletonSwap loading={body === 'loading' && !showFirst} style={styles.fill} skeleton={
          <View testID="chat-skeleton" accessible accessibilityLabel={starting ? `Starting ${agent}` : 'Loading conversation'} style={[styles.fill, styles.rows, styles.bones, { paddingTop: listTop }]}>
            <ChatRowsSkeleton />
            {/* The host is launching the agent and replaying its history: a real state, which can take seconds. */}
            {starting && <Text variant="footnote" style={{ color: theme.chat.mutedForeground }}>Starting {agent}…</Text>}
          </View>}>
          {showFirst ? <View testID="chat-first-message" style={[styles.fill, styles.rows, styles.bones, { paddingTop: listTop }]}>
            <ChatRowView row={{ key: 'first', kind: 'user', message: { id: 'first', role: 'user', parts: [{ type: 'text', text: first }] } }} actions={rowActions} />
            {body === 'problem' ? null : <Text variant="footnote" accessibilityLiveRegion="polite" style={{ color: theme.chat.mutedForeground }}>{starting || !view ? `Starting ${agent}…` : `Handing ${agent} your message…`}</Text>}
          </View>
            : body === 'problem' ? <EmptyState testID="chat-no-messages" title="No messages yet" message={`They show up here once ${agent} is running.`} />
            : body === 'failed' ? <ErrorState testID="chat-failed" title="Couldn’t load the conversation" error={snapshot.error} onRetry={() => { viewer.setError(undefined); void viewer.refresh(); }} />
            : body === 'not-running' ? <EmptyState testID="chat-not-running" title="Not running" message={`This chat isn’t running on ${profile.label}. Its messages show here once someone opens it there.`} />
            : body === 'stopped' ? <EmptyState testID="chat-stopped" title="This chat has stopped" message="Restart it to carry on." action={<DockButton testID="chat-restart" title="Restart" primary disabled={busy || !live} onPress={() => void act(() => chat.restart(panelId))} style={styles.centered} />} />
            : body === 'empty' ? empty ?? <EmptyState testID="chat-empty" icon={<Icon ios="bubble.left" android="chat_bubble" size={34} />} title="Start the conversation" message="Ask for what you want done." />
            : body === 'loading' ? null : <KeyboardList content={contentHeight}><LegendList ref={list} testID="chat-rows" data={rows} keyExtractor={row => row.key} estimatedItemSize={ROW_HEIGHT} recycleItems={false}
            contentContainerStyle={[styles.rows, { paddingTop: listTop }, floats ? { paddingBottom: dockHeight + styles.rows.paddingBottom } : null]} keyboardShouldPersistTaps="handled" maintainVisibleContentPosition initialScrollAtEnd={!opening?.at} initialScrollIndex={opening?.at}
            onLoad={() => {
              placed.current = true;
              const up = !!opening?.at && !!chatPlaces.left(viewer);
              follow.opened(up);
              // Always: messages that came in while it first drew can leave it partway up, and nobody has scrolled yet.
              if (!up) jumpToLatest();
            }}
            onMetricsChange={({ headerSize }) => { headerHeight.current = headerSize; }}
            // Dragging the conversation puts the keyboard away, as it does in Messages.
            keyboardDismissMode="on-drag"
            onContentSizeChange={(_width, height) => {
              contentHeight.value = height;
              const shown = list.current?.getState();
              // Not before it stands where it opened, nor in a window that stops short of the newest message.
              if (!shown || !placed.current || snapshot.hasNewer) return;
              const at = { contentOffset: { y: shown.scroll }, contentSize: { height }, layoutMeasurement: { height: shown.scrollLength } };
              follow.grew(at);
              // Messages that come in below a chat scrolled up a little put its newest out of reach without a scroll.
              if (follow.held()) setAway(awayFromLatest(at));
            }}
            onScrollBeginDrag={follow.dragStart} onScrollEndDrag={event => follow.dragEnd(event.nativeEvent)}
            onMomentumScrollBegin={follow.dragStart} onMomentumScrollEnd={event => follow.dragEnd(event.nativeEvent)}
            scrollEventThrottle={64} onScroll={event => {
              const up = awayFromLatest(event.nativeEvent);
              setAway(up);
              follow.scrolled(event.nativeEvent);
              const shown = list.current?.getState();
              // A reply that ran ahead of the list left nobody reading further up.
              if (placed.current && shown) chatPlaces.leave(viewer, up && follow.held() ? placeShown(shown, listTop + headerHeight.current) : undefined);
            }}
            // Pull down at the top to read the conversation from the computer again.
            refreshing={refreshing} onRefresh={refresh}
            // A window that stops short of the newest message must not chase the end.
            maintainScrollAtEnd={snapshot.hasNewer ? false : { animated: false }} maintainScrollAtEndThreshold={AT_END}
            ListHeaderComponent={(snapshot.transcript?.start ?? 0) > 0 ? <DockButton testID="chat-earlier" title={`Earlier messages (${snapshot.transcript?.start})`} disabled={!live} busy={snapshot.loadingEarlier} onPress={() => void viewer.loadEarlier()} style={styles.earlier} /> : null}
            ListFooterComponent={footer}
            renderItem={({ item }) => <View style={styles.row}><ChatRowView row={item} actions={rowActions} /></View>} /></KeyboardList>}
          {/* A small circle over the conversation, just above the box, rather than a band across it. */}
          {away && body === 'messages' ? <View pointerEvents="box-none" style={[styles.latest, { bottom: floats ? dockHeight : 0 }]}><LatestButton testID="chat-latest" accessibilityLabel="Scroll to the latest message" onPress={toLatest} /></View> : null}
        </SkeletonSwap>
      </View>
      {readOnly ? null : <View style={[styles.dock, floats ? styles.floating : null]} pointerEvents={floats ? 'box-none' : 'auto'} onLayout={floats ? event => { lastDockHeight = event.nativeEvent.layout.height; setDockHeight(lastDockHeight); } : undefined}>
        {snapshot.pendingDelivery && !snapshot.confirmingDelivery && <View style={styles.inline}>
          <Text variant="footnote" style={{ color: theme.chat.mutedForeground }}>Delivery is unconfirmed.</Text>
          <DockButton testID="chat-check-delivery" title="Check delivery" disabled={!live} onPress={() => void deliver(snapshot.pendingDelivery!, 'check')} />
          {/* Without its photos it would be another message. */}
          {!chatDrafts.lostPhotos(snapshot.pendingDelivery) && <DockButton testID="chat-retry-delivery" title="Retry same message" disabled={!live} onPress={() => void deliver(snapshot.pendingDelivery!, 'retry')} />}
        </View>}
        {view?.questions.map(question => <QuestionCard key={question.id} question={question} begun={chatPlaces.begun(viewer, question.id)} onBegun={begun => chatPlaces.begin(viewer, question.id, begun)} disabled={disabled || busy} onAnswer={answer => void act(() => chat.answer(panelId, question.id, answer))} />)}
        {view?.permissions.map(permission => <ApprovalCard key={permission.id} permission={permission} agent={agent} disabled={disabled || busy} onAnswer={optionId => void act(() => chat.permission(panelId, permission.id, optionId))} />)}
        {queued.length > 0 && <QueueList queue={queued} agent={agent} sending={sending?.operationId} working={working} steers={view?.sendNowSteers} sendingNow={queued.some(item => item.operationId === sendingNow) ? sendingNow : undefined} disabled={disabled}
          takingBack={takingBack} label={queuedLabel} onSendNow={operationId => void sendNow(operationId)} onRemove={operationId => void act(() => chat.unqueue(panelId, operationId))} onEdit={editQueued} />}
        {voice.audio ? <VoiceAudio {...voice.audio} /> : null}
        {dictation.saved ? <VoiceSavedNotice /> : null}
        {voice.error ? <VoiceMessage testID="chat-voice-error" variant="chat" message={voice.error} onDismiss={voice.clearError} /> : null}
        {/* A recording keeps the box it was started in, and its keys. */}
        <View>
        {voice.phase === 'idle' && !live && offline ? offline : <>
        {uploads ? <UploadReceipts receipts={receipts} onCancel={uploads.cancel} onRetry={uploads.retry} landed="Attached" /> : null}
        <ChatCommandList chat={chat} panelId={panelId} trigger={menu.open} view={view} onPick={pick} />
        <ContentReceiver accepts={canUploadFiles ? ANY_FILE : IMAGES_ONLY} enabled={!disabled && canAttach} radius={24} onReceive={content => void receive(content)}>
        <ChatTabComposer box={box} agent={agent} placeholder={placeholder ?? composerPlaceholder(view?.mentions, { session, phone: true })}
          disabled={disabled} pending={pending || attachmentsPending} stopped={view?.status === 'stopped'} working={working} canStop={!busy && live} canAttach={canAttach} takesFiles={canUploadFiles}
          model={labels.model} effort={labels.effort}
          riskyMode={riskyMode} canConfigure={!!view?.controls.length} settings
          marks={marksOf(snapshot.draft)} caret={caret}
          onDraft={draftChanged} onCaret={caretMoved} onAttach={() => { if (canUploadFiles) setAttaching(true); else void attachImages(); }} onRemoveAttachment={id => chatDrafts.photoRemoved(viewer, id)} onSettings={() => setSettings(true)} onStop={() => void act(() => chat.cancel(panelId))}
          onSubmit={() => runtime.thread.composer.send()}
          voice={voice} onSetupVoice={() => dictation.openSetup()} onVoiceOptions={dictation.openOptions} />
        </ContentReceiver>
        </>}
        </View>
        <DictationSheets sheets={dictation} voice={voice} />
        {canUploadFiles && <AttachSheet visible={attaching} onClose={() => setAttaching(false)} onPick={source => void pickFrom(source)} note="They go with your message." />}
      </View>}
      <PictureViewer pictures={viewing?.pictures ?? []} open={viewing?.at ?? null} onClose={() => setViewing(undefined)} />
      {editing && chat.editMessage && <EditMessageSheet edit={editing} disabled={editable !== editing.generation}
        onClose={() => setEditing(undefined)} onSend={text => chat.editMessage!(panelId, editing.generation, editing.messageId, text)} />}
      {picking && <ResumeSheet chat={chat} panelId={panelId} onClose={() => setPicking(false)} />}
      {selecting === undefined ? null : <MessageTextSheet text={selecting} onClose={() => setSelecting(undefined)} />}
      {/* On iPhone the settings are the system's own sheet (below); this one is Android's. */}
      <ComposerSheet visible={settings && !nativeMenus} onClose={() => setSettings(false)} testID="chat-settings-sheet">
        <ChatTabSettings arranged={arranged} disabled={disabled || busy || view?.status !== 'idle'} configure={(id, value) => void act(() => chat.configure(panelId, id, value))} />
      </ComposerSheet>
    </ThreadPrimitive.Root>
  </AssistantRuntimeProvider>;
}

const NO_MESSAGES: readonly ThreadMessage[] = [];

/** A typical row's height: a low guess draws rows far past the screen before the chat shows. */
const ROW_HEIGHT = 180;

/** The floating box's height when a chat last showed, so the next one is laid out once. */
let lastDockHeight = 0;

/** A screen's slide, and a little. */
const FOCUS_AFTER_MS = 450;

/** How long a message the computer has confirmed may take to show. */
const SHOWS_WITHIN_MS = 2_000;

/** Points the right stick scrolls the conversation per step. */
const SCROLL_STEP = 40;

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  pad: { padding: 12 },
  centered: { alignSelf: 'center' },
  rows: { paddingHorizontal: CHAT_LIST.side, paddingTop: CHAT_LIST.top, paddingBottom: 18 - CHAT_LIST.gap },
  row: { paddingBottom: CHAT_LIST.gap },
  bones: { gap: CHAT_LIST.gap },
  // Tall enough to hold the button (12 + 36 + its 4pt hit slop): a touch outside a view's bounds can miss it.
  latest: { position: 'absolute', left: 0, right: 0, height: 56 },
  earlier: { alignSelf: 'center', marginBottom: 8 },
  newer: { alignSelf: 'center', marginTop: 8 },
  error: { marginHorizontal: 12, marginTop: 8, padding: 10, borderWidth: 1, borderRadius: 8 },
  dock: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 6, gap: 8 },
  floating: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  inline: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
});
