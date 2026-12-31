import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect, useEffectEvent, useLayoutEffect, useState, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { canClose } from '@shared/approvalReceipts';

import { useDaemon } from '@/daemon';
import { Empty } from '@/features/home/HomeNotes';
import { useBoard } from '@/features/home/useBoard';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { approvalViews } from '@/features/duo/ThumbRail';
import { ConnectionBar } from '@/features/hosts/ConnectionStatus';
import { KeepsSidebar, useFolded, useSidebarInset } from '@/features/layout/BesideColumn';
import { useKeyboardEnd } from '@/features/layout/useKeyboardEnd';
import { useAvoidsKeyboard, useWideLayout } from '@/features/layout/wideLayout';
import { useNotifyShared } from '@/features/notify/hooks';
import { cardOf as approvalCard } from '@/features/notify/replyDrafts';
import { useJourneyMark, useScreenJourney } from '@/features/perf/usePerfMarks';
import { useSessionView } from '@/features/sessions/hooks';
import { TerminalScreen, type OwnTab } from '@/features/terminal/TerminalScreen';
import { useTheme } from '@/theme';
import { BottomGap, ErrorState, KeyboardAvoider, Skeleton, SkeletonSwap, Text } from '@/ui';

import { barFitsWhileAnswering } from './answerInPlace';
import { AnsweringProvider, useAnswerTarget } from './Answering';
import { OnwardFooter } from './ApprovalFooter';
import { ApprovalDeck, DeckStepTouch, useApprovalDeck } from './ApprovalDeck';
import { usePendingApproval, useShownApproval } from './approvalDeckStore';
import { ApprovalNav, ApprovalStrip, NavButton } from './ApprovalNav';
import { ApprovalPage } from './ApprovalPage';
import { useApprovalSort } from './approvalSortPreference';
import { approvalParams, approvalWorkspace, isResolved, type ApprovalList, type ApprovalWorkspace } from './approvals';
import { questionRowKey, withoutHeld } from './archiveHold';
import { showTrashMenu, useCloseNow } from './CloseWithMessage';
import type { ApprovalPart } from './approvalRules';
import { approvalStops, keptInPlace, onwardFrom, orderKey, stopKey, walkApprovals, type ApprovalStop } from './approvalWalk';
import { openFromApprovals } from './openApproval';
import { useAfterWords, useHeldVoice } from './ReplyVoice';
import { sessionWaitingApprovals } from './sessionApprovals';
import { useSessionTodoScope } from './useSessionTodoScope';

/**
 * One approval, under a bar with Back, "1 of N" and arrows to the one before and after it, on
 * every machine the Approvals list shows. Opened from a Session (`sessionId`), it steps through
 * that Session's alone. `list` is the one of Approvals' lists it steps through. On a tablet the
 * tabs of the Session or Pane that asked follow it; `hintPaneId` is the Pane a push alert named,
 * shown there when the item can't be read. The approval is a deck (ApprovalDeck): a sideways flick,
 * or the arrows, move to the one before or after it on the UI thread, and the route follows.
 */
