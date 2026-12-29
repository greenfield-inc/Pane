import * as Linking from 'expo-linking';
import { router, Stack, useIsFocused, useNavigationContainerRef } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { createContext, use, useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { BackHandler, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { RunpanePanelOpenRequest, RunpanePanelOpenResult } from '@shared/types/runpaneOrchestration';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import type { NotifyItem } from '@shared/types/notify';
import type { SessionFile } from '@shared/types/sessionFiles';
import { isHostLocalUrl } from '@shared/utils/browserUrl';

import { useDaemon, useInvokeMutation, useReadOnlyHost } from '@/daemon';
import { useTheme, viewerColors } from '@/theme';
import { ErrorState, Icon, pressedOpacity, Text, toastFailure } from '@/ui';
import type { IconProps } from '@/ui/Icon';
import { showToast } from '@/ui/toast';

import { nearestIs } from '../app/reopenScreen';
import { goBack } from '../app/goBack';
import { useOwnsBack } from '../app/backOwner';
import { addToChatDraft } from '../chatTab/chatDraftAdditions';
import { composerDraftStore, draftKey } from '../composer/composerDrafts';
import { insertAtSelection } from '../composer/insertText';
import { Focusable } from '../controller/Focusable';
import { useControllerActions } from '../controller/useControllerActions';
import { Empty, useClock } from '../home/HomeNotes';
import { ConnectionBar } from '../hosts/ConnectionStatus';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { dictatesReply } from '../approvals/QuestionsPart';
import { useHeldVoice } from '../approvals/ReplyVoice';
import { useVoiceReply, VoiceReplyExtras, VoiceReplyRow } from '../approvals/VoiceReply';
import { BesideColumn } from '../layout/BesideColumn';
import { useWideLayout } from '../layout/wideLayout';
import { LinkPane } from '../links/LinkPane';
import { useMachines } from '../machines/useMachines';
import { useNotifyShared } from '../notify/hooks';
import { useApprovalReply } from '../notify/replyDrafts';
import { useHandOver } from '../pages/FileCard';
import { handOverTitle, isTooLargeToSend } from '../pages/fileDoc';
import { FileDoc, PageSkeleton, UrlDoc } from '../pages/StaticPage';
import { useDoc, type DocSource } from '../pages/useDoc';
import { useSessionView } from '../sessions/hooks';
import { shareText } from '../share/share';
import { StateScreen } from '../tabs/StateScreen';
import { tabView } from '../terminal/panels';
import { FileFlow } from './FileFlow';
import { FactsText } from './FileTiles';
import { useFileMachine, useSessionFiles } from './hooks';
import { approvalFile, askAbout, distinctFiles, fileFacts, fileIcon, fileKey, isFarLocalPage, isPicture, type FileFacts } from './sessionFiles';
import { dotWindow, filesWithOpen, openOnLabel, type OpenFile } from './viewerRules';

/** Text on the bars stops growing here. */
const MAX_TEXT_SCALE = 1.3;

/** The files the viewer moves through, as their list is now, and the Session they can be asked about in. */
export function useViewedFiles(sessionId: string | undefined, notifyId: string | undefined) {
  const { profile } = useDaemon();
  const list = useSessionFiles(sessionId);
  const shared = useNotifyShared();
  if (notifyId === undefined) return { files: list.files, sessionId, loaded: list.data !== undefined, read: list };
  const item = shared.data?.items.find(candidate => candidate.id === notifyId);
  return {
    item,
    files: distinctFiles((item?.links ?? []).flatMap(link => approvalFile(item!, link, profile.label) ?? [])),
    sessionId: item?.source.session?.id,
    loaded: shared.data !== undefined,
    read: shared,
  };
}

/**
 * A Session's or an approval's files, one at a time, dark in both themes: swipe between them, open
 * one at full size to scroll and zoom it, share it, open it on the computer, or ask its Session
 * about it. The list stays live underneath, and the open file stays put while it changes.
 */
export function FileViewerScreen({ sessionId, notifyId, file }: { sessionId?: string; notifyId?: string; file: string }) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { live, notice, retry } = useConnectionPresence();
  const viewed = useViewedFiles(sessionId, notifyId);
  const [open, setOpen] = useState<OpenFile>({ key: file, index: 0 });
  const [full, setFull] = useState(false);
  /** A picture file open in the full-screen viewer. */
  const picture = useState(false);
  const focused = useIsFocused();
  const wide = useWideLayout(state => state.wide);
  const now = useClock();

  const files = filesWithOpen(viewed.files, open);
  const at = files.findIndex(candidate => fileKey(candidate) === open.key);
  const shown = at < 0 ? undefined : files[at];
  if (shown && (open.file !== shown || open.index !== at)) setOpen({ key: open.key, index: at, file: shown });
  const show = (index: number) => {
    const next = files[index];
    if (next) setOpen({ key: fileKey(next), index, file: next });
  };
  useControllerActions('tab', { 'cycle-tab-prev-a': () => show(at - 1), 'cycle-tab-next-d': () => show(at + 1) }, focused);

  // Back leaves full size first, as its X does.
  const takesBack = full && focused;
  useOwnsBack(takesBack);
  useEffect(() => {
    if (!takesBack) return undefined;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { setFull(false); return true; });
    return () => back.remove();
  }, [takesBack]);

  let body: ReactNode = null;
  if (shown) {
    body = (
      <FileFlow files={files} at={at} full={full} onAt={show} onFull={() => (shown.path && isPicture(shown.path) ? picture[1](true) : setFull(true))}>
        {(candidate, { open: isOpen, near, onZoomed }) => <FilePage file={candidate} viewer={isOpen ? picture : undefined} open={isOpen} near={near} offline={!live} onZoomed={full ? onZoomed : undefined} />}
      </FileFlow>
    );
  } else {
    body = <Plain>{viewed.loaded
      ? <Empty testID="viewer-gone" icon={{ ios: 'doc.questionmark', android: 'draft' }} title="Not listed any more" message="This file was removed, or is too old for the list." />
      : viewed.read.isError ? <ErrorState title="Couldn’t read the files" error={viewed.read.error} onRetry={() => void viewed.read.refetch()} />
      : <PageSkeleton testID="viewer-skeleton" label="Loading the file" />}</Plain>;
  }
  return (
    <View testID="viewer-screen" style={[styles.fill, { backgroundColor: viewerColors.background, paddingBottom: insets.bottom }]}>
      {/* At full size a swipe from the edge would leave the viewer: the X goes back one step. */}
      <Stack.Screen options={{ gestureEnabled: !full }} />
      {/* Beside the docked Home the status bar sits over both and keeps the theme's icons, so the
          viewer's part of it takes the theme's background, as Home's does: dark icons never sit on black. */}
      {focused && !wide ? <StatusBar style="light" /> : null}
      {wide ? <View testID="viewer-status-strip" style={{ height: insets.top, backgroundColor: colors.background }} /> : null}
      {/* On the folded iPhone Duo the bar keeps clear of the status column; the pager below runs the full width. */}
      <BesideColumn>
      <View style={[styles.bar, { paddingTop: (wide ? 0 : insets.top) + 2 }]}>
        <Round testID={full ? 'viewer-close-full' : 'viewer-back'} label={full ? 'Close full size' : 'Back'} icon={full ? { ios: 'xmark', android: 'close' } : { ios: 'chevron.left', android: 'arrow_back' }} size={40} onPress={full ? () => setFull(false) : goBack} />
        <View testID="viewer-title" accessible accessibilityRole="header" style={styles.fill}>
          <Text variant="headline" maxScale={MAX_TEXT_SCALE} numberOfLines={1} style={styles.text}>{shown?.label ?? ''}</Text>
          {shown ? <FactsText facts={viewerFacts(shown, now)} maxScale={MAX_TEXT_SCALE} style={styles.muted} /> : null}
        </View>
        {/* Leaving full size to reach these would draw the page again from its top. */}
        {shown && full ? <Actions key={fileKey(shown)} file={shown} sessionId={viewed.sessionId} /> : null}
        {shown ? <Place at={at} files={files} onAt={show} /> : null}
      </View>
      </BesideColumn>
      <ConnectionBar viewer notice={notice} onRetry={retry} />
      {body}
      {shown && !full ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.dots}>
          {dotWindow(files.length, at).map(index => <View key={index} style={[styles.dot, index === at && styles.dotOn]} />)}
        </View>
      ) : null}
      {/* An approval's recording stays in reach at full size too. */}
      {shown && viewed.item && dictatesReply(viewed.item)
        ? <VoiceActions item={viewed.item} full={full}>{mic => <Actions key={fileKey(shown)} file={shown} sessionId={viewed.sessionId} mic={mic} onFull={() => setFull(true)} />}</VoiceActions>
        : shown && !full ? <Actions key={fileKey(shown)} file={shown} sessionId={viewed.sessionId} onFull={() => setFull(true)} /> : null}
    </View>
  );
}

