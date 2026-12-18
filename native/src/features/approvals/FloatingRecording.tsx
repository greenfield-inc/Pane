import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { duoOpensApproval } from '@/features/duo/duoStore';
import { useTheme } from '@/theme';
import { Icon, showActionMenu, Text } from '@/ui';

import { useReplyRecording, type Anchor } from './ReplyVoice';

/** The round button's target, and the circle drawn in it: the chat composer's send key. */
export const KNOB_TARGET = 44;
const KNOB = 34;
/** How long the answer box takes to fade in, or slide away around the round button. */
export const COMPOSER_MOTION_MS = 220;
/** How far the button rises above another answer box, a recording row or an approval's bottom bar in its corner. */
const RAISE = KNOB_TARGET + 20;
/** The widest the words beside the button get. */
const HEARD_WIDTH = 280;

type Recording = NonNullable<ReturnType<typeof useReplyRecording>>;

/**
 * Over every screen, while an approval's reply records: its one round button, the accent circle with
 * a waveform ringed in the danger colour. In its answer box it sits in the box's corner and a tap is
 * the box's Use; the box comes and goes around it and it never moves. Away from the box the words
 * heard so far show beside it, and a tap goes back to that approval and question, with the box
 * open. Away from that approval it leaves the box's spot for the corner, above any bottom bar. A
 * hold offers Stop (the words go in, unsent) and Discard.
 */