export function ApprovalScreen({ notifyId, hintPaneId, list = 'waiting', sessionId }: { notifyId: string; hintPaneId?: string; list?: ApprovalList; sessionId?: string }) {
  useScreenJourney('approval', notifyId);
  const { profile } = useDaemon();
  const shared = useNotifyShared();
  // The tab open beside the approval, as the workspace reads it ('approval' or none: the approval).
  const { panelId } = useLocalSearchParams<{ panelId?: string }>();
  const { feeds, notice, retry } = useHomeFeeds({ active: useIsFocused() });
  const { board, archiving } = useBoard(feeds);
  const sort = useApprovalSort(state => state.sort);
  const wide = useWideLayout(state => state.wide);
  // Read on every approval screen (hooks can't be skipped), used only when one was opened from a Session.
  const todos = useSessionTodoScope(sessionId ?? '');
  const inSession = sessionId !== undefined;
  const waitingStops: ApprovalStop[] = inSession
    ? sessionWaitingApprovals(withoutHeld(shared.data, archiving.hidden, profile.id), sessionId, todos).map(item => ({ id: item.id, machineKey: profile.id }))
    : approvalStops(board, 'waiting', sort);
  const stops = list === 'waiting' ? waitingStops : approvalStops(board, list, sort);
  const current: ApprovalStop = { id: notifyId, machineKey: profile.id };
  // The order this approval last showed in, so one that leaves the list is followed by the one after it.
  const [before, setBefore] = useState<readonly ApprovalStop[]>([]);
  const walk = walkApprovals(stops, current, before);
  if (walk.position && orderKey(before) !== orderKey(stops)) setBefore(stops);

  const afterWords = useAfterWords();
  const closeNow = useCloseNow();
  const item = shared.data?.items.find(candidate => candidate.id === notifyId);
  // The deck's order: the list, with the approval the route names and the one stepped to kept in
  // their places once answered, so a flick from either reaches its neighbours. The deck reads the
  // order it last committed, which this render brings up to date before committing.
  const [lastDeck, setLastDeck] = useState<readonly ApprovalStop[]>(() => keptInPlace(stops, item ? [current] : [], []));
  const routeKey = stopKey(current);
  const deck = useApprovalDeck(lastDeck.map(stopKey), item ? routeKey : undefined, key => {
    const stop = deckStops.find(candidate => stopKey(candidate) === key);
    if (stop) step(stop);
  });
  useEffect(() => { if (item) deck.store.caughtUp(routeKey); }, [deck.store, routeKey, item]);
  const shownKey = useShownApproval(deck.store, routeKey);
  // The one on screen, and one stepped to that React hasn't been told of yet (its motion is still playing).
  const pendingKey = usePendingApproval(deck.store);
  const stepped = lastDeck.filter(stop => stopKey(stop) === shownKey || stopKey(stop) === pendingKey);
  const deckStops = keptInPlace(stops, [...(item ? [current] : []), ...stepped], lastDeck);
  if (orderKey(lastDeck) !== orderKey(deckStops)) setLastDeck(deckStops);
  const order = deckStops.map(stopKey);

  const step = (stop: ApprovalStop) => {
    if (stop.machineKey === profile.id) router.setParams(approvalParams(stop.id));
    // This one belongs to the machine being left, so it goes rather than sit under the switch. A
    // recording here ends first, and its words go into this approval before the switch closes it.
    else afterWords(() => openFromApprovals(stop, list, profile.id, 'replace'));
  };
  // From one its agent has, Next approval goes to what waits on the person, not to another that waits on an agent.
  const stepOnward = list !== 'agent' ? step : (stop: ApprovalStop) => {
    if (stop.machineKey === profile.id) router.setParams({ ...approvalParams(stop.id), list: undefined });
    else afterWords(() => openFromApprovals(stop, 'waiting', profile.id, 'replace'));
  };
  // Each approval's open part, kept here for the folded Duo, whose strip picks it outside the page.
  const [parts, setParts] = useState<Readonly<Record<string, ApprovalPart>>>({});
  const partOf = (id: string): ApprovalPart => parts[id] ?? 'questions';
  const showPart = (id: string, part: ApprovalPart) => setParts(current => ({ ...current, [id]: part }));
  const folded = useFolded();
  // How each mounted page opens one of its parts, for the strip.
  const [openers] = useState(() => new Map<string, (part: ApprovalPart) => void>());
  const leave = () => {
    if (inSession && router.canGoBack()) router.back();
    else router.dismissTo('/');
  };
  // Short enough for the bar's right half at any text size; the button's label says "All done" too.
  const leaveTitle = inSession ? 'Back to Session' : 'Back to Sessions';

  // While the item is loading or gone, the alert's Pane stands in. The asker of one opened already finished may be gone, so nothing mounts beside it.
  // Built at every width, so a fold keeps one tree and the page its state; on a phone's width the approval shows alone.
  const found: ApprovalWorkspace = item ? (isResolved(item) ? { kind: 'none' } : approvalWorkspace(item)) : shared.data || shared.isError ? approvalWorkspace(undefined, hintPaneId) : { kind: 'none' };
  // The one this approval was first read with stays until another shows: an answer, or a relay, would draw the page anew.
  const [opened, setOpened] = useState<{ id: string; workspace: ApprovalWorkspace } | null>(null);
  if (item && opened?.id !== item.id) setOpened({ id: item.id, workspace: found });
  const workspace = opened?.id === notifyId ? opened.workspace : found;
  useJourneyMark('approval', `workspace=${workspace.kind}`, true, true);

  let content: ReactNode = null;
  const onDeck = item !== undefined && shared.data !== undefined;
  if (item && shared.data) {
    const snapshot = shared.data;
    const cardOf = (key: string) => {
      const stop = deckStops.find(candidate => stopKey(candidate) === key);
      const card = stop?.machineKey === profile.id ? snapshot.items.find(candidate => candidate.id === stop.id) : undefined;
      return stop && card ? { stop, card } : null;
    };
    // An approval on another machine draws as loading: once the deck rests on it, the screen opens it there.
    const renderCard = (key: string) => {
      const found = cardOf(key);
      if (!found) return <PageSkeleton />;
      // Next approval goes where a swipe left and the down arrow go: the deck's next still listed.
      const walk = { ...walkApprovals(stops, found.stop, before), onward: list === 'agent' ? walkApprovals(waitingStops, found.stop, []).onward : onwardFrom(deckStops, stops, found.stop) };
      return <StartsOver key={found.card.id} onStart={() => showPart(found.card.id, 'questions')}><ApprovalPage item={found.card} shared={snapshot} walk={walk} beside={wide && workspace.kind !== 'none'}
        rail={folded} opens={open => { if (open) openers.set(found.card.id, open); else openers.delete(found.card.id); }} part={partOf(found.card.id)} onPart={part => showPart(found.card.id, part)} onStep={stepOnward} onLeave={leave} leaveTitle={leaveTitle} onRefresh={() => shared.refetch()} /></StartsOver>;
    };
    content = <ApprovalDeck deck={deck} routeId={routeKey} order={order} renderCard={renderCard} isDone={key => (cardOf(key)?.card.state ?? 'waiting') !== 'waiting'} />;
  } else if (shared.data) {
    content = (
      <View style={styles.fill}>
        <View style={[styles.fill, styles.centered]}><Empty testID="approval-gone" icon={{ ios: 'checkmark', android: 'check' }} title="No longer waiting" message="This approval was dealt with, or is too old to show here." /></View>
        <OnwardFooter walk={walk} onStep={step} onLeave={leave} leaveTitle={leaveTitle} />
      </View>
    );
  } else if (shared.isError) {
    content = <View testID="approval-error" style={[styles.fill, styles.pad]}><ErrorState title="Couldn’t read Approvals" error={shared.error} onRetry={() => void shared.refetch()} /></View>;
  }
  // The card draws from the Approvals snapshot the phone saved, so a skeleton shows only before the first one this machine ever sent.
  const body = <AnsweringProvider><SkeletonSwap loading={content === null} skeleton={<PageSkeleton />} style={styles.fill}>{content}</SkeletonSwap></AnsweringProvider>;
  // The bar follows the deck, which is ahead of the route while stepping.
  const shown = deckStops.find(stop => stopKey(stop) === shownKey) ?? current;
  // The approval on screen: its mic records, and the floating button comes back to it in place. The deck keeps its
  // neighbours mounted, so the hold follows the one shown.
  useHeldVoice(approvalCard(shown.machineKey, shown.id));
  const shownWalk = onDeck ? walkApprovals(stops, shown, before) : walk;
  const at = order.indexOf(shownKey);
  const { previous, next } = onDeck ? { previous: at > 0 ? deckStops[at - 1] : null, next: at >= 0 ? deckStops[at + 1] ?? null : null } : walk;
  const arrow = (dir: 1 | -1, button: ReactNode) => (onDeck ? <DeckStepTouch deck={deck} dir={dir} enabled={(dir === 1 ? next : previous) !== null}>{button}</DeckStepTouch> : button);
  const press = (dir: 1 | -1, stop: ApprovalStop | null) => {
    if (!stop) return;
    if (onDeck) deck.step(dir);
    else step(stop);
  };
  // The trash button's Close now: the approval on screen is held for Undo like a swiped row, then closed; the screen moves on at once.
  const shownItem = onDeck && shown.machineKey === profile.id ? shared.data?.items.find(candidate => candidate.id === shown.id) : undefined;
  // Only while the approval is the tab on screen: beside the Pane's tabs, another can be open in its place.
  const approvalShown = !wide || workspace.kind === 'none' || (panelId ?? 'approval') === 'approval';
  const dismissable = shownItem && approvalShown && canClose(shownItem) && !archiving.hidden.has(questionRowKey(profile.id, shownItem.id));
  const dismiss = dismissable ? () => showTrashMenu(shownItem, 'page', () => {
    closeNow(shownItem);
    // Only to one on this machine: another machine's opens under its own frame, which sends what this one holds at once.
    if (next?.machineKey === profile.id) press(1, next);
    else if (previous?.machineKey === profile.id) press(-1, previous);
    else leave();
  }) : undefined;
  const bar = (
    <>
    <ApprovalBar>
      <ApprovalNav testID="approval-back">
        {dismiss ? <NavButton testID="approval-dismiss" label="Dismiss approval" ios="trash" android="delete" onPress={dismiss} /> : null}
        {shownWalk.position ? <Text testID="approval-position" variant="rowDetail" tone="muted" maxScale={1.3}>{shownWalk.position}</Text> : null}
        {arrow(-1, <NavButton testID="approval-previous" label="Previous approval" ios="chevron.up" android="keyboard_arrow_up" disabled={!previous} onPress={() => press(-1, previous)} />)}
        {arrow(1, <NavButton testID="approval-next" label="Next approval" ios="chevron.down" android="keyboard_arrow_down" disabled={!next} onPress={() => press(1, next)} />)}
      </ApprovalNav>
      <ConnectionBar notice={notice} onRetry={retry} />
    </ApprovalBar>
    <ApprovalStrip testID="approval-back" low parts={folded && shownItem ? approvalViews(shownItem, partOf(shownItem.id), part => openers.get(shownItem.id)?.(part)) : []} />
    </>
  );
  return <Workspace workspace={workspace} bar={bar} body={body} />;
}

