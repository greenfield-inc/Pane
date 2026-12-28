import type { ReactNode } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, View } from 'react-native';

import { questionsOf, standingPicks } from '@shared/approvalReply';
import { micState } from '@shared/voice/dictationMic';
import { mainTabLink, type NotifyItem } from '@shared/types/notify';

import { OfflineNote } from '@/features/home/HomeNotes';
import { ReplyStatusLines } from '@/features/notify/QuestionForm';
import { inTerminalMessage, replyStatus } from '@/features/notify/notifyQuestions';
import { carried, type ApprovalReply } from '@/features/notify/replyDrafts';
import { monoFontFamily, useTheme } from '@/theme';
import { UploadReceipts } from '@/features/upload/UploadReceipts';
import { Button, Icon, Text } from '@/ui';

import { hasWords, LEFT_LINE, placedQuestions, sendState, stillToAnswer, takesReply, type PlacedQuestion } from './answerInPlace';
import { useAnsweringState } from './Answering';
import { AddComment, ApprovalConversation } from './ApprovalConversation';
import { ApprovalFooter, FooterButton, PreviousQuestion, type FooterLineSlot } from './ApprovalFooter';
import { openTabLink } from './approvalLinks';
import { questionStep } from './approvalRules';
import { asksQuestions } from './approvalRules';
import { linkIcon, OLDER_MACHINE_NOTE } from './approvals';
import { OptionRow } from './OptionRow';
import type { useReplyUploads } from './ReplyUploads';
import { useCardVoice, useReplyVoice } from './ReplyVoice';
import type { useSendAnswer } from './useSendAnswer';

/** Whether it waits with a reply box to dictate into: not a secret, a permission prompt or a choice-only question. */
export function dictatesReply(item: NotifyItem): boolean {
  return item.state === 'waiting' && asksQuestions(item) && takesReply(item);
}

/** An approval's questions as its page and its footer both read them. */
export function pageQuestions(item: NotifyItem, reply: ApprovalReply): { placed: PlacedQuestion[]; names: { name: string; answered: boolean }[] } {
  const placed = placedQuestions(item, reply.picks, reply.draft);
  const asked = questionsOf(item);
  return { placed, names: placed.map((question, at) => ({ name: asked[at]?.title ?? item.title, answered: question.answered })) };
}