/** The line under the title. Where the file is comes before who added it, so the time stays last. */
function viewerFacts(file: SessionFile, now: number): FileFacts {
  const { lead, time } = fileFacts(file, now);
  return { lead: file.elsewhere ? `${lead} · on ${file.machine}` : lead, time };
}

/** A listed file as it is read: over a connection of its own when it is on another computer. */
function docSource(file: SessionFile, machine: RemotePaneConnectionProfile | null, here: RemotePaneConnectionProfile): DocSource {
  return { path: file.path ?? '', approval: file.approval, machine: machine && machine.id !== here.id ? machine : undefined };
}

/** False while the actions sit hidden under the recording: they take no touch or controller focus. */
const ActionsLive = createContext(true);

/**
 * An approval's file: its reply's mic leads the actions. Recording, the reply's recording row takes
 * their place, in the same footprint, and the words go into the approval's reply box. At full size
 * only the recording row shows, while there is one.
 */
function VoiceActions({ item, full, children }: { item: NotifyItem; full: boolean; children: (mic: ReactNode) => ReactNode }) {
  const { card } = useApprovalReply(item);
  // A file opened over the approval is on screen for it: its mic records into the approval's reply.
  useHeldVoice(card);
  const reply = useVoiceReply(item, card, goBack);
  const away = reply.shows !== 'mic';
  const mic = <Action testID="voice-reply-mic" label={reply.mic.look === 'setup' ? 'Set up dictation' : 'Reply by voice'} busy={reply.mic.press === null} icon={{ ios: 'mic', android: 'mic' }} onPress={reply.press} />;
  return (
    <>
      <View style={styles.voiceError}><VoiceReplyExtras reply={reply} look="viewer" /></View>
      {full ? (away ? <View style={styles.voiceAlone}><VoiceReplyRow reply={reply} look="viewer" /></View> : null) : (
        <View>
          <View style={away && styles.gone} pointerEvents={away ? 'none' : 'auto'} accessibilityElementsHidden={away} importantForAccessibility={away ? 'no-hide-descendants' : 'auto'}>
            <ActionsLive value={!away}>{children(mic)}</ActionsLive>
          </View>
          {away ? <View style={styles.voice}><VoiceReplyRow reply={reply} look="viewer" /></View> : null}
        </View>
      )}
    </>
  );
}

