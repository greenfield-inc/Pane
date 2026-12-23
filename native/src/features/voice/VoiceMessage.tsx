import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Text } from '@/ui';

import { voiceMessageOpensSettings } from './dictationRules';

/**
 * Dictation's error or notice, above the composer box: the message, then
 * "Open Settings" when the phone has no microphone access, then "Dismiss".
 */
export function VoiceMessage({ message, onDismiss, variant, ink, testID }: {
  message: string;
  onDismiss: () => void;
  /** The terminal's colours, or the chat tab's. */
  variant: 'terminal' | 'chat';
  /** Its actions' colour on a surface of the screen's own (the file viewer's dark). */
  ink?: string;
  testID: string;
}) {
  const theme = useTheme();
  const chat = variant === 'chat';
  const danger = chat ? theme.chat.danger : theme.colors.danger;
  const action = ink ?? (chat ? theme.chat.foreground : theme.colors.text);
  return (
    <View testID={testID} accessibilityLiveRegion="polite" style={styles.line}>
      <Text variant="footnote" style={[styles.message, { color: danger }]}>{message}</Text>
      {voiceMessageOpensSettings(message) ? (
        <Pressable testID={`${testID}-settings`} accessibilityRole="link" hitSlop={8} onPress={() => void Linking.openSettings()}>
          <Text variant="footnote" style={[styles.action, { color: action }]}>Open Settings</Text>
        </Pressable>
      ) : null}
      <Pressable testID={`${testID}-dismiss`} accessibilityRole="button" hitSlop={8} onPress={onDismiss}>
        <Text variant="footnote" style={[styles.action, { color: action }]}>Dismiss</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'baseline', gap: 12, paddingHorizontal: 4 },
  message: { flex: 1, minWidth: 0 },
  action: { fontWeight: '600' },
});
