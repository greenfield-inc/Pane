import { router, useIsFocused } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useDaemon } from '@/daemon';
import { Empty } from '@/features/home/HomeNotes';
import { useBoard } from '@/features/home/useBoard';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { ConnectionBar } from '@/features/hosts/ConnectionStatus';
import { KeepsSidebar, useSidebarInset } from '@/features/layout/BesideColumn';
import { useAvoidsKeyboard, useWideLayout } from '@/features/layout/wideLayout';
import { useNotifyShared } from '@/features/notify/hooks';
import { useJourneyMark, useScreenJourney } from '@/features/perf/usePerfMarks';
import { useSessionView } from '@/features/sessions/hooks';
import { TerminalScreen, type OwnTab } from '@/features/terminal/TerminalScreen';
import { useTheme } from '@/theme';
import { BottomGap, ErrorState, KeyboardAvoider, Skeleton, SkeletonSwap, Text } from '@/ui';

import { AnsweringProvider } from './Answering';
import { OnwardFooter } from './ApprovalFooter';
import { ApprovalNav, ApprovalStrip, NavButton } from './ApprovalNav';
import { ApprovalPage } from './ApprovalPage';
import { useApprovalSort } from './approvalSortPreference';
import { approvalParams, approvalWorkspace, isResolved, type ApprovalList, type ApprovalWorkspace } from './approvals';
import { approvalStops, walkApprovals, type ApprovalStop } from './approvalWalk';
import { openFromApprovals } from './openApproval';
import { useAfterWords } from './ReplyVoice';
import { sessionWaitingApprovals } from './sessionApprovals';
import { useSessionTodoScope } from './useSessionTodoScope';

/**
 * One approval, under a bar with Back, "1 of N" and arrows to the one before and after it, on
 * every machine the Approvals list shows. Opened from a Session (`sessionId`), it steps through
 * that Session's alone. `list` is the one of Approvals' lists it steps through. On a tablet the
 * tabs of the Session or Pane that asked follow it; `hintPaneId` is the Pane a push alert named,
 * shown there when the item can't be read.
 */