/** One question at a time: bars for how far along it is, its options, and the card's one reply box. */
export function QuestionsPart({ item, reply, uploads, at, busy, beside, onAt, closing = false }: { item: NotifyItem; reply: ApprovalReply; uploads: ReturnType<typeof useReplyUploads>; at: number; busy: boolean; beside: boolean; onAt: (at: number) => void;
  /** Closing with a message: the close's composer is where words go, so the reply row and its mic step aside. */
  closing?: boolean }) {
  const theme = useTheme();
  const { colors } = theme;
  const { target, setTarget, wanted } = useAnsweringState();
  const { placed } = pageQuestions(item, reply);
  const question = placed[at];
  const rowVoice = useReplyVoice(reply.card, 'reply', at);
  const asked = questionsOf(item)[at];
  const several = placed.length > 1;
  // The composer shows the files of the box it is typing into.
  const receipts = uploads.receipts.filter(receipt => target?.itemId !== item.id || target.box !== receipt.target.box);
  if (!question) return null;
  const title = item.questions?.length ? asked?.title : undefined;
  const noted = Boolean((!item.readyAgain && replyStatus(item)) || mainTabLink(item.links));
  const pick = (label: string, on: boolean) => {
    if (item.ui === 'ask') {
      reply.suggest(on ? '' : label);
      if (target?.itemId === item.id) setTarget(null);
      return;
    }
    reply.pick(question.at, on ? '' : label);
  };
  const typed = item.ui === 'ask' && item.suggestions?.includes(reply.text) ? '' : reply.text.trim();
  const replies = !closing && (item.ui === 'ask' || takesReply(item));
  // Comments go under the last question, where the talk ends.
  const comments = replies && item.takesComments === true;
  const row = replies && !comments;
  return (
    <View>
      {several ? (
        <View testID="question-steps" style={styles.steps}>
          {placed.map((step, index) => (
            <Pressable key={step.at} testID={`question-step-${index}`} accessibilityRole="button" accessibilityLabel={`Question ${index + 1} of ${placed.length}${step.answered ? ', answered' : ''}`} accessibilityState={{ selected: index === at }} hitSlop={{ top: 12, bottom: 12 }} onPress={() => onAt(index)} style={styles.step}>
              <View style={[styles.bar, { backgroundColor: index === at ? colors.accent : step.answered ? colors.success : colors.selected }]} />
            </Pressable>
          ))}
        </View>
      ) : <View style={styles.gap} />}
      <View style={[styles.notes, noted && styles.noted]}>
        <ActInButton item={item} beside={beside} />
        {/* An updated one says what changed under its options. */}
        {item.readyAgain ? null : <ReplyStatusLines item={item} />}
      </View>
      {title ? (
        <View style={styles.question}>
          {several ? <Text testID="question-position" variant="rowDetail" tone="muted">{`Question ${at + 1} of ${placed.length}`}</Text> : null}
          <Text testID="question-title" variant="title" accessibilityRole="header" selectable style={styles.title}>{title}</Text>
          {asked?.why?.trim() ? <Text testID={`notify-question-why-${at}`} variant="subhead" tone="muted" selectable>{asked.why.trim()}</Text> : null}
        </View>
      ) : null}
      {item.ui === 'approve' && item.detail ? (
        <View style={styles.detail}>
          <Text testID="notify-detail" selectable variant="subhead" tone="secondary" style={{ fontFamily: monoFontFamily }}>{item.detail}</Text>
        </View>
      ) : null}
      {!question.answered && wanted?.itemId === item.id && wanted.at === question.at ? <Text testID={`question-left-${at}`} variant="subhead" tone="accent" style={styles.left}>{LEFT_LINE}</Text> : null}
      <View accessibilityRole="radiogroup" accessibilityLabel={title ?? item.title} testID={`notify-question-${at}`} style={[styles.card, { borderColor: colors.cardBorder, backgroundColor: colors.card }]}>
        {question.options.map((choice, index) => (
          <OptionRow key={choice.label} approval={item.id} testID={item.questions?.length ? `notify-choice-${at}-${index}` : item.ui === 'approve' ? `notify-${choice.label.toLowerCase()}` : `notify-choice-${index}`}
            choice={choice} on={choice.on} last={!row && index === question.options.length - 1} disabled={busy} onPress={() => pick(choice.label, choice.on)} />
        ))}
        {row ? (
          <OptionRow testID="notify-reply-row" approval={item.id} choice={{ label: typed ? `“${typed}”` : item.ui === 'ask' ? 'Type your answer' : 'Reply, or ask about it' }} own on={Boolean(typed)} last disabled={busy} onPress={() => setTarget({ itemId: item.id, at: question.at, box: 'reply' })}
            // The row's mic records into the reply with no keyboard; without a voice key, the composer's own mic sets one up.
            onMic={() => {
              const startNow = micState({ phase: rowVoice.phase, loaded: rowVoice.loaded, available: rowVoice.available, blocked: false, recordingElsewhere: rowVoice.recordingElsewhere }).press === 'start';
              setTarget({ itemId: item.id, at: question.at, box: 'reply', byVoice: startNow });
              if (startNow) void rowVoice.start();
            }} />
        ) : null}
      </View>
      {receipts.length > 0 ? <View style={styles.together}><UploadReceipts receipts={receipts} onCancel={uploads.cancel} onRetry={uploads.retry} /></View> : null}
      <View style={styles.conversation}>
        <ApprovalConversation item={item} add={comments && at === placed.length - 1 ? (
          <AddComment testID="approval-add-comment" item={item} draft={typed} open={target?.itemId === item.id && target.box === 'reply'} disabled={busy} onPress={() => setTarget({ itemId: item.id, at: question.at, box: 'reply' })} />
        ) : undefined} />
      </View>
    </View>
  );
}

