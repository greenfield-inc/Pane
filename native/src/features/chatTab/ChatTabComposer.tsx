import { AttachmentPrimitive, ComposerPrimitive, useAui, useAuiState } from '@assistant-ui/react-native';
import { useState, type ReactNode, type RefObject } from 'react';
import { ActivityIndicator, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text as RNText, View, type TextInput } from 'react-native';

import type { ComposerMark } from '@shared/composerMentions';
import { dictationPreview } from '@shared/voice/dictationMic';

import { RowTouch } from '@/features/panes/RowTouch';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { useAutocorrectInputProps } from '../composer/autocorrectPreference';
import { composerInputStyle } from '../composer/composerInput';
import { useHardwareKeyboard } from '../composer/useHardwareKeyboard';
import { FileChip } from '../upload/FileChip';
import { DictationKeys } from '../voice/DictationKeys';
import { DictationMic, RecordingTime } from '../voice/DictationMic';
import { showsChatMic } from '../voice/dictationRules';
import type { useVoiceDictation } from '../voice/useVoiceDictation';
import { attachmentPreview, attachmentSize } from './chatThread';

/** One attached image or file in the composer, in assistant-ui's attachment scope. */
function ChatAttachment({ onRemove }: { onRemove: (id: string) => void }) {
  const theme = useTheme();
  const aui = useAui();
  const id = useAuiState(state => state.attachment.id);
  const preview = useAuiState(state => attachmentPreview(state.attachment));
  const file = useAuiState(state => state.attachment.type === 'file');
  const name = useAuiState(state => state.attachment.name);
  const size = useAuiState(state => attachmentSize(state.attachment));
  const number = useAuiState(state => state.composer.attachments.filter(attachment => attachment.type !== 'file').findIndex(attachment => attachment.id === state.attachment.id)) + 1;
  const remove = () => { onRemove(id); void aui.attachment.remove(); };
  if (file) return <AttachmentPrimitive.Root><FileChip name={name} size={size} onRemove={remove} /></AttachmentPrimitive.Root>;
  return <AttachmentPrimitive.Root style={styles.thumb}>
    <Image accessibilityLabel={`Attached image ${number}`} source={preview ? { uri: preview } : undefined} style={[styles.thumbImage, { backgroundColor: theme.chat.muted }]} />
    <Pressable testID="chat-image-remove" accessibilityRole="button" accessibilityLabel={`Remove image ${number}`} style={styles.thumbRemove} onPress={remove}>
      <View style={[styles.thumbBadge, { backgroundColor: theme.chat.primary }]}><Icon ios="xmark" android="close" size={10} color={theme.chat.onPrimary} /></View>
    </Pressable>
  </AttachmentPrimitive.Root>;
}

/** The draft as styled text: React Native draws a TextInput's children in place of its value. */
function markedText(text: string, marks: readonly ComposerMark[], tint: string) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { start, end } of marks) {
    if (start > at) parts.push(<RNText key={at}>{text.slice(at, start)}</RNText>);
    parts.push(<RNText key={start} style={{ backgroundColor: tint }}>{text.slice(start, end)}</RNText>);
    at = end;
  }
  if (at < text.length) parts.push(<RNText key={at}>{text.slice(at)}</RNText>);
  return parts;
}

/** What the last button does: an arrow sends now; a list with a plus waits behind the running turn. */
function SendGlyph({ queues, color }: { queues: boolean; color: string }) {
  return queues ? <Icon ios="text.badge.plus" android="playlist_add" size={16} color={color} /> : <Icon ios="arrow.up" android="arrow_upward" size={16} color={color} />;
}

export interface ChatTabComposerProps {
  /** The message box itself, to focus it. */
  box?: RefObject<TextInput | null>;
  agent: string;
  placeholder: string;
  /** No connection, no agent yet, or the agent stopped: nothing can be sent. */
  disabled: boolean;
  /** A send awaits its receipt, or a file is still being copied: the next message can be written, not sent. */
  pending: boolean;
  /** The agent stopped: the mic is not drawn, since nothing dictated here could be sent. */
  stopped?: boolean;
  working: boolean;
  canStop: boolean;
  canAttach: boolean;
  /** + takes any file, not only images. */
  takesFiles?: boolean;
  /** The model and its effort, shown as plain text that opens the settings sheet (D-118). */
  model?: string;
  effort?: string;
  /** The permission mode's name when it never asks (Bypass): a small marker stays on the row. */
  riskyMode?: string;
  canConfigure: boolean;
  /** Shows the agent's settings control; false leaves its space empty. */
  settings?: boolean;
  /** The picked references to tint in the message box. */
  marks: readonly ComposerMark[];
  /** Where a pick left the caret, until the input reports it there. */
  caret?: number;
  onDraft: (text: string) => void;
  onCaret: (start: number, end: number) => void;
  onAttach: () => void;
  /** The person took an attached image or file out of the box. */
  onRemoveAttachment: (id: string) => void;
  onSettings: () => void;
  onStop: () => void;
  /** Sends the draft: Return on a hardware keyboard, when the person's setting allows it. */
  onSubmit: () => void;
  voice: ReturnType<typeof useVoiceDictation>;
  /** The mic, when the host lacks a voice key: asks for it, then records. */
  onSetupVoice: () => void;
  /** A long-press on the mic: Live or Recorded, Send when I stop, and the host's voice keys. */
  onVoiceOptions: () => void;
}