/** The actions of a file at full size: Share and Ask about it alone, small, in the bar at the top. */
const InBar = createContext(false);

/** What can be done with a file, in a row under it with Full size, or without `onFull` in the bar over one at full size. */
function Actions({ file, sessionId, mic, onFull }: { file: SessionFile; sessionId: string | undefined; mic?: ReactNode; onFull?: () => void }) {
  const machine = useFileMachine(file);
  const { profile } = useDaemon();
  // The page's own read. The phone can't share a file it can't have; an agent can still read one that is only too large.
  const { data: read } = useDoc(docSource(file, machine, profile), file.path !== undefined && machine !== null);
  const missing = read?.kind === 'missing';
  const share = missing ? null : <ShareAction file={file} />;
  const ask = sessionId && (!missing || isTooLargeToSend(read)) ? <AskAction sessionId={sessionId} file={file} /> : null;
  if (!onFull) return <InBar value>{share}{ask}</InBar>;
  return (
    <View style={styles.actions}>
      {mic}
      {share}
      <OpenOnComputer file={file} />
      <OpenInBrowser url={file.url} />
      {ask}
      <Action testID="viewer-full" label="Full size" icon={{ ios: 'arrow.up.left.and.arrow.down.right', android: 'open_in_full' }} onPress={onFull} />
    </View>
  );
}

