import * as Haptics from 'expo-haptics';
import { useEffect, useImperativeHandle, useState, type ComponentProps, type ReactNode, type Ref } from 'react';
import { Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { approvalTime } from '@shared/approvalOrder';
import { notifyAnswerCommand, type NotifyItem, type NotifySharedState } from '@shared/types/notify';

import { useDaemon } from '@/daemon';
import { openOnce } from '@/features/app/openOnce';
import { ACTIVATE_GUARD_MS } from '@/features/controller/FocusScope';
import { useControllerActions } from '@/features/controller/useControllerActions';
import { useClock } from '@/features/home/HomeNotes';
import { rowTime } from '@/features/home/homeSessions';
import { ScrollView } from '@/features/layout/scrollBar';
import { LinkPane } from '@/features/links/LinkPane';
import { useMachines } from '@/features/machines/useMachines';
import { useNotifyCommand } from '@/features/notify/hooks';
import { accepted, QuestionForm } from '@/features/notify/QuestionForm';
import { useApprovalReply } from '@/features/notify/replyDrafts';
import { Notice } from '@/features/panes/PaneKit';
import { RowTouch } from '@/features/panes/RowTouch';
import { perfMark } from '@/features/perf/perfMarks';
import { useTheme } from '@/theme';
import { Segments, Text } from '@/ui';
import { showToast } from '@/ui/toast';

import { ActivityPart } from './ActivityPart';
import { QuestionActions } from './ApprovalActions';
import { HeldLine, OnwardFooter } from './ApprovalFooter';
import { openApprovalLink } from './approvalLinks';
import { activityLines, approvalFrom, approvalParts, asksQuestions, submittedAsItStands, type ApprovalPart } from './approvalRules';
import { connectedLink, isWithAgent, summaryItemId } from './approvals';
import { AnswerComposer } from './AnswerComposer';
import { CornerClose } from './ApprovalNav';
import { CLOSE_BOX } from './answerInPlace';
import { useCommentGoing } from './commentsGoing';
import { CloseWithMessage, useClosing } from './CloseWithMessage';
import { useAnswering, useAnsweringState, useRetitled } from './Answering';
import type { ApprovalStop, ApprovalWalk } from './approvalWalk';
import { FilesPart } from './FilesPart';
import { approvalMark } from './heldRows';
import { ElsewhereLines, pageQuestions, QuestionsFooter, QuestionsPart } from './QuestionsPart';
import { useReplyUploads } from './ReplyUploads';
import { useLiveBox, useRecordingQuestion, useReplyOpening } from './ReplyVoice';
import { SentPart } from './SentPart';
import { SummaryTab } from './SummaryTab';
import { TapGuard, useTapGuard } from './tapGuard';
import { useFocusedBoxInView } from './useFocusedBoxInView';
import { useSendAnswer } from './useSendAnswer';

type Part = ApprovalPart;

/**
 * One approval: what it needs, then its questions one at a time, the files attached to it, its
 * Explainer and what happened to it. Picks and words are the draft its Session's card also shows.
 * It stays where it is when it is answered, here or elsewhere, until the person goes on.
 * Mount it with a `key` of the item, so each one starts on its first question.
 */
export function ApprovalPage(props: ComponentProps<typeof Page>) {
  const { item } = props;
  return <LinkPane value={summaryItemId(item) ? { paneId: item.source.paneId } : { elsewhere: item.machine ?? 'its machine' }}><Page {...props} /></LinkPane>;
}

function Page({ item, shared, walk, beside, part, onPart: setPart, rail = false, opens, onStep, onLeave, leaveTitle, onRefresh }: {
  item: NotifyItem;
  shared: NotifySharedState;
  walk: ApprovalWalk;
  /** The asking Pane's tabs show beside it (a tablet). */
  beside: boolean;
  part: Part;
  onPart: (part: Part) => void;
  /** The Duo's thumb buttons pick the part, in place of the toggle under the heading. */
  rail?: boolean;
  /** Opens a part as the toggle does, for buttons outside the page: a reply box left open closes. */
  opens?: Ref<(part: Part) => void>;
  onStep: (stop: ApprovalStop) => void;
  onLeave: () => void;
  /** The footer once nothing is left. */
  leaveTitle: string;
  onRefresh: () => Promise<unknown>;
}) {
  const { colors } = useTheme();
  const { profile } = useDaemon();
  const now = useClock();
  const reply = useApprovalReply(item);
  // Opened from the floating button, it shows the question its recording started on.
  const recordingAt = useRecordingQuestion(reply.card);
  const [questionAt, setQuestionAt] = useState(recordingAt ?? 0);
  const [asSent, setAsSent] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const answer = useSendAnswer(item, reply);
  const uploads = useReplyUploads(reply.card, item.source.paneId);
  const live = useLiveBox(reply.card);
  const { live: online, setTarget } = useAnsweringState();
  const typing = useAnswering([item]);
  // On Questions a recording always shows in the reply box, wherever it was started.
  const recorded = live ? { item, target: { itemId: item.id, at: recordingAt ?? 0, box: live }, done: () => setTarget(null) } : null;
  // Its trash's Close with a message: the close's composer, then Close with message, in place of the answer's.
  const closing = useClosing(item, 'page');
  // The Explainer has no footer: the close's message is written on Questions.
  const leavesExplainer = closing && part === 'explainer';
  useEffect(() => { if (leavesExplainer) setPart('questions'); }, [leavesExplainer, setPart]);
  // As on the Session's tab: an open question's words stay in the reply box, held.
  useRetitled(typing?.item, () => {
    showToast({ message: 'This question changed. Anything you typed is kept here.' });
    typing?.done();
  });
  // The A that opened this item (+ or a row) can't also answer it.
  const [openedAt] = useState(Date.now);
  useControllerActions('tab', { 'controller-activate': () => Date.now() - openedAt < ACTIVATE_GUARD_MS });
  const command = useNotifyCommand(() => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
  // The end of the talk is what a comment is about, and where it shows once it is sent.
  const writes = item.takesComments === true && typing?.target.box === 'reply';
  const going = useCommentGoing(item) !== undefined;
  const { onLayout: revealBox, ...boxInView } = useFocusedBoxInView(writes || going);

  const settled = useTapGuard(approvalMark(item));

  const waiting = item.state === 'waiting';
  const steps = waiting && asksQuestions(item);
  const { names } = pageQuestions(item, reply);
  // An update can ask fewer questions than the one that was open.
  const at = Math.min(questionAt, Math.max(0, names.length - 1));
  // Elsewhere the approval shows its heading; a box left open comes back with Questions. A recording's
  // box shows only on the question it started on, or one whose reply row was tapped; on another, its
  // button floats, a way back to it.
  const onOther = live !== null && at !== recordingAt;
  const answering = closing ? (typing?.target.box === CLOSE_BOX ? typing : null) : part !== 'questions' ? null : onOther ? (typing?.target.at === at ? typing : null) : (recorded ?? typing);
  const explainer = summaryItemId(item);
  const shownItem = asSent && item.asSent ? { ...item, title: item.asSent.title, context: item.asSent.context } : item;
  const refresh = () => {
    setRefreshing(true);
    void onRefresh().catch(() => undefined).then(() => setRefreshing(false));
  };
  const open = (next: Part) => {
    if (!live) typing?.done();
    setPart(next);
  };
  useImperativeHandle(opens, () => open);
  // Open reply, under Files or Explainer, on a file opened from them, or the floating button with the question it started on.
  useReplyOpening(reply.card, (box, opensAt) => {
    setPart('questions');
    if (opensAt !== undefined) setQuestionAt(opensAt);
    setTarget({ itemId: item.id, at: opensAt ?? 0, box });
  });

  const head = (
    <>
      {/* Typing leaves the room to the question. */}
      {answering ? null : <ApprovalHead item={shownItem} machine={profile.label} now={now} part={part} />}
      {item.asSent && part === 'activity' ? (
        <View style={styles.tidied}>
          <Text testID="approval-tidied" variant="rowDetail" tone="muted">Tidied by Pane</Text>
          <Pressable testID="approval-show-as-sent" accessibilityRole="button" accessibilityState={{ selected: asSent }} hitSlop={12} onPress={() => setAsSent(!asSent)}>
            <Text variant="rowDetail" tone="accent">{asSent ? 'Show tidied' : 'Show as sent'}</Text>
          </Pressable>
        </View>
      ) : null}
      {rail ? null : <Segments<Part> testIDPrefix="approval-part" selected={part} onSelect={open} items={approvalParts(item)} />}
    </>
  );

  if (part === 'explainer' && explainer) {
    return (
      <View testID="approval-card" style={[styles.fill, { backgroundColor: colors.background }]}>
        {head}
        <View style={[styles.fill, styles.page]}><SummaryTab notifyId={explainer} item={item} /></View>
        {rail ? null : <CornerClose floats />}
      </View>
    );
  }

  let body: ReactNode;
  if (part === 'files') body = <FilesPart item={item} onOpen={link => openApprovalLink(item, link, { shared, machine: profile.label, beside })} />;
  else if (part === 'activity') body = <ActivityPart item={shownItem} now={now} machine={profile.label} />;
  else if (!waiting) body = <SentPart item={item} />;
  else if (steps) body = <QuestionsPart item={item} reply={reply} uploads={uploads} at={at} busy={answer.sending} beside={beside} onAt={setQuestionAt} closing={closing} />;
  else if (item.ui === 'secret' || item.lease) {
    body = (
      <View style={styles.form}>
        <QuestionForm item={item} answer={value => accepted(command.mutateAsync([notifyAnswerCommand(item, value)]))} busy={command.isPending}>
          {({ fields, actions }) => <>{fields}<QuestionActions actions={actions} /></>}
        </QuestionForm>
      </View>
    );
  } else body = <ElsewhereLines item={item} beside={beside} />;

  // With its agent there is nothing to do here, unless the person answers it after all.
  const reading = steps && isWithAgent(item) && !reply.text.trim() && (submittedAsItStands(item, reply.picks, reply.text) || !names.some(question => question.answered));
  // The Duo's is a thumb button.
  const close = rail ? null : <CornerClose />;
  const line = waiting ? <HeldLine item={item} now={now} /> : undefined;
  let footer: ReactNode = null;
  if (closing) footer = answering ? <View style={styles.composer}><AnswerComposer key={answering.target.box} item={item} target={answering.target} onDone={answering.done} /></View> : <View style={styles.closing}><CloseWithMessage item={item} /></View>;
  else if (part === 'questions') {
    if (answering) footer = <View style={[styles.composer, writes && styles.joined]}><AnswerComposer key={answering.target.box} item={item} target={answering.target} onDone={answering.done} /></View>;
    else if (steps && !reading) footer = <QuestionsFooter item={item} reply={reply} copying={uploads.copying} answer={answer} at={at} onAt={setQuestionAt} close={close} line={line} beside={rail} />;
    else if (!waiting || reading || item.relay || item.agentPrompt?.inTerminal) footer = <OnwardFooter walk={walk} onStep={onStep} onLeave={onLeave} leaveTitle={leaveTitle} close={close} line={line} beside={rail} />;
  }
  // Offline, Questions has a note in place of its bar.
  const floats = !rail && !answering && !closing && (footer === null || (part === 'questions' && steps && !online));

  return (
    <View style={[styles.fill, { backgroundColor: colors.background }]}>
      <View style={styles.fill}>
      <ScrollView
        {...boxInView}
        key={part}
        testID="approval-card"
        onLayout={event => { const { layout } = event.nativeEvent; revealBox(event); perfMark('approval', `card=${Math.round(layout.y)}+${Math.round(layout.height)}`, { changes: true }); }}
        style={styles.fill}
        contentContainerStyle={[styles.content, floats && styles.clearsClose, writes && answering && styles.toBox]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.textMuted} colors={[colors.accent]} progressBackgroundColor={colors.surfaceRaised} />}
      >
        {head}
        <RowTouch>{body}</RowTouch>
        {command.isError ? <View style={styles.form}><Notice testID="notify-error" danger message={command.error.message} /></View> : null}
      </ScrollView>
      {floats ? <CornerClose floats /> : null}
      </View>
      {/* Send becomes Next approval in the same place. */}
      <TapGuard value={settled}>{footer}</TapGuard>
    </View>
  );
}

/**
 * Whose it is and when, what it needs, and why. The first line opens the Session or Pane it belongs to.
 * A very long one is cut, so the part below keeps its room; a tap shows it and the why whole.
 * The Explainer's page carries its own title.
 */
function ApprovalHead({ item, machine, now, part }: { item: NotifyItem; machine: string; now: number; part: Part }) {
  const theme = useTheme();
  const slot = useMachines().find(candidate => candidate.current)?.slot ?? 0;
  const [whole, setWhole] = useState(false);
  const { target } = connectedLink(item, machine);
  const from = approvalFrom(item);
  const where = `${machine} · ${approvalTime(item, at => rowTime(at, now))}`;
  const origin = `${from} · ${where}`;
  const openOrigin = target && (() => {
    if (target.kind === 'session') openOnce({ pathname: '/session/[sessionId]', params: { sessionId: target.sessionId } });
    else openOnce({ pathname: '/pane/[paneId]', params: { paneId: target.paneId } });
  });
  return (
    <View style={styles.head}>
      <Pressable testID="approval-origin" accessibilityRole={openOrigin ? 'link' : 'text'} accessibilityLabel={openOrigin ? `Open ${origin}` : origin} disabled={!openOrigin} hitSlop={10} onPress={openOrigin ?? undefined} style={styles.origin}>
        <View style={[styles.dot, { backgroundColor: theme.machine[slot % theme.machine.length] }]} />
        {/* A long Session name gives way to its machine and time. */}
        <Text variant="rowDetail" tone="muted" numberOfLines={1} style={styles.shrink}>{from}</Text>
        <Text variant="rowDetail" tone="muted" numberOfLines={1}>{`· ${where}`}</Text>
      </Pressable>
      {part === 'explainer' ? null : (
        <Pressable testID="approval-title" accessibilityRole="button" accessibilityLabel={item.title} accessibilityState={{ expanded: whole }} onPress={() => setWhole(!whole)}>
          <Text testID="notify-title" variant="headline" accessibilityRole="header" numberOfLines={whole ? undefined : 3} style={styles.title}>{item.title}</Text>
        </Pressable>
      )}
      {item.context && part === 'questions' ? (
        <Pressable testID="approval-context" accessibilityRole="button" accessibilityLabel={item.context} accessibilityState={{ expanded: whole }} onPress={() => setWhole(!whole)}>
          <Text variant="subhead" tone="secondary" numberOfLines={whole || item.agentPrompt ? undefined : 2}>{item.context}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  content: { paddingBottom: 24 },
  clearsClose: { paddingBottom: 76 },
  // The talk's line runs on to the box under it.
  toBox: { paddingBottom: 0 },
  joined: { paddingTop: 0 },
  head: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 12 },
  origin: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  title: { marginTop: 2, marginBottom: 2 },
  tidied: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: 12 },
  form: { paddingHorizontal: 16, paddingTop: 14, gap: 10 },
  page: { paddingTop: 12 },
  composer: { paddingHorizontal: 12, paddingVertical: 8 },
  closing: { paddingHorizontal: 16, paddingVertical: 8 },
});
