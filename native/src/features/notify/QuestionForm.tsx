import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { needsText, optionBox, questionsOf } from '@shared/approvalReply';
import type { NotifyAnswer, NotifyChoice, NotifyItem, NotifyLeaseTarget } from '@shared/types/notify';

import { monoFontFamily, useTheme, withAlpha } from '@/theme';
import { Icon, Text, TextField } from '@/ui';

import { useApprovalReply } from './replyDrafts';
import { leaseLengthText, replyStatus, revisionNote, type ReplyTone } from './notifyQuestions';
import { answerBoxes, askedTitle, ownWordsBox } from '@/features/approvals/answerInPlace';
import { summaryItemId } from '@/features/approvals/approvals';
import { ChangedLine } from '@/features/approvals/ChangedLine';
import { ReplyBox } from '@/features/approvals/ReplyBox';
import { useReplyUploads } from '@/features/approvals/ReplyUploads';
import { useCardVoice } from '@/features/approvals/ReplyVoice';
import { Focusable } from '@/features/controller/Focusable';

/** One answer button: Deny, Approve or Send. */
export interface QuestionAction {
  testID: string;
  title: string;
  variant?: 'primary' | 'danger';
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
}

/** Sends an answer; resolves to whether the computer took it, so an unsent reply is kept. */
export type SendAnswer = (answer: NotifyAnswer) => Promise<boolean>;

/** A command's promise as `SendAnswer` wants it; the mutation itself holds the error for the card to show. */
export const accepted = (sent: Promise<unknown>): Promise<boolean> => sent.then(() => true, () => false);

/**
 * A question's answer controls, shared by the approval's page and Autopilot's card:
 * `fields` (options, the detail disclosure, suggestions, the reply box with its mic and Send) and
 * `actions` (a secret's and a lease's buttons, or Send where there is no box to hold it). An option
 * is picked with a tap and goes only with Send; one that needs words opens its own box.
 */
