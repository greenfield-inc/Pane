import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import type { NotifyItem } from '@shared/types/notify';

import { useDaemon } from '@/daemon';
import { Focusable } from '@/features/controller/Focusable';
import { AgentPromptActions } from '@/features/notify/AgentPromptActions';
import { ReplyStatusLines, RevisionLines } from '@/features/notify/NotifySheet';
import { useApprovalReply } from '@/features/notify/replyDrafts';
import { monoFontFamily, useTheme, withAlpha } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';
import { showToast } from '@/ui/toast';

import { answerBoxes, answersInPlace, approvalCount, placedQuestions, recommendedPicks, replyBesideAnswers, sendLabel, stillToAnswer, type PlacedQuestion } from './answerInPlace';
import { useAnsweringState } from './Answering';
import { isWithAgent } from './approvals';
import { useCardVoice } from './ReplyVoice';
import { openSessionApproval } from './SessionApprovalsPill';
import { useSendAnswer } from './useSendAnswer';

/** Fixed-height controls stop growing here; questions and options grow with the person's text size. */
const MAX_TEXT_SCALE = 1.5;

const DISABLED_OPACITY = 0.4;

/** At the accessibility text sizes, what sits beside a title or an option goes under it: there is no room for both. */
const useStacked = () => useWindowDimensions().fontScale > 1.6;

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * An approval answered where it stands, in a Session's chat (`inChat`) or on its Approvals tab. In
 * the chat it starts as a few lines with Go through them and Take recommended; opened, it is the
 * tab's card: options to pick, words of the person's own typed in the composer, and one Send once
 * every question is answered. What it can't take (a secret, a lease) opens in full.
 */
export function AnswerCard({ item, sessionId, inChat = false }: { item: NotifyItem; sessionId: string; inChat?: boolean }) {
  const theme = useTheme();
  const { colors } = theme;
  const { opened, open } = useAnsweringState();
  const stacked = useStacked();
  const list = item.state === 'answered' ? 'answered' : isWithAgent(item) ? 'agent' : 'waiting';
  const openInFull = () => openSessionApproval(sessionId, { id: item.id, list });
  const card = [styles.card, { borderRadius: theme.radius.card, backgroundColor: colors.card, borderColor: colors.border }];
  if (item.state !== 'waiting') return <AnsweredCard item={item} onOpen={openInFull} />;

  const inPlace = answersInPlace(item);
  const expanded = inPlace && (!inChat || opened.has(item.id));
  return (
    <View testID={`answer-card-${item.id}`} style={card}>
      <View style={styles.head}>
        {inChat ? (
          <View style={styles.kind}>
            <Icon ios="tray" android="inbox" size={16} color={colors.warning} />
            <Text variant="subhead" style={[styles.fill, styles.bold, { color: colors.warning }]}>{approvalCount(item)}</Text>
            <Text variant="rowDetail" tone="muted" style={styles.time}>{clock(item.createdAt)}</Text>
          </View>
        ) : null}
        <View style={stacked ? undefined : styles.titleRow}>
          <Text variant="headline" accessibilityRole="header" style={stacked ? undefined : styles.fill}>{item.title}</Text>
          {inChat ? null : <Text variant="rowDetail" tone="muted" style={styles.time}>{clock(item.createdAt)}</Text>}
        </View>
        {expanded ? (
          <Pressable testID={`answer-full-${item.id}`} accessibilityRole="link" accessibilityLabel="Files, Explainer and activity" accessibilityHint="Opens the approval in full" hitSlop={10} onPress={openInFull} style={({ pressed }) => [styles.link, { opacity: pressedOpacity(pressed) }]}>
            <Text variant="callout" tone="accent" style={[styles.bold, styles.shrink]}>Files, Explainer and activity</Text>
            <Icon ios="chevron.right" android="chevron_right" size={13} color={colors.accentText} />
          </Pressable>
        ) : null}
        <RevisionLines item={item} />
        <ReplyStatusLines item={item} />
      </View>
      {expanded ? <AnswerForm item={item} /> : (
        <CollapsedActions item={item} onOpen={inPlace ? () => open(item.id) : openInFull} />
      )}
    </View>
  );
}