/** "3 / 8", which a screen reader moves through by swiping up and down on it. */
function Place({ at, files, onAt }: { at: number; files: readonly SessionFile[]; onAt: (index: number) => void }) {
  return (
    <View
      testID="viewer-place"
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="File"
      accessibilityValue={{ text: `${at + 1} of ${files.length}, ${files[at].label}` }}
      accessibilityActions={[{ name: 'increment', label: 'Next file' }, { name: 'decrement', label: 'Previous file' }]}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => onAt(at + (actionName === 'increment' ? 1 : -1))}
      style={styles.place}
    >
      <Text variant="rowDetail" maxScale={MAX_TEXT_SCALE} style={[styles.text, styles.placeText]}>{`${at + 1} / ${files.length}`}</Text>
    </View>
  );
}

/** A file itself, in the app's theme. Web pages load only while open, so a swipe past one visits nothing. */
export function FilePage({ file, open, near, offline, onZoomed, viewer }: { file: SessionFile; open: boolean; near: boolean; offline: boolean } & Pick<ComponentProps<typeof FileDoc>, 'onZoomed' | 'viewer'>) {
  const { colors } = useTheme();
  const machine = useFileMachine(file);
  const { profile } = useDaemon();
  if (isFarLocalPage(file) || (file.path && !machine)) {
    return <Plain><StateScreen testID="viewer-elsewhere" icon={{ ios: 'desktopcomputer', android: 'desktop_windows' }} title={`It is on ${file.machine}`} message={machine ? `This page runs on ${file.machine}. Connect this phone to ${file.machine} to see it.` : `This phone isn’t paired with ${file.machine}. Pair it to see the file here, or open it in Pane there.`} /></Plain>;
  }
  if (file.path ? !near : !open) return <Plain><View style={styles.waiting}><Icon {...fileIcon(file)} size={40} color={colors.textMuted} /></View></Plain>;
  if (file.path) {
    return (
      <LinkPane value={file.elsewhere ? { elsewhere: file.machine } : { paneId: file.paneId }}>
        <Plain><FileDoc {...docSource(file, machine, profile)} offline={offline} onZoomed={onZoomed} viewer={viewer} /></Plain>
      </LinkPane>
    );
  }
  return <Plain><UrlDoc url={file.url ?? ''} offline={offline} /></Plain>;
}

