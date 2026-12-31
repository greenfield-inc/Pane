import { useEffect, useEffectEvent, useRef } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { formatBytes } from '@shared/utils/formatBytes';
import { dictationPreview } from '@shared/voice/dictationMic';

import { scaleType, useTheme } from '@/theme';
import { Icon, pressedOpacity, showActionMenu, Text } from '@/ui';

import type { ChatDraftImage } from '../chatTab/chatComposer';
import { useAutocorrectInputProps } from '../composer/autocorrectPreference';
import { insertAtSelection } from '../composer/insertText';
import { useHardwareKeyboard } from '../composer/useHardwareKeyboard';
import { Focusable } from '../controller/Focusable';
import { ContentReceiver } from '../receive/ContentReceiver';
import { ANY_FILE } from '../receive/received';
import type { ReceivedContent } from '../../../modules/pane-content';
import { DictationKeys } from '../voice/DictationKeys';
import { DictationMic, RecordingTime } from '../voice/DictationMic';
import { DictationSheets, useDictationSheets } from '../voice/DictationSheets';
import { useVoiceDictation } from '../voice/useVoiceDictation';
import { VoiceAudio } from '../voice/VoiceAudio';
import { VoiceMessage } from '../voice/VoiceMessage';
import type { DraftFile } from './newDrafts';

export interface NewComposerProps {
  text: string;
  onText: (text: string) => void;
  /** Dictated words to put into the text as it is by then, and whether to send it once they are in. */
  onDictated: (insert: (text: string) => string, send: boolean) => void;
  /** A dictation started or ended. */
  onDictating: (dictating: boolean) => void;
  /** New is closing: a dictation still running ends and keeps its words, then `onFinished` hears whether it left a message to read. */
  finishing: boolean;
  onFinished: (message: boolean) => void;
  images: readonly ChatDraftImage[];
  onRemoveImage: (key: string) => void;
  /** Files to copy to the Session's machine once it exists. */
  files: readonly DraftFile[];
  onRemoveFile: (key: string) => void;
  /** Attachments are still being read from the library or picker. */
  readingImages: boolean;
  onAttach: () => void;
  onReceive: (content: ReceivedContent) => void;
  pinned: boolean;
  onPinned: (pinned: boolean) => void;
  /** The model the Session starts on, and its effort; nothing for an agent that brings no model of its own. */
  model?: string;
  /** Tapping the model opens a list of models (drawn with a chevron); otherwise it explains. */
  opensModel?: boolean;
  /** Absent: the model is only shown. */
  onModel?: () => void;
  /** The create is on its way: everything holds. */
  busy: boolean;
  /** It can't be created yet; the line above the box says why. */
  blocked: boolean;
  onSubmit: () => void;
}

/**
 * New Session's message box, in the chat composer's shape (ChatTabComposer.tsx draws that one, which
 * belongs to a running chat). An empty message is fine: the Session then waits for its first one.
 */
