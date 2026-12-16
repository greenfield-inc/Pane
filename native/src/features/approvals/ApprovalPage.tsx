import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { notifyAnswerCommand, type NotifyItem, type NotifySharedState } from '@shared/types/notify';

import { useDaemon } from '@/daemon';
import { ACTIVATE_GUARD_MS } from '@/features/controller/FocusScope';
import { useControllerActions } from '@/features/controller/useControllerActions';
import { useClock } from '@/features/home/HomeNotes';
import { rowTime } from '@/features/home/homeSessions';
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
import { OnwardFooter } from './ApprovalFooter';
import { openApprovalLink } from './approvalLinks';
import { activityLines, approvalFrom, canAsk } from './approvalRules';
import { connectedLink, isWithAgent, summaryItemId } from './approvals';
import { AnswerComposer } from './AnswerComposer';
import { boxQuestion, boxStands } from './answerInPlace';
import { AskBox } from './AskBox';
import { useAnswering, useAnsweringState, useRetitled } from './Answering';
import type { ApprovalStop, ApprovalWalk } from './approvalWalk';
import { FilesPart } from './FilesPart';
import { approvalMark } from './heldRows';
import { asksQuestions, ElsewhereLines, pageQuestions, QuestionsFooter, QuestionsPart, takesReply } from './QuestionsPart';
import { useReplyUploads } from './ReplyUploads';
import { useApprovalVoice, useHeldVoice, useLiveBox, useReplyOpening } from './ReplyVoice';
import { SentPart } from './SentPart';
import { SummaryTab } from './SummaryTab';
import { TapGuard, useTapGuard } from './tapGuard';
import { UndoFrame } from './undoInView';
import { useFocusedBoxInView } from './useFocusedBoxInView';
import { useSendAnswer } from './useSendAnswer';
import { VoiceReplyBar } from './VoiceReply';

type Part = 'questions' | 'files' | 'explainer' | 'activity';

/**
 * One approval: what it needs, then its questions one at a time, the files attached to it, its
 * Explainer and what happened to it. Picks and words are the draft its Session's card also shows.
 * It stays where it is when it is answered, here or elsewhere, until the person goes on.
 * Mount it with a `key` of the item, so each one starts on its questions.
 */
