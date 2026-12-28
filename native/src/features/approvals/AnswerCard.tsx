import { useState, type ReactNode } from 'react';
import { AccessibilityInfo, ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { approvalTime } from '@shared/approvalOrder';
import { standingPicks } from '@shared/approvalReply';
import { noAnswerYet, waitingSince } from '@shared/approvalStatus';
import { backNote, wordsReader } from '@shared/approvalTalk';
import { withoutPaths } from '@shared/attachedFiles';
import type { NotifyItem } from '@shared/types/notify';

import { useDaemon } from '@/daemon';
import { Focusable } from '@/features/controller/Focusable';
import { AgentPromptActions } from '@/features/notify/AgentPromptActions';
import { useClock } from '@/features/home/HomeNotes';
import { rowTime } from '@/features/home/homeSessions';
import { ReplyStatusLines } from '@/features/notify/QuestionForm';
import { carried, useApprovalReply } from '@/features/notify/replyDrafts';
import { RowTouch } from '@/features/panes/RowTouch';
import { UploadReceipts } from '@/features/upload/UploadReceipts';
import { monoFontFamily, useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { answersInPlace, approvalCount, LEFT_LINE, placedQuestions, recommendedPicks, sendState, stillToAnswer, takesReply, type PlacedQuestion } from './answerInPlace';
import { useAnsweringState } from './Answering';
import { AddComment, ApprovalConversation } from './ApprovalConversation';
import { CloseWithMessage, TrashButton, useClosing } from './CloseWithMessage';
import { isWithAgent } from './approvals';
import { OptionRow } from './OptionRow';
import { useReplyUploads } from './ReplyUploads';
import { useCardVoice, usePicksWithWords } from './ReplyVoice';
import { openSessionApproval } from './SessionApprovalsPill';
import { useGuardedPress } from './tapGuard';
import { useSendAnswer } from './useSendAnswer';

const DISABLED_OPACITY = 0.4;

/** At the accessibility text sizes, what sits beside a title or an option goes under it: there is no room for both. */
const useStacked = () => useWindowDimensions().fontScale > 1.6;

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * An approval on a Session's screen. In its chat (`inChat`) it is a few lines: Go through them opens
 * it in full, and Take recommended answers it there; while its agent has it, one row. On the Approvals tab it is answered in place:
 * options to pick, words of the person's own typed in the composer, and one Send once every question
 * is answered. What it can't take there (a secret, a lease) opens in full.
 */
export function AnswerCard({ item, sessionId, inChat = false }: { item: NotifyItem; sessionId: string; inChat?: boolean }) {
  const theme = useTheme();
  const { colors } = theme;
  const stacked = useStacked();
  const list = item.state === 'answered' ? 'answered' : isWithAgent(item) ? 'agent' : 'waiting';
  const openInFull = () => openSessionApproval(sessionId, { id: item.id, list });
  const card = [styles.card, { borderRadius: theme.radius.card, backgroundColor: colors.card, borderColor: colors.border }];
  const closing = useClosing(item, 'card');
  if (item.state !== 'waiting') return <AnsweredCard item={item} onOpen={openInFull} />;

  if (inChat && isWithAgent(item) && !closing) return <HeldCard item={item} onOpen={openInFull} />;

  const back = inChat ? backNote(item) : null;
  const inPlace = !inChat && answersInPlace(item);
  let body: ReactNode;
  if (closing) body = <View style={[styles.section, { borderTopColor: colors.border }]}><CloseWithMessage item={item} /></View>;
  else body = inPlace ? <AnswerForm item={item} /> : <CardActions item={item} onOpen={openInFull} />;
  return (
    <RowTouch testID={`answer-card-${item.id}`} style={card}>
      {/* A tap anywhere but a control opens it in full; a screen reader has the link and Open for that. */}
      <Pressable testID={`answer-card-open-${item.id}`} accessible={false} onPress={openInFull}>
      <View style={styles.head}>
        {inChat ? (
          <View style={styles.kind}>
            <Icon ios="tray" android="inbox" size={16} color={colors.warning} />
            <Text variant="subhead" style={[styles.fill, styles.bold, { color: colors.warning }]}>{approvalCount(item)}</Text>
            <Text variant="rowDetail" tone="muted" style={styles.time}>{approvalTime(item, clock)}</Text>
          </View>
        ) : null}
        <View style={stacked ? undefined : styles.titleRow}>
          <Text variant="headline" accessibilityRole="header" style={stacked ? undefined : styles.fill}>{item.title}</Text>
          {/* The trash sits under the time, so the title keeps its width. */}
          {inChat ? null : (
            <View style={stacked ? styles.stackedMeta : styles.meta}>
              <Text variant="rowDetail" tone="muted" style={styles.time}>{approvalTime(item, clock)}</Text>
              <TrashButton item={item} />
            </View>
          )}
        </View>
        {!inChat && item.context?.trim() ? <Text testID={`answer-context-${item.id}`} variant="subhead" tone="muted">{item.context.trim()}</Text> : null}
        {inPlace ? (
          <Pressable testID={`answer-full-${item.id}`} accessibilityRole="link" accessibilityLabel="Files, Explainer and activity" accessibilityHint="Opens the approval in full" hitSlop={10} onPress={openInFull} style={({ pressed }) => [styles.link, { opacity: pressedOpacity(pressed) }]}>
            <Text variant="callout" tone="accent" style={[styles.bold, styles.shrink]}>Files, Explainer and activity</Text>
            <Icon ios="chevron.right" android="chevron_right" size={13} color={colors.accentText} />
          </Pressable>
        ) : null}
        {back ? <Text testID={`answer-back-${item.id}`} variant="subhead" style={[styles.bold, { color: back.tone === 'warning' ? colors.warning : colors.textSecondary }]}>{back.text}</Text>
          : inPlace ? null : <ApprovalConversation item={item} latest />}
        {item.readyAgain ? null : <ReplyStatusLines item={item} />}
      </View>
      {body}
      </Pressable>
    </RowTouch>
  );
}

/** In the chat, one its agent has: a row that opens it. */
function HeldCard({ item, onOpen }: { item: NotifyItem; onOpen: () => void }) {
  const theme = useTheme();
  const { colors } = theme;
  const now = useClock();
  const late = noAnswerYet(item, now);
  const since = rowTime(waitingSince(item), now);
  const words = late ? `No answer yet, ${since}` : `Waiting on ${wordsReader(item)} · ${since}`;
  return (
    <RowTouch testID={`answer-held-${item.id}`} style={[styles.card, { borderRadius: theme.radius.card, backgroundColor: colors.card, borderColor: colors.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${item.title}, ${words}`} accessibilityHint="Opens the approval in full" onPress={onOpen}
        style={({ pressed }) => [styles.held, { opacity: pressedOpacity(pressed) }]}>
        <Icon ios="clock" android="schedule" size={16} color={late ? colors.warning : colors.textSecondary} />
        <View style={styles.fill}>
          <Text variant="callout" tone="secondary" numberOfLines={1}>{item.title}</Text>
          <Text variant="footnote" tone="muted" numberOfLines={1} style={late && { color: colors.warning }}>{words}</Text>
        </View>
        <Icon ios="chevron.right" android="chevron_right" size={14} color={colors.textSecondary} />
      </Pressable>
    </RowTouch>
  );
}

/** Opens the approval in full, or takes its recommended options. */
function CardActions({ item, onOpen }: { item: NotifyItem; onOpen: () => void }) {
  const { live } = useAnsweringState();
  const reply = useApprovalReply(item);
  const answer = useSendAnswer(item, reply);
  const sendPicks = usePicksWithWords(reply.card, answer.sendPicks);
  const { copying } = useReplyUploads(reply.card, item.source.paneId);
  const recommended = recommendedPicks(item);
  const several = (item.questions?.length ?? 0) > 1;
  return (
    <View style={styles.buttons}>
      <PillButton testID={`answer-open-${item.id}`} title={several ? 'Go through them' : 'Open'} primary onPress={onOpen} />
      {recommended ? <PillButton testID={`answer-recommended-${item.id}`} title="Take recommended" hint={recommended.join(', ')} disabled={!live || copying.length > 0} busy={answer.busy} onPress={() => sendPicks(recommended)} /> : null}
    </View>
  );
}

/** The questions, their options and the one Send. */
function AnswerForm({ item }: { item: NotifyItem }) {
  const theme = useTheme();
  const { colors } = theme;
  const { profile } = useDaemon();
  const { live, target, setTarget, wanted, bringIntoView } = useAnsweringState();
  const reply = useApprovalReply(item);
  const answer = useSendAnswer(item, reply);
  const uploads = useReplyUploads(reply.card, item.source.paneId);
  /** Sends the draft as it is now, dictated words included, or says which question it still lacks. */
  const deliver = () => {
    const { sent } = reply.read();
    const left = stillToAnswer(item, placedQuestions(item, standingPicks(item, carried(item, sent)), sent), sent.text);
    if (!left) return answer.send();
    // The question itself says so, above its options; a toast would cover some of them.
    AccessibilityInfo.announceForAccessibility(left.message);
    bringIntoView(item.id, left.at);
  };
  const voice = useCardVoice(reply.card, ['reply'], deliver);
  const rule = { borderTopColor: colors.border };
  if (item.agentPrompt) {
    return (
      <View style={[styles.section, rule]}>
        {live ? <AgentPromptActions item={item} inset={0} /> : <OfflineLine machine={profile.label} />}
      </View>
    );
  }
  const questions = placedQuestions(item, reply.picks, reply.draft);
  const { line, ready } = sendState(item, reply.picks, reply.text, uploads.copying);
  const replies = item.ui === 'ask' || takesReply(item);
  const write = () => setTarget({ itemId: item.id, at: Math.max(0, questions.length - 1), box: 'reply' });
  const typed = item.ui === 'ask' && item.suggestions?.includes(reply.text) ? '' : reply.text.trim();
  const dictating = voice.phase !== 'idle';
  const typing = (box: string) => target?.itemId === item.id && target.box === box;
  // The composer shows the files of the box it is typing into.
  const receipts = uploads.receipts.filter(receipt => !typing(receipt.target.box));
  const pick = (question: PlacedQuestion, label: string, on: boolean) => {
    if (item.ui === 'ask') {
      reply.suggest(on ? '' : label);
      if (target?.itemId === item.id) setTarget(null);
      return;
    }
    reply.pick(question.at, on ? '' : label);
  };
  const send = () => {
    if (!voice.finishAndSend()) deliver();
    setTarget(null);
  };
  return (
    <>
      {item.ui === 'approve' && item.detail ? (
        <View style={[styles.section, rule]}>
          <Text testID={`answer-command-${item.id}`} selectable variant="footnote" tone="secondary" style={{ fontFamily: monoFontFamily }}>{item.detail}</Text>
        </View>
      ) : null}
      {questions.map(question => (
        <View key={question.at} testID={`answer-question-${question.at}`} style={[styles.section, rule]}>
          {question.title ? <Text variant="callout" style={styles.question}>{question.title}</Text> : null}
          {question.why ? <Text testID={`answer-why-${question.at}`} selectable variant="footnote" tone="muted">{question.why}</Text> : null}
          {!question.answered && wanted?.itemId === item.id && wanted.at === question.at ? <Text testID={`answer-left-${question.at}`} variant="footnote" tone="accent" style={styles.bold}>{LEFT_LINE}</Text> : null}
          <View accessibilityRole="radiogroup" accessibilityLabel={question.title ?? item.title} style={styles.options}>
            {question.options.map((option, index) => (
              <OptionRow key={option.label} testID={`answer-option-${question.at}-${index}`} approval={item.id} choice={option} on={option.on} last={index === question.options.length - 1} disabled={answer.sending} onPress={() => pick(question, option.label, option.on)} />
            ))}
          </View>
        </View>
      ))}
      {replies && !item.takesComments ? (
        <View style={[styles.reply, rule]}>
          <OptionRow
            testID={`answer-reply-${item.id}`}
            approval={item.id}
            choice={{ label: typed ? `“${typed}”` : item.ui === 'ask' ? 'Type your answer' : 'Reply, or ask about it' }}
            own
            on={Boolean(typed) || typing('reply')}
            last
            disabled={answer.sending}
            onPress={write}
          />
        </View>
      ) : null}
      <View style={styles.conversation}>
        <ApprovalConversation item={item} add={replies && item.takesComments ? <AddComment testID={`answer-comment-${item.id}`} item={item} draft={typed} open={typing('reply')} disabled={answer.sending} onPress={write} /> : undefined} />
      </View>
      <View style={styles.send}>
        <UploadReceipts receipts={receipts} onCancel={uploads.cancel} onRetry={uploads.retry} />
        {live ? (
          <PillButton
            testID={`answer-send-${item.id}`}
            title={item.takesComments ? 'Submit' : 'Send'}
            under={line}
            primary={ready && reply.canSend}
            quiet={!ready}
            hint={!ready && !dictating ? 'Shows the question left to answer' : undefined}
            disabled={uploads.copying.length > 0 || voice.phase === 'starting' || (ready && !reply.canSend && !dictating)}
            busy={answer.busy || voice.phase === 'transcribing'}
            large
            onPress={send}
          />
        ) : <OfflineLine machine={profile.label} />}
      </View>
    </>
  );
}

function OfflineLine({ machine }: { machine: string }) {
  return <Text testID="answer-offline" variant="subhead" tone="muted">{`You can answer when ${machine} is back online.`}</Text>;
}

/** `quiet`: it can be pressed, but there is something to do first. */
function PillButton({ title, under, hint, primary = false, quiet = false, disabled = false, busy = false, large = false, onPress, testID }: { title: string; /** A line under it, which keeps its place while it is empty. */ under?: string; hint?: string; primary?: boolean; quiet?: boolean; disabled?: boolean; busy?: boolean; large?: boolean; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  const inactive = disabled || busy;
  const press = useGuardedPress(onPress);
  return (
    <View style={large ? styles.large : styles.button}>
      <Focusable enabled={!inactive} onActivate={onPress}>
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={[title, under].filter(Boolean).join(', ')} accessibilityHint={hint} accessibilityState={{ disabled: inactive, busy }} disabled={inactive} {...press}
          style={({ pressed }) => [styles.pill, large && styles.largePill, { backgroundColor: primary ? colors.accent : colors.skeleton, opacity: disabled ? DISABLED_OPACITY : pressedOpacity(pressed) }]}>
          {/* The label keeps its place while the answer is on its way. */}
          <Text variant="callout" tone={primary ? 'onAccent' : quiet ? 'muted' : 'primary'} style={[styles.bold, styles.center, busy && styles.hidden]}>{title}</Text>
          {busy ? <ActivityIndicator style={StyleSheet.absoluteFill} color={primary ? colors.onAccent : colors.textMuted} /> : null}
        </Pressable>
      </Focusable>
      {under === undefined ? null : <Text variant="footnote" tone="muted" numberOfLines={2} style={styles.under}>{under || ' '}</Text>}
    </View>
  );
}

/** An answered approval: a check, its title and what was sent. Undo is on the toast (D-653). */
function AnsweredCard({ item, onOpen }: { item: NotifyItem; onOpen: () => void }) {
  const theme = useTheme();
  const { colors } = theme;
  const summary = item.answerSummary && withoutPaths(item.answerSummary);
  return (
    <RowTouch testID={`answered-card-${item.id}`} style={[styles.card, { borderRadius: theme.radius.card, backgroundColor: colors.card, borderColor: colors.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={['Answered', item.title, summary].filter(Boolean).join(', ')} accessibilityHint="Opens the approval in full"
        onPress={onOpen} style={({ pressed }) => [styles.head, { opacity: pressedOpacity(pressed) }]}>
        <View style={styles.kind}>
          <Icon ios="checkmark" android="check" size={15} color={colors.success} />
          <Text variant="subhead" style={[styles.fill, styles.bold, { color: colors.success }]}>Answered</Text>
        </View>
        <Text variant="headline">{item.title}</Text>
        {summary ? <Text variant="subhead" tone="muted" numberOfLines={4}>{summary}</Text> : null}
      </Pressable>
    </RowTouch>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  bold: { fontWeight: '600' },
  center: { textAlign: 'center' },
  hidden: { opacity: 0 },
  card: { borderWidth: StyleSheet.hairlineWidth * 2, overflow: 'hidden' },
  head: { padding: 14, gap: 4 },
  held: { flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 14, paddingVertical: 10 },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  titleRow: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  time: { fontVariant: ['tabular-nums'] },
  meta: { alignItems: 'flex-end', gap: 2 },
  stackedMeta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  link: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, minHeight: 24 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 14, paddingBottom: 14 },
  button: { flexGrow: 1 },
  pill: { minHeight: 44, borderRadius: 22, paddingHorizontal: 14, paddingVertical: 8, alignItems: 'center', justifyContent: 'center' },
  large: { width: '100%' },
  largePill: { minHeight: 50, borderRadius: 25 },
  section: { paddingHorizontal: 14, paddingVertical: 12, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  question: { fontSize: 15, fontWeight: '600' },
  // The rows run the card's full width.
  options: { marginHorizontal: -14, marginBottom: -12 },
  reply: { borderTopWidth: StyleSheet.hairlineWidth },
  conversation: { paddingHorizontal: 14, paddingBottom: 12 },
  under: { textAlign: 'center', marginTop: 5 },
  send: { paddingHorizontal: 14, paddingTop: 2, paddingBottom: 14, gap: 8 },
});
