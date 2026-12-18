import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import type { NotifyItem } from '@shared/types/notify';
import { micState } from '@shared/voice/dictationMic';

import { Focusable } from '@/features/controller/Focusable';
import { DictationKeys } from '@/features/voice/DictationKeys';
import { RecordingTime } from '@/features/voice/DictationMic';
import { DictationSheets, useDictationSheets } from '@/features/voice/DictationSheets';
import { VoiceMessage } from '@/features/voice/VoiceMessage';
import { useTheme, viewerColors } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { ApprovalFooter } from './ApprovalFooter';
import { useApprovalVoice, useLiveBox, useOpenReply, useRecordingOnScreen, useWordsAdded } from './ReplyVoice';

/** Long enough to read the note and reach Open reply. */
const ADDED_MS = 5000;

/** Where the bar sits: under the approval's own parts, or on the file viewer's dark. */
type Look = 'page' | 'viewer';

type VoiceReply = ReturnType<typeof useVoiceReply>;

/**
 * Dictating an approval's reply from where it is read (its Files and Explainer, a file opened over it):
 * the reply box's own recording, so it carries on across them and shows in the box on Questions. ✓
 * puts the words in the reply, unsent, and the bar says so for a few seconds with Open reply.
 */
export function useVoiceReply(item: NotifyItem, card: string, onOpenReply?: () => void) {
  const voice = useApprovalVoice(card);
  // Its recording row shows the recording here, with ✓ and ×, so the floating button stays away.
  useRecordingOnScreen(card, useLiveBox(card) ?? 'reply', voice.phase !== 'idle');
  const sheets = useDictationSheets();
  const added = useWordsAdded(card);
  const openReply = useOpenReply(card);
  const [since] = useState(Date.now);
  const [read, setRead] = useState<number | null>(null);
  const noted = added !== null && added >= since && read !== added && voice.phase === 'idle';
  useEffect(() => {
    if (!noted) return undefined;
    const timer = setTimeout(() => setRead(added), ADDED_MS);
    return () => clearTimeout(timer);
  }, [noted, added]);
  const mic = micState({ phase: voice.phase, loaded: voice.loaded, available: voice.available, blocked: false, recordingElsewhere: voice.recordingElsewhere });
  return {
    item,
    voice,
    sheets,
    mic,
    /** What the bar shows: the mic, the recording, or the note that the words went in. */
    shows: voice.phase !== 'idle' ? 'recording' as const : noted ? 'added' as const : 'mic' as const,
    press: () => {
      if (mic.press === 'start') void voice.start();
      else if (mic.press === 'setup') sheets.openSetup();
    },
    openReply: () => {
      setRead(added);
      openReply();
      onOpenReply?.();
    },
  };
}

/** The bar under an approval's Files and Explainer: the reply's mic, its recording, then the note. */
export function VoiceReplyBar({ item, card }: { item: NotifyItem; card: string }) {
  const reply = useVoiceReply(item, card);
  return (
    <ApprovalFooter>
      <View style={styles.stack}>
        <VoiceReplyExtras reply={reply} look="page" />
        {reply.shows === 'mic' ? <VoiceReplyMic reply={reply} look="page" /> : <VoiceReplyRow reply={reply} look="page" />}
      </View>
    </ApprovalFooter>
  );
}

/** At rest: the mic with its label, at the bar's start. */
function VoiceReplyMic({ reply, look }: { reply: VoiceReply; look: Look }) {
  const { colors } = useTheme();
  const { mic, sheets } = reply;
  const ink = look === 'viewer' ? viewerColors.text : colors.textSecondary;
  const longPress = reply.voice.loaded ? sheets.openOptions : undefined;
  return (
    <Focusable enabled={mic.press !== null} onActivate={reply.press}>
      <Pressable testID="voice-reply-mic" accessibilityRole="button" accessibilityLabel={mic.look === 'setup' ? 'Set up dictation' : 'Reply by voice'} accessibilityHint="Your words go into this approval’s reply. Nothing is sent."
        accessibilityState={{ disabled: mic.press === null }} disabled={mic.press === null && !longPress} onPress={reply.press} onLongPress={longPress}
        style={({ pressed }) => [styles.mic, look === 'viewer' && { backgroundColor: viewerColors.fill }, { opacity: mic.dimmed ? 0.5 : pressedOpacity(pressed) }]}>
        <Icon ios="mic" android="mic" size={20} color={ink} />
        <Text variant="body" maxScale={1.3} numberOfLines={1} style={{ color: ink }}>Reply by voice</Text>
        {mic.look === 'setup' ? <View testID="voice-reply-mic-setup-dot" style={[styles.dot, { backgroundColor: colors.warning }]} /> : null}
      </Pressable>
    </Focusable>
  );
}