export function ApprovalPage({ item, shared, walk, beside, onStep, onLeave, leaveTitle, onRefresh }: {
  item: NotifyItem;
  shared: NotifySharedState;
  walk: ApprovalWalk;
  /** The asking Pane's tabs show beside it (a tablet). */
  beside: boolean;
  onStep: (stop: ApprovalStop) => void;
  onLeave: () => void;
  /** The footer once nothing is left. */
  leaveTitle: string;
  onRefresh: () => Promise<unknown>;
}) {
  const { colors } = useTheme();
  const { profile } = useDaemon();
  const now = useClock();
  const [part, setPart] = useState<Part>('questions');
  const [questionAt, setQuestionAt] = useState(0);
  const [asSent, setAsSent] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const reply = useApprovalReply(item);
  const answer = useSendAnswer(item, reply);
  const uploads = useReplyUploads(reply.card, item.source.paneId);
  // A recording goes on while the person reads the other parts, and the files opened over them.
  useHeldVoice(reply.card);
  const live = useLiveBox(reply.card);
  const { setTarget } = useAnsweringState();
  const typing = useAnswering([item]);
  // An update reworded what was being typed into: its words stay here, for the person to copy.
  const reworded = typing !== null && !boxStands(item, typing.target.box);
  // On Questions a recording always shows in its box, wherever it was started.
  const recorded = live && boxStands(item, live) ? { item, target: { itemId: item.id, at: boxQuestion(item, live), box: live }, done: () => setTarget(null) } : null;
  // Elsewhere the approval shows its heading; a box left open comes back with Questions.
  const answering = reworded || part !== 'questions' ? null : typing ?? recorded;
  // Opening another box ends the recording, and its words go in where it was recording.
  const recording = useApprovalVoice(reply.card);
  const endRecording = useEffectEvent(() => recording.finish());
  const typingBox = typing?.target.box;
  useEffect(() => { if (typingBox && live && typingBox !== live) endRecording(); }, [typingBox, live]);
  const stopAnswering = useEffectEvent(() => {
    showToast({ message: 'This question changed. Anything you typed is kept here.' });
    typing?.done();
  });
  useEffect(() => { if (reworded) stopAnswering(); }, [reworded]);
  // As on the Session's tab: an open question's words stay in the reply box, held.
  useRetitled(answering?.item, () => stopAnswering());
  // The A that opened this item (+ or a row) can't also answer it.
  const [openedAt] = useState(Date.now);
  useControllerActions('tab', { 'controller-activate': () => Date.now() - openedAt < ACTIVATE_GUARD_MS });
  const command = useNotifyCommand(() => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
  const pending = command.isPending ? command.variables[0].type : null;
  const { onLayout: revealBox, ...boxInView } = useFocusedBoxInView();

  const settled = useTapGuard(approvalMark(item));

  const waiting = item.state === 'waiting';
  const steps = waiting && asksQuestions(item);
  const { names } = pageQuestions(item, reply);
  // An update can ask fewer questions than the one that was open.
  const at = Math.min(questionAt, Math.max(0, names.length - 1));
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
  // Open reply, under Files or Explainer, or on a file opened from them.
  // It opens the box the words went into.
  useReplyOpening(reply.card, box => {
    const shown = boxStands(item, box) ? box : 'reply';
    setPart('questions');
    setTarget({ itemId: item.id, at: shown === 'reply' ? 0 : boxQuestion(item, shown), box: shown });
  });
  const voiceBar = takesReply(item) ? <VoiceReplyBar item={item} card={reply.card} /> : null;

  const head = (
    <>
      {/* Typing leaves the room to the question. */}
      {answering ? null : <ApprovalHead item={shownItem} machine={profile.label} now={now} showsContext={part === 'questions'} />}
      {item.asSent && part === 'activity' ? (
        <View style={styles.tidied}>
          <Text testID="approval-tidied" variant="rowDetail" tone="muted">Tidied by Pane</Text>
          <Pressable testID="approval-show-as-sent" accessibilityRole="button" accessibilityState={{ selected: asSent }} hitSlop={12} onPress={() => setAsSent(!asSent)}>
            <Text variant="rowDetail" tone="accent">{asSent ? 'Show tidied' : 'Show as sent'}</Text>
          </Pressable>
        </View>
      ) : null}
      <Segments<Part>
        testIDPrefix="approval-part"
        selected={part}
        onSelect={open}
        items={[
          { id: 'questions', title: 'Questions', count: asksQuestions(item) ? names.length : 0, counts: names.length === 1 ? 'question' : 'questions' },
          { id: 'files', title: 'Files', count: item.links?.length, counts: item.links?.length === 1 ? 'file' : 'files' },
          ...(explainer ? [{ id: 'explainer' as const, title: 'Explainer' }] : []),
          { id: 'activity', title: 'Activity', count: activityLines(item).length, counts: activityLines(item).length === 1 ? 'entry' : 'entries' },
        ]}
      />
    </>
  );

  if (part === 'explainer' && explainer) {
    return (
      <View testID="approval-card" style={[styles.fill, { backgroundColor: colors.background }]}>
        {head}
        <View style={[styles.fill, styles.page]}><SummaryTab notifyId={explainer} /></View>
        {voiceBar}
      </View>
    );
  }

  let body: ReactNode;
  if (part === 'files') body = <FilesPart item={item} onOpen={link => openApprovalLink(item, link, { shared, machine: profile.label, beside })} />;
  else if (part === 'activity') body = <ActivityPart item={shownItem} now={now} machine={profile.label} fixing={pending === 'fix-reply'} onFix={as => command.mutate([{ type: 'fix-reply', id: item.id, as }])} />;
  else if (!waiting) body = <SentPart item={item} undoing={answer.undoing} onUndo={answer.undo} />;
  else if (steps) body = <QuestionsPart item={item} reply={reply} uploads={uploads} at={at} busy={answer.busy} beside={beside} onAt={setQuestionAt} />;
  else if (item.ui === 'secret' || item.lease) {
    body = (
      <View style={styles.form}>
        <QuestionForm item={item} answer={value => accepted(command.mutateAsync([notifyAnswerCommand(item, value)]))} busy={command.isPending}>
          {({ fields, actions }) => <>{fields}<QuestionActions actions={actions} /></>}
        </QuestionForm>
      </View>
    );
  } else body = <ElsewhereLines item={item} beside={beside} />;

  // An agent reading the last reply leaves nothing to do here, unless the person answers it after all.
  const reading = steps && isWithAgent(item) && !names.some(question => question.answered);
  let footer: ReactNode = null;
  if (part === 'questions') {
    if (answering) footer = <View style={styles.composer}><AnswerComposer key={answering.target.box} item={item} target={answering.target} onDone={answering.done} /></View>;
    else if (steps && !reading) footer = <QuestionsFooter item={item} reply={reply} copying={uploads.copying} answer={answer} at={at} onAt={setQuestionAt} />;
    else if (!waiting || reading || item.relay || item.agentPrompt?.inTerminal) footer = <OnwardFooter walk={walk} onStep={onStep} onLeave={onLeave} leaveTitle={leaveTitle} />;
  } else if (part === 'activity' && canAsk(item)) footer = <AskBox item={item} />;
  else if (part === 'files') footer = voiceBar;

  return (
    <View style={[styles.fill, { backgroundColor: colors.background }]}>
      <UndoFrame style={styles.fill}>
      <ScrollView
        {...boxInView}
        key={part}
        testID="approval-card"
        onLayout={event => { const { layout } = event.nativeEvent; revealBox(event); perfMark('approval', `card=${Math.round(layout.y)}+${Math.round(layout.height)}`, { changes: true }); }}
        style={styles.fill}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.textMuted} colors={[colors.accent]} progressBackgroundColor={colors.surfaceRaised} />}
      >
        {head}
        <RowTouch>{body}</RowTouch>
        {command.isError ? <View style={styles.form}><Notice testID="notify-error" danger message={command.error.message} /></View> : null}
      </ScrollView>
      </UndoFrame>
      {/* Send becomes Next approval in the same place. */}
      <TapGuard value={settled}>{footer}</TapGuard>
    </View>
  );
}

