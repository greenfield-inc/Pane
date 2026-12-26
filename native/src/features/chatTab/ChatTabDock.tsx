import * as Haptics from 'expo-haptics';
import { useEffect, useEffectEvent, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { useMarkdown } from 'react-native-marked';

import { permissionSummary } from '@shared/chatTabPermissions';
import { questionAnswer, questionFields, questionSteps, steppedAnswer, stepSummary, unshownRequiredFields, type QuestionField } from '@shared/chatTabQuestions';
import { isQueuedEventsNotice, newsText } from '@shared/paneNotice';
import type { AgentChatPermission } from '@shared/types/agentChat';
import type { ChatTabAnswer, ChatTabProblem, ChatTabQuestion, ChatTabQueuedPrompt } from '@shared/types/chatTab';
import type { JsonValue } from '@shared/validation/boundaryDecoder';

import { RowTouch } from '@/features/panes/RowTouch';
import { monoFontFamily, scaleType, useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { useLinkRenderer } from '../links/LinkMenu';
import { queuedLabel, sendNowEffect } from './chatComposer';

/**
 * A 44pt target in the chat palette. `busy` dims it and spins beside the label, as ui/Button's
 * busy state does; the spinner sits outside the button so its footprint never changes.
 */
export function DockButton({ title, onPress, disabled, busy, primary, testID, style }: { title: string; onPress: () => void; disabled?: boolean; busy?: boolean; primary?: boolean; testID: string; style?: StyleProp<ViewStyle> }) {
  const { chat } = useTheme();
  const inactive = disabled || busy;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled: !!inactive, busy: !!busy }} disabled={inactive}
    onPress={() => { void Haptics.selectionAsync(); onPress(); }}
    style={({ pressed }) => [styles.button, { backgroundColor: primary ? chat.primary : chat.muted, opacity: inactive ? 0.5 : pressed ? 0.75 : 1 }, style]}>
    {busy && <ActivityIndicator size="small" color={chat.mutedForeground} style={styles.busy} />}
    <Text variant="callout" style={{ color: primary ? chat.onPrimary : chat.foreground }}>{title}</Text>
  </Pressable>;
}

export function ProblemBanner({ problem, agent, busy, readOnly, onRestart, onSignIn }: { problem: ChatTabProblem; agent: string; busy: boolean; /** Says what's wrong, with nothing to press. */ readOnly?: boolean; onRestart: () => void; onSignIn: () => void }) {
  const theme = useTheme();
  return <View testID="chat-problem" accessibilityLiveRegion="polite" style={[styles.card, { backgroundColor: theme.chat.dangerSoft, borderColor: theme.chat.border }]}>
    <Text variant="headline" style={{ color: theme.chat.foreground }}>{problem.message}</Text>
    <Text variant="subhead" style={{ color: theme.chat.mutedForeground }}>{problem.next}</Text>
    {readOnly ? null : <View style={styles.row}>
      {problem.action === 'sign-in' && <DockButton testID="chat-sign-in" title="Sign in on the computer" primary disabled={busy} onPress={onSignIn} />}
      {problem.action === 'install' && problem.url && <DockButton testID="chat-install" title={`Install ${agent}`} primary onPress={() => void Linking.openURL(problem.url!)} />}
      {problem.code !== 'unsupported-host' && <DockButton testID="chat-restart" title={problem.action === 'restart' ? 'Restart' : 'Retry'} primary={problem.action === 'restart'} disabled={busy} onPress={onRestart} />}
    </View>}
  </View>;
}

function Plan({ text }: { text: string }) {
  const theme = useTheme();
  // The box is capped at 220 pt and doesn't scroll down, so its tables keep columns that wrap the fewest lines.
  const renderer = useLinkRenderer(undefined, { windowTables: true });
  const content = useMarkdown(text, { colorScheme: theme.scheme, renderer, styles: { text: { color: theme.chat.foreground, fontSize: 14 * theme.uiScale, lineHeight: 20 * theme.uiScale } } });
  return <View style={[styles.detail, { borderColor: theme.chat.border, backgroundColor: theme.chat.background }]}>{content}</View>;
}