export function QuestionForm({ item, answer, busy, override = false, children }: {
  item: NotifyItem;
  answer: SendAnswer;
  busy: boolean;
  /** Answers an answered card again: a fresh draft, with the words as a note on the pick. */
  override?: boolean;
  children: (parts: { fields: ReactNode; actions: QuestionAction[] }) => ReactNode;
}) {
  const theme = useTheme();
  const reply = useApprovalReply(item, override);
  const [secret, setSecret] = useState('');
  const uploads = useReplyUploads(reply.card, item.source.paneId);
  const lease = item.ui === 'approve' && item.lease;
  // A permission prompt and a choice-only question take only their options (F-10).
  const replies = !lease && item.ui !== 'secret' && item.ui !== 'info' && !item.agentPrompt && !item.optionsOnly;
  // A file is copied into the asking Pane's folder, so it needs one, on the computer the phone is on.
  const attaches = replies && item.source.paneId !== undefined && summaryItemId(item) !== null;
  // A copy still on its way has no path to send yet.
  const copying = uploads.copying.length > 0;
  const deliver = () => {
    const { answer: value, sent } = reply.read();
    if (value && !busy && !copying) void answer(value).then(took => { if (took) reply.clear(sent); });
  };
  const voice = useCardVoice(reply.card, answerBoxes(item, reply.picks), deliver);
  // Every Send on the card goes through here, once a dictation's words and the files are in.
  const canSend = !copying && voice.phase !== 'starting' && (reply.canSend || voice.phase !== 'idle');
  const send = () => { if (canSend && !voice.finishAndSend()) deliver(); };
  const questions = lease ? [] : questionsOf(item);
  const block = { borderRadius: theme.radius.lg, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceRaised };

  let actions: QuestionAction[] = [];
  if (lease) {
    // Only a desktop starts a lease (1Password asks there), so the phone can only decline.
    actions = [{ testID: 'notify-deny', variant: 'danger', title: 'Decline', disabled: busy, onPress: () => void answer({ approved: false }) }];
  } else if (item.ui === 'secret') {
    actions = [
      { testID: 'notify-decline', title: 'Decline', disabled: busy, onPress: () => { setSecret(''); void answer({ approved: false }); } },
      // Sent as typed, then dropped from this form's state.
      { testID: 'notify-save-secret', variant: 'primary', title: 'Save securely', loading: busy, disabled: !secret, onPress: () => { void answer({ text: secret }); setSecret(''); } },
    ];
  } else if (!replies && item.ui !== 'info') {
    actions = [{ testID: 'notify-send', variant: 'primary', title: `Send to ${item.source.agent}`, loading: busy, disabled: busy || !canSend, onPress: send }];
  }

  const fields = (
    <>
      {questions.map((question, at) => (
        <View key={`${at}:${question.title}`} testID={`notify-question-${at}`} accessibilityRole="radiogroup" style={styles.choices}>
          {item.questions?.length ? (
            <>
              <Text variant="footnote" tone="muted">{`Question ${at + 1} of ${questions.length}`}</Text>
              <Text variant="callout" style={styles.bold} selectable>{question.title}</Text>
              {question.why?.trim() ? <Text testID={`notify-question-why-${at}`} variant="footnote" tone="secondary" selectable>{question.why.trim()}</Text> : null}
            </>
          ) : null}
          {question.choices.map((choice, index) => {
            const selected = reply.picks[at] === choice.label;
            return (
              <ChoiceRow key={choice.label} testID={item.questions?.length ? `notify-choice-${at}-${index}` : item.ui === 'approve' ? `notify-${choice.label.toLowerCase()}` : `notify-choice-${index}`}
                choice={choice} selected={selected} disabled={busy} onPress={() => reply.pick(at, selected ? '' : choice.label)}>
                {selected && needsText(item, at, choice.label) ? (
                  <ReplyBox testID={`notify-words-${at}`} card={reply.card} box={optionBox(item, at, choice.label)} label={choice.label} placeholder="What should change?" canSend={canSend} busy={busy} onSend={send} autoFocus />
                ) : null}
              </ChoiceRow>
            );
          })}
          {/* Words typed for this question on the Session's card: shown, edited and sent here too. */}
          {replies && !override && !reply.picks[at] && reply.draft.words?.[ownWordsBox(item, at)] !== undefined ? (
            <ReplyBox testID={`notify-own-words-${at}`} card={reply.card} box={ownWordsBox(item, at)} label={`Your own words for ${question.title}`} placeholder="Your own words" canSend={canSend} busy={busy} onSend={send} />
          ) : null}
        </View>
      ))}

      {item.ui === 'approve' && item.lease ? <LeaseLines lease={item.lease} error={item.leaseError} /> : null}

      {item.ui === 'approve' && item.detail ? (
        <View style={[styles.block, block]}>
          <Text selectable variant="footnote" tone="secondary" style={{ fontFamily: monoFontFamily }}>{item.detail}</Text>
        </View>
      ) : null}

      {item.ui === 'secret' ? (
        <>
          <TextField
            testID="notify-secret"
            placeholder="Type the secret"
            value={secret}
            onChangeText={setSecret}
            secureTextEntry
            autoCorrect={false}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            textContentType="none"
            importantForAutofill="no"
            editable={!busy}
            mono
          />
          {/* A failed save swaps in for the destination line, in the same two-line box. */}
          {item.secretError ? (
            <Text testID="notify-secret-error" variant="footnote" tone="danger" style={{ minHeight: 2 * theme.typography.footnote.lineHeight }} accessibilityLiveRegion="polite">
              {item.secretError}
            </Text>
          ) : item.secret ? (
            <Text testID="notify-secret-target" variant="footnote" tone="muted" numberOfLines={2} style={{ height: 2 * theme.typography.footnote.lineHeight }}>
              {`Saves as Pane secret ${item.secret.project}/${item.secret.name}${item.secret.replaces ? ' · replaces the saved value' : ''}`}
            </Text>
          ) : null}
          <Text variant="footnote" tone="muted">Kept out of chat. Any agent on your machines can use it with runpane secrets exec.</Text>
          {/* A secure field on the phone is one line, so a pasted value loses its line breaks. */}
          <Text testID="notify-secret-one-line" variant="footnote" tone="muted">Takes one line. Answer a multi-line value, such as a PEM key, on your computer.</Text>
        </>
      ) : null}

      {item.ui === 'ask' && item.suggestions?.length ? (
        <View style={styles.chips}>
          {item.suggestions.map((suggestion, index) => (
            <Pressable
              key={suggestion}
              testID={`notify-suggestion-${index}`}
              accessibilityRole="button"
              // A suggestion is a starting point: it fills the box, and Send answers.
              onPress={() => reply.suggest(suggestion)}
              style={({ pressed }) => [styles.chip, block, pressed && { backgroundColor: theme.colors.surfacePressed }]}
            >
              <Text variant="subhead">{suggestion}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {reply.changed ? <ChangedLine onKeep={reply.keep} /> : null}
      {replies ? (
        <ReplyBox testID="notify-reply" card={reply.card} box="reply" asked={askedTitle(item)} label={item.ui === 'ask' ? 'Your answer' : 'Reply'} placeholder={item.ui === 'ask' ? 'Type your answer' : 'Reply, or ask about it'}
          canSend={canSend} busy={busy} onSend={send} uploads={attaches ? uploads : undefined} dictatesByController />
      ) : null}
    </>
  );
  return children({ fields, actions });
}

/** A lease card's secrets, where and how long they're held, and why the last try failed. */
function LeaseLines({ lease, error }: { lease: NotifyLeaseTarget; error?: string }) {
  const theme = useTheme();
  const on = [lease.machine, lease.lengthMs ? leaseLengthText(lease.lengthMs) : undefined].filter(Boolean).join(' · ');
  return (
    <>
      <View testID="notify-lease-names" style={[styles.block, styles.leaseRows, { borderRadius: theme.radius.lg, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceRaised }]}>
        {lease.names.map(name => (
          <Text key={name} testID={`notify-lease-row-${name}`} selectable variant="footnote" style={{ fontFamily: monoFontFamily }}>
            {lease.references?.[name] ? `${name}  ${lease.references[name]}` : name}
          </Text>
        ))}
      </View>
      {on ? <Text testID="notify-lease-on" variant="footnote" tone="muted">{`On: ${on}`}</Text> : null}
      {lease.memoryOnly ? <Text testID="notify-lease-memory-only" variant="footnote" tone="muted">{`Held in memory only on ${lease.machine ?? 'the asking machine'}`}</Text> : null}
      {error ? <Text testID="notify-lease-error" variant="footnote" tone="danger" accessibilityLiveRegion="polite">{error}</Text> : null}
      <Text testID="notify-lease-approve-elsewhere" variant="footnote" tone="secondary">Approve on your computer: 1Password asks there.</Text>
    </>
  );
}

/** One option: a tap picks it, Send sends it. `children` is the picked option's own box. A reworded one says what it was. */
function ChoiceRow({ choice, testID, selected, disabled, onPress, children }: { choice: NotifyChoice; testID: string; selected: boolean; disabled: boolean; onPress: () => void; children?: ReactNode }) {
  const theme = useTheme();
  const { colors } = theme;
  return (
    <View style={[styles.choice, { borderRadius: theme.radius.lg, borderColor: selected ? colors.accent : colors.border, backgroundColor: selected ? colors.selected : colors.surfaceRaised }]}>
      <Focusable preferred={choice.recommended} enabled={!disabled} onActivate={onPress}>
        <Pressable
          testID={testID}
          accessibilityRole="radio"
          accessibilityLabel={choice.recommended ? `${choice.label}, recommended` : choice.label}
          accessibilityState={{ checked: selected, disabled }}
          disabled={disabled}
          onPress={onPress}
          style={({ pressed }) => [styles.choiceRow, pressed && { backgroundColor: colors.surfacePressed }]}
        >
          <View style={styles.fill}>
            <View style={styles.choiceLabel}>
              {/* One weight picked or not, so a pick never re-wraps the label. */}
              <Text variant="callout" style={[styles.shrink, styles.bold]}>{choice.label}</Text>
              {choice.recommended ? (
                <View style={[styles.pill, { backgroundColor: withAlpha(colors.success, 0.14) }]}><Text variant="caption" style={{ color: colors.success }}>Recommended</Text></View>
              ) : null}
            </View>
            {choice.detail ? <Text variant="footnote" tone="muted">{choice.detail}</Text> : null}
            {choice.was !== undefined ? <Text variant="footnote" tone="muted">{choice.was === choice.label ? 'Reworded' : `Reworded, was “${choice.was}”`}</Text> : null}
          </View>
          {/* Fixed box: the check comes and goes without moving the label. */}
          <View style={styles.check14}>{selected ? <Icon ios="checkmark" android="check" size={14} color={colors.accentText} /> : null}</View>
        </Pressable>
      </Focusable>
      {children ? <View style={styles.words}>{children}</View> : null}
    </View>
  );
}

/**
 * How the person's reply was taken, or that the approval came back updated, as text (the phone
 * keeps its own screen). `onFix` sends the one-tap correction; without it none is offered.
 */
export function ReplyStatusLines({ item, onFix, fixing }: { item: NotifyItem; onFix?: (as: 'answer' | 'question') => void; fixing?: boolean }) {
  const theme = useTheme();
  const status = replyStatus(item);
  if (!status) return null;
  const color: Record<ReplyTone, string> = { success: theme.colors.success, warning: theme.colors.warning, accent: theme.colors.accentText, muted: theme.colors.textSecondary };
  return (
    <View testID="notify-reply-status" style={styles.replyStatus} accessibilityLiveRegion="polite">
      <Text testID="notify-reply-state" variant="subhead" style={[styles.bold, { color: color[status.tone] }]}>{status.text}</Text>
      {status.detail ? <Text testID="notify-reply-detail" variant="footnote" tone="secondary" selectable numberOfLines={3}>{status.detail}</Text> : null}
      {status.fix && onFix ? (
        <Pressable testID="notify-reply-fix" accessibilityRole="button" hitSlop={8} disabled={fixing} onPress={() => { if (status.fix) onFix(status.fix.as); }}>
          <Text variant="footnote" tone="accent">{status.fix.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A revised approval's What changed: the person's question and the asker's lines, as text. */
export function RevisionLines({ item }: { item: NotifyItem }) {
  const theme = useTheme();
  const note = revisionNote(item);
  if (!note) return null;
  return (
    <View testID="notify-revision" style={[styles.block, styles.revision, { borderRadius: theme.radius.lg, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceRaised }]}>
      <Text variant="caption" tone="muted">{`v${note.version} · What changed · ${note.by}`}</Text>
      {note.asked ? <Text testID="notify-revision-asked" variant="footnote" tone="secondary" selectable>{`You asked: “${note.asked}”`}</Text> : null}
      {note.whatChanged.map((line, index) => (
        <Text key={`${index}:${line}`} testID="notify-revision-line" variant="footnote" selectable>{`• ${line}`}</Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bold: { fontWeight: '600' },
  choices: { gap: 8, marginTop: 4 },
  choice: { borderWidth: 1, overflow: 'hidden' },
  choiceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10 },
  choiceLabel: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  shrink: { flexShrink: 1 },
  pill: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 },
  check14: { width: 14, height: 14 },
  words: { paddingHorizontal: 10, paddingBottom: 10 },
  block: { padding: 12, borderWidth: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1 },
  replyStatus: { gap: 2 },
  revision: { gap: 4 },
  leaseRows: { gap: 4 },
});
