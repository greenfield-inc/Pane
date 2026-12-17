import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { boxText } from '@shared/approvalReply';
import type { NotifyItem } from '@shared/types/notify';
import { dictationPreview } from '@shared/voice/dictationMic';

import { useDaemon } from '@/daemon';
import { useAutocorrectInputProps } from '@/features/composer/autocorrectPreference';
import { isDemoProfile } from '@/features/demo/demoHost';
import { explainDemoLimit } from '@/features/demo/explainDemoLimit';
import { setBoxText, useApprovalReply } from '@/features/notify/replyDrafts';
import { AttachSheet } from '@/features/upload/AttachSheet';
import { UploadReceipts } from '@/features/upload/UploadReceipts';
import { DictationKeys } from '@/features/voice/DictationKeys';
import { DictationMic, RecordingTime } from '@/features/voice/DictationMic';
import { DictationSheets, useDictationSheets, VoiceSavedNotice } from '@/features/voice/DictationSheets';
import { VoiceMessage } from '@/features/voice/VoiceMessage';
import { scaleType, useTheme, withAlpha } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { askedTitle, replacedPick, targetLabel, type AnswerTarget } from './answerInPlace';
import { useReplyUploads } from './ReplyUploads';
import { useReplyVoice } from './ReplyVoice';

/**
 * The composer of a Session's Approvals tab while it types an answer: the chat's box, with a chip that names the
 * question and a check in place of Send. The words are kept on the approval as they are typed, and
 * go when its card's Send is pressed. Mount it with a `key` of its target, so each box gets the keyboard.
 */
export function AnswerComposer({ item, target, onDone }: { item: NotifyItem; target: AnswerTarget; onDone: () => void }) {
  const theme = useTheme();
  const { chat, colors } = theme;
  const { profile } = useDaemon();
  const reply = useApprovalReply(item);
  const text = boxText(reply.draft, target.box);
  // Words of the person's own stand in place of a pick; an option's own words belong to it.
  const replaces = replacedPick(item, target);
  const asked = target.box === 'reply' ? askedTitle(item) : undefined;
  const voice = useReplyVoice(reply.card, target.box, replaces, asked);
  const sheets = useDictationSheets();
  const autocorrect = useAutocorrectInputProps();
  const uploads = useReplyUploads(reply.card, item.source.paneId);
  const receipts = uploads.receipts.filter(receipt => receipt.target?.box === target.box);
  const [attaching, setAttaching] = useState(false);
  const dictating = voice.phase !== 'idle';
  const recording = voice.phase === 'listening';
  const ready = dictating || receipts.length > 0 || Boolean(text.trim());
  // Closing ends a recording and keeps its words, and a file on its way still lands on the card.
  const close = () => {
    voice.finish();
    onDone();
  };
  const keep = () => {
    if (!dictating) setBoxText(reply.card, target.box, text, replaces, asked);
    close();
  };
  const ripple = { color: chat.border, borderless: true, radius: 22 };
  return (
    <View testID="answer-composer" style={[styles.composer, { backgroundColor: chat.card, borderColor: chat.border }]}>
      <View style={[styles.chip, { backgroundColor: withAlpha(colors.accent, 0.12) }]}>
        <Text testID="answer-target" variant="callout" tone="accent" numberOfLines={1} maxScale={1.5} style={styles.chipText}>{targetLabel(item, target)}</Text>
        <Pressable testID="answer-cancel" accessibilityRole="button" accessibilityLabel="Stop answering" hitSlop={{ top: 8, bottom: 8, right: 8 }} onPress={close} style={styles.chipClose}>
          <Icon ios="xmark" android="close" size={13} color={colors.accentText} />
        </Pressable>
      </View>
      <UploadReceipts receipts={receipts} onCancel={uploads.cancel} onRetry={uploads.retry} />
      <TextInput
        {...autocorrect}
        testID="answer-input"
        accessibilityLabel="Your answer"
        placeholder="Your answer"
        placeholderTextColor={chat.mutedForeground}
        selectionColor={colors.accent}
        value={dictating ? dictationPreview(text, voice.preview) : text}
        onChangeText={next => {
          if (!dictating) setBoxText(reply.card, target.box, next, replaces, asked);
        }}
        editable={!dictating}
        multiline
        autoFocus
        style={[scaleType(styles.input, theme.uiScale), { color: dictating ? chat.mutedForeground : chat.foreground }]}
      />
      <View style={styles.actions}>
        {recording ? <View style={styles.time}><RecordingTime startedAt={voice.startedAt} /></View> : item.source.paneId ? (
          <Pressable testID="answer-attach" accessibilityRole="button" accessibilityLabel="Attach a file" disabled={dictating} onPress={() => (isDemoProfile(profile) ? explainDemoLimit('Sending files') : setAttaching(true))}
            android_ripple={ripple} style={({ pressed }) => [styles.target, { opacity: dictating ? 0.5 : pressedOpacity(pressed) }]}>
            <Icon ios="paperclip" android="attach_file" size={20} color={chat.foreground} />
          </Pressable>
        ) : null}
        <View style={styles.spacer} />
        {recording
          ? <DictationKeys testID="answer-dictation" onCancel={voice.cancel} onKeep={() => voice.finish()} />
          : <DictationMic testID="answer-mic" variant="chat" voice={voice} blocked={false} onSetup={() => sheets.openSetup()} onOptions={sheets.openOptions} timer="none" />}
        <Pressable testID="answer-use" accessibilityRole="button" accessibilityLabel="Use this answer" accessibilityHint="Keeps it on the approval. Nothing is sent yet." accessibilityState={{ disabled: !ready }} disabled={!ready} onPress={keep}
          android_ripple={{ ...ripple, foreground: true }} style={({ pressed }) => [styles.target, { opacity: ready ? pressedOpacity(pressed) : 0.5 }]}>
          <View style={[styles.send, { backgroundColor: chat.primary }]}><Icon ios="checkmark" android="check" size={16} color={chat.onPrimary} /></View>
        </Pressable>
      </View>
      {sheets.saved ? <VoiceSavedNotice /> : null}
      {voice.error ? <VoiceMessage testID="answer-voice-error" variant="chat" message={voice.error} onDismiss={voice.clearError} /> : null}
      <DictationSheets sheets={sheets} voice={voice} />
      <AttachSheet visible={attaching} onClose={() => setAttaching(false)} onPick={source => void uploads.attach(source, target.box, replaces, asked)} />
      {uploads.pickError ? <Text testID="answer-attach-error" variant="footnote" tone="danger" onPress={uploads.clearPickError}>{uploads.pickError}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // The chat composer's box (ChatTabComposer), so the one gives way to the other in place.
  composer: { borderWidth: 1, borderRadius: 24, padding: 8, gap: 4 },
  chip: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', minHeight: 30, borderRadius: 15, paddingLeft: 12 },
  chipText: { flexShrink: 1, fontWeight: '600' },
  chipClose: { width: 34, minHeight: 30, alignItems: 'center', justifyContent: 'center' },
  input: { minHeight: 52, maxHeight: 160, paddingHorizontal: 10, paddingVertical: 4, fontSize: 16, lineHeight: 22, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', alignItems: 'center' },
  spacer: { flex: 1 },
  time: { height: 44, justifyContent: 'center', paddingHorizontal: 10 },
  target: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  send: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
