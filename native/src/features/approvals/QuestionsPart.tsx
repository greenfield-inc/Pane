import { AccessibilityInfo, Pressable, StyleSheet, View } from 'react-native';

import { questionsOf, standingPicks } from '@shared/approvalReply';
import { micState } from '@shared/voice/dictationMic';
import { mainTabLink, type NotifyChoice, type NotifyItem } from '@shared/types/notify';

import { Focusable } from '@/features/controller/Focusable';
import { OfflineNote } from '@/features/home/HomeNotes';
import { ReplyStatusLines, RevisionLines } from '@/features/notify/QuestionForm';
import { inTerminalMessage, replyStatus } from '@/features/notify/notifyQuestions';
import type { ApprovalReply } from '@/features/notify/replyDrafts';
import { monoFontFamily, useTheme, withAlpha } from '@/theme';
import { UploadReceipts } from '@/features/upload/UploadReceipts';
import { Button, Icon, pressedOpacity, Text } from '@/ui';

import { LEFT_LINE, placedQuestions, sendLabel, stillToAnswer, takesReply, type PlacedQuestion } from './answerInPlace';
import { useAnsweringState } from './Answering';
import { ApprovalFooter, FooterButton, PreviousQuestion } from './ApprovalFooter';
import { openTabLink } from './approvalLinks';
import { questionStep } from './approvalRules';
import { linkIcon, OLDER_MACHINE_NOTE } from './approvals';
import type { useReplyUploads } from './ReplyUploads';
import { useCardVoice, useReplyVoice } from './ReplyVoice';
import type { useSendAnswer } from './useSendAnswer';

/** Whether its questions are answered one at a time here, its picks and words kept in the same draft as the Session's. */
export function asksQuestions(item: NotifyItem): boolean {
  if (item.relay || item.agentPrompt?.inTerminal || item.lease) return false;
  return item.ui === 'options' || item.ui === 'ask' || item.ui === 'approve';
}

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
  const receipts = uploads.receipts.filter(receipt => target?.itemId !== item.id || target.box !== receipt.target?.box);
  if (!question) return null;
  const title = item.questions?.length ? asked?.title : undefined;
  const noted = Boolean(item.readyAgain || replyStatus(item) || mainTabLink(item.links));
  const choices: (NotifyChoice & { on: boolean; recommended?: boolean })[] = question.options.map(option => ({ ...asked?.choices.find(choice => choice.label === option.label), ...option }));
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
        <ReplyStatusLines item={item} />
        {item.readyAgain ? <RevisionLines item={item} /> : null}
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
        {choices.map((choice, index) => (
          <Option key={choice.label} testID={item.questions?.length ? `notify-choice-${at}-${index}` : item.ui === 'approve' ? `notify-${choice.label.toLowerCase()}` : `notify-choice-${index}`}
            label={choice.label} note={choice.detail} recommended={choice.recommended} on={choice.on} last={!replies && index === choices.length - 1} disabled={busy} onPress={() => pick(choice.label, choice.on)} />
        ))}
        {replies ? (
          <Option testID="notify-reply-row" label={typed ? `“${typed}”` : item.ui === 'ask' ? 'Type your answer' : 'Reply, or ask about it'} own on={Boolean(typed)} last disabled={busy} onPress={() => setTarget({ itemId: item.id, at: question.at, box: 'reply' })}
            // The row's mic records into the reply with no keyboard; without a voice key, the composer's own mic sets one up.
            onMic={() => {
              const startNow = micState({ phase: rowVoice.phase, loaded: rowVoice.loaded, available: rowVoice.available, blocked: false, recordingElsewhere: rowVoice.recordingElsewhere }).press === 'start';
              setTarget({ itemId: item.id, at: question.at, box: 'reply', byVoice: startNow });
              if (startNow) void rowVoice.start();
            }} />
        ) : null}
      </View>
      {receipts.length > 0 ? <View style={styles.together}><UploadReceipts receipts={receipts} onCancel={uploads.cancel} onRetry={uploads.retry} /></View> : null}
    </View>
  );
}

