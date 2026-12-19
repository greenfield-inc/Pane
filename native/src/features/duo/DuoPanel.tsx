import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { canClose } from '@shared/approvalReceipts';

import { useDaemon } from '@/daemon';
import { AnsweringProvider } from '@/features/approvals/Answering';
import { ApprovalPage } from '@/features/approvals/ApprovalPage';
import { useHeldVoice } from '@/features/approvals/ReplyVoice';
import { showTrashMenu, useCloseNow } from '@/features/approvals/CloseWithMessage';
import { useApprovalSort } from '@/features/approvals/approvalSortPreference';
import { approvalStops, orderKey, walkApprovals, type ApprovalStop } from '@/features/approvals/approvalWalk';
import { Empty } from '@/features/home/HomeNotes';
import { useBoard } from '@/features/home/useBoard';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { useConnectionPresence } from '@/features/hosts/useConnectionPresence';
import { useAvoidsKeyboard } from '@/features/layout/wideLayout';
import { useNotifyShared } from '@/features/notify/hooks';
import { cardOf } from '@/features/notify/replyDrafts';
import { FilePage, useViewedFiles } from '@/features/sessionFiles/FileViewerScreen';
import { fileKey } from '@/features/sessionFiles/sessionFiles';
import { PageSkeleton } from '@/features/pages/StaticPage';
import { useTheme } from '@/theme';
import { Icon, KeyboardAvoider, pressedOpacity, Text } from '@/ui';

import { back, backTarget, dismissApproval, openApproval, showPart, toggleFull, type BackTarget, type DuoItem } from './duoSteps';
import { useDuo } from './duoStore';

/**
 * What opens beside the chat on the Duo on its side: X (or ‹ Approval, or ⤡) at its top left, which
 * goes back exactly one step, its name, and a pill of actions at its top right, as Claude has it.
 * A panel that isn't the front one (the approval on the left of a pair) has neither.
 */
export function DuoPanel({ item, front }: { item: DuoItem; front: boolean }) {
  const { colors } = useTheme();
  const full = useDuo(state => state.full);
  const target = useDuo(backTarget);
  const go = useDuo(state => state.go);
  const title = useItemTitle(item);
  const avoidsKeyboard = useAvoidsKeyboard();
  // The panel rises with the keyboard as the approval screen does, so an answer's box and Send stay above it.
  return (
    <KeyboardAvoider testID="duo-panel" enabled={avoidsKeyboard} style={[styles.fill, { backgroundColor: colors.background }]}>
      <View style={styles.head}>
        {front ? <BackButton target={target} onPress={() => go(back)} /> : null}
        <Text testID="duo-panel-title" variant="headline" numberOfLines={1} accessibilityRole="header" style={styles.title}>{title}</Text>
        {front ? (
          <View style={[styles.pill, { backgroundColor: colors.card, borderColor: colors.border }]}>
            {item.kind === 'approval' ? <DismissButton notifyId={item.notifyId} onDismissed={() => go(state => dismissApproval(state, item.notifyId))} /> : null}
            {full ? null : <PillButton testID="duo-full" label="Full screen" ios="arrow.up.left.and.arrow.down.right" android="open_in_full" onPress={() => go(toggleFull)} />}
            {item.kind === 'approval' ? null : <PillButton testID="duo-file-more" label="Share and more" ios="ellipsis" android="more_horiz" onPress={() => openInViewer(item)} />}
          </View>
        ) : null}
      </View>
      {item.kind === 'approval' ? <ApprovalBody notifyId={item.notifyId} /> : <FileBody item={item} />}
    </KeyboardAvoider>
  );
}

/**
 * The head of a tab open on the right of the one on the left, in the same look: X closes the right
 * side, then the tab's name, and a pill with Swap sides and Full screen (or Back to the split view).
 * `inset` leaves room at the left for the sidebar button, when the right side fills the window.
 */
