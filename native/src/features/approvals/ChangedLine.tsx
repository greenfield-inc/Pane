import { Pressable, StyleSheet, View } from 'react-native';

import { pressedOpacity, Text } from '@/ui';

import { CHANGED_LINE } from './answerInPlace';

/** Over a reply to an open question that was reworded since: Send waits until it is edited, or kept here. */
export function ChangedLine({ onKeep }: { onKeep: () => void }) {
  return (
    <View testID="answer-changed" accessibilityLiveRegion="polite" style={styles.line}>
      <Text variant="footnote" tone="accent">{CHANGED_LINE}.</Text>
      <Pressable testID="answer-changed-keep" accessibilityRole="button" hitSlop={10} onPress={onKeep} style={({ pressed }) => ({ opacity: pressedOpacity(pressed) })}>
        <Text variant="callout" tone="accent" style={styles.bold}>Keep my answer</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({ line: { gap: 8, alignItems: 'flex-start' }, bold: { fontWeight: '600' } });
