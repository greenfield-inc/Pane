import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOutDown } from 'react-native-reanimated';

import { boxText } from '@shared/approvalReply';
import { askingAgent } from '@shared/approvalTalk';
import type { NotifyItem } from '@shared/types/notify';
import { dictationPreview } from '@shared/voice/dictationMic';

import { useDaemon } from '@/daemon';
import { useAutocorrectInputProps } from '@/features/composer/autocorrectPreference';
import { composerInputStyle } from '@/features/composer/composerInput';
import { isDemoProfile } from '@/features/demo/demoHost';
import { DUO_MOTION } from '@/features/duo/duoLayout';
import { useDuo } from '@/features/duo/duoStore';
import { explainDemoLimit } from '@/features/demo/explainDemoLimit';
import { setBoxText, useApprovalReply } from '@/features/notify/replyDrafts';
import { AttachSheet } from '@/features/upload/AttachSheet';
import { UploadReceipts } from '@/features/upload/UploadReceipts';
import { DictationKeys } from '@/features/voice/DictationKeys';
import { DictationMic, RecordingTime } from '@/features/voice/DictationMic';
import { DictationSheets, useDictationSheets, VoiceSavedNotice } from '@/features/voice/DictationSheets';
import { VoiceMessage } from '@/features/voice/VoiceMessage';
import { useTheme, withAlpha } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { CLOSE_BOX, targetLabel, type AnswerTarget } from './answerInPlace';
import { COMPOSER_MOTION_MS, KNOB_TARGET } from './FloatingRecording';
import { useReplyUploads } from './ReplyUploads';
import { useRecordingAnchor, useRecordingDock, useReplyVoice } from './ReplyVoice';
import { useSendAnswer } from './useSendAnswer';

/**
 * The composer of a Session's Approvals tab while it types an answer: the chat's box, with a chip that names the
 * question and a check in place of Send. The words are kept on the approval as they are typed, and
 * go when its card's Send is pressed. On a computer that takes comments it sends a comment itself. Mount it with a `key` of its target, so each box gets the keyboard.
 */