/** An approval docked above the composer with exactly the adapter's choices (round 2 phone screen). A plan's code and tables scroll sideways, so RowTouch is around the buttons only. */
export function ApprovalCard({ permission, agent, disabled, onAnswer }: { permission: AgentChatPermission; agent: string; disabled: boolean; onAnswer: (optionId: string) => void }) {
  const theme = useTheme();
  const summary = permissionSummary(permission, agent);
  return <View testID="chat-approval" style={[styles.card, { borderColor: theme.colors.warning, backgroundColor: theme.chat.card }]}>
    <View style={styles.row}><Icon ios="exclamationmark.shield" android="shield" size={16} color={theme.colors.warning} /><Text variant="headline" style={{ color: theme.chat.foreground, flexShrink: 1 }}>{summary.heading}</Text></View>
    {summary.plan ? <Plan text={summary.plan} /> : summary.detail ? <Text selectable numberOfLines={6} variant="footnote" style={[styles.detail, { color: theme.chat.foreground, borderColor: theme.chat.border, fontFamily: monoFontFamily }]}>{summary.detail}</Text> : null}
    <RowTouch style={styles.choices}>{permission.options.map((option, index) => <DockButton key={option.optionId} testID={`chat-approval-${index}`} title={option.name} primary={index === 0} disabled={disabled} onPress={() => onAnswer(option.optionId)} />)}</RowTouch>
    <Text variant="footnote" style={{ color: theme.chat.mutedForeground }}>or type to tell {agent} what to do instead</Text>
  </View>;
}

/** One field of a question: its choices as buttons, or a text box. */
function QuestionInput({ field, value, disabled, heading, onChange }: { field: QuestionField; value: JsonValue | undefined; disabled: boolean; heading: boolean; onChange: (value: JsonValue) => void }) {
  const theme = useTheme();
  return <View style={styles.field}>
    {!!field.title && <Text variant={heading ? 'headline' : 'subhead'} style={{ color: heading ? theme.chat.foreground : theme.chat.mutedForeground }}>{field.title}</Text>}
    {heading && !!field.description && <Text variant="footnote" style={{ color: theme.chat.mutedForeground }}>{field.description}</Text>}
    {field.kind === 'single' || field.kind === 'multiple'
      ? <RowTouch style={styles.choices}>{field.choices.map(choice => {
        const chosen = field.kind === 'single' ? value === choice.value : Array.isArray(value) && value.includes(choice.value);
        return <DockButton key={choice.value} testID={`chat-choice-${choice.value}`} title={choice.title} primary={chosen} disabled={disabled} onPress={() => {
          if (field.kind === 'single') onChange(choice.value);
          else { const list = Array.isArray(value) ? value : []; onChange(chosen ? list.filter(entry => entry !== choice.value) : [...list, choice.value]); }
        }} />;
      })}</RowTouch>
      : <TextInput testID={`chat-field-${field.key}`} accessibilityLabel={field.title} placeholder={field.required ? 'Your answer' : 'Your own answer (optional)'} placeholderTextColor={theme.chat.mutedForeground} editable={!disabled}
        value={typeof value === 'string' ? value : ''} onChangeText={onChange} style={[scaleType(styles.input, theme.uiScale), { color: theme.chat.foreground, borderColor: theme.chat.border }]} />}
  </View>;
}

/** A question's answers so far, and the step the person was on. */
export interface BegunAnswer {
  values: Readonly<Record<string, JsonValue>>;
  index: number;
}

/**
 * An agent's question (ACP form elicitation) as a docked form. Several questions are taken
 * one at a time (D-230): "1 of 2", Next and Back, Skip passes over one, and the last step
 * reviews the answers beside Answer.
 */