/** Whose it is and when, what it needs, and why. The first line opens the Session or Pane it belongs to. */
function ApprovalHead({ item, machine, now, showsContext }: { item: NotifyItem; machine: string; now: number; showsContext: boolean }) {
  const theme = useTheme();
  const slot = useMachines().find(candidate => candidate.current)?.slot ?? 0;
  const [whole, setWhole] = useState(false);
  const { target } = connectedLink(item, machine);
  const from = approvalFrom(item);
  const where = `${machine} · ${rowTime(item.createdAt, now)}`;
  const origin = `${from} · ${where}`;
  const openOrigin = target && (() => {
    if (target.kind === 'session') router.push({ pathname: '/session/[sessionId]', params: { sessionId: target.sessionId } });
    else if (target.kind === 'pane') router.push({ pathname: '/pane/[paneId]', params: { paneId: target.paneId } });
    else router.dismissTo('/autopilot');
  });
  return (
    <View style={styles.head}>
      <Pressable testID="approval-origin" accessibilityRole={openOrigin ? 'link' : 'text'} accessibilityLabel={openOrigin ? `Open ${origin}` : origin} disabled={!openOrigin} hitSlop={10} onPress={openOrigin ?? undefined} style={styles.origin}>
        <View style={[styles.dot, { backgroundColor: theme.machine[slot % theme.machine.length] }]} />
        {/* A long Session name gives way to its machine and time. */}
        <Text variant="rowDetail" tone="muted" numberOfLines={1} style={styles.shrink}>{from}</Text>
        <Text variant="rowDetail" tone="muted" numberOfLines={1}>{`· ${where}`}</Text>
      </Pressable>
      <Text testID="notify-title" variant="largeTitle" accessibilityRole="header" selectable style={styles.title}>{item.title}</Text>
      {item.context && showsContext ? (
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
  head: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 12 },
  origin: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  title: { letterSpacing: -0.4, lineHeight: 29, marginTop: 5, marginBottom: 4 },
  tidied: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: 12 },
  form: { paddingHorizontal: 16, paddingTop: 14, gap: 10 },
  page: { paddingTop: 12 },
  composer: { paddingHorizontal: 12, paddingVertical: 8 },
});