export function AnswerComposer({ item, target, onDone }: { item: NotifyItem; target: AnswerTarget; onDone: () => void }) {
  const theme = useTheme();
  const { chat, colors } = theme;
  const { profile } = useDaemon();
  const reply = useApprovalReply(item);
  const text = boxText(reply.draft, target.box);
  const { comment, busy } = useSendAnswer(item, reply);
  const voice = useReplyVoice(reply.card, target.box, target.at);
  const setAnchor = useRecordingAnchor(reply.card, target.box);
  const knob = useRef<View>(null);
  const box = useRef<View>(null);
  // Where the round button is: the floating one sits there while this box records and stays there when the box
  // leaves, or rises above it while another box's recording goes on. Measured again as the keyboard moves the box.
  const measureKnob = () => box.current?.measureInWindow((_left, boxTop) => knob.current?.measureInWindow((x, y, width, height) => { if (width > 0) setAnchor({ x, y, width, height, boxTop }); }));
  const remeasure = useEffectEvent(measureKnob);
  useEffect(() => {
    // Again once the screen has made room for the keyboard: the event can come before that layout.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const moved = () => {
      remeasure();
      clearTimeout(settle);
      settle = setTimeout(() => remeasure(), 250);
    };
    const shown = Keyboard.addListener('keyboardDidShow', moved);
    const hidden = Keyboard.addListener('keyboardDidHide', moved);
    return () => { shown.remove(); hidden.remove(); clearTimeout(settle); };
  }, []);
  // The Duo's panel glides to and from full screen, or aside for a file, without laying this box out again: measured where it lands.
  const duoPlace = useDuo(state => `${state.full}/${state.pair !== null}`);
  useEffect(() => {
    const landed = setTimeout(() => remeasure(), DUO_MOTION.duration + 40);
    return () => clearTimeout(landed);
  }, [duoPlace]);
  const sheets = useDictationSheets();
  const autocorrect = useAutocorrectInputProps();
  const uploads = useReplyUploads(reply.card, item.source.paneId);
  const receipts = uploads.receipts.filter(receipt => receipt.target.box === target.box);
  const [attaching, setAttaching] = useState(false);
  const dictating = voice.phase !== 'idle';
  const closing = target.box === CLOSE_BOX;
  const comments = item.takesComments === true && target.box === 'reply';
  const recording = voice.phase === 'listening';
  const ready = dictating || receipts.length > 0 || Boolean(text.trim());
  // Closing ends a recording and keeps its words, and a file on its way still lands on the card.
  const close = () => {
    voice.finish();
    onDone();
  };
  const keep = () => {
    if (!dictating) setBoxText(reply.card, target.box, text);
    close();
  };
  // While it records, a tap on the floating round button in this box's corner is its Use.
  // A comment is read before it goes, so there the words only land in the box.
  useRecordingDock(reply.card, target.box, comments ? () => voice.finish() : keep);
  const say = () => {
    comment();
    onDone();
  };
  const canSay = !busy && Boolean(text.trim()) && uploads.copying.length === 0;
  const placeholder = closing ? `Your message to ${askingAgent(item)}` : !comments ? 'Your answer' : item.ui === 'ask' ? 'Ask or comment' : 'Add a comment';
  const ripple = { color: chat.border, borderless: true, radius: 22 };
  return (
    // It fades in and slides away around its round button, which floats over it and stays put. The fade
    // moves nothing, so the button's spot measures true from the first frame.
    <Animated.View ref={box} entering={FadeIn.duration(COMPOSER_MOTION_MS)} exiting={FadeOutDown.duration(COMPOSER_MOTION_MS)} onLayout={measureKnob} testID="answer-composer" style={[styles.composer, { backgroundColor: chat.card, borderColor: chat.border }]}>
      {comments ? null : <View style={[styles.chip, { backgroundColor: withAlpha(colors.accent, 0.12) }]}>
        <Text testID="answer-target" variant="callout" tone="accent" numberOfLines={1} maxScale={1.5} style={styles.chipText}>{targetLabel(item, target.at, target.box)}</Text>
        <Pressable testID="answer-cancel" accessibilityRole="button" accessibilityLabel="Stop answering" hitSlop={{ top: 8, bottom: 8, right: 8 }} onPress={close} style={styles.chipClose}>
          <Icon ios="xmark" android="close" size={13} color={colors.accentText} />
        </Pressable>
      </View>}
      <UploadReceipts receipts={receipts} onCancel={uploads.cancel} onRetry={uploads.retry} />
      <TextInput
        {...autocorrect}
        testID="answer-input"
        accessibilityLabel={closing ? 'Your message' : comments ? 'Your comment' : 'Your answer'}
        placeholder={placeholder}
        placeholderTextColor={chat.mutedForeground}
        selectionColor={colors.accent}
        value={dictating ? dictationPreview(text, voice.preview) : text}
        onChangeText={next => {
          if (!dictating) setBoxText(reply.card, target.box, next);
        }}
        editable={!dictating}
        multiline
        autoFocus={!target.byVoice}
        style={[...composerInputStyle(theme.uiScale, text === '' && !dictating), { color: dictating ? chat.mutedForeground : chat.foreground }]}
      />
      <View style={styles.actions}>
        {comments && !dictating ? (
          <Pressable testID="answer-cancel" accessibilityRole="button" accessibilityLabel="Close" accessibilityHint="Keeps what you typed. Nothing is sent." onPress={close} android_ripple={ripple} style={({ pressed }) => [styles.target, { opacity: pressedOpacity(pressed) }]}>
            <Icon ios="xmark" android="close" size={18} color={chat.foreground} />
          </Pressable>
        ) : null}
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
        {/* While it records, the round button is the floating one (FloatingRecording), drawn over this slot. */}
        {dictating ? <View ref={knob} onLayout={measureKnob} testID="answer-knob-slot" style={styles.target} /> : comments ? (
          <Pressable testID="answer-comment" accessibilityRole="button" accessibilityLabel="Comment" accessibilityHint={`${askingAgent(item)} replies and the approval stays`} accessibilityState={{ disabled: !canSay }} disabled={!canSay} onPress={say}
            style={({ pressed }) => [styles.comment, { borderColor: chat.border, opacity: canSay ? pressedOpacity(pressed) : 0.5 }]}>
            <Text variant="rowValue" maxScale={1.5} style={[styles.chipText, { color: chat.foreground }]}>Comment</Text>
          </Pressable>
        ) : (
          <Pressable ref={knob} onLayout={measureKnob} testID="answer-use" accessibilityRole="button" accessibilityLabel={closing ? 'Use this message' : 'Use this answer'} accessibilityHint="Keeps it on the approval. Nothing is sent yet." accessibilityState={{ disabled: !ready }} disabled={!ready} onPress={keep}
            android_ripple={{ ...ripple, foreground: true }} style={({ pressed }) => [styles.target, { opacity: ready ? pressedOpacity(pressed) : 0.5 }]}>
            <View style={[styles.send, { backgroundColor: chat.primary }]}><Icon ios="checkmark" android="check" size={16} color={chat.onPrimary} /></View>
          </Pressable>
        )}
      </View>
      {sheets.saved ? <VoiceSavedNotice /> : null}
      {voice.error ? <VoiceMessage testID="answer-voice-error" variant="chat" message={voice.error} onDismiss={voice.clearError} /> : null}
      <DictationSheets sheets={sheets} voice={voice} />
      <AttachSheet visible={attaching} onClose={() => setAttaching(false)} onPick={source => void uploads.attach(source, target.box)} />
      {uploads.pickError ? <Text testID="answer-attach-error" variant="footnote" tone="danger" onPress={uploads.clearPickError}>{uploads.pickError}</Text> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // The chat composer's box (ChatTabComposer), so the one gives way to the other in place.
  composer: { borderWidth: 1, borderRadius: 24, padding: 8, gap: 4 },
  chip: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', minHeight: 30, borderRadius: 15, paddingLeft: 12 },
  chipText: { flexShrink: 1, fontWeight: '600' },
  chipClose: { width: 34, minHeight: 30, alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', alignItems: 'center' },
  spacer: { flex: 1 },
  time: { height: 44, justifyContent: 'center', paddingHorizontal: 10 },
  target: { width: KNOB_TARGET, height: KNOB_TARGET, alignItems: 'center', justifyContent: 'center' },
  comment: { minHeight: 36, marginLeft: 4, paddingHorizontal: 16, borderRadius: 18, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  send: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