export function NewComposer({ text, onText, onDictated, onDictating, finishing, onFinished, images, onRemoveImage, files, onRemoveFile, readingImages, onAttach, onReceive, pinned, onPinned, model, opensModel = false, onModel, busy, blocked, onSubmit }: NewComposerProps) {
  const theme = useTheme();
  const { chat, colors } = theme;
  const autocorrect = useAutocorrectInputProps();
  const keyboard = useHardwareKeyboard();
  // Null until the person moves the cursor: dictated words then go at the end.
  const selection = useRef<{ start: number; end: number } | null>(null);
  const voice = useVoiceDictation((words, send) => onDictated(current => (words ? insertAtSelection(current, selection.current, words).text : current), send));
  const voiceBusy = voice.phase !== 'idle';
  useEffect(() => {
    if (!voiceBusy) return;
    onDictating(true);
    return () => onDictating(false);
  }, [voiceBusy, onDictating]);
  const finish = useEffectEvent(() => {
    if (voiceBusy) voice.finish();
    else onFinished(voice.error !== null);
  });
  useEffect(() => {
    if (finishing) finish();
  }, [finishing, voiceBusy]);
  const dictation = useDictationSheets();
  const recording = voice.phase === 'listening';
  const previewing = voiceBusy && voice.preview.length > 0;
  const sendDisabled = busy || blocked || voiceBusy;
  const ripple = { color: chat.border, borderless: true, radius: 22 };
  const openPlus = () => showActionMenu({
    title: 'Add to this Session',
    actions: [
      { label: 'Attach photos or files', icon: { ios: 'paperclip', android: 'attach_file' }, onPress: onAttach },
      { label: pinned ? 'Don’t pin on start' : 'Pin on start', icon: { ios: pinned ? 'pin.slash' : 'pin', android: 'keep' }, onPress: () => onPinned(!pinned) },
    ],
  });
  return (
    <ContentReceiver accepts={ANY_FILE} enabled={!busy} radius={24} onReceive={onReceive}>
      {voice.audio ? <VoiceAudio {...voice.audio} /> : null}
      {voice.error ? <VoiceMessage testID="new-voice-error" variant="chat" message={voice.error} onDismiss={voice.clearError} /> : null}
      <View style={[styles.box, { backgroundColor: chat.card, borderColor: chat.border }]}>
        {images.length > 0 || files.length > 0 || readingImages ? (
          <ScrollView horizontal testID="new-images" keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbs}>
            {/* From its bytes: a dropped or pasted image's own copy is already deleted. */}
            {images.map((image, index) => (
              <View key={image.key} style={styles.thumb}>
                <Image accessibilityLabel={`Attached image ${index + 1}`} source={{ uri: `data:${image.mimeType};base64,${image.data}` }} style={[styles.thumbImage, { backgroundColor: chat.muted }]} />
                <Pressable testID="new-image-remove" accessibilityRole="button" accessibilityLabel={`Remove image ${index + 1}`} disabled={busy} onPress={() => onRemoveImage(image.key)} style={styles.thumbRemove}>
                  <View style={[styles.thumbBadge, { backgroundColor: chat.primary }]}><Icon ios="xmark" android="close" size={10} color={chat.onPrimary} /></View>
                </Pressable>
              </View>
            ))}
            {files.map(({ key, file }) => (
              <View key={key} testID="new-file" style={[styles.file, { backgroundColor: chat.muted, borderColor: chat.border }]}>
                <Icon ios="doc" android="description" size={16} color={chat.mutedForeground} />
                <View style={styles.fileBody}>
                  <Text variant="footnote" numberOfLines={1} style={{ color: chat.foreground }}>{file.name}</Text>
                  <Text variant="caption" tone="muted" numberOfLines={1}>{formatBytes(file.size)}</Text>
                </View>
                <Pressable testID="new-file-remove" accessibilityRole="button" accessibilityLabel={`Remove ${file.name}`} disabled={busy} onPress={() => onRemoveFile(key)} style={styles.fileRemove}>
                  <Icon ios="xmark" android="close" size={12} color={chat.mutedForeground} />
                </Pressable>
              </View>
            ))}
            {readingImages ? <View testID="new-image-reading" style={[styles.thumbImage, styles.reading, { backgroundColor: chat.muted }]}><ActivityIndicator size="small" color={chat.mutedForeground} /></View> : null}
          </ScrollView>
        ) : null}
        <TextInput
          {...autocorrect}
          {...keyboard.inputProps}
          testID="new-session-message"
          accessibilityLabel="What should this Session do?"
          placeholder="What should this Session do?"
          placeholderTextColor={chat.mutedForeground}
          selectionColor={colors.accent}
          value={previewing ? dictationPreview(text, voice.preview) : text}
          onChangeText={next => { if (!previewing) onText(next); }}
          onSelectionChange={event => { if (!previewing) selection.current = event.nativeEvent.selection; }}
          editable={!busy && !previewing}
          multiline
          submitBehavior={keyboard.hardware ? 'submit' : 'newline'}
          onSubmitEditing={() => { if (keyboard.hardware && !sendDisabled) onSubmit(); }}
          style={[scaleType(styles.input, theme.uiScale), { minHeight: (2 * styles.input.lineHeight + 2 * styles.input.paddingVertical) * theme.uiScale, color: previewing ? chat.mutedForeground : chat.foreground }]}
        />
        <View style={styles.actions}>
          {recording ? <View style={styles.time}><RecordingTime startedAt={voice.startedAt} /></View> : (
            <Focusable enabled={!busy} onActivate={openPlus}>
              <Pressable testID="new-plus" accessibilityRole="button" accessibilityLabel="Attach photos, files or pin" disabled={busy} onPress={openPlus} android_ripple={ripple}
                style={({ pressed }) => [styles.target, { opacity: busy ? 0.5 : pressedOpacity(pressed) }]}>
                <Icon ios="plus" android="add" size={20} color={chat.foreground} />
              </Pressable>
            </Focusable>
          )}
          {pinned && !recording ? (
            <View testID="new-pinned" accessible accessibilityLabel="Starts pinned" style={styles.pinned}>
              <Icon ios="pin" android="keep" size={13} color={chat.mutedForeground} />
              <Text variant="footnote" maxScale={1.3} style={{ color: chat.mutedForeground }}>Pinned</Text>
            </View>
          ) : null}
          <View style={styles.spacer} />
          {model && !recording ? (
            <Pressable testID="new-model" accessibilityRole={onModel ? 'button' : 'text'} accessibilityLabel={`Model: ${model}`} disabled={!onModel} onPress={onModel}
              style={({ pressed }) => [styles.model, { opacity: onModel ? pressedOpacity(pressed) : 1 }]}>
              <Text variant="subhead" maxScale={1.4} numberOfLines={1} style={[styles.modelText, { color: chat.mutedForeground }]}>{model}</Text>
              {opensModel ? <Icon ios="chevron.down" android="expand_more" size={12} color={chat.mutedForeground} /> : null}
            </Pressable>
          ) : null}
          {recording
            ? <DictationKeys testID="new-dictation" onCancel={voice.cancel} onKeep={() => voice.finish()} />
            : <DictationMic testID="new-mic" variant="chat" voice={voice} blocked={busy} onSetup={() => dictation.openSetup()} onOptions={dictation.openOptions} timer="none" />}
          <Focusable enabled={!sendDisabled} onActivate={() => onSubmit()} preferred>
            <Pressable testID="new-session-create" accessibilityRole="button" accessibilityLabel={busy ? 'Creating the Session' : 'Create Session'} accessibilityState={{ disabled: sendDisabled, busy }}
              disabled={sendDisabled} onPress={() => onSubmit()} android_ripple={{ ...ripple, foreground: true }}
              style={({ pressed }) => [styles.target, { opacity: sendDisabled && !busy ? 0.5 : pressedOpacity(pressed) }]}>
              <View style={[styles.send, { backgroundColor: chat.primary }]}>
                {busy ? <ActivityIndicator size="small" color={chat.onPrimary} /> : <Icon ios="arrow.up" android="arrow_upward" size={16} color={chat.onPrimary} />}
              </View>
            </Pressable>
          </Focusable>
        </View>
      </View>
      <DictationSheets sheets={dictation} voice={voice} />
    </ContentReceiver>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 24, padding: 8, gap: 4 },
  input: { maxHeight: 160, paddingHorizontal: 10, paddingVertical: 4, fontSize: 16, lineHeight: 22, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', alignItems: 'center' },
  spacer: { flex: 1 },
  time: { height: 44, justifyContent: 'center', paddingHorizontal: 10 },
  pinned: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 4 },
  model: { flexShrink: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8 },
  modelText: { flexShrink: 1 },
  target: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  send: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  thumbs: { gap: 8, paddingHorizontal: 4, paddingTop: 4 },
  thumb: { width: 64, height: 64 },
  thumbImage: { width: 56, height: 56, borderRadius: 8, marginTop: 8 },
  file: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 190, height: 56, borderRadius: 8, borderWidth: 1, paddingHorizontal: 8, marginTop: 8 },
  fileBody: { flexShrink: 1, minWidth: 0 },
  fileRemove: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  reading: { alignItems: 'center', justifyContent: 'center' },
  thumbRemove: { position: 'absolute', top: -4, right: -6, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  thumbBadge: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