/** Skip, Next, or Send once every question has its answer and every file has arrived. While its computer is away, only that. */
export function QuestionsFooter({ item, reply, copying, answer, at, onAt }: { item: NotifyItem; reply: ApprovalReply; /** Files still on their way. */ copying: readonly string[]; answer: ReturnType<typeof useSendAnswer>; at: number; onAt: (at: number) => void }) {
  const { live, setTarget, bringIntoView } = useAnsweringState();
  const { placed, names } = pageQuestions(item, reply);
  /** Sends the draft as it is now, dictated words included, or goes to the question it still lacks. */
  const deliver = () => {
    const { sent } = reply.read();
    const left = stillToAnswer(item, placedQuestions(item, standingPicks(item, sent), sent));
    if (!left) return answer.send();
    // The question itself says so, above its options; a toast would cover some of them.
    AccessibilityInfo.announceForAccessibility(left.message);
    bringIntoView(item.id, left.at);
    onAt(left.at);
  };
  const voice = useCardVoice(reply.card, ['reply'], deliver);
  const step = questionStep(names, at);
  if (!live) return <OfflineNote testID="answer-offline" text="You can answer when it’s back online." />;
  const { title, ready } = sendLabel(placed, copying);
  const blocked = copying.length > 0 || voice.phase === 'starting' || (ready && !reply.canSend && voice.phase === 'idle');
  return (
    <ApprovalFooter>
      {names.length > 1 ? <PreviousQuestion disabled={at === 0} onPress={() => onAt(at - 1)} /> : null}
      {step.kind === 'send'
        ? <FooterButton testID="notify-reply-send" title={title} quiet={!ready || blocked} disabled={blocked} busy={answer.busy || voice.phase === 'transcribing'} onPress={() => { if (!voice.finishAndSend()) deliver(); setTarget(null); }} />
        : <FooterButton testID="question-next" title={step.title} label={`${step.title}, ${names[step.to]?.name ?? ''}`} quiet={!step.ready} onPress={() => onAt(step.to)} />}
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

function Option({ label, note, recommended = false, own = false, on, last, disabled, onPress, onMic, testID }: {
  label: string;
  note?: string;
  recommended?: boolean;
  /** The card's reply box, not an option. */
  own?: boolean;
  on: boolean;
  last: boolean;
  disabled: boolean;
  onPress: () => void;
  /** The reply row's mic. */
  onMic?: () => void;
  testID: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={[!last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }, on && { backgroundColor: withAlpha(colors.accent, 0.12) }]}>
      <Focusable preferred={recommended} enabled={!disabled} onActivate={onPress}>
        <Pressable
          testID={testID}
          accessibilityRole={own ? 'button' : 'radio'}
          accessibilityLabel={own && on ? `Your reply: ${label}` : [label, recommended ? 'recommended' : undefined, note].filter(Boolean).join(', ')}
          accessibilityHint={own ? 'Opens the composer' : undefined}
          accessibilityState={own ? { disabled } : { checked: on, disabled }}
          disabled={disabled}
          onPress={onPress}
          style={({ pressed }) => [styles.option, { opacity: pressedOpacity(pressed) }]}
        >
          {own ? null : (
            <View style={[styles.radio, on ? { borderColor: colors.accent, backgroundColor: colors.accent } : { borderColor: colors.border }]}>
              {on ? <Icon ios="checkmark" android="check" size={12} color={colors.onAccent} /> : null}
            </View>
          )}
          <View style={styles.fill}>
            <View style={styles.labelLine}>
              <Text variant="body" tone={own && !on ? 'muted' : 'primary'} style={styles.label}>{label}</Text>
              {recommended ? <View style={[styles.tag, { backgroundColor: withAlpha(colors.success, 0.14) }]}><Text variant="caption" maxScale={1.5} style={{ color: colors.success }}>Recommended</Text></View> : null}
            </View>
            {note ? <Text variant="subhead" tone="muted">{note}</Text> : null}
          </View>
          {onMic ? (
            <Pressable testID={`${testID}-mic`} accessibilityRole="button" accessibilityLabel="Reply by voice" accessibilityHint="Records into your reply. Nothing is sent." disabled={disabled} hitSlop={6} onPress={onMic}
              style={({ pressed }) => [styles.rowMic, { backgroundColor: colors.surfaceRaised, opacity: pressedOpacity(pressed) }]}>
              <Icon ios="mic" android="mic" size={18} color={colors.text} />
            </Pressable>
          ) : null}
          {own ? <View style={styles.pencil}><Icon ios="pencil" android="edit" size={17} /></View> : null}
        </Pressable>
      </Focusable>
    </View>
  );
}

const styles = StyleSheet.create({
  left: { paddingHorizontal: 16, paddingBottom: 8, fontWeight: '600' },
  fill: { flex: 1, minWidth: 0 },
  gap: { height: 14 },
  steps: { flexDirection: 'row', gap: 5, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12 },
  step: { flex: 1 },
  bar: { height: 4, borderRadius: 2 },
  notes: { paddingHorizontal: 16, gap: 10 },
  noted: { paddingBottom: 14 },
  question: { paddingHorizontal: 16, paddingBottom: 12, gap: 3 },
  title: { fontWeight: '700', letterSpacing: -0.2, lineHeight: 25 },
  detail: { paddingHorizontal: 16, paddingBottom: 12, gap: 6 },
  card: { marginHorizontal: 16, marginBottom: 16, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth * 2, overflow: 'hidden' },
  option: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 14, paddingVertical: 13 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  labelLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  label: { flexShrink: 1, fontWeight: '500' },
  tag: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 },
  pencil: { alignSelf: 'center' },
  rowMic: { alignSelf: 'center', width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginVertical: -8 },
  together: { paddingHorizontal: 16, paddingBottom: 16, gap: 4 },
  elsewhere: { paddingHorizontal: 16, paddingTop: 18, gap: 12 },
});