export function ApprovalScreen({ notifyId, hintPaneId, list = 'waiting', sessionId }: { notifyId: string; hintPaneId?: string; list?: ApprovalList; sessionId?: string }) {
  useScreenJourney('approval', notifyId);
  const { profile } = useDaemon();
  const shared = useNotifyShared();
  const { feeds, notice, retry } = useHomeFeeds({ active: useIsFocused() });
  const { board } = useBoard(feeds);
  const sort = useApprovalSort(state => state.sort);
  const wide = useWideLayout(state => state.wide);
  // Read on every approval screen (hooks can't be skipped), used only when one was opened from a Session.
  const todos = useSessionTodoScope(sessionId ?? '');
  const inSession = sessionId !== undefined && list === 'waiting';
  const stops: ApprovalStop[] = inSession
    ? sessionWaitingApprovals(shared.data, sessionId, todos).map(item => ({ id: item.id, machineKey: profile.id }))
    : approvalStops(board, list, sort);
  const current: ApprovalStop = { id: notifyId, machineKey: profile.id };
  // The order this approval last showed in, so one that leaves the list is followed by the one after it.
  const [before, setBefore] = useState<readonly ApprovalStop[]>([]);
  const walk = walkApprovals(stops, current, before);
  if (walk.position && orderKey(before) !== orderKey(stops)) setBefore(stops);

  const afterWords = useAfterWords();
  const step = (stop: ApprovalStop) => {
    if (stop.machineKey === profile.id) router.setParams(approvalParams(stop.id));
    // This one belongs to the machine being left, so it goes rather than sit under the switch. A
    // recording here ends first, and its words go into this approval before the switch closes it.
    else afterWords(() => openFromApprovals(stop, list, profile.id, 'replace'));
  };
  const leave = () => {
    if (inSession && router.canGoBack()) router.back();
    else router.dismissTo('/');
  };
  const leaveTitle = inSession ? 'All done. Back to the Session' : 'All done. Back to Sessions';

  const item = shared.data?.items.find(candidate => candidate.id === notifyId);
  // While the item is loading or gone, the alert's Pane stands in. The asker of one opened already finished may be gone, so nothing mounts beside it.
  // Built at every width, so a fold keeps one tree and the page its state; on a phone's width the approval shows alone.
  const found: ApprovalWorkspace = item ? (isResolved(item) ? { kind: 'none' } : approvalWorkspace(item)) : shared.data || shared.isError ? approvalWorkspace(undefined, hintPaneId) : { kind: 'none' };
  // The one this approval was first read with stays until another shows: an answer, or a relay, would draw the page anew.
  const [opened, setOpened] = useState<{ id: string; workspace: ApprovalWorkspace } | null>(null);
  if (item && opened?.id !== item.id) setOpened({ id: item.id, workspace: found });
  const workspace = opened?.id === notifyId ? opened.workspace : found;
  useJourneyMark('approval', `workspace=${workspace.kind}`, true, true);

  let content: ReactNode = null;
  if (item && shared.data) {
    content = <ApprovalPage key={item.id} item={item} shared={shared.data} walk={walk} beside={wide && workspace.kind !== 'none'} onStep={step} onLeave={leave} leaveTitle={leaveTitle} onRefresh={() => shared.refetch()} />;
  } else if (shared.data) {
    content = (
      <View style={styles.fill}>
        <View style={[styles.fill, styles.centered]}><Empty testID="approval-gone" icon={{ ios: 'checkmark', android: 'check' }} title="No longer waiting" message="This approval was dealt with, or is too old to show here." /></View>
        <OnwardFooter walk={walk} onStep={step} onLeave={leave} leaveTitle={inSession ? 'Back to the Session' : 'Back to Sessions'} />
      </View>
    );
  } else if (shared.isError) {
    content = <View testID="approval-error" style={[styles.fill, styles.pad]}><ErrorState title="Couldn’t read Approvals" error={shared.error} onRetry={() => void shared.refetch()} /></View>;
  }
  // The card draws from the Approvals snapshot the phone saved, so a skeleton shows only before the first one this machine ever sent.
  const body = <AnsweringProvider><SkeletonSwap loading={content === null} skeleton={<PageSkeleton />} style={styles.fill}>{content}</SkeletonSwap></AnsweringProvider>;
  const { previous, next } = walk;
  const bar = (
    <>
    <ApprovalBar>
      <ApprovalNav testID="approval-back">
        {walk.position ? <Text testID="approval-position" variant="rowDetail" tone="muted" maxScale={1.3}>{walk.position}</Text> : null}
        <NavButton testID="approval-previous" label="Previous approval" ios="chevron.up" android="keyboard_arrow_up" disabled={!previous} onPress={() => { if (previous) step(previous); }} />
        <NavButton testID="approval-next" label="Next approval" ios="chevron.down" android="keyboard_arrow_down" disabled={!next} onPress={() => { if (next) step(next); }} />
      </ApprovalNav>
      <ConnectionBar notice={notice} onRetry={retry} />
    </ApprovalBar>
    <ApprovalStrip testID="approval-back" />
    </>
  );
  return <Workspace workspace={workspace} bar={bar} body={body} />;
}

const orderKey = (stops: readonly ApprovalStop[]) => stops.map(stop => `${stop.machineKey}/${stop.id}`).join('\n');

function ApprovalBar({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return <View style={{ paddingTop: insets.top, backgroundColor: colors.background }}>{children}</View>;
}

/** The approval by itself, or as the first tab before its Session's or asking Pane's, which show beside the docked Home. */
function Workspace({ workspace, bar, body }: { workspace: ApprovalWorkspace; bar: ReactNode; body: ReactNode }) {
  const { colors } = useTheme();
  const avoidsKeyboard = useAvoidsKeyboard();
  // On the folded iPhone Duo the approval keeps the sidebar for Back, as its answer has a text box: the page and the box stop at it.
  const sidebar = useSidebarInset();
  if (workspace.kind === 'none') {
    return (
      <KeepsSidebar>
      <KeyboardAvoider testID="approval-screen" enabled={avoidsKeyboard} style={[styles.fill, { backgroundColor: colors.background }, sidebar]}>
        {bar}
        {body}
        <BottomGap />
      </KeyboardAvoider>
      </KeepsSidebar>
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