export function QuestionCard({ question, begun, onBegun, disabled, onAnswer }: {
  question: ChatTabQuestion;
  /** The answers given before the person looked at another tab, and what to keep of these. */
  begun?: BegunAnswer;
  onBegun?: (begun: BegunAnswer) => void;
  disabled: boolean;
  onAnswer: (answer: ChatTabAnswer) => void;
}) {
  const theme = useTheme();
  const fields = questionFields(question.schema);
  const steps = questionSteps(fields);
  const [values, setValues] = useState(begun?.values ?? {});
  const [index, setIndex] = useState(begun?.index ?? 0);
  const keep = useEffectEvent(() => onBegun?.({ values, index }));
  useEffect(() => keep(), [values, index]);
  const set = (key: string, value: JsonValue) => setValues(current => ({ ...current, [key]: value }));
  const unshown = unshownRequiredFields(question.schema);
  const stepped = steps.length > 1 && !unshown.length;
  const answerFor = (given: Readonly<Record<string, JsonValue>>) => unshown.length ? undefined : stepped ? steppedAnswer(steps, given) : questionAnswer(fields, given);
  const content = answerFor(values);
  const answer = () => { if (content) onAnswer({ action: 'accept', content }); };
  if (!stepped) {
    return <View testID="chat-question" style={[styles.card, { borderColor: theme.chat.border, backgroundColor: theme.chat.card }]}>
      <Text variant="headline" style={{ color: theme.chat.foreground }}>{question.message}</Text>
      {fields.map(field => <QuestionInput key={field.key} field={field.title === question.message ? { ...field, title: '' } : field} heading={false} value={values[field.key]} disabled={disabled} onChange={value => set(field.key, value)} />)}
      {unshown.length > 0 && <Text variant="footnote" style={{ color: theme.chat.mutedForeground }}>Pane can't show {unshown.join(', ')}, so you can only skip this question.</Text>}
      <RowTouch style={styles.row}>
        <DockButton testID="chat-question-answer" title="Answer" primary disabled={disabled || !content} onPress={answer} />
        <DockButton testID="chat-question-skip" title="Skip" disabled={disabled} onPress={() => onAnswer({ action: 'decline' })} />
      </RowTouch>
    </View>;
  }
  const step = steps[index] ?? [];
  const last = index === steps.length - 1;
  const skip = () => {
    const cleared = { ...values };
    for (const field of step) delete cleared[field.key];
    setValues(cleared);
    if (!last) { setIndex(index + 1); return; }
    const rest = answerFor(cleared);
    onAnswer(rest ? { action: 'accept', content: rest } : { action: 'decline' });
  };
  return <View testID="chat-question" style={[styles.card, { borderColor: theme.chat.border, backgroundColor: theme.chat.card }]}>
    <View style={styles.head}>
      <Text variant="subhead" style={{ color: theme.chat.mutedForeground, flex: 1 }}>{question.message}</Text>
      <Text testID="chat-question-count" variant="footnote" style={{ color: theme.chat.mutedForeground }}>{index + 1} of {steps.length}</Text>
    </View>
    {step.map((field, position) => <QuestionInput key={field.key} field={field} heading={position === 0} value={values[field.key]} disabled={disabled} onChange={value => set(field.key, value)} />)}
    {last && <RowTouch style={[styles.review, { borderColor: theme.chat.border }]}>
      {steps.slice(0, -1).map((earlier, position) => <Pressable key={position} testID={`chat-question-review-${position}`} accessibilityRole="button" accessibilityLabel={`Change: ${earlier[0]?.title ?? ''}`} onPress={() => setIndex(position)} style={styles.reviewRow}>
        <Text variant="footnote" numberOfLines={1} style={{ color: theme.chat.mutedForeground, maxWidth: '40%' }}>{earlier[0]?.title}</Text>
        <Text variant="footnote" numberOfLines={1} style={{ color: theme.chat.foreground, flex: 1 }}>{stepSummary(earlier, values) ?? 'Skipped'}</Text>
      </Pressable>)}
    </RowTouch>}
    <RowTouch style={styles.row}>
      {last
        ? <DockButton testID="chat-question-answer" title="Answer" primary disabled={disabled || !content} onPress={answer} />
        : <DockButton testID="chat-question-next" title="Next" primary disabled={disabled || !stepSummary(step, values)} onPress={() => setIndex(index + 1)} />}
      <DockButton testID="chat-question-skip" title="Skip" disabled={disabled} onPress={skip} />
      {index > 0 && <DockButton testID="chat-question-back" title="Back" disabled={disabled} onPress={() => setIndex(index - 1)} />}
    </RowTouch>
  </View>;
}

/** The host sends this many characters of a queued message. */
const QUEUE_PREVIEW = 500;

/**
 * Messages waiting for the agent: not in the conversation yet, so each says when it goes above its words.
 * While a turn runs each can be sent now, as on desktop. Where that stops the turn, a line says so first.
 */
export function QueueList({ queue, sending, agent, working, steers, sendingNow, takingBack, disabled, onSendNow, onRemove, onEdit, label }: {
  /** The agent's name. */
  agent: string;
  queue: ChatTabQueuedPrompt[];
  /** The operation ID of one the computer doesn't have yet. */
  sending?: string;
  /** A turn is running, so Send now is offered. */
  working: boolean;
  /** Send now delivers into the running turn instead of stopping it. */
  steers?: boolean;
  /** The operation ID of one being sent now; the others wait for it. */
  sendingNow?: string;
  /** The operation IDs of those on their way to the message box: a second press would put the words in twice. */
  takingBack: readonly string[];
  /** Send now can't be pressed. */
  disabled: boolean;
  onSendNow: (operationId: string) => void;
  onRemove: (operationId: string) => void;
  /** Takes the message off the queue and puts its words in the message box. */
  onEdit: (operationId: string, text: string) => void;
  label?: (text: string) => string | undefined;
}) {
  const theme = useTheme();
  // The box can't get back a message's images, or the end of a long one: the queue has only its start. Pane's own notice isn't the person's to edit.
  const editable = (item: ChatTabQueuedPrompt) => item.operationId !== sending && !item.imageCount && !isQueuedEventsNotice(item) && item.text.length < QUEUE_PREVIEW && label?.(item.text) === undefined;
  const effect = sendNowEffect(steers);
  return <View style={styles.queue}>
    {working && !steers && <Text testID="chat-send-now-effect" variant="footnote" style={[styles.effect, { color: theme.chat.mutedForeground }]}>Send now {effect}.</Text>}
    {queue.map((item, index) => {
      const going = item.operationId === sendingNow;
      const leaving = going || item.operationId === sending;
      const back = takingBack.includes(item.operationId);
      // Its words go to the agent or to the box, never to both.
      const nowOff = disabled || !!sendingNow || leaving || back;
      return <View key={item.operationId} testID="chat-queued" style={[styles.queued, { backgroundColor: theme.chat.muted }]}>
        <View style={styles.queuedText}>
          <View style={styles.queuedWhen}>
            <Icon ios="clock" android="schedule" size={13} color={theme.chat.mutedForeground} />
            <Text variant="rowDetail" style={{ color: theme.chat.mutedForeground, fontWeight: '600' }}>{going ? 'Sending now' : item.operationId === sending ? 'Sending' : index === 0 ? 'Sends next' : 'Queued'}</Text>
          </View>
          <Text variant="subhead" numberOfLines={2} style={{ color: theme.chat.foreground }}>{isQueuedEventsNotice(item) ? `Pane ${newsText(agent)}` : label?.(item.text) ?? queuedLabel(item)}</Text>
        </View>
        {working && <Pressable testID="chat-send-now" accessibilityRole="button" accessibilityLabel="Send now" accessibilityHint={effect} accessibilityState={{ disabled: nowOff, busy: going }} disabled={nowOff}
          onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); onSendNow(item.operationId); }}
          style={({ pressed }) => [styles.now, { backgroundColor: theme.chat.card, borderColor: theme.chat.border, opacity: nowOff && !going ? 0.5 : pressed ? 0.75 : 1 }]}>
          <View style={styles.nowIcon}>{going ? <ActivityIndicator size="small" color={theme.chat.mutedForeground} /> : <Icon ios="bolt.fill" android="bolt" size={14} color={theme.chat.foreground} />}</View>
          <Text variant="subhead" maxScale={1.3} style={{ color: theme.chat.foreground, fontWeight: '600' }}>Send now</Text>
        </Pressable>}
        {editable(item) && <Pressable testID="chat-edit-queued" accessibilityRole="button" accessibilityLabel="Edit queued message" disabled={leaving || back} onPress={() => onEdit(item.operationId, item.text)} style={[styles.icon, leaving || back ? { opacity: 0.5 } : null]}><Icon ios="pencil" android="edit" size={14} color={theme.chat.mutedForeground} /></Pressable>}
        <Pressable testID="chat-unqueue" accessibilityRole="button" accessibilityLabel="Remove from queue" disabled={leaving} onPress={() => onRemove(item.operationId)} style={[styles.icon, leaving ? { opacity: 0.5 } : null]}><Icon ios="xmark" android="close" size={14} color={theme.chat.mutedForeground} /></Pressable>
      </View>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  button: { minHeight: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14 },
  busy: { position: 'absolute', right: '100%', marginRight: 8 },
  card: { borderWidth: 1, borderRadius: 16, padding: 12, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  choices: { gap: 8 },
  detail: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 8, maxHeight: 220, overflow: 'hidden' },
  field: { gap: 6 },
  head: { flexDirection: 'row', alignItems: 'baseline', gap: 12 },
  review: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6, gap: 2 },
  reviewRow: { flexDirection: 'row', gap: 12, minHeight: 32, alignItems: 'center' },
  input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, minHeight: 44, paddingHorizontal: 10, fontSize: 16 },
  queue: { gap: 6 },
  queued: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 16, paddingLeft: 14 },
  queuedText: { flex: 1, paddingVertical: 8, gap: 1 },
  queuedWhen: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  effect: { paddingHorizontal: 14 },
  now: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingLeft: 10, paddingRight: 14, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth },
  nowIcon: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