/** Runs `onStart` before the page it holds is first seen: a page drawn anew starts on its questions. */
function StartsOver({ onStart, children }: { onStart: () => void; children: ReactNode }) {
  const start = useEffectEvent(onStart);
  useLayoutEffect(() => start(), []);
  return children;
}

function ApprovalBar({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const answering = useAnswerTarget() !== null;
  const keyboard = useKeyboardEnd();
  const { height } = useWindowDimensions();
  // Too short for the bar and the answer box above the keyboard (a phone on its side): the box keeps the room.
  if (answering && keyboard > 0 && !barFitsWhileAnswering(height, keyboard, insets.top)) return null;
  return <View style={{ paddingTop: insets.top, backgroundColor: colors.background }}>{children}</View>;
}

/** The approval by itself, or as the first tab before its Session's or asking Pane's, which show beside the docked Home. */
function Workspace({ workspace, bar, body }: { workspace: ApprovalWorkspace; bar: ReactNode; body: ReactNode }) {
  const { colors } = useTheme();
  const avoidsKeyboard = useAvoidsKeyboard();
  // On the folded iPhone Duo the approval keeps the sidebar for Back, as its answer has a text box: the page and the box stop at it.
  const sidebar = useSidebarInset();
  if (workspace.kind === 'none') {
    // Around the bar too, so it knows when the answer box is open.
    return (
      <AnsweringProvider>
      <KeepsSidebar>
      <KeyboardAvoider testID="approval-screen" enabled={avoidsKeyboard} style={[styles.fill, { backgroundColor: colors.background }, sidebar]}>
        {bar}
        {body}
        <BottomGap />
      </KeyboardAvoider>
      </KeepsSidebar>
      </AnsweringProvider>
    );
  }
  const leading: OwnTab = { tab: { id: 'approval', title: 'Approval', icon: { ios: 'checkmark.circle', android: 'check_circle' } }, body };
  if (workspace.kind === 'session') return <SessionWorkspace key={workspace.sessionId} sessionId={workspace.sessionId} paneId={workspace.paneId} topBar={bar} leading={leading} />;
  return <TerminalScreen key={workspace.paneId} paneId={workspace.paneId} topBar={bar} leading={leading} />;
}

/**
 * The Session's workspace Pane from the first frame, its saved tabs included, with the Session's
 * chat tab added when the Session is read. One screen throughout, so the card keeps its state and
 * place. A host that can't read the Session still shows its workspace Pane's tabs.
 */
function SessionWorkspace({ sessionId, paneId, topBar, leading }: { sessionId: string; paneId: string; topBar: ReactNode; leading: OwnTab }) {
  const view = useSessionView(sessionId);
  return <TerminalScreen paneId={view.data?.internalSession.id ?? paneId} session={view.data} topBar={topBar} leading={leading} />;
}

/** The page's footprint before the first snapshot: its origin, title, two lines of why, the parts and three options. */
function PageSkeleton() {
  return (
    <View testID="approval-skeleton" accessible accessibilityLabel="Loading the approval" style={[styles.fill, styles.pad]}>
      <Skeleton width="55%" height={12} />
      <Skeleton width="85%" height={24} style={styles.boneTitle} />
      <Skeleton width="95%" height={14} />
      <Skeleton height={40} radius={20} style={styles.boneTitle} />
      <Skeleton height={168} radius={16} style={styles.boneTitle} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  centered: { justifyContent: 'center' },
  pad: { paddingHorizontal: 16, paddingTop: 4 },
  boneTitle: { marginTop: 10 },
});