/**
 * The phone's composer on assistant-ui's primitives: the runtime holds the text and
 * the attachments and hands a send to the screen's onNew. Pane draws it.
 * While dictating, the box shows the draft and the words heard so far, dimmed
 * and read-only, without changing the draft; the finished text goes in after.
 * Its last button is the one thing Return would do: Send, Stop while the agent works on an empty
 * box, or Queue once there is something to queue. During a dictation it sends the words with the box.
 */
export function ChatTabComposer({ box, agent, placeholder, disabled, pending, stopped = false, working, canStop, canAttach, takesFiles = false, model, effort, riskyMode, canConfigure, settings = true, marks, caret, onDraft, onCaret, onAttach, onRemoveAttachment, onSettings, onStop, onSubmit, voice, onSetupVoice, onVoiceOptions }: ChatTabComposerProps) {
  const theme = useTheme();
  const empty = useAuiState(state => state.composer.isEmpty);
  const attached = useAuiState(state => state.composer.attachments.length > 0);
  const text = useAuiState(state => state.composer.text);
  const voiceBusy = voice.phase !== 'idle';
  const previewing = voiceBusy && voice.preview.length > 0;
  const recording = voice.phase === 'listening';
  const sendDisabled = disabled || pending || empty || voiceBusy;
  /** The words of a dictation being sent are on their way: the button waits with them. */
  const [sendingWords, setSendingWords] = useState(false);
  if (sendingWords && !voiceBusy) setSendingWords(false);
  const stops = working && empty && !voiceBusy;
  // Settings › Autocorrect (D-155). A message is prose, so it keeps sentence capitals and
  // smart punctuation, unlike the terminal's box.
  const autocorrect = useAutocorrectInputProps();
  // A pressed button: Android ripples around the touch, iPhone dims.
  const ripple = { color: theme.chat.border, borderless: true, radius: 22 };
  // Send and Stop fill their target with a circle, which would hide a ripple drawn behind it.
  const rippleOnTop = { ...ripple, foreground: true };
  // Return adds a line, since a message is prose. With the person's setting on and no on-screen
  // keyboard up (a hardware keyboard), Return sends and Shift+Return adds a line (P-17).
  const keyboard = useHardwareKeyboard();
  // The preview replaces what the input shows and ignores keys, so the runtime's text stays the draft.
  const shown = previewing
    ? { value: dictationPreview(text, voice.preview), children: undefined, onChangeText: () => undefined }
    : marks.length ? { value: undefined, children: markedText(text, marks, theme.chat.border) } : undefined;
  return <ComposerPrimitive.Root style={[styles.composer, { backgroundColor: theme.chat.card, borderColor: theme.chat.border }]}>
    {attached && <ScrollView horizontal testID="chat-images" keyboardShouldPersistTaps="handled" contentContainerStyle={styles.thumbs}>
      <ComposerPrimitive.Attachments>{() => <ChatAttachment onRemove={onRemoveAttachment} />}</ComposerPrimitive.Attachments>
    </ScrollView>}
    {/* The library hands every prop to its TextInput, `ref` too, though its type leaves that out. */}
    <ComposerPrimitive.Input {...{ ref: box }} {...autocorrect} {...keyboard.inputProps} autoCapitalize="sentences" testID="chat-input"
      submitBehavior={keyboard.hardware ? 'submit' : 'newline'} onSubmitEditing={() => { if (keyboard.hardware && !sendDisabled && !previewing) onSubmit(); }} accessibilityLabel={`Message ${agent}`} placeholder={placeholder} placeholderTextColor={theme.chat.mutedForeground}
      onChange={event => { if (!previewing) onDraft(event.nativeEvent.text); }}
      onSelectionChange={event => { if (!previewing) onCaret(event.nativeEvent.selection.start, event.nativeEvent.selection.end); }}
      selection={caret === undefined || previewing ? undefined : { start: caret, end: caret }}
      editable={!previewing} multiline style={[...composerInputStyle(theme.uiScale, text === '' && !previewing), { color: previewing ? theme.chat.mutedForeground : theme.chat.foreground }]}
      {...shown} />
    <View style={styles.actions}>
      {recording ? <View style={styles.time}><RecordingTime startedAt={voice.startedAt} /></View>
        : canAttach && <ComposerPrimitive.AddAttachment testID="chat-attach" accessibilityLabel={takesFiles ? 'Attach photos or files' : 'Attach image'} disabled={disabled} onPress={onAttach} android_ripple={ripple}
        style={({ pressed }) => [styles.target, { opacity: disabled ? 0.5 : pressedOpacity(pressed) }]}>
        <View style={[styles.round, { backgroundColor: theme.chat.muted }]}><Icon ios="plus" android="add" size={18} color={theme.chat.foreground} /></View>
      </ComposerPrimitive.AddAttachment>}
      {/* The settings give way to a recording's keys. */}
      {settings && !recording && <Pressable testID="chat-settings" accessibilityRole="button" accessibilityLabel={`Model and options: ${[model, effort].filter(Boolean).join(' · ') || 'Agent settings'}`}
        disabled={!canConfigure || disabled} onPress={onSettings} hitSlop={5} style={({ pressed }) => [styles.model, { backgroundColor: theme.chat.muted, opacity: !canConfigure || disabled ? 0.5 : pressedOpacity(pressed) }]}>
        {model || effort
          ? <>{model && <Text numberOfLines={1} style={[styles.modelText, { color: theme.chat.foreground }]}>{model}</Text>}
            {effort && <Text numberOfLines={1} style={[styles.modelText, { color: theme.chat.mutedForeground }]}>{effort}</Text>}</>
          : <Text numberOfLines={1} style={[styles.modelText, { color: theme.chat.foreground }]}>Agent settings</Text>}
      </Pressable>}
      {riskyMode && <View testID="chat-risky-mode" accessible accessibilityRole="image" accessibilityLabel={`Permissions: ${riskyMode}`} style={styles.marker}>
        <Icon ios="shield.slash" android="remove_moderator" size={15} color={theme.colors.warning} />
      </View>}
      <View style={styles.spacer} />
      {/* A recording already running keeps its keys. */}
      {recording ? <DictationKeys testID="chat-dictation" onCancel={voice.cancel} onKeep={() => voice.finish()} />
        : showsChatMic(stopped, voice.phase) && <DictationMic testID="chat-mic" variant="chat" voice={voice} blocked={disabled} onSetup={onSetupVoice} onOptions={onVoiceOptions} timer="none" />}
      {/* A sideways drag on the last button never sends or stops. The mic and the text stay outside it. */}
      <RowTouch>
        {voiceBusy ? <Pressable testID="chat-send" accessibilityRole="button" accessibilityLabel={sendingWords ? 'Sending once your words are ready' : working ? 'Queue message' : 'Send message'} accessibilityState={{ busy: sendingWords }} disabled={disabled || pending || sendingWords}
          onPress={() => { setSendingWords(true); voice.finish(true); }} android_ripple={rippleOnTop}
          style={({ pressed }) => [styles.target, { opacity: disabled || pending ? 0.5 : pressedOpacity(pressed) }]}>
          <View style={[styles.send, { backgroundColor: theme.chat.primary }]}>{sendingWords ? <ActivityIndicator size="small" color={theme.chat.onPrimary} /> : <SendGlyph queues={working} color={theme.chat.onPrimary} />}</View>
        </Pressable>
          // Stop cancels the host's turn; the runtime never runs, since the host queues a message sent meanwhile.
          // Its key keeps it a button of its own: a finger held on the voice Send must not press Stop, nor the reverse.
          : stops ? <Pressable key="stop" testID="chat-stop" accessibilityRole="button" accessibilityLabel="Stop" disabled={!canStop} onPress={onStop} android_ripple={rippleOnTop}
            style={({ pressed }) => [styles.target, { opacity: canStop ? pressedOpacity(pressed) : 0.5 }]}>
            <View style={[styles.send, { backgroundColor: theme.chat.primary }]}><Icon ios="stop.fill" android="stop" size={14} color={theme.chat.onPrimary} /></View>
          </Pressable>
            // Like a sent text message: the keyboard goes down in the same tap, and the box and the conversation with it.
            : <Pressable testID="chat-send" accessibilityRole="button" accessibilityLabel={working ? 'Queue message' : 'Send message'} disabled={sendDisabled} onPress={() => { onSubmit(); Keyboard.dismiss(); }} android_ripple={rippleOnTop}
              style={({ pressed }) => [styles.target, { opacity: sendDisabled ? 0.5 : pressedOpacity(pressed) }]}>
              <View style={[styles.send, { backgroundColor: theme.chat.primary }]}><SendGlyph queues={working} color={theme.chat.onPrimary} /></View>
            </Pressable>}
      </RowTouch>
    </View>
  </ComposerPrimitive.Root>;
}

const styles = StyleSheet.create({
  composer: { borderWidth: 1, borderRadius: 24, paddingHorizontal: 8, paddingTop: 10, paddingBottom: 4, gap: 2 },
  actions: { flexDirection: 'row', alignItems: 'center' },
  spacer: { flex: 1 },
  time: { height: 44, justifyContent: 'center', paddingHorizontal: 10 },
  marker: { width: 28, height: 44, alignItems: 'center', justifyContent: 'center' },
  model: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 17 },
  modelText: { fontSize: 15, flexShrink: 1 },
  round: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  target: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  send: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  thumbs: { gap: 8, paddingHorizontal: 4, paddingTop: 4 },
  thumb: { width: 64, height: 64 },
  thumbImage: { width: 56, height: 56, borderRadius: 8, marginTop: 8 },
  thumbRemove: { position: 'absolute', top: -4, right: -6, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  thumbBadge: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
