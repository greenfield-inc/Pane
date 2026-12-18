import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { duoOpensApproval } from '@/features/duo/duoStore';
import { useTheme } from '@/theme';
import { Icon } from '@/ui';
import { ActionMenu } from '@/ui/ActionMenu';

import { useReplyRecording, type Anchor } from './ReplyVoice';

/** The round button's target, and the circle drawn in it: the chat composer's send key. */
const KNOB_TARGET = 44;
const KNOB = 34;
/** How long the composer takes to leave or come back around the round button. */
export const COMPOSER_MOTION_MS = 220;

/**
 * The round button of an approval reply's recording: the accent circle with a waveform, ringed in the
 * danger colour while it records. The composer draws it in its corner; away from the composer it
 * floats in the same place (`FloatingRecording`), so it never moves.
 */
export function RecordingKnob({ busy = false }: { busy?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.ring, { borderColor: colors.danger }]}>
      <View style={[styles.knob, { backgroundColor: colors.accent }]}>
        {busy ? <ActivityIndicator size="small" color={colors.onAccent} /> : <Icon ios="waveform" android="graphic_eq" size={17} color={colors.onAccent} />}
      </View>
    </View>
  );
}

/**
 * Over every screen, while an approval's reply records and its composer is not on screen: its round
 * button, left where the composer had it. A tap goes back to that approval and question, with the
 * box open; a hold offers Stop (the words go in, unsent) and Discard.
 */
export function FloatingRecording() {
  const shown = useReplyRecording();
  const insets = useSafeAreaInsets();
  const frame = useRef<View>(null);
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  const away = shown !== null && !shown.onScreen;
  // The composer comes back around the button before it lets go, so the button never blinks.
  const [lingers, setLingers] = useState(false);
  useEffect(() => {
    if (away) {
      setLingers(true);
      return undefined;
    }
    const timer = setTimeout(() => setLingers(false), COMPOSER_MOTION_MS);
    return () => clearTimeout(timer);
  }, [away]);
  if (!shown || !(away || lingers)) return null;
  const at: Anchor | null = shown.anchor;
  const place = at
    ? { left: at.x - origin.x, top: at.y - origin.y }
    : { right: 12 + insets.right, bottom: 12 + Math.max(insets.bottom, 8) };
  const back = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (shown.back() || !shown.itemId) return;
    if (!duoOpensApproval(shown.itemId)) router.push({ pathname: '/approval/[notifyId]', params: { notifyId: shown.itemId } });
  };
  return (
    <View ref={frame} pointerEvents="box-none" style={StyleSheet.absoluteFill}
      onLayout={() => frame.current?.measureInWindow((x, y) => setOrigin(before => (before.x === x && before.y === y ? before : { x, y })))}>
      <Animated.View entering={FadeIn.duration(COMPOSER_MOTION_MS)} exiting={FadeOut.duration(COMPOSER_MOTION_MS)} style={[styles.float, place]}>
        <ActionMenu
          testID="floating-recording"
          trigger="hold"
          label={`Recording your reply to “${shown.title}”`}
          hint="Goes back to it. Hold to stop."
          onPress={back}
          menu={{
            title: `Recording your reply to “${shown.title}”`,
            actions: [
              { label: 'Stop, keep the words', icon: { ios: 'checkmark', android: 'check' }, onPress: shown.stop },
              { label: 'Back to the reply', icon: { ios: 'arrow.uturn.backward', android: 'undo' }, onPress: back },
              { label: 'Discard the recording', icon: { ios: 'trash', android: 'delete' }, destructive: true, onPress: shown.discard },
            ],
          }}
          style={styles.target}
        >
          <RecordingKnob busy={shown.phase !== 'listening'} />
        </ActionMenu>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  float: { position: 'absolute', width: KNOB_TARGET, height: KNOB_TARGET },
  target: { width: KNOB_TARGET, height: KNOB_TARGET, alignItems: 'center', justifyContent: 'center' },
  ring: { width: KNOB + 6, height: KNOB + 6, borderRadius: (KNOB + 6) / 2, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  knob: { width: KNOB, height: KNOB, borderRadius: KNOB / 2, alignItems: 'center', justifyContent: 'center' },
});
