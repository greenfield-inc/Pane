import { useState, type RefObject } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { boxText, type ReplyBoxName } from '@shared/approvalReply';
import { dictationPreview } from '@shared/voice/dictationMic';

import { useAutocorrectInputProps } from '@/features/composer/autocorrectPreference';
import { Focusable } from '@/features/controller/Focusable';
import { useControllerActions } from '@/features/controller/useControllerActions';
import { setBoxText, useReplyDraft } from '@/features/notify/replyDrafts';
import { AttachSheet } from '@/features/upload/AttachSheet';
import { UploadReceipts } from '@/features/upload/UploadReceipts';
import { DictationKeys } from '@/features/voice/DictationKeys';
import { DictationMic, RecordingTime } from '@/features/voice/DictationMic';
import { DictationSheets, useDictationSheets, VoiceSavedNotice } from '@/features/voice/DictationSheets';
import { VoiceMessage } from '@/features/voice/VoiceMessage';
import { scaleType, useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import type { useReplyUploads } from './ReplyUploads';
import { useReplyVoice } from './ReplyVoice';

/**
 * One place to type a reply on an approval: the card's reply box, or a question's own words. Every
 * one has its mic just left of Send. What's typed lives in the card's draft (`replyDrafts`).
 */
export function ReplyBox({ card, box, asked, label, placeholder, canSend, busy, onSend, uploads, autoFocus, inputRef, dictatesByController, testID }: {
  card: string;
  box: ReplyBoxName;
  /** An open question's title, which the words are for. */
  asked?: string;
  label: string;
  placeholder: string;
  /** Send has something to send, and nothing to wait for but this card's dictation. */
  canSend: boolean;
  /** An answer is on its way. */
  busy: boolean;
  onSend: () => void;
  /** Files can go with the reply; without it there is no +. */
  uploads?: ReturnType<typeof useReplyUploads>;
  autoFocus?: boolean;
  /** The text field, for a card to focus it (a pick that needs words). */
  inputRef?: RefObject<TextInput | null>;
  /** A controller's R2 dictates here. */
  dictatesByController?: boolean;
  testID: string;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const text = boxText(useReplyDraft(card), box);
  const voice = useReplyVoice(card, box, undefined, asked);
  const sheets = useDictationSheets();
  const autocorrect = useAutocorrectInputProps();
  const [attaching, setAttaching] = useState(false);
  const [focused, setFocused] = useState(false);
  const dictating = voice.phase !== 'idle';
  const recording = voice.phase === 'listening';
  const sendable = !busy && canSend;
  useControllerActions('sheet', {
    'dictate-hold': event => {
      if (!dictatesByController || !voice.available) return false;
      if (event.phase === 'start') voice.hold();
      else voice.release();
    },
  });
  return (
    <View style={styles.stack}>
      {uploads ? <UploadReceipts receipts={uploads.receipts} onCancel={uploads.cancel} onRetry={uploads.retry} /> : null}
      <View testID={testID} style={[styles.box, { backgroundColor: colors.surface, borderColor: focused || dictating ? colors.accent : colors.border }]}>
        {recording ? (
          <View style={styles.time}><RecordingTime startedAt={voice.startedAt} /></View>
        ) : uploads ? (
          <Pressable testID={`${testID}-attach`} accessibilityRole="button" accessibilityLabel="Attach a file" disabled={busy || dictating} onPress={() => setAttaching(true)}
            android_ripple={{ color: colors.border, borderless: true, radius: 22 }} style={({ pressed }) => [styles.target, { opacity: busy || dictating ? 0.5 : pressedOpacity(pressed) }]}>
            <Icon ios="plus" android="add" size={20} color={colors.textSecondary} />
          </Pressable>
        ) : <View style={styles.inset} />}
        {dictating ? (
          <Text testID={`${testID}-heard`} variant="body" tone="muted" numberOfLines={3} ellipsizeMode="head" accessibilityLiveRegion="polite" style={styles.heard}>
            {dictationPreview(text, voice.preview) || (recording ? 'Listening…' : voice.phase === 'starting' ? 'Starting…' : 'Finishing…')}
          </Text>
        ) : (
          <TextInput {...autocorrect} ref={inputRef} testID={`${testID}-text`} accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={colors.textMuted} selectionColor={colors.accent}
            value={text} onChangeText={next => setBoxText(card, box, next, undefined, asked)} multiline editable={!busy} autoFocus={autoFocus} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
            style={[scaleType(styles.input, theme.uiScale), { color: colors.text }]} />
        )}
        {recording
          ? <DictationKeys testID={`${testID}-dictation`} onCancel={voice.cancel} onKeep={() => voice.finish()} />
          : <DictationMic testID={`${testID}-mic`} variant="chat" voice={voice} blocked={busy} onSetup={() => sheets.openSetup()} onOptions={sheets.openOptions} timer="none" />}
        <Focusable enabled={sendable} onActivate={onSend}>
          <Pressable testID={`${testID}-send`} accessibilityRole="button" accessibilityLabel="Send" accessibilityState={{ disabled: !sendable, busy }} disabled={!sendable} onPress={onSend}
            android_ripple={{ color: colors.border, borderless: true, radius: 22, foreground: true }} style={({ pressed }) => [styles.target, { opacity: pressedOpacity(pressed) }]}>
            <View style={[styles.send, { backgroundColor: sendable ? colors.accent : colors.surfacePressed }]}>
              {busy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : <Icon ios="arrow.up" android="arrow_upward" size={16} color={sendable ? colors.onAccent : colors.textMuted} />}
            </View>
          </Pressable>
        </Focusable>
      </View>
      {sheets.saved ? <VoiceSavedNotice /> : null}
      {voice.error ? <VoiceMessage testID={`${testID}-voice-error`} variant="terminal" message={voice.error} onDismiss={voice.clearError} /> : null}
      {uploads?.pickError ? (
        <Pressable testID={`${testID}-attach-error`} onPress={uploads.clearPickError} accessibilityHint="Dismiss">
          <Text variant="footnote" tone="danger">{uploads.pickError}</Text>
        </Pressable>
      ) : null}
      <DictationSheets sheets={sheets} voice={voice} />
      {uploads ? <AttachSheet visible={attaching} onClose={() => setAttaching(false)} onPick={source => void uploads.attach(source, box, undefined, asked)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 6 },
  // One row in every state: the keys keep their 44 pt targets and the words sit between them.
  box: { flexDirection: 'row', alignItems: 'flex-end', minHeight: 46, borderWidth: 1, borderRadius: 23 },
  inset: { width: 14 },
  time: { height: 44, justifyContent: 'center', paddingLeft: 14, paddingRight: 8 },
  target: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  input: { flex: 1, minWidth: 0, minHeight: 44, maxHeight: 132, paddingVertical: 11, paddingHorizontal: 0, fontSize: 16, lineHeight: 22 },
  heard: { flex: 1, minWidth: 0, paddingVertical: 10 },
  send: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