export function FloatingRecording() {
  const shown = useReplyRecording();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const frame = useRef<View>(null);
  const [origin, setOrigin] = useState({ x: 0, y: 0, width: 0 });
  // The menu acts on the recording as it is when an action is picked, never as it was when it opened.
  const latest = useRef<Recording | null>(shown);
  useEffect(() => { latest.current = shown; });
  // The keyboard's top edge while it is up: the button stays above it.
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  useEffect(() => {
    const shownKeys = Keyboard.addListener('keyboardDidShow', event => setKeyboardTop(event.endCoordinates.screenY));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setKeyboardTop(null));
    return () => { shownKeys.remove(); hidden.remove(); };
  }, []);
  if (!shown) return null;
  // Where the box has it, while that is on screen (a rotation or a fold can move it off) and so is its
  // approval; else the corner. Another approval's Next or Send can sit where its box was.
  const anchor: Anchor | null = (shown.docked || shown.home) && shown.anchor && shown.anchor.x >= 0 && shown.anchor.y >= 0 && shown.anchor.x + shown.anchor.width <= window.width && shown.anchor.y + shown.anchor.height <= window.height ? shown.anchor : null;
  // In its box it waits for the box's spot, so it appears there and nowhere else.
  if (shown.docked && !anchor) return null;
  const lift = shown.raised && !shown.docked ? RAISE : 0;
  // Over another answer box it sits just above that box's top edge, in line with its corner, wherever the keyboard put the box.
  const over = !shown.docked && shown.over ? shown.over : null;
  // Never under the keyboard.
  const aboveKeys = (top: number) => Math.min(top, keyboardTop === null ? Infinity : keyboardTop - KNOB_TARGET - 8) - origin.y;
  // Placed by its right edge, so the words beside it grow to the left.
  const byRight = (x: number) => (origin.width > 0 ? { right: origin.width - (x - origin.x) - KNOB_TARGET } : { left: x - origin.x });
  const place = over
    ? { ...byRight(over.x), top: aboveKeys(over.boxTop === undefined ? over.y - RAISE : over.boxTop - KNOB_TARGET - 8) }
    : anchor
    ? { ...byRight(anchor.x), top: aboveKeys(anchor.y - lift) }
    : { right: 12 + insets.right, bottom: 12 + Math.max(insets.bottom, 8) + lift };
  const heard = shown.heard || (shown.phase === 'listening' ? 'Listening…' : shown.phase === 'starting' ? 'Starting…' : 'Finishing…');
  const back = () => {
    const now = latest.current;
    if (!now || now.since !== shown.since || now.back() || !now.itemId) return;
    if (!duoOpensApproval(now.itemId)) router.push({ pathname: '/approval/[notifyId]', params: { notifyId: now.itemId } });
  };
  const onSame = (act: (now: Recording) => void) => () => {
    const now = latest.current;
    if (now && now.since === shown.since) act(now);
  };
  const press = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (shown.docked) shown.press();
    else back();
  };
  // Only a recording that listens takes Stop or Discard: one still starting has no recorder to stop yet.
  const menu = () => {
    if (shown.phase !== 'listening') return;
    void Haptics.selectionAsync();
    showActionMenu({
      title: `Recording your reply to “${shown.title}”`,
      actions: [
        { label: 'Stop, keep the words', icon: { ios: 'checkmark', android: 'check' }, onPress: onSame(now => now.stop()) },
        ...(shown.docked ? [] : [{ label: 'Back to the reply', icon: { ios: 'arrow.uturn.backward', android: 'undo' } as const, onPress: back }]),
        { label: 'Discard the recording', icon: { ios: 'trash', android: 'delete' }, destructive: true, onPress: onSame(now => now.discard()) },
      ],
    });
  };
  const busy = shown.phase !== 'listening';
  return (
    <View ref={frame} pointerEvents="box-none" style={StyleSheet.absoluteFill}
      onLayout={() => frame.current?.measureInWindow((x, y, width) => setOrigin(before => (before.x === x && before.y === y && before.width === width ? before : { x, y, width })))}>
      <Animated.View entering={FadeIn.duration(COMPOSER_MOTION_MS)} exiting={FadeOut.duration(COMPOSER_MOTION_MS)} style={[styles.float, place]}>
        {shown.docked ? null : (
          <Pressable testID="floating-recording-heard" accessibilityRole="button" accessibilityLabel={`Heard so far: ${heard}`} accessibilityHint="Goes back to your reply. Hold to stop."
            onPress={press} onLongPress={menu}
            style={[styles.heard, { maxWidth: Math.min(HEARD_WIDTH, window.width - KNOB_TARGET - 32), backgroundColor: colors.surfaceRaised, borderColor: colors.border, shadowColor: colors.shadow }]}>
            <Text variant="footnote" tone="muted" maxScale={1.3} numberOfLines={1}>{`Your reply to “${shown.title}”`}</Text>
            <Text testID="floating-recording-words" variant="footnote" maxScale={1.3} numberOfLines={1} ellipsizeMode="head">{heard}</Text>
          </Pressable>
        )}
        <Pressable
          testID="floating-recording"
          accessibilityRole="button"
          accessibilityLabel={shown.docked ? 'Stop and use this answer' : `Recording your reply to “${shown.title}”`}
          accessibilityHint={shown.docked ? 'Keeps it on the approval. Nothing is sent yet.' : 'Goes back to it. Hold to stop.'}
          accessibilityActions={[{ name: 'longpress', label: 'Stop or discard' }]}
          onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'longpress') menu(); }}
          onPress={press}
          onLongPress={menu}
          style={styles.target}
        >
          <View style={[styles.ring, { borderColor: colors.danger }]}>
            <View style={[styles.knob, { backgroundColor: colors.accent }]}>
              {busy ? <ActivityIndicator size="small" color={colors.onAccent} /> : <Icon ios="waveform" android="graphic_eq" size={17} color={colors.onAccent} />}
            </View>
          </View>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  float: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 6, height: KNOB_TARGET },
  heard: { flexShrink: 1, justifyContent: 'center', minHeight: KNOB_TARGET, paddingHorizontal: 12, paddingVertical: 4, borderRadius: KNOB_TARGET / 2, borderWidth: StyleSheet.hairlineWidth, shadowOpacity: 0.12, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 3 },
  target: { width: KNOB_TARGET, height: KNOB_TARGET, alignItems: 'center', justifyContent: 'center' },
  ring: { width: KNOB + 6, height: KNOB + 6, borderRadius: (KNOB + 6) / 2, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  knob: { width: KNOB, height: KNOB, borderRadius: KNOB / 2, alignItems: 'center', justifyContent: 'center' },
});