/** The theme's own page behind a file, over the viewer's dark. */
function Plain({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return <View style={[styles.fill, { backgroundColor: colors.background }]}>{children}</View>;
}

function ShareAction({ file }: { file: SessionFile }) {
  const machine = useFileMachine(file);
  const { profile } = useDaemon();
  const { handOver, busy } = useHandOver(docSource(file, machine, profile), note => showToast({ message: note }));
  if (file.path && !machine) return null;
  // Android saves a file to a folder; a link goes to the share sheet on both.
  const saves = Platform.OS === 'android' && file.path !== undefined;
  return <Action testID="viewer-share" label={file.path ? handOverTitle(Platform.OS) : 'Share'} busy={busy} icon={saves ? { ios: 'square.and.arrow.down', android: 'download' } : { ios: 'square.and.arrow.up', android: 'share' }} onPress={() => { if (file.path) void handOver(); else shareText({ url: file.url ?? '' }); }} />;
}

/** Opens the file as a tab of its Pane on the computer, which stays as it is there: Pane isn't brought to the front. */
function OpenOnComputer({ file }: { file: SessionFile }) {
  const { profile } = useDaemon();
  const readOnly = useReadOnlyHost();
  const os = useMachines().find(machine => machine.current)?.os;
  const opening = useInvokeMutation<[RunpanePanelOpenRequest], RunpanePanelOpenResult>('runpane:panels:open', { invalidates: ['panels:list'] });
  const { paneId, path, url, label } = file;
  if (!paneId || readOnly || file.elsewhere) return null;
  const open = () => opening.mutate([{ paneId, ...(path ? { filePath: path } : { url }), title: label, source: 'user' }], {
    onSuccess: () => showToast({ message: `Opened as a tab in Pane on ${profile.label}. Switch to Pane there to see it.`, duration: 4000 }),
    onError: error => toastFailure(`Couldn’t open ${label} on ${profile.label}`, error),
  });
  return <Action testID="viewer-open-on-computer" label={openOnLabel(os)} busy={opening.isPending} icon={{ ios: 'desktopcomputer', android: 'desktop_windows' }} onPress={open} />;
}

/** A web page or pull request in the phone's own browser, signed in as the person is there. A page on the computer isn't there. */
function OpenInBrowser({ url }: { url: string | undefined }) {
  if (!url || isHostLocalUrl(url)) return null;
  return <Action testID="viewer-external" label="Open in the browser" icon={{ ios: 'arrow.up.right.square', android: 'open_in_new' }} onPress={() => void Linking.openURL(url).catch(() => toastFailure('Couldn’t open the link', 'No app on this phone opens it.'))} />;
}

/** Puts the file in its Session's message box and goes there. Nothing is sent. */
function AskAction({ sessionId, file }: { sessionId: string; file: SessionFile }) {
  const { profile } = useDaemon();
  const readOnly = useReadOnlyHost();
  const navigation = useNavigationContainerRef();
  const { data } = useSessionView(sessionId);
  if (readOnly || !data) return null;
  const { panel } = data;
  const ask = () => {
    const text = askAbout(file);
    if (tabView(panel) === 'chat') addToChatDraft(panel.id, { text, images: [], focus: true });
    else composerDraftStore.update(draftKey(profile.id, panel.sessionId, panel.id), draft => insertAtSelection(draft, null, text).text);
    const session = { pathname: '/session/[sessionId]', params: { sessionId, panelId: panel.id } } as const;
    // Over another Session (an alert's approval opens over it), going back to "the Session" would turn that one into this.
    if (nearestIs(navigation.getRootState(), session) === false) router.push(session);
    else router.dismissTo(session);
  };
  return <Action testID="viewer-ask" label="Ask about it" icon={{ ios: 'bubble.left', android: 'chat_bubble' }} onPress={ask} />;
}

type Glyph = Pick<IconProps, 'ios' | 'android'>;

function Round({ testID, label, icon, size, onPress }: { testID: string; label: string; icon: Glyph; size: number; onPress: () => void }) {
  return (
    <Focusable onActivate={onPress}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} hitSlop={4} onPress={onPress} style={({ pressed }) => [styles.round, { width: size, height: size, borderRadius: size / 2, opacity: pressedOpacity(pressed) }]}>
        <Icon {...icon} size={18} color={viewerColors.text} />
      </Pressable>
    </Focusable>
  );
}

function Action({ testID, label, icon, busy = false, onPress }: { testID: string; label: string; icon: Glyph; busy?: boolean; onPress: () => void }) {
  const live = use(ActionsLive);
  const press = () => { if (!busy && live) onPress(); };
  if (use(InBar)) return <Round testID={testID} label={label} icon={icon} size={40} onPress={press} />;
  return (
    <Focusable onActivate={press} enabled={live} style={styles.actionSlot}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy, disabled: busy }} disabled={busy} onPress={press} style={({ pressed }) => [styles.action, { opacity: busy ? 0.5 : pressedOpacity(pressed) }]}>
        <View style={[styles.round, styles.actionIcon]}><Icon {...icon} size={22} color={viewerColors.text} /></View>
        <Text variant="rowDetail" maxScale={MAX_TEXT_SCALE} numberOfLines={3} style={[styles.text, styles.actionText]}>{label}</Text>
      </Pressable>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingBottom: 6 },
  text: { color: viewerColors.text },
  muted: { color: viewerColors.textMuted },
  round: { alignItems: 'center', justifyContent: 'center', backgroundColor: viewerColors.fill },
  place: { height: 30, borderRadius: 15, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: viewerColors.fill },
  placeText: { fontWeight: '600', fontVariant: ['tabular-nums'] },
  waiting: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  dots: { height: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: viewerColors.dot },
  dotOn: { width: 22, backgroundColor: viewerColors.text },
  actions: { flexDirection: 'row', paddingHorizontal: 10, paddingTop: 4, paddingBottom: 8 },
  actionSlot: { flex: 1 },
  action: { alignItems: 'center', gap: 6 },
  actionIcon: { width: 50, height: 50, borderRadius: 25 },
  actionText: { fontWeight: '500', textAlign: 'center' },
  gone: { opacity: 0 },
  voiceError: { paddingHorizontal: 16 },
  voiceAlone: { paddingHorizontal: 16 },
  voice: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16 },
});
