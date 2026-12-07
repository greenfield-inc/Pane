import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { micState } from '@shared/voice/dictationMic';

import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { Focusable } from '../controller/Focusable';
import { recordingClock } from './recordingLimits';
import type { useVoiceDictation } from './useVoiceDictation';

type Voice = ReturnType<typeof useVoiceDictation>;

export interface DictationMicProps {
  voice: Voice;
  /** The box can't take text right now (no connection, a send in flight): the mic dims and waits. */
  blocked: boolean;
  /** Opens the setup sheet, when the host has no voice key. */
  onSetup: () => void;
  /** Opens the mic's options (a long-press while idle). */
  onOptions: () => void;
  /** The terminal's 32 pt square action, or the chat composer's 44 pt target with a round stop key. */
  variant: 'terminal' | 'chat';
  /** Where the recording timer sits beside the stop key; 'none' when the box shows it instead. */
  timer: 'before' | 'after' | 'none';
  testID: string;
}

/**
 * The dictation mic of a composer row. What it shows and what a press does come
 * from `micState`: the mic; the mic with an amber dot when the host has no key
 * (a press opens setup); a red stop key with the recording time while
 * listening; a spinner while starting or finishing. A long-press opens the options.
 */
export function DictationMic({ voice, blocked, onSetup, onOptions, variant, timer, testID }: DictationMicProps) {
  const theme = useTheme();
  const { colors } = theme;
  const chat = variant === 'chat';
  const state = micState({ phase: voice.phase, loaded: voice.loaded, available: voice.available, blocked, recordingElsewhere: voice.recordingElsewhere });
  const canOpenOptions = voice.phase === 'idle' && voice.loaded;
  const iconColor = chat ? theme.chat.foreground : colors.textSecondary;
  const run = () => {
    if (state.press === 'start') void voice.start();
    else if (state.press === 'stop') voice.toggle();
    else if (state.press === 'setup') onSetup();
  };
  const time = state.look === 'stop' && timer !== 'none' ? <RecordingTime startedAt={voice.startedAt} /> : null;

  return (
    <View style={[styles.row, chat ? styles.chatRow : styles.terminalRow]}>
      {timer === 'before' ? time : null}
      <Focusable enabled={state.press !== null} onActivate={run}>
        <Pressable
          testID={testID}
          accessibilityRole="button"
          accessibilityLabel={state.label}
          accessibilityHint={canOpenOptions ? 'Hold for dictation options' : undefined}
          accessibilityState={{ busy: state.look === 'busy', disabled: state.press === null }}
          accessibilityActions={canOpenOptions ? [{ name: 'longpress', label: 'Dictation options' }] : undefined}
          onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'longpress') onOptions(); }}
          disabled={state.press === null && !canOpenOptions}
          hitSlop={chat ? undefined : TERMINAL_SLOP}
          onPress={() => {
            if (state.press === null) return;
            void Haptics.impactAsync(state.press === 'stop' ? Haptics.ImpactFeedbackStyle.Light : Haptics.ImpactFeedbackStyle.Medium);
            run();
          }}
          onLongPress={canOpenOptions ? () => {
            void Haptics.selectionAsync();
            onOptions();
          } : undefined}
          // The chat row's buttons show a press as its others do: a ripple on Android, a dim on iPhone.
          // The stop key fills its target, so its ripple draws on top.
          android_ripple={chat ? { color: theme.chat.border, borderless: true, radius: 22, foreground: state.look === 'stop' } : undefined}
          style={({ pressed }) => [
            chat ? styles.chatTarget : [styles.terminalAction, { borderRadius: theme.radius.md }],
            {
              backgroundColor: chat ? 'transparent' : state.look === 'stop' ? colors.danger : pressed ? colors.surfacePressed : 'transparent',
              opacity: state.dimmed ? 0.5 : chat ? pressedOpacity(pressed) : 1,
            },
            chat && { borderRadius: 22 },
          ]}
        >
          {state.look === 'busy' ? (
            <ActivityIndicator size="small" color={chat ? theme.chat.mutedForeground : colors.textSecondary} />
          ) : state.look === 'stop' ? (
            chat ? (
              <View style={[styles.chatStop, { backgroundColor: colors.danger }]}>
                <Icon ios="stop.fill" android="stop" size={14} color={colors.onAccent} />
              </View>
            ) : (
              <Icon ios="stop.fill" android="stop" size={14} color={colors.onAccent} />
            )
          ) : (
            <Icon ios="mic" android="mic" size={chat ? 20 : 18} color={iconColor} />
          )}
          {state.look === 'setup' ? (
            <View testID={`${testID}-setup-dot`} style={[styles.dot, chat ? styles.chatDot : styles.terminalDot, { backgroundColor: colors.warning }]} />
          ) : null}
        </Pressable>
      </Focusable>
      {timer === 'after' ? time : null}
    </View>
  );
}

/** Time since the hook started recording; in the last minute, the time left. */
export function RecordingTime({ startedAt }: { startedAt: number }) {
  const { colors } = useTheme();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // Ticks faster than a second so the label turns over within 250 ms of the hook's limit check.
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const clock = recordingClock(now - startedAt);
  return (
    <View testID="dictation-timer" style={styles.timer} accessibilityLabel={clock.countdown ? `Recording, ${clock.seconds} seconds left` : `Recording, ${clock.seconds} seconds`}>
      <Icon ios="waveform" android="graphic_eq" size={15} color={colors.danger} />
      <Text variant="footnote" tone="danger" style={styles.timerText}>{clock.label}</Text>
    </View>
  );
}

const TERMINAL_ACTION = 32;
/** The terminal row's slop around a 32 pt icon button (TerminalInputBar's TARGET_SLOP): 48 tall, 42 wide. */
const TERMINAL_SLOP = { top: 8, bottom: 8, left: 5, right: 5 };

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  terminalRow: { gap: 6, marginRight: 4 },
  chatRow: { gap: 2 },
  // The terminal row's icon buttons give way on a 320 pt screen; the mic shrinks with them.
  terminalAction: { width: TERMINAL_ACTION, minWidth: 28, flexShrink: 1, height: TERMINAL_ACTION, alignItems: 'center', justifyContent: 'center' },
  chatTarget: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  chatStop: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', width: 7, height: 7, borderRadius: 3.5 },
  terminalDot: { top: 5, right: 5 },
  chatDot: { top: 10, right: 9 },
  timer: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  // Wide enough for "14:59", so the count-up and the countdown share one footprint.
  timerText: { width: 38, textAlign: 'right', fontWeight: '600', fontVariant: ['tabular-nums'] },
});
