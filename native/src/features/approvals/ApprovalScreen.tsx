import * as Haptics from 'expo-haptics';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { originLine } from '@shared/approvalReceipts';
import { isTabLink, mainTabLink, notifyAnswerCommand, type NotifyItem, type NotifyLink, type NotifySharedState, type NotifyTabLink } from '@shared/types/notify';
import { viewLive } from '@shared/utils/streamChoice';

import { useDaemon } from '@/daemon';
import { BesideColumn } from '@/features/layout/BesideColumn';
import { ControlStrip, StripBack, useControlStrip } from '@/features/layout/ControlStrip';
import { FileDoc, UrlDoc } from '@/features/pages/StaticPage';
import { ConnectionBar } from '@/features/hosts/ConnectionStatus';
import { useConnectionPresence } from '@/features/hosts/useConnectionPresence';
import { MachineBadge } from '@/features/machines/MachineBadge';
import { useMachines } from '@/features/machines/useMachines';
import { AgentPromptActions } from '@/features/notify/AgentPromptActions';
import { useNotifyCommand, useNotifyShared } from '@/features/notify/hooks';
import { type AnsweredHere, isReply, notifySheetState } from '@/features/notify/notifyQuestions';
import { accepted, QuestionForm, ReplyStatusLines, RevisionLines, SentLine } from '@/features/notify/NotifySheet';
import { Notice } from '@/features/panes/PaneKit';
import { useSessionView } from '@/features/sessions/hooks';
import { sinceLabel } from '@/features/allMachines/allMachinesList';
import { PanelTabs, type LeadingTab } from '@/features/terminal/PanelTabs';
import { LeadingBodies, type LeadingTabs, TerminalScreen } from '@/features/terminal/TerminalScreen';
import { StateScreen } from '@/features/tabs/StateScreen';
import { perfMark } from '@/features/perf/perfMarks';
import { useJourneyMark, useScreenJourney } from '@/features/perf/usePerfMarks';
import { useTheme } from '@/theme';
import { BottomGap, Button, ErrorState, Icon, KeyboardAvoider, Skeleton, SkeletonSwap, Text, toastFailure } from '@/ui';
import { useAvoidsKeyboard, useShowsBack } from '@/features/layout/wideLayout';

import { ApprovalActions, ConnectedRow, QuestionActions } from './ApprovalActions';
import { useApprovalSort } from './approvalSortPreference';
import { ApprovalDeck, useApprovalDeck, type ApprovalDeckHandle } from './ApprovalDeck';
import { useShownApproval } from './approvalDeckStore';
import { ApprovalPagerBar, PAGER_ISLAND_SPACE } from './ApprovalPager';
import { approvalKindLabel, approvalLinkTarget, linkIcon, approvalListOrder, approvalNeighbours, approvalPager, approvalParams, approvalWorkspace, connectedLink, isResolved, OLDER_MACHINE_NOTE, receiptLines, resolveSelection, summaryItemId, tabLinkOpen, type ApprovalList, type ApprovalWorkspace } from './approvals';
import { sessionApprovalOrder } from './sessionApprovals';
import { useSessionTodoScope } from './useSessionTodoScope';
import { SummaryTab } from './SummaryTab';
import { useFocusedBoxInView } from './useFocusedBoxInView';
import { ACTIVATE_GUARD_MS } from '@/features/controller/FocusScope';
import { useControllerActions } from '@/features/controller/useControllerActions';

/** The approval's own tab: always first, and it can't be closed. */
const APPROVAL_TAB = 'approval';
const SUMMARY_TAB = 'summary';
const linkTab = (index: number) => `link:${index}`;

/** Opens an item's approval screen on the machine the phone is on, stepping through the list it's in. */
function openApproval(notifyId: string, list: ApprovalList = 'waiting') {
  router.push({ pathname: '/approval/[notifyId]', params: list === 'waiting' ? { notifyId } : { notifyId, list } });
}