/** Recording, the bar is the reply box's recording row; once the words are in, it says so. */
export function VoiceReplyRow({ reply, look }: { reply: VoiceReply; look: Look }) {
  const { colors } = useTheme();
  const { voice, item } = reply;
  const ink = look === 'viewer' ? viewerColors.text : colors.text;
  const muted = look === 'viewer' ? viewerColors.textMuted : colors.textMuted;
  if (reply.shows === 'added') {
    return (
      <View testID="voice-reply-added" style={styles.row} accessibilityLiveRegion="polite">
        <Icon ios="checkmark.circle" android="check_circle" size={22} color={colors.success} />
        <View style={styles.words}>
          <Text variant="body" maxScale={1.3} numberOfLines={1} style={{ color: ink }}>Added to your reply</Text>
          <Text variant="footnote" maxScale={1.3} numberOfLines={1} style={{ color: muted }}>Not sent yet.</Text>
        </View>
        <Focusable onActivate={reply.openReply}>
          <Pressable testID="voice-reply-open" accessibilityRole="button" accessibilityLabel="Open reply" onPress={reply.openReply}
            style={({ pressed }) => [styles.open, { backgroundColor: colors.accent, opacity: pressedOpacity(pressed) }]}>
            <Text variant="headline" maxScale={1.3} numberOfLines={1} style={{ color: colors.onAccent }}>Open reply</Text>
          </Pressable>
        </Focusable>
      </View>
    );
  }
  const listening = voice.phase === 'listening';
  return (
    <View testID="voice-reply-recording" style={styles.row}>
      <View style={styles.time}>{listening ? <RecordingTime startedAt={voice.startedAt} /> : null}</View>
      <View style={styles.words}>
        <Text variant="footnote" maxScale={1.3} numberOfLines={1} style={{ color: muted }}>
          {'Into your reply on '}<Text variant="footnote" maxScale={1.3} style={[styles.strong, { color: ink }]}>{item.title}</Text>
        </Text>
        <Text testID="voice-reply-heard" variant="body" maxScale={1.3} numberOfLines={2} ellipsizeMode="head" accessibilityLiveRegion="polite" style={{ color: ink }}>
          {voice.preview || (listening ? 'Listening…' : voice.phase === 'starting' ? 'Starting…' : 'Finishing…')}
        </Text>
      </View>
      <View style={styles.keys}>
        {listening
          ? <DictationKeys testID="voice-reply-dictation" color={ink} onCancel={voice.cancel} onKeep={() => voice.finish()} />
          : <ActivityIndicator color={muted} />}
      </View>
    </View>
  );
}

/** The mic's sheets and its error line, above the bar. */
export function VoiceReplyExtras({ reply, look }: { reply: VoiceReply; look: Look }): ReactNode {
  const { voice, sheets } = reply;
  return (
    <>
      {voice.error ? <VoiceMessage testID="voice-reply-error" variant="terminal" ink={look === 'viewer' ? viewerColors.text : undefined} message={voice.error} onDismiss={voice.clearError} /> : null}
      <DictationSheets sheets={sheets} voice={voice} />
    </>
  );
}

/** Every state's height: a line of where the words go, then two of them. */
const ROW = 60;

const styles = StyleSheet.create({
  // One height in every state, so the page above never moves.
  row: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: ROW },
  mic: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: ROW, paddingHorizontal: 16, borderRadius: ROW / 2 },
  dot: { position: 'absolute', top: 12, left: 30, width: 7, height: 7, borderRadius: 3.5 },
  time: { width: 57 },
  words: { flex: 1, minWidth: 0 },
  strong: { fontWeight: '600' },
  // Two 44 pt keys, or the spinner in their place.
  keys: { width: 88, height: 44, alignItems: 'center', justifyContent: 'center' },
  open: { minHeight: 44, borderRadius: 22, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  stack: { flex: 1, gap: 6 },
});