/** Skip, Next, or Send (Submit, where comments are taken) once every question has its answer and every file has arrived. While its computer is away, only that. */
export function QuestionsFooter({ item, reply, copying, answer, at, onAt, close, line: heldLine, beside }: FooterLineSlot & { item: NotifyItem; reply: ApprovalReply; /** Files still on their way. */ copying: readonly string[]; answer: ReturnType<typeof useSendAnswer>; at: number; onAt: (at: number) => void; close?: ReactNode }) {
  const { live, setTarget, bringIntoView } = useAnsweringState();
  const { names } = pageQuestions(item, reply);
  /** Sends the draft as it is now, dictated words included, or goes to the question it still lacks. */
  const deliver = () => {
    const { sent } = reply.read();
    const left = stillToAnswer(item, placedQuestions(item, standingPicks(item, carried(item, sent)), sent), sent.text);
    if (!left) return answer.send();
    // The question itself says so, above its options; a toast would cover some of them.
    AccessibilityInfo.announceForAccessibility(left.message);
    bringIntoView(item.id, left.at);
    onAt(left.at);
  };
  const voice = useCardVoice(reply.card, ['reply'], deliver);
  const step = questionStep(names, at, hasWords(item, reply.text));
  if (!live) return <OfflineNote testID="answer-offline" text="You can answer when it’s back online." />;
  const { line, ready } = sendState(item, reply.picks, reply.text, copying);
  const blocked = copying.length > 0 || voice.phase === 'starting' || (ready && !reply.canSend && voice.phase === 'idle');
  return (
    <ApprovalFooter line={heldLine} beside={beside}>
      {names.length > 1 ? <PreviousQuestion disabled={at === 0} onPress={() => onAt(at - 1)} /> : null}
      {step.kind === 'send'
        ? <FooterButton testID="notify-reply-send" title={item.takesComments ? 'Submit' : 'Send'} under={line} quiet={!ready || blocked} disabled={blocked} busy={answer.busy || voice.phase === 'transcribing'} onPress={() => { if (!voice.finishAndSend()) deliver(); setTarget(null); }} />
        : <FooterButton testID="question-next" title={step.title} label={`${step.title}, ${names[step.to]?.name ?? ''}`} quiet={!step.ready} onPress={() => onAt(step.to)} />}
      {close}
    </ApprovalFooter>
  );
}

/** A card with nothing to answer here: an older machine's mirror, or a prompt only its terminal takes. */
export function ElsewhereLines({ item, beside }: { item: NotifyItem; beside: boolean }) {
  const line = item.relay ? OLDER_MACHINE_NOTE : item.agentPrompt?.inTerminal ? inTerminalMessage(item) : null;
  return (
    <View style={styles.elsewhere}>
      <ActInButton item={item} beside={beside} />
      {line ? <Text testID="approval-read-only" variant="rowValue" tone="secondary" selectable>{line}</Text> : null}
    </View>
  );
}

/** The tab the asker says the person must act in (a worker's --act-in), as the card's main action. */
function ActInButton({ item, beside }: { item: NotifyItem; beside: boolean }) {
  const theme = useTheme();
  const link = mainTabLink(item.links);
  if (!link || item.state !== 'waiting') return null;
  return <Button testID="approval-act-in" pill title={link.label} icon={<Icon {...linkIcon(link)} size={16} color={theme.colors.onAccent} />} onPress={() => openTabLink(item, link, beside)} />;
}

const styles = StyleSheet.create({
  left: { paddingHorizontal: 16, paddingBottom: 8, fontWeight: '600' },
  gap: { height: 14 },
  steps: { flexDirection: 'row', gap: 5, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12 },
  step: { flex: 1 },
  bar: { height: 4, borderRadius: 2 },
  notes: { paddingHorizontal: 16, gap: 10 },
  noted: { paddingBottom: 14 },
  question: { paddingHorizontal: 16, paddingBottom: 12, gap: 3 },
  title: { fontWeight: '700', letterSpacing: -0.2, lineHeight: 25 },
  detail: { paddingHorizontal: 16, paddingBottom: 12, gap: 6 },
  card: { marginHorizontal: 16, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth * 2, overflow: 'hidden' },
  together: { paddingHorizontal: 16, paddingTop: 16, gap: 4 },
  conversation: { paddingHorizontal: 16 },
  elsewhere: { paddingHorizontal: 16, paddingTop: 18, gap: 12 },
});