/** Leaves the approval for where it was opened from: most often the Approvals list on Home. */
function leaveApprovals() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/**
 * One approval at a time, drawn as tabs under a bar with Back alone, and over a pager bar with
 * Previous, "1 of N" and Next (D-36; a sideways flick on the card flips too): the
 * approval itself first, then the Explainer and each related file or page opened from it, then the
 * tabs of the Session it belongs to (its orchestrator's chat, where you can ask about it) or of
 * the Pane that asked. An item answered elsewhere steps to the next, or back home when it was the
 * last. `hintPaneId` is the Pane a push alert named, shown when the item can't be read. `list` is
 * the one of Approvals' lists it steps through: Waiting, Stale or Answered. Opened from a Session
 * (`sessionId`: its header's pill, its row's count or a Q-n in its chat), it steps through that
 * Session's waiting approvals alone (its to-dos' among them), and Back returns to the Session.
 */
export function ApprovalScreen({ notifyId, hintPaneId, list = 'waiting', sessionId }: { notifyId: string; hintPaneId?: string; list?: ApprovalList; sessionId?: string }) {
  useScreenJourney('approval', notifyId);
  const shared = useNotifyShared();
  const sort = useApprovalSort(state => state.sort);
  const scope = sessionId && list === 'waiting' ? 'session' as const : undefined;
  // Read on every approval screen (hooks can't be skipped), used only when one was opened from a Session.
  const todos = useSessionTodoScope(sessionId ?? '');
  const order = scope && sessionId ? sessionApprovalOrder(shared.data, sessionId, todos) : approvalListOrder(shared.data, list, Date.now(), sort);
  // The order this screen last showed, so an item that vanishes is followed by the one after it.
  const [shown, setShown] = useState<readonly string[]>([]);
  const selection = shared.data ? resolveSelection(order, notifyId, shown) : null;
  if (selection?.kind === 'show' && shown.join('\n') !== order.join('\n')) setShown(order);

  const moveTo = selection?.kind === 'move' ? selection.id : null;
  const goHome = selection?.kind === 'home';
  useEffect(() => {
    if (moveTo) router.setParams(approvalParams(moveTo));
    else if (goHome) leaveApprovals();
  }, [moveTo, goHome]);

  const item = selection?.kind === 'show' ? shared.data?.items.find(candidate => candidate.id === selection.id) : undefined;
  const pager = item ? approvalPager(order, item.id, list, scope) : null;
  // The Session's name, from any of its approvals: the one on screen may be a worker's.
  const sessionName = scope ? shared.data?.items.find(candidate => candidate.source.session?.id === sessionId)?.source.session?.name : undefined;
  const topBar = <ApprovalTopBar title={scope ? `${sessionName || 'Session'} approvals` : 'Approvals'} />;
  // The deck: Previous, Next and a flick move the card on the UI thread, and the pager count
  // follows at once; the route, whose re-render is slow, follows once stepping stops.
  const routeId = item?.id;
  const deck = useApprovalDeck(order, routeId, id => router.setParams(approvalParams(id)));
  useEffect(() => { if (routeId) deck.store.caughtUp(routeId); }, [deck.store, routeId]);
  // The deck's cards, drawn again only when the data changes, not when the route catches up.
  const latest = useRef({ openTab: (_id: string) => {}, refetch: () => Promise.resolve() as Promise<unknown> });
  const snapshot = shared.data;
  const renderCard = (id: string) => {
    const card = snapshot?.items.find(candidate => candidate.id === id);
    return card && snapshot ? <ApprovalCard key={id} item={card} shared={snapshot} onOpenTab={tab => latest.current.openTab(tab)} onRefresh={() => latest.current.refetch()} /> : null;
  };

  // The Explainer and links opened on this item, in the order they were opened. Next starts over.
  const { panelId } = useLocalSearchParams<{ panelId?: string }>();
  const [opened, setOpened] = useState<{ itemId: string; ids: readonly string[] }>({ itemId: '', ids: [] });
  const openIds = item && opened.itemId === item.id ? opened.ids : [];
  const openTab = (id: string) => {
    if (!item) return;
    if (!openIds.includes(id)) setOpened({ itemId: item.id, ids: [...openIds, id] });
    router.setParams({ panelId: id });
  };
  latest.current = { openTab, refetch: () => shared.refetch() };
  const closeTab = (id: string) => {
    if (!item) return;
    setOpened({ itemId: item.id, ids: openIds.filter(open => open !== id) });
    if (panelId === id) router.setParams({ panelId: APPROVAL_TAB });
  };

  // The card draws from the Approvals snapshot the phone saved, so a skeleton shows only before the
  // first one this machine ever sent (or while the screen steps to another item).
  let content: ReactNode = null;
  if (item && shared.data) {
    const data = shared.data;
    content = (
      <ApprovalDeck
        deck={deck}
        routeId={item.id}
        order={order}
        isDone={id => { const card = data.items.find(candidate => candidate.id === id); return card !== undefined && card.state !== 'waiting'; }}
        renderCard={renderCard}
      />
    );
  } else if (selection?.kind === 'gone') {
    content = <TabFrame testID="approval-gone"><Text variant="subhead" tone="secondary">{scope ? 'This question is no longer waiting. Nothing else is waiting in this Session.' : 'This question is no longer waiting. Nothing else is waiting on you.'}</Text></TabFrame>;
  } else if (shared.isError) {
    content = <TabFrame testID="approval-error"><ErrorState title="Couldn’t read Approvals" error={shared.error} onRetry={() => void shared.refetch()} /></TabFrame>;
  }
  const card = <SkeletonSwap loading={content === null} skeleton={<CardSkeleton />} style={styles.fill}>{content}</SkeletonSwap>;

  const tabs: LeadingTab[] = [{ id: APPROVAL_TAB, title: 'Approval', icon: { ios: 'checkmark.circle', android: 'check_circle' } }];
  for (const id of openIds) {
    const reference = item ? referenceOf(item, id) : null;
    if (reference) tabs.push({ id, title: reference.title, icon: reference.icon, label: 'page', onClose: () => closeTab(id) });
  }
  const leading: LeadingTabs = {
    tabs,
    render: id => {
      const reference = item ? referenceOf(item, id) : null;
      return item && reference ? <ReferenceBody item={item} reference={reference} /> : card;
    },
    footer: pager && item ? <LivePagerBar deck={deck} routeId={item.id} order={order} list={list} scope={scope} items={shared.data?.items ?? []} /> : null,
    footerFloatsOver: APPROVAL_TAB,
    edgeBack: true,
  };

  // While the item is loading or gone, the alert's Pane stands in. A finished item's asker may be gone, so nothing mounts under it.
  const finished = item ? isResolved(item) : false;
  const workspace = item && !finished ? approvalWorkspace(item) : !item && (selection?.kind === 'gone' || shared.isError) ? approvalWorkspace(undefined, hintPaneId) : { kind: 'none' as const };
  useJourneyMark('approval', `workspace=${workspace.kind}`, true, true);
  return <Workspace workspace={workspace} topBar={topBar} leading={leading} />;
}