export function DuoTabHead({ title, icon, expanded, inset, onClose, onSwap, onToggleFull }: {
  title: string;
  icon: { ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android'] };
  expanded: boolean;
  inset: number;
  onClose: () => void;
  onSwap: () => void;
  onToggleFull: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View testID="duo-tab-head" style={[styles.head, styles.tabHead, { paddingLeft: 12 + inset }]}>
      <Pressable testID="duo-tab-close" accessibilityRole="button" accessibilityLabel="Close the right side" onPress={onClose} hitSlop={4}
        style={({ pressed }) => [styles.x, { backgroundColor: colors.card, borderColor: colors.border, shadowColor: colors.shadow, opacity: pressedOpacity(pressed) }]}>
        <Icon ios="xmark" android="close" size={17} color={colors.text} />
      </Pressable>
      <Icon {...icon} size={16} color={colors.textSecondary} />
      <Text testID="duo-tab-title" variant="headline" numberOfLines={1} accessibilityRole="header" style={styles.title}>{title}</Text>
      <View style={[styles.pill, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <PillButton testID="duo-tab-swap" label="Swap sides" ios="arrow.left.arrow.right" android="swap_horiz" onPress={onSwap} />
        {expanded
          ? <PillButton testID="duo-tab-full" label="Back to the split view" ios="arrow.down.right.and.arrow.up.left" android="close_fullscreen" onPress={onToggleFull} />
          : <PillButton testID="duo-tab-full" label="Full screen" ios="arrow.up.left.and.arrow.down.right" android="open_in_full" onPress={onToggleFull} />}
      </View>
    </View>
  );
}

/** The viewer's own screen, with Share, Open on the computer and Ask about it. */
function openInViewer(item: Exclude<DuoItem, { kind: 'approval' }>) {
  const source = item.kind === 'ref' ? { notifyId: item.notifyId } : item.source;
  router.push({ pathname: '/viewer', params: { ...source, file: item.file } });
}

function useItemTitle(item: DuoItem): string {
  const shared = useNotifyShared();
  const source = item.kind === 'approval' ? null : item.kind === 'ref' ? { notifyId: item.notifyId } : item.source;
  const viewed = useViewedFiles(source && 'sessionId' in source ? source.sessionId : undefined, source && 'notifyId' in source ? source.notifyId : undefined);
  if (item.kind === 'approval') return shared.data?.items.find(candidate => candidate.id === item.notifyId) ? 'Approval' : '';
  return viewed.files.find(file => fileKey(file) === item.file)?.label ?? '';
}

const BACK = {
  close: { label: 'Close', ios: 'xmark', android: 'close' },
  'close-file': { label: 'Close the file', ios: 'xmark', android: 'close' },
  split: { label: 'Back to the split view', ios: 'arrow.down.right.and.arrow.up.left', android: 'close_fullscreen' },
} as const;

/** One button, one step back, and it says where it goes. */
function BackButton({ target, onPress }: { target: BackTarget; onPress: () => void }) {
  const { colors } = useTheme();
  if (target === 'approval') {
    return (
      <Pressable testID="duo-back" accessibilityRole="button" accessibilityLabel="Back to the approval" onPress={onPress} hitSlop={4} style={({ pressed }) => [styles.backText, { opacity: pressedOpacity(pressed) }]}>
        <Icon ios="chevron.left" android="arrow_back" size={18} color={colors.accentText} />
        <Text variant="body" tone="accent">Approval</Text>
      </Pressable>
    );
  }
  const glyph = BACK[target];
  return (
    <Pressable testID="duo-back" accessibilityRole="button" accessibilityLabel={glyph.label} onPress={onPress} hitSlop={4}
      style={({ pressed }) => [styles.x, { backgroundColor: colors.card, borderColor: colors.border, shadowColor: colors.shadow, opacity: pressedOpacity(pressed) }]}>
      <Icon ios={glyph.ios} android={glyph.android} size={17} color={colors.text} />
    </Pressable>
  );
}

function PillButton({ testID, label, ios, android, onPress }: { testID: string; label: string; ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android']; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.pillButton, { opacity: pressedOpacity(pressed) }]}>
      <Icon ios={ios} android={android} size={18} color={colors.textSecondary} />
    </Pressable>
  );
}

/** The approval's trash button, while it can be closed: Close now holds it for Undo as on the approval screen, and the panel closes. */
function DismissButton({ notifyId, onDismissed }: { notifyId: string; onDismissed: () => void }) {
  const shared = useNotifyShared();
  const closeNow = useCloseNow();
  const item = shared.data?.items.find(candidate => candidate.id === notifyId);
  if (!item || !canClose(item)) return null;
  return (
    <PillButton testID="duo-dismiss" label="Dismiss approval" ios="trash" android="delete" onPress={() => showTrashMenu(item, 'page', () => {
      closeNow(item);
      onDismissed();
    })} />
  );
}

/**
 * The approval page itself (its questions, files, Explainer and activity), as the approval screen draws it.
 * Once it is dealt with, Next approval walks this computer's waiting approvals in the Approvals list's order.
 */
function ApprovalBody({ notifyId }: { notifyId: string }) {
  const shared = useNotifyShared();
  const { profile } = useDaemon();
  const go = useDuo(state => state.go);
  const part = useDuo(state => state.part);
  const { feeds } = useHomeFeeds({ active: true });
  const { board } = useBoard(feeds);
  const sort = useApprovalSort(state => state.sort);
  const item = shared.data?.items.find(candidate => candidate.id === notifyId);
  const stops = approvalStops(board, 'waiting', sort).filter(stop => stop.machineKey === profile.id);
  const stop = { id: notifyId, machineKey: profile.id };
  // The order this approval last showed in, so one that is answered is followed by the one after it.
  const [before, setBefore] = useState<readonly ApprovalStop[]>([]);
  const walk = walkApprovals(stops, stop, before);
  if (walk.position && orderKey(before) !== orderKey(stops)) setBefore(stops);
  // The approval beside the chat is on screen: its mic records, and the floating button comes back to it here.
  useHeldVoice(cardOf(profile.id, notifyId));
  let body: ReactNode;
  if (item && shared.data) {
    body = (
      <ApprovalPage key={item.id} item={item} shared={shared.data} walk={walk} beside={false}
        rail={{ part, onPart: next => go(state => showPart(state, notifyId, next)) }}
        onStep={next => go(state => openApproval(state, next.id))} onLeave={() => go(back)} leaveTitle="Back to the chat" onRefresh={() => shared.refetch()} />
    );
  } else if (shared.data) {
    body = <Empty testID="approval-gone" icon={{ ios: 'checkmark', android: 'check' }} title="No longer waiting" message="This approval was dealt with, or is too old to show here." />;
  } else body = <PageSkeleton testID="duo-approval-skeleton" label="Loading the approval" />;
  return <AnsweringProvider>{body}</AnsweringProvider>;
}

/** A file: from the chat or the Files list, or one of an approval's, with its question docked under it. */
function FileBody({ item }: { item: Exclude<DuoItem, { kind: 'approval' }> }) {
  const { colors } = useTheme();
  const { live } = useConnectionPresence();
  const shared = useNotifyShared();
  const pair = useDuo(state => state.pair);
  const go = useDuo(state => state.go);
  const source = item.kind === 'ref' ? { notifyId: item.notifyId } : item.source;
  const viewed = useViewedFiles('sessionId' in source ? source.sessionId : undefined, 'notifyId' in source ? source.notifyId : undefined);
  const file = viewed.files.find(candidate => fileKey(candidate) === item.file);
  const approval = item.kind === 'ref' ? shared.data?.items.find(candidate => candidate.id === item.notifyId) : undefined;
  return (
    <View style={styles.fill}>
      {file ? <FilePage key={item.file} file={file} open near offline={!live} />
        : viewed.loaded ? <Empty testID="viewer-gone" icon={{ ios: 'doc.questionmark', android: 'draft' }} title="Not listed any more" message="This file was removed, or is too old for the list." />
        : <PageSkeleton testID="viewer-skeleton" label="Loading the file" />}
      {/* Beside its approval (a pair) the question is in sight already; otherwise it floats under the file. */}
      {approval && approval.state === 'waiting' && !pair ? (
        <View style={styles.float} pointerEvents="box-none">
          <Pressable testID="duo-docked-answer" accessibilityRole="button" accessibilityLabel={`Answer: ${approval.title}`} onPress={() => go(state => showPart(state, approval.id, 'questions'))}
            style={({ pressed }) => [styles.dock, { backgroundColor: colors.card, shadowColor: colors.shadow, borderColor: colors.border, opacity: pressedOpacity(pressed) }]}>
            <Icon ios="tray" android="inbox" size={16} color={colors.warning} />
            <Text variant="callout" numberOfLines={1} style={styles.title}>{approval.title}</Text>
            <View style={[styles.answer, { backgroundColor: colors.accent }]}><Text variant="callout" tone="onAccent">Answer</Text></View>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  head: { height: 44, marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12 },
  title: { flex: 1, minWidth: 0 },
  tabHead: { marginTop: 8, marginBottom: 6 },
  x: { width: 40, height: 40, borderRadius: 20, marginRight: 4, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth * 2, shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } },
  backText: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 2, paddingRight: 8 },
  pill: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 2, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth * 2 },
  pillButton: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  float: { position: 'absolute', left: 0, right: 0, bottom: 16, alignItems: 'center', paddingHorizontal: 18 },
  dock: { width: '100%', maxWidth: 620, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 16, paddingRight: 6, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth * 2, shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: 6 } },
  answer: { height: 44, borderRadius: 22, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
});