/** The chat card's two buttons, or the one that opens in full what can't be answered here. */
function CollapsedActions({ item, onOpen }: { item: NotifyItem; onOpen: () => void }) {
  const { live } = useAnsweringState();
  const answer = useSendAnswer(item, useApprovalReply(item));
  const recommended = recommendedPicks(item);
  const several = (item.questions?.length ?? 0) > 1;
  return (
    <View style={styles.buttons}>
      <PillButton testID={`answer-open-${item.id}`} title={several ? 'Go through them' : 'Open'} primary onPress={onOpen} />
      {recommended ? <PillButton testID={`answer-recommended-${item.id}`} title="Take recommended" hint={recommended.join(', ')} disabled={!live} busy={answer.busy} onPress={() => answer.sendPicks(recommended)} /> : null}
    </View>
  );
}

/** The questions, their options and the one Send. */
function AnswerForm({ item }: { item: NotifyItem }) {
  const theme = useTheme();
  const { colors } = theme;
  const { profile } = useDaemon();
  const { live, target, setTarget, bringIntoView } = useAnsweringState();
  const reply = useApprovalReply(item);
  const answer = useSendAnswer(item, reply);
  const voice = useCardVoice(reply.card, answerBoxes(item, reply.picks), answer.send);
  const [showDetail, setShowDetail] = useState(false);
  const rule = { borderTopColor: colors.border };
  if (item.agentPrompt) {
    return (
      <View style={[styles.section, rule]}>
        {live ? <AgentPromptActions item={item} inset={0} /> : <OfflineLine machine={profile.label} />}
      </View>
    );
  }
  const questions = placedQuestions(item, reply.picks, reply.draft);
  const { title, ready } = sendLabel(questions);
  const left = stillToAnswer(item, questions);
  const beside = replyBesideAnswers(item, reply.draft);
  const typing = (box: string) => target?.itemId === item.id && target.box === box;
  const pick = (question: PlacedQuestion, label: string, on: boolean) => {
    if (item.ui === 'ask') return reply.type('reply', on ? '' : label);
    const asksWords = reply.pick(question.at, on ? '' : label);
    if (asksWords) setTarget({ itemId: item.id, at: question.at, box: asksWords });
    // The box being typed into belongs to the answer this pick replaces.
    else if (target?.itemId === item.id && target.at === question.at) setTarget(null);
  };
  const send = () => {
    if (left) {
      showToast({ message: left.message });
      bringIntoView(item.id, left.at);
    } else if (!voice.finishAndSend()) answer.send();
    setTarget(null);
  };
  return (
    <>
      {item.ui === 'approve' && item.detail ? (
        <View style={[styles.section, rule]}>
          <Pressable testID={`answer-detail-${item.id}`} accessibilityRole="button" accessibilityState={{ expanded: showDetail }} hitSlop={8} onPress={() => setShowDetail(!showDetail)}>
            <Text variant="callout" tone="accent">{showDetail ? 'Hide details' : item.detailLabel?.trim() || 'Show details'}</Text>
          </Pressable>
          {showDetail ? <Text selectable variant="footnote" tone="secondary" style={{ fontFamily: monoFontFamily }}>{item.detail}</Text> : null}
        </View>
      ) : null}
      {questions.map(question => (
        <View key={question.at} testID={`answer-question-${question.at}`} style={[styles.section, rule]}>
          {question.title ? <Text variant="callout" style={styles.question}>{question.title}</Text> : null}
          <View accessibilityRole="radiogroup" accessibilityLabel={question.title ?? item.title} style={styles.options}>
            {question.options.map((option, index) => (
              <OptionPill key={option.label} testID={`answer-option-${question.at}-${index}`} label={option.label} detail={option.detail} recommended={option.recommended} on={option.on} disabled={answer.busy} onPress={() => pick(question, option.label, option.on)} />
            ))}
            {question.own ? (
              <OptionPill
                testID={`answer-own-${question.at}`}
                label={question.own.text.trim() || (item.ui === 'ask' ? 'Type your answer' : 'Your own words')}
                detail="Type an answer of your own"
                own
                on={Boolean(question.own.text.trim())}
                typing={typing(question.own.box)}
                disabled={answer.busy}
                onPress={() => setTarget({ itemId: item.id, at: question.at, box: question.own?.box ?? 'reply' })}
              />
            ) : null}
          </View>
          {question.optionWords ? <WordsLine testID={`answer-words-${question.at}`} text={question.optionWords.text} empty="Add your words to send this" onPress={() => setTarget({ itemId: item.id, at: question.at, box: question.optionWords?.box ?? 'reply' })} /> : null}
        </View>
      ))}
      {beside ? (
        <View style={[styles.section, rule]}>
          <Text variant="footnote" tone="muted">Your reply goes with these answers</Text>
          <WordsLine testID="answer-reply" text={beside} empty="" onPress={() => setTarget({ itemId: item.id, at: 0, box: 'reply' })} />
        </View>
      ) : null}
      <View style={styles.send}>
        {live ? (
          <PillButton
            testID={`answer-send-${item.id}`}
            title={title}
            primary={ready && reply.canSend}
            quiet={!ready}
            hint={left ? 'Shows the question left to answer' : undefined}
            disabled={ready && (!reply.canSend || voice.phase === 'starting')}
            busy={answer.busy}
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

/** What was typed on an option or beside the answers; a tap types it again. */
function WordsLine({ text, empty, onPress, testID }: { text: string; empty: string; onPress: () => void; testID: string }) {
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityHint="Opens it in the composer" hitSlop={8} onPress={onPress} style={({ pressed }) => ({ opacity: pressedOpacity(pressed) })}>
      <Text variant="subhead" tone={text.trim() ? 'secondary' : 'accent'} numberOfLines={3}>{text.trim() ? `“${text.trim()}”` : empty}</Text>
    </Pressable>
  );
}

/** One option as a pill: a tap picks it, or takes the pick back. `own` is the person's own words. */
function OptionPill({ label, detail, recommended = false, on, own = false, typing = false, disabled, onPress, testID }: {
  label: string;
  detail?: string;
  recommended?: boolean;
  on: boolean;
  own?: boolean;
  typing?: boolean;
  disabled: boolean;
  onPress: () => void;
  testID: string;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const stacked = useStacked();
  return (
    <Focusable enabled={!disabled} onActivate={onPress}>
      <Pressable
        testID={testID}
        accessibilityRole={own ? 'button' : 'radio'}
        accessibilityLabel={own ? (on ? `Your own words: ${label}` : label) : recommended ? `${label}, recommended` : label}
        accessibilityHint={detail}
        accessibilityState={own ? { selected: on, disabled } : { checked: on, disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [styles.option, stacked && recommended && styles.wrap, {
          borderColor: on || typing ? colors.accentText : colors.border,
          backgroundColor: on ? withAlpha(colors.accent, 0.12) : pressed ? colors.surfacePressed : colors.background,
        }]}
      >
        {own ? <Icon ios="pencil" android="edit" size={14} color={on ? colors.accentText : colors.textMuted} /> : on ? <Icon ios="checkmark" android="check" size={14} color={colors.accentText} /> : null}
        <Text variant="callout" tone={on ? 'accent' : own ? 'muted' : 'primary'} numberOfLines={own ? 2 : undefined} style={styles.shrink}>{label}</Text>
        {recommended ? <View style={[styles.tag, { backgroundColor: withAlpha(colors.success, 0.14) }]}><Text variant="caption" maxScale={MAX_TEXT_SCALE} style={{ color: colors.success }}>Recommended</Text></View> : null}
      </Pressable>
    </Focusable>
  );
}

/** `quiet`: it can be pressed, but there is something to do first. */
function PillButton({ title, hint, primary = false, quiet = false, disabled = false, busy = false, large = false, onPress, testID }: { title: string; hint?: string; primary?: boolean; quiet?: boolean; disabled?: boolean; busy?: boolean; large?: boolean; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  const inactive = disabled || busy;
  return (
    <View style={large ? styles.large : styles.button}>
      <Focusable enabled={!inactive} onActivate={onPress}>
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={title} accessibilityHint={hint} accessibilityState={{ disabled: inactive, busy }} disabled={inactive} onPress={onPress}
          style={({ pressed }) => [styles.pill, large && styles.largePill, { backgroundColor: primary ? colors.accent : colors.skeleton, opacity: disabled ? DISABLED_OPACITY : pressedOpacity(pressed) }]}>
          {/* The label keeps its place while the answer is on its way. */}
          <Text variant="callout" tone={primary ? 'onAccent' : quiet ? 'muted' : 'primary'} style={[styles.bold, styles.center, busy && styles.hidden]}>{title}</Text>
          {busy ? <ActivityIndicator style={StyleSheet.absoluteFill} color={primary ? colors.onAccent : colors.textMuted} /> : null}
        </Pressable>
      </Focusable>
    </View>
  );
}

/** An answered approval: a check, its title and what was sent, with Undo while the computer holds it. */
function AnsweredCard({ item, onOpen }: { item: NotifyItem; onOpen: () => void }) {
  const theme = useTheme();
  const { colors } = theme;
  const { live } = useAnsweringState();
  const answer = useSendAnswer(item, useApprovalReply(item));
  const held = live && item.state === 'sent';
  return (
    <View testID={`answered-card-${item.id}`} style={[styles.card, { borderRadius: theme.radius.card, backgroundColor: colors.card, borderColor: colors.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={['Answered', item.title, item.answerSummary].filter(Boolean).join(', ')} accessibilityHint="Opens the approval in full"
        accessibilityActions={held ? [{ name: 'undo', label: 'Undo' }] : undefined} onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'undo') answer.undo(); }}
        onPress={onOpen} style={({ pressed }) => [styles.head, { opacity: pressedOpacity(pressed) }]}>
        <View style={styles.kind}>
          <Icon ios="checkmark" android="check" size={15} color={colors.success} />
          <Text variant="subhead" style={[styles.fill, styles.bold, { color: colors.success }]}>Answered</Text>
          {held ? <Pressable testID={`answered-undo-${item.id}`} disabled={answer.busy} hitSlop={12} onPress={answer.undo}><Text variant="callout" tone="accent" style={styles.bold}>Undo</Text></Pressable> : null}
        </View>
        <Text variant="headline">{item.title}</Text>
        {item.answerSummary ? <Text variant="subhead" tone="muted" numberOfLines={4}>{item.answerSummary}</Text> : null}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  wrap: { flexWrap: 'wrap' },
  bold: { fontWeight: '600' },
  center: { textAlign: 'center' },
  hidden: { opacity: 0 },
  card: { borderWidth: StyleSheet.hairlineWidth * 2, overflow: 'hidden' },
  head: { padding: 14, gap: 4 },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  titleRow: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  time: { fontVariant: ['tabular-nums'] },
  link: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, minHeight: 24 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 14, paddingBottom: 14 },
  button: { flexGrow: 1 },
  pill: { minHeight: 44, borderRadius: 22, paddingHorizontal: 14, paddingVertical: 8, alignItems: 'center', justifyContent: 'center' },
  large: { width: '100%' },
  largePill: { minHeight: 50, borderRadius: 25 },
  section: { paddingHorizontal: 14, paddingVertical: 12, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  question: { fontSize: 15, fontWeight: '600' },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', minHeight: 44, borderRadius: 22, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 8 },
  tag: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 },
  send: { paddingHorizontal: 14, paddingTop: 2, paddingBottom: 14 },
});