/** What one of the approval's tabs past its own shows: its Explainer, or one of its links that isn't another approval. */
type Reference =
  | { kind: 'summary'; title: string; icon: LeadingTab['icon']; notifyId: string }
  | { kind: 'link'; title: string; icon: LeadingTab['icon']; link: Exclude<NotifyLink, { approval: string } | NotifyTabLink> };

function referenceOf(item: NotifyItem, id: string): Reference | null {
  if (id === SUMMARY_TAB) {
    const notifyId = summaryItemId(item);
    return notifyId ? { kind: 'summary', title: 'Explainer', icon: { ios: 'doc.richtext', android: 'article' }, notifyId } : null;
  }
  const link = item.links?.find((_link, at) => linkTab(at) === id);
  return link && !('approval' in link) && !isTabLink(link) ? { kind: 'link', title: link.label, icon: linkIcon(link), link } : null;
}

/**
 * An Explainer or link tab. A file is read through the phone's connection (`autopilot:read-doc`, as
 * the desktop's Approvals tabs read it) and an html file draws as its page with scripts off. Only
 * the machine the phone is on serves its own approvals' files.
 */
function ReferenceBody({ item, reference }: { item: NotifyItem; reference: Reference }) {
  if (reference.kind === 'summary') return <SummaryTab notifyId={reference.notifyId} />;
  const { link } = reference;
  if ('url' in link) return <UrlDoc url={link.url} />;
  if (summaryItemId(item)) return <FileDoc path={link.path} />;
  const machine = item.machine ?? 'its machine';
  return <StateScreen testID="approval-link-elsewhere" icon={{ ios: 'doc.text', android: 'description' }} title={`${link.label} is on ${machine}`} message={`Connect the phone to ${machine} to read it, or open it in Pane there.`} />;
}

/**
 * The card's title and subtitle (its context, in full). A card Pane tidied (P8) says so, and Show
 * as sent swaps in the title and context exactly as the asker sent them.
 */
function CardHeading({ item }: { item: NotifyItem }) {
  const [asSent, setAsSent] = useState(false);
  const sent = asSent ? item.asSent : undefined;
  const title = sent ? sent.title : item.title;
  const context = sent ? sent.context : item.context;
  return (
    <>
      <Text testID="notify-title" variant="headline" selectable>{title}</Text>
      {context ? <Text testID="approval-context" variant="subhead" tone="secondary" selectable>{context}</Text> : null}
      {item.asSent ? (
        <View style={styles.tidied}>
          <Text testID="approval-tidied" variant="footnote" tone="muted">Tidied by Pane</Text>
          <Pressable testID="approval-show-as-sent" accessibilityRole="button" accessibilityState={{ selected: asSent }} hitSlop={8} onPress={() => setAsSent(!asSent)}>
            <Text variant="footnote" tone="accent">{asSent ? 'Show tidied' : 'Show as sent'}</Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );
}

/** Opens the approval's Explainer tab; only an approval of the machine the phone is on has one here. */
function SummaryRow({ item, onOpen }: { item: NotifyItem; onOpen: () => void }) {
  const theme = useTheme();
  const id = summaryItemId(item);
  if (!id) return null;
  return (
    <Pressable
      testID="approval-summary"
      accessibilityRole="button"
      accessibilityLabel="Open the Explainer"
      onPress={onOpen}
      style={({ pressed }) => [styles.chip, styles.summary, { borderRadius: theme.radius.md, backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surfaceRaised }]}
    >
      <Icon ios="doc.richtext" android="article" size={14} color={theme.colors.textSecondary} />
      <Text variant="subhead" numberOfLines={1} style={styles.chipLabel}>Explainer</Text>
    </Pressable>
  );
}

function Workspace({ workspace, topBar, leading }: { workspace: ApprovalWorkspace; topBar: ReactNode; leading: LeadingTabs }) {
  if (workspace.kind === 'session') return <SessionWorkspace key={workspace.sessionId} sessionId={workspace.sessionId} paneId={workspace.paneId} topBar={topBar} leading={leading} />;
  if (workspace.kind === 'pane') return <TerminalScreen key={workspace.paneId} paneId={workspace.paneId} topBar={topBar} leading={leading} />;
  return <Bare topBar={topBar} leading={leading} />;
}

/**
 * The Session's workspace Pane from the first frame, its saved tabs included, with the Session's
 * chat tab added when the Session is read. One screen throughout, so the card keeps its state and
 * place. A host that can't read the Session still shows its workspace Pane's tabs.
 */
function SessionWorkspace({ sessionId, paneId, topBar, leading }: { sessionId: string; paneId: string; topBar: ReactNode; leading: LeadingTabs }) {
  const view = useSessionView(sessionId);
  return <TerminalScreen paneId={view.data?.internalSession.id ?? paneId} session={view.data} topBar={topBar} leading={leading} />;
}

/** The approval's own tabs with no Pane's after them: asked from outside Pane, or finished. */
function Bare({ topBar, leading }: { topBar: ReactNode; leading: LeadingTabs }) {
  const avoidsKeyboard = useAvoidsKeyboard();
  const theme = useTheme();
  const { panelId } = useLocalSearchParams<{ panelId?: string }>();
  const tab = leading.tabs.find(candidate => candidate.id === panelId) ?? leading.tabs[0];
  const strip = useControlStrip();
  return (
    <KeyboardAvoider testID="approval-bare" enabled={avoidsKeyboard} style={[styles.fill, { backgroundColor: theme.colors.surface }]}>
      {/* The card takes sideways flicks, so the iPhone's swipe-back starts from the left edge only. */}
      <Stack.Screen options={{ fullScreenGestureEnabled: false }} />
      {topBar}
      <PanelTabs panels={[]} selectedId={tab?.id ?? null} leading={leading.tabs} onSelectLeading={id => router.setParams({ panelId: id })} />
      {/* As in a Pane: on the folded iPhone Duo the card and its tabs keep clear of the control strip as a whole, on the card's colour. */}
      <BesideColumn whole style={[styles.fill, strip ? { backgroundColor: theme.colors.background } : null]}><LeadingBodies leading={leading} selectedId={tab?.id ?? null} /></BesideColumn>
      {leading.footer}
      <BottomGap />
    </KeyboardAvoider>
  );
}

/** Back, "Approvals" (or "<Session> approvals", opened from one) and the machine's badge. Nothing here flips cards: the pager bar at the bottom does. */
function ApprovalTopBar({ title }: { title: string }) {
  const theme = useTheme();
  const { colors } = theme;
  const insets = useSafeAreaInsets();
  const { notice, retry } = useConnectionPresence();
  const current = useMachines().find(machine => machine.current);
  const showsBack = useShowsBack();
  const strip = useControlStrip();
  return (
    <>
      {/* On the page's wash, with no line under it. */}
      <BesideColumn style={{ paddingTop: insets.top }}>
        <View style={styles.bar}>
          {showsBack && !strip ? (
          <Pressable
            testID="approval-back"
            accessibilityRole="button"
            accessibilityLabel="Back"
            hitSlop={6}
            onPress={leaveApprovals}
            style={({ pressed }) => [styles.square, { borderRadius: theme.radius.md, backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}
          >
            <Icon ios="chevron.left" android="arrow_back" size={20} color={colors.textSecondary} />
          </Pressable>
          ) : null}
          <View style={styles.barTitle} accessible accessibilityRole="header" accessibilityLabel={title}>
            <Text testID="approval-title" variant="headline" numberOfLines={1}>{title}</Text>
          </View>
          {current ? <MachineBadge machine={current} /> : null}
        </View>
      </BesideColumn>
      <ControlStrip>{showsBack ? <StripBack testID="approval-back" onPress={leaveApprovals} /> : null}</ControlStrip>
      <ConnectionBar notice={notice} onRetry={retry} />
    </>
  );
}

/** The approval tab's page, for the card or what stands in for it. */
function TabFrame({ children, testID }: { children: ReactNode; testID: string }) {
  const theme = useTheme();
  return <View testID={testID} onLayout={({ nativeEvent: { layout } }) => perfMark('approval', `card=${Math.round(layout.y)}+${Math.round(layout.height)}`, { changes: true })} style={[styles.fill, styles.cardContent]}>{children}</View>;
}

/** The card's footprint before the first snapshot: its kind line, origin, question, context and two answer buttons. */
function CardSkeleton() {
  const theme = useTheme();
  return (
    <View testID="approval-skeleton" accessible accessibilityLabel="Loading the approval" style={[styles.fill, styles.cardContent]}>
      <View style={styles.metaRow}>
        <Skeleton width={15} height={15} radius={8} />
        <Skeleton width="35%" height={12} />
      </View>
      <Skeleton width="50%" height={12} style={styles.boneFootnote} />
      <Skeleton width="85%" height={16} style={styles.boneHeadline} />
      <Skeleton width="95%" height={14} style={styles.boneSubhead} />
      <Skeleton width="60%" height={14} style={styles.boneSubhead} />
      <View style={styles.actions}>
        <View style={styles.action}><Skeleton height={44} radius={theme.radius.md} /></View>
        <View style={styles.action}><Skeleton height={44} radius={theme.radius.md} /></View>
      </View>
    </View>
  );
}

/**
 * The approval card: what it needs and when, who asked, the question, what it's connected to, its
 * related links, its answer controls (the Notify sheet's, or Yes and No for an agent's prompt),
 * its receipts, and Close, Override or Reopen. An older machine's mirror is read-only.
 */
function ApprovalCard({ item, shared, onOpenTab, onRefresh }: { item: NotifyItem; shared: NotifySharedState; onOpenTab: (id: string) => void; onRefresh: () => Promise<unknown> }) {
  const theme = useTheme();
  // Pull down to read Approvals again: an answer given elsewhere, a card the agent updated.
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void onRefresh().catch(() => undefined).then(() => setRefreshing(false));
  };
  const { profile } = useDaemon();
  const [answeredHere, setAnsweredHere] = useState<AnsweredHere | null>(null);
  // The A that opened this item (+ or a row) can't also answer it.
  const [openedAt] = useState(Date.now);
  useControllerActions('tab', { 'controller-activate': () => Date.now() - openedAt < ACTIVATE_GUARD_MS });
  const [moreChoices, setMoreChoices] = useState(false);
  const { onLayout: revealBox, ...boxInView } = useFocusedBoxInView();
  const markAnswered = () => setAnsweredHere({ epoch: shared.epoch, revision: shared.revision });
  const command = useNotifyCommand(sent => {
    if (sent.type !== 'answer' && sent.type !== 'fix-reply') return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    // A reply isn't held for Undo: the next snapshot shows it being read, then how it was taken.
    if (sent.type === 'answer' && !isReply(sent.answer)) markAnswered();
  });
  const fixing = command.isPending && command.variables[0].type === 'fix-reply';
  const state = notifySheetState(shared, item.id, answeredHere);
  // Undone on some screen: the question is open again.
  if (answeredHere && state.kind === 'question') setAnsweredHere(null);
  const undoing = command.isPending && command.variables[0].type === 'undo';
  const error = command.isError ? command.error.message : null;
  const finished = isResolved(item);

  let body: ReactNode = null;
  if (item.relay) {
    body = <Text testID="approval-read-only" variant="subhead" tone="secondary" selectable>{OLDER_MACHINE_NOTE}</Text>;
  } else if (state.kind === 'question' && item.agentPrompt && !moreChoices) {
    body = (
      <>
        <AgentPromptActions item={item} inset={0} onAnswered={markAnswered} />
        <Pressable testID="approval-more-choices" accessibilityRole="button" hitSlop={8} onPress={() => setMoreChoices(true)}>
          <Text variant="footnote" tone="accent">Other choices</Text>
        </Pressable>
      </>
    );
  } else if (state.kind === 'question') {
    body = (
      <QuestionForm item={state.item} answer={value => accepted(command.mutateAsync([notifyAnswerCommand(state.item, value)]))} busy={command.isPending}>
        {({ fields, actions }) => (
          <>
            {fields}
            <QuestionActions actions={actions} />
          </>
        )}
      </QuestionForm>
    );
  } else if (state.kind === 'held' || state.kind === 'done') {
    body = (
      <>
        <Text variant="footnote" tone="muted">{state.title}</Text>
        <SentLine summary={state.summary} />
        {/* Moving on is the pager bar's Next, which turns primary while this is held. */}
        {state.kind === 'held' || undoing ? (
          <View style={styles.actions}>
            <View style={styles.action}>
              <Button testID="notify-undo" title="Undo" variant="secondary" loading={undoing} onPress={() => command.mutate([{ type: 'undo', id: item.id }])} />
            </View>
          </View>
        ) : null}
      </>
    );
  } else if (state.kind === 'closed') {
    body = (
      <>
        <Text testID="notify-closed" variant="subhead" tone="secondary">{state.message}</Text>
        {item.state === 'answered' && item.answerSummary ? <SentLine summary={item.answerSummary} /> : null}
      </>
    );
  }

  return (
    <ScrollView {...boxInView} testID="approval-card" onLayout={event => { const { layout } = event.nativeEvent; revealBox(event); perfMark('approval', `card=${Math.round(layout.y)}+${Math.round(layout.height)}`, { changes: true }); }} style={styles.fill} contentContainerStyle={styles.cardContent} keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.colors.textMuted} colors={[theme.colors.accent]} progressBackgroundColor={theme.colors.surfaceRaised} />}>
      {/* At the top of the card, so beside the iPhone Duo's status column: the time keeps clear of it. */}
      <BesideColumn style={styles.metaRow}>
        <Icon ios="checkmark.circle" android="check_circle" size={15} color={finished ? theme.colors.textMuted : theme.colors.warning} />
        <Text variant="footnote" tone="secondary" numberOfLines={1} style={[styles.fill, styles.bold]}>{approvalKindLabel(item)}</Text>
        <Text variant="footnote" tone="muted">{sinceLabel(item.createdAt, Date.now())}</Text>
      </BesideColumn>
      <BesideColumn><Text testID="approval-origin" variant="footnote" tone="muted" numberOfLines={1}>{originLine(item, profile.label)}</Text></BesideColumn>
      <CardHeading item={item} />
      <RevisionLines item={item} />
      <ConnectedRow link={connectedLink(item, profile.label)} />
      <ActInButton item={item} />
      <LinkChips item={item} shared={shared} onOpenTab={onOpenTab} />
      <SummaryRow item={item} onOpen={() => onOpenTab(SUMMARY_TAB)} />
      {item.relay ? null : <ReplyStatusLines item={item} fixing={fixing} onFix={as => command.mutate([{ type: 'fix-reply', id: item.id, as }])} />}
      {body}
      {receiptLines(item).filter(line => state.kind !== 'closed' || line !== state.message).map(line => (
        <Text key={line} testID="approval-receipt" variant="footnote" tone="secondary" selectable>{line}</Text>
      ))}
      <ApprovalActions item={item} />
      {error ? <Notice testID="notify-error" danger message={error} /> : null}
    </ScrollView>
  );
}

/**
 * A card's link to a Pane tab (#1975): the tab opens beside the approval when the approval shows
 * that Pane's tabs, else on its Pane's screen. A browser tab shows the computer's live page (where
 * the agent stopped, such as a sign-in), as View live does, not the phone's own copy.
 */
function openTabLink(item: NotifyItem, link: NotifyTabLink): void {
  const open = tabLinkOpen(item, link);
  if (open.kind === 'elsewhere') {
    toastFailure(`Couldn’t open ${link.label}`, `It is a tab on ${open.machine}. Connect the phone to ${open.machine} to open it.`);
    return;
  }
  viewLive(link.panel, undefined);
  if (open.kind === 'tab') router.setParams({ panelId: open.panelId });
  else router.push({ pathname: '/pane/[paneId]', params: { paneId: open.paneId, panelId: open.panelId } });
}

/** The tab the asker says the person must act in (a worker's --act-in), as the card's main action. */
function ActInButton({ item }: { item: NotifyItem }) {
  const theme = useTheme();
  const link = mainTabLink(item.links);
  if (!link || item.state !== 'waiting') return null;
  return <Button testID="approval-act-in" title={link.label} icon={<Icon {...linkIcon(link)} size={16} color={theme.colors.onAccent} />} onPress={() => openTabLink(item, link)} />;
}

/**
 * The card's related files and pages. Tapping one opens it as a tab beside the approval, or brings
 * its tab forward; another approval opens on this screen instead, with Back to this one.
 */
function LinkChips({ item, shared, onOpenTab }: { item: NotifyItem; shared: NotifySharedState; onOpenTab: (id: string) => void }) {
  const theme = useTheme();
  const { profile } = useDaemon();
  const links = item.links ?? [];
  if (links.length === 0) return null;

  const openLink = (index: number) => {
    const link = links[index];
    if (link && isTabLink(link)) {
      openTabLink(item, link);
      return;
    }
    if (link && 'approval' in link) {
      const target = approvalLinkTarget(shared, link.approval, Date.now());
      if (target) openApproval(target.id, target.list);
      else toastFailure(`Couldn’t open ${link.label}`, `${profile.label} doesn’t list it on Approvals: it may be older than a day or named by its Q-n. Open it in Pane on ${profile.label}.`);
      return;
    }
    onOpenTab(linkTab(index));
  };

  return (
    <View style={styles.links}>
      <Text variant="caption" tone="muted" style={styles.linksTitle}>RELATED</Text>
      <View style={styles.chips}>
        {links.map((link, index) => (
          <Pressable
            key={`${index}:${link.label}`}
            testID={`approval-link-${index}`}
            accessibilityRole="link"
            accessibilityLabel={`Open ${link.label}`}
            onPress={() => openLink(index)}
            style={({ pressed }) => [styles.chip, { borderRadius: theme.radius.md, backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surfaceRaised }]}
          >
            <Icon {...linkIcon(link)} size={14} color={theme.colors.textSecondary} />
            <Text variant="subhead" numberOfLines={1} style={styles.chipLabel}>{link.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** The pager bar for the approval on screen, which steps ahead of the route. */
function LivePagerBar({ deck, routeId, order, list, scope, items }: { deck: ApprovalDeckHandle; routeId: string; order: readonly string[]; list: ApprovalList; scope?: 'session'; items: readonly NotifyItem[] }) {
  const id = useShownApproval(deck.store, routeId);
  const pager = approvalPager(order, id, list, scope);
  const { previous, next } = approvalNeighbours(order, id);
  const held = items.find(candidate => candidate.id === id)?.state === 'sent';
  if (!pager) return null;
  return (
    <ApprovalPagerBar
      pager={pager}
      deck={deck}
      onPrevious={previous ? () => deck.step(-1) : undefined}
      onNext={next ? () => deck.step(1) : undefined}
      held={held}
      onOpenList={leaveApprovals}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bold: { fontWeight: '600' },
  bar: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 2 },
  barTitle: { flex: 1, minWidth: 0 },
  square: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  // The pager's island floats over the card's end: the last line scrolls clear of it.
  cardContent: { padding: 16, paddingBottom: 16 + PAGER_ISLAND_SPACE, gap: 8 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 4 },
  action: { flex: 1, maxWidth: 200 },
  links: { gap: 6 },
  linksTitle: { letterSpacing: 0.6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, maxWidth: '100%', paddingHorizontal: 10 },
  chipLabel: { flexShrink: 1 },
  summary: { alignSelf: 'flex-start' },
  tidied: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  // Bones sit centred in their text's line: footnote 16, headline 24, subhead 20.
  boneFootnote: { marginVertical: 2 },
  boneHeadline: { marginVertical: 4 },
  boneSubhead: { marginVertical: 3 },
});
